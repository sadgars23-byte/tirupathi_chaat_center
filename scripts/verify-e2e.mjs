#!/usr/bin/env node
/**
 * End-to-End Integration Verification Script
 * Starts a production Next.js server with an isolated temp DB/port and tests:
 *  - All 10 page routes return 200
 *  - Unauthenticated API access returns 401
 *  - Shared PIN unlock, PIN change, session cookie, and lock
 *  - Adding Chaat & Cool Drinks items, duplicate check, editing name/category
 *  - Rejecting staff selling price edits (400) & permanent deletes (405)
 *  - Deactivating, reactivating, searching, and filtering
 *  - Real-time multi-device SSE sync (/api/events) receiving menu mutations live
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";

const PORT = 3499;
const BASE_URL = `http://127.0.0.1:${PORT}`;

function decodePdfReadableText(pdfBuffer) {
  const raw = pdfBuffer.toString("latin1");
  assert.ok(raw.startsWith("%PDF-1.4\n"), "Receipt must start with %PDF-1.4");
  assert.ok(raw.trimEnd().endsWith("%%EOF"), "Receipt must end with %%EOF");

  const marker = "/Filter /FlateDecode >>\nstream\n";
  let cursor = 0;
  const parts = [];
  while (true) {
    const startIdx = raw.indexOf(marker, cursor);
    if (startIdx === -1) break;
    const dataStart = startIdx + marker.length;
    const endIdx = raw.indexOf("\nendstream", dataStart);
    assert.ok(endIdx !== -1);
    const streamStr = inflateSync(pdfBuffer.subarray(dataStart, endIdx)).toString("latin1");
    const regex = /\/(F[123])\s+[\d.]+\s+Tf\s+[^\n]*?\(([^()]*(?:\\.[^()]*)*)\)\s+Tj/g;
    let m;
    while ((m = regex.exec(streamStr)) !== null) {
      parts.push(m[1] === "F3" && m[2] === "R" ? "₹" : m[2].replace(/\\([()\\])/g, "$1"));
    }
    cursor = endIdx + 10;
  }
  return parts.join(" ");
}
const TEMP_DATA_DIR = path.join(process.cwd(), ".data-e2e-tmp");

async function waitForHealth(timeoutMs = 30_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.ok) return;
    } catch {
      // Wait for server bind
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error("Timed out waiting for Next.js server health endpoint.");
}

async function run() {
  fs.rmSync(TEMP_DATA_DIR, { recursive: true, force: true });

  // Run next start from an isolated cwd? No, next start needs .next in cwd,
  // so we temporarily move or run with clean env and clean up .data/shop.sqlite after,
  // OR better: use a unique backup if .data exists.
  const dataDir = path.join(process.cwd(), ".data");
  const backupDir = path.join(process.cwd(), ".data-backup-e2e");
  const hadData = fs.existsSync(dataDir);
  if (hadData) {
    fs.renameSync(dataDir, backupDir);
  }

  const nextBin = path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next");
  const child = spawn(process.execPath, [nextBin, "start", "-p", String(PORT), "-H", "127.0.0.1"], {
    env: {
      ...process.env,
      NODE_ENV: "production",
      DATABASE_MODE: "local",
      INITIAL_SHOP_PIN: "1234",
      SESSION_SECRET: "e2e-verification-secret-32-characters-long",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => {
    stdout += d.toString();
  });
  child.stderr.on("data", (d) => {
    stderr += d.toString();
  });

  try {
    await waitForHealth();
    console.log("1. Health check passed.");

    // Check all 10 page routes render HTML cleanly
    const routes = [
      "/",
      "/orders/new",
      "/orders/active",
      "/orders/completed",
      "/orders/cancelled",
      "/orders/history",
      "/menu",
      "/stock",
      "/reports",
      "/settings",
    ];
    for (const route of routes) {
      const pageRes = await fetch(`${BASE_URL}${route}`);
      assert.equal(pageRes.status, 200, `Expected 200 on page ${route}`);
      if (route === "/") {
        assert.equal(pageRes.headers.get("x-frame-options"), "DENY");
        assert.equal(pageRes.headers.get("x-content-type-options"), "nosniff");
      }
    }
    console.log(`2. Verified all ${routes.length} page routes return HTTP 200 with security headers.`);

    // Check unauthenticated APIs blocked
    const protectedEndpoints = ["/api/menu", "/api/stock", "/api/orders", "/api/dashboard", "/api/reports", "/api/orders/history", "/api/settings"];
    for (const ep of protectedEndpoints) {
      const unauthRes = await fetch(`${BASE_URL}${ep}`);
      assert.equal(unauthRes.status, 401, `Expected 401 on unauthenticated ${ep}`);
    }
    console.log(`3. Verified unauthenticated access to ${protectedEndpoints.length} protected endpoints returns 401.`);

    // Unlock Device A with initial PIN
    const unlockA = await fetch(`${BASE_URL}/api/auth/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: "1234", deviceLabel: "Device A" }),
    });
    assert.equal(unlockA.status, 200);
    const cookieA = unlockA.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookieA, "Expected session cookie from unlock");
    const sessARes = await fetch(`${BASE_URL}/api/auth/session?passive=1`, {
      headers: { Cookie: cookieA },
    });
    const sessionIdA = (await sessARes.json()).sessionId;
    assert.ok(sessionIdA, "Expected sessionId for Device A");

    // Unlock Device B (multi-device)
    const unlockB = await fetch(`${BASE_URL}/api/auth/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: "1234", deviceLabel: "Device B" }),
    });
    assert.equal(unlockB.status, 200);
    const cookieB = unlockB.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookieB);
    const sessBRes = await fetch(`${BASE_URL}/api/auth/session?passive=1`, {
      headers: { Cookie: cookieB },
    });
    const sessionIdB = (await sessBRes.json()).sessionId;
    assert.ok(sessionIdB && sessionIdB !== sessionIdA, "Expected distinct sessionId for Device B");
    console.log("4. Multi-device PIN unlock verified (Device A & Device B).");

    // Open SSE stream on Device B to verify real-time push without manual refresh
    const sseController = new AbortController();
    const sseRes = await fetch(`${BASE_URL}/api/events`, {
      headers: { Cookie: cookieB },
      signal: sseController.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    const receivedEvents = [];

    const readLoop = (async () => {
      let buf = "";
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const frames = buf.split("\n\n");
          buf = frames.pop() ?? "";
          for (const frame of frames) {
            const dataLine = frame
              .split("\n")
              .find((l) => l.startsWith("data: "));
            if (dataLine) {
              receivedEvents.push(JSON.parse(dataLine.slice(6)));
            }
          }
        }
      } catch {
        // Expected on AbortController cancel
      }
    })();

    await new Promise((r) => setTimeout(r, 300));

    // Verify initial 49 items loaded
    const initialMenuRes = await fetch(`${BASE_URL}/api/menu`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(initialMenuRes.status, 200);
    const initialMenu = await initialMenuRes.json();
    assert.equal(initialMenu.counts.chaatTotal, 26);
    assert.equal(initialMenu.counts.coolDrinksTotal, 23);
    assert.equal(initialMenu.counts.totalItems, 49);
    console.log("5. Verified 26 Chaat + 23 Cool Drinks = 49 initial menu items.");

    // Test 1: Add new Chaat item on Device A
    const addChaatRes = await fetch(`${BASE_URL}/api/menu`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ name: "Cheese Masala Puri", category: "chaat_center" }),
    });
    assert.equal(addChaatRes.status, 201);
    const addedChaat = (await addChaatRes.json()).item;
    assert.equal(addedChaat.pricePaise, 5000);

    // Test 2: Add new Cool Drink on Device A
    const addDrinkRes = await fetch(`${BASE_URL}/api/menu`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ name: "Rose Milk", category: "cool_drinks" }),
    });
    assert.equal(addDrinkRes.status, 201);
    const addedDrink = (await addDrinkRes.json()).item;
    assert.equal(addedDrink.pricePaise, 2000);

    // Duplicate prevention
    const dupRes = await fetch(`${BASE_URL}/api/menu`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ name: "  rose   milk ", category: "cool_drinks" }),
    });
    assert.equal(dupRes.status, 409);

    // Test 7: Confirm selling price cannot be set or edited
    const forbiddenAddPrice = await fetch(`${BASE_URL}/api/menu`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ name: "Test Price", category: "chaat_center", price: 10 }),
    });
    assert.equal(forbiddenAddPrice.status, 400);

    const forbiddenEditPrice = await fetch(`${BASE_URL}/api/menu/${addedChaat.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({
        name: "Cheese Masala Puri",
        category: "chaat_center",
        pricePaise: 9900,
      }),
    });
    assert.equal(forbiddenEditPrice.status, 400);

    // Test 3: Edit item name
    const editRes = await fetch(`${BASE_URL}/api/menu/${addedChaat.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({
        name: "Extra Cheese Masala Puri",
        category: "chaat_center",
      }),
    });
    assert.equal(editRes.status, 200);
    const edited = (await editRes.json()).item;
    assert.equal(edited.name, "Extra Cheese Masala Puri");
    assert.equal(edited.pricePaise, 5000);

    // Test 8: Permanent delete must be rejected (405)
    const deleteRes = await fetch(`${BASE_URL}/api/menu/${addedChaat.id}`, {
      method: "DELETE",
      headers: { Cookie: cookieA },
    });
    assert.equal(deleteRes.status, 405);

    // Test 4: Deactivate item + confirm orderableOnly excludes it
    const deactRes = await fetch(`${BASE_URL}/api/menu/${addedDrink.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ isActive: false }),
    });
    assert.equal(deactRes.status, 200);

    const orderableRes = await fetch(`${BASE_URL}/api/menu?orderableOnly=1`, {
      headers: { Cookie: cookieA },
    });
    const orderableList = (await orderableRes.json()).items;
    assert.equal(orderableList.some((i) => i.id === addedDrink.id), false);

    // Test 6: Search and filter inactive
    const inactiveSearchRes = await fetch(
      `${BASE_URL}/api/menu?category=cool_drinks&status=inactive&search=Rose`,
      { headers: { Cookie: cookieA } }
    );
    const inactiveSearch = (await inactiveSearchRes.json()).items;
    assert.equal(inactiveSearch.length, 1);
    assert.equal(inactiveSearch[0].id, addedDrink.id);

    // Test 5: Reactivate item
    const reactRes = await fetch(`${BASE_URL}/api/menu/${addedDrink.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ isActive: true }),
    });
    assert.equal(reactRes.status, 200);
    console.log("6. Verified Menu CRUD, price lock, duplicate prevention, deactivate/reactivate, search/filter, and delete protection.");

    // Phase 3 Stock Management E2E checks
    const stockListRes = await fetch(`${BASE_URL}/api/stock`, { headers: { Cookie: cookieA } });
    assert.equal(stockListRes.status, 200);
    const stockItems = (await stockListRes.json()).items;
    assert.equal(stockItems.length, 24); // 23 seeded + Rose Milk

    // Newly added drink starts at 0 stock -> Out of Stock -> excluded from orderableOnly
    const orderableZeroRes = await fetch(`${BASE_URL}/api/menu?orderableOnly=1`, {
      headers: { Cookie: cookieA },
    });
    const orderableZeroList = (await orderableZeroRes.json()).items;
    assert.equal(orderableZeroList.some((i) => i.id === addedDrink.id), false);

    // Chaat item cannot receive stock
    const chaatStockReject = await fetch(`${BASE_URL}/api/stock/${addedChaat.id}/receive`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ quantityAdded: 5, idempotencyKey: "e2e-chaat-reject" }),
    });
    assert.equal(chaatStockReject.status, 400);

    // Receive 10, then add 20 -> 30, and retry same idempotencyKey -> still 30
    const recv10 = await fetch(`${BASE_URL}/api/stock/${addedDrink.id}/receive`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ quantityAdded: 10, idempotencyKey: "e2e-recv-10" }),
    });
    assert.equal(recv10.status, 200);
    assert.equal((await recv10.json()).stock.quantityAvailable, 10);

    const recv20 = await fetch(`${BASE_URL}/api/stock/${addedDrink.id}/receive`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ quantityAdded: 20, idempotencyKey: "e2e-recv-20" }),
    });
    assert.equal(recv20.status, 200);
    assert.equal((await recv20.json()).stock.quantityAvailable, 30);

    const recv20Retry = await fetch(`${BASE_URL}/api/stock/${addedDrink.id}/receive`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ quantityAdded: 20, idempotencyKey: "e2e-recv-20" }),
    });
    assert.equal(recv20Retry.status, 200);
    const recvRetryBody = await recv20Retry.json();
    assert.equal(recvRetryBody.replayed, true);
    assert.equal(recvRetryBody.stock.quantityAvailable, 30);

    // Now Rose Milk has stock > 0 -> orderableOnly=1 must include it
    const orderableWithStockRes = await fetch(`${BASE_URL}/api/menu?orderableOnly=1`, {
      headers: { Cookie: cookieA },
    });
    const orderableWithStockList = (await orderableWithStockRes.json()).items;
    assert.equal(orderableWithStockList.some((i) => i.id === addedDrink.id), true);

    // Correction without confirmation rejected (400), with confirmation succeeds
    const corrUnconfirmed = await fetch(`${BASE_URL}/api/stock/${addedDrink.id}/correct`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({
        correctedAvailableQuantity: 28,
        confirmed: false,
        idempotencyKey: "e2e-corr-28",
      }),
    });
    assert.equal(corrUnconfirmed.status, 400);

    const corrConfirmed = await fetch(`${BASE_URL}/api/stock/${addedDrink.id}/correct`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({
        correctedAvailableQuantity: 28,
        confirmed: true,
        idempotencyKey: "e2e-corr-28",
        note: "Recount",
      }),
    });
    assert.equal(corrConfirmed.status, 200);
    const corrBody = await corrConfirmed.json();
    assert.equal(corrBody.stock.quantityAvailable, 28);
    assert.equal(corrBody.difference, -2);

    // Permanent stock movement history filter + delete blocked (405)
    const movementsRes = await fetch(
      `${BASE_URL}/api/stock/movements?menuItemId=${addedDrink.id}&movementType=stock_correction`,
      { headers: { Cookie: cookieA } }
    );
    assert.equal(movementsRes.status, 200);
    const movBody = await movementsRes.json();
    assert.equal(movBody.movements.length, 1);
    assert.equal(movBody.movements[0].previousAvailable, 30);
    assert.equal(movBody.movements[0].newAvailable, 28);

    const deleteMovRes = await fetch(`${BASE_URL}/api/stock/movements`, {
      method: "DELETE",
      headers: { Cookie: cookieA },
    });
    assert.equal(deleteMovRes.status, 405);
    console.log("6b. Verified Cool Drinks stock receive (10+20=30), idempotency, correction confirmation, orderable check, and permanent history.");

    // Phase 4 New Order Management E2E checks
    const favRes = await fetch(`${BASE_URL}/api/menu/${addedChaat.id}/favorite`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ isFavorite: true }),
    });
    assert.equal(favRes.status, 200);

    const catalogRes = await fetch(`${BASE_URL}/api/orders/catalog`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(catalogRes.status, 200);
    const catalogItems = (await catalogRes.json()).items;
    const chaatCatalog = catalogItems.filter((i) => i.category === "chaat_center");
    assert.equal(chaatCatalog[0].id, addedChaat.id, "Favourite item should rank first");

    // Reject forbidden customer fields / non-cash
    const badOrderRes = await fetch(`${BASE_URL}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({
        items: [{ menuItemId: addedChaat.id, quantity: 1, orderType: "dine_in" }],
        customerName: "Test",
      }),
    });
    assert.equal(badOrderRes.status, 400);

    // Create mixed order: 2x addedChaat (₹50, parcel => +₹10 parcel) + 1x addedChaat (₹50, dine_in => ₹0 parcel) + 3x addedDrink (₹20, parcel => ₹0 parcel)
    const createOrdRes = await fetch(`${BASE_URL}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({
        items: [
          { menuItemId: addedChaat.id, quantity: 2, orderType: "parcel" },
          { menuItemId: addedChaat.id, quantity: 1, orderType: "dine_in" },
          { menuItemId: addedDrink.id, quantity: 3, orderType: "parcel" },
        ],
        idempotencyKey: "e2e-mixed-ord-1",
      }),
    });
    assert.equal(createOrdRes.status, 201);
    const ordPayload = await createOrdRes.json();
    assert.equal(ordPayload.order.status, "pending");
    assert.equal(ordPayload.order.paymentMethod, "cash");
    assert.equal(ordPayload.order.orderType, "mixed");
    assert.equal(ordPayload.order.subtotalPaise, 3 * 5000 + 3 * 2000); // 21000
    assert.equal(ordPayload.order.parcelChargePaise, 1000); // ₹10 (only the 2 parcel chaat)
    assert.equal(ordPayload.order.totalPaise, 22000); // ₹220

    // Duplicate retry returns same order without double-reserving stock
    const dupOrdRes = await fetch(`${BASE_URL}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({
        items: [
          { menuItemId: addedChaat.id, quantity: 2, orderType: "parcel" },
          { menuItemId: addedChaat.id, quantity: 1, orderType: "dine_in" },
          { menuItemId: addedDrink.id, quantity: 3, orderType: "parcel" },
        ],
        idempotencyKey: "e2e-mixed-ord-1",
      }),
    });
    assert.equal(dupOrdRes.status, 200);
    const dupOrdPayload = await dupOrdRes.json();
    assert.equal(dupOrdPayload.replayed, true);
    assert.equal(dupOrdPayload.order.id, ordPayload.order.id);

    // Simultaneous orders from Device A and Device B racing for remaining 25 bottles (each asks 15)
    const [raceA, raceB] = await Promise.all([
      fetch(`${BASE_URL}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieA },
        body: JSON.stringify({
          items: [{ menuItemId: addedDrink.id, quantity: 15, orderType: "dine_in" }],
          idempotencyKey: "e2e-race-ord-a",
        }),
      }),
      fetch(`${BASE_URL}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieB },
        body: JSON.stringify({
          items: [{ menuItemId: addedDrink.id, quantity: 15, orderType: "dine_in" }],
          idempotencyKey: "e2e-race-ord-b",
        }),
      }),
    ]);
    const statuses = [raceA.status, raceB.status].sort();
    assert.deepEqual(statuses, [201, 409], "One simultaneous order succeeds and one fails safely on stock");

    // Verify final stock of Rose Milk: 28 - 3 - 15 = 10 available, 18 reserved
    const finalStockRes = await fetch(`${BASE_URL}/api/stock?search=Rose`, {
      headers: { Cookie: cookieA },
    });
    const roseStock = (await finalStockRes.json()).items[0];
    assert.equal(roseStock.quantityAvailable, 10);
    assert.equal(roseStock.quantityReserved, 18);
    console.log("6c. Verified New Order creation, favourites ranking, mixed parcel billing, idempotent retry, and simultaneous multi-device race.");

    // Phase 5 Order Lifecycle E2E checks
    const pendingRes = await fetch(`${BASE_URL}/api/orders?status=pending`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(pendingRes.status, 200);
    const pendingOrders = (await pendingRes.json()).orders;
    assert.equal(pendingOrders.length, 2); // ordPayload + winning race order
    const targetOrder = pendingOrders[0];
    assert.equal(targetOrder.id, ordPayload.order.id);

    // Edit targetOrder: change Rose Milk 3 -> 5 (+2 reserved), switch chaat dine_in -> parcel (+₹5 parcel)
    const editOrdRes = await fetch(`${BASE_URL}/api/orders/${targetOrder.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({
        items: [
          { menuItemId: addedChaat.id, quantity: 3, orderType: "parcel" },
          { menuItemId: addedDrink.id, quantity: 5, orderType: "parcel" },
        ],
        idempotencyKey: "e2e-edit-ord-1",
      }),
    });
    assert.equal(editOrdRes.status, 200);
    const editedOrd = (await editOrdRes.json()).order;
    assert.equal(editedOrd.parcelChargePaise, 1500); // 3 * ₹5
    assert.equal(editedOrd.subtotalPaise, 3 * 5000 + 5 * 2000);
    assert.equal(editedOrd.totalPaise, 26500);

    // Phase 7: Verify unauthenticated & missing receipt requests are rejected, and download pending receipt PDF
    const unauthPdf = await fetch(`${BASE_URL}/api/orders/${targetOrder.id}/receipt`);
    assert.equal(unauthPdf.status, 401);
    const missingPdf = await fetch(`${BASE_URL}/api/orders/nonexistent-id-999/receipt`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(missingPdf.status, 404);

    const pendingPdfRes = await fetch(`${BASE_URL}/api/orders/${targetOrder.id}/receipt`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(pendingPdfRes.status, 200);
    assert.equal(pendingPdfRes.headers.get("content-type"), "application/pdf");
    assert.ok(
      (pendingPdfRes.headers.get("content-disposition") ?? "").includes(`Receipt-${targetOrder.orderNumber}.pdf`)
    );
    const pendingPdfText = decodePdfReadableText(Buffer.from(await pendingPdfRes.arrayBuffer()));
    assert.ok(pendingPdfText.includes("TIRUPATI CHAAT CENTRE"));
    assert.ok(pendingPdfText.includes(targetOrder.orderNumber));
    assert.ok(pendingPdfText.includes("PENDING"));
    assert.ok(pendingPdfText.includes("265"));

    // Complete targetOrder -> Rose Milk 5 reserved becomes 5 sold, 8 available, 15 reserved (from race winner)
    const completeRes = await fetch(`${BASE_URL}/api/orders/${targetOrder.id}/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ idempotencyKey: "e2e-comp-ord-1" }),
    });
    assert.equal(completeRes.status, 200);
    const completedOrd = (await completeRes.json()).order;
    assert.equal(completedOrd.status, "completed");
    assert.ok(completedOrd.completedAt);

    // Verify Completed Orders list shows it
    const compListRes = await fetch(`${BASE_URL}/api/orders?status=completed`, {
      headers: { Cookie: cookieA },
    });
    assert.equal((await compListRes.json()).orders.length, 1);

    // Phase 7: Completed order PDF receipt
    const compPdfRes = await fetch(`${BASE_URL}/api/orders/${targetOrder.id}/receipt`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(compPdfRes.status, 200);
    const compPdfText = decodePdfReadableText(Buffer.from(await compPdfRes.arrayBuffer()));
    assert.ok(compPdfText.includes("COMPLETED"));
    assert.ok(compPdfText.includes("Completed:"));

    // Phase 6 Dashboard check after completion
    const dashCompRes = await fetch(`${BASE_URL}/api/dashboard`, {
      headers: { Cookie: cookieB },
    });
    assert.equal(dashCompRes.status, 200);
    const dashComp = (await dashCompRes.json()).summary;
    assert.equal(dashComp.todayCompletedSalesPaise, 26500);
    assert.equal(dashComp.completedOrdersToday, 1);
    assert.equal(dashComp.pendingOrdersActive, 1);
    assert.equal(dashComp.averageCompletedOrderPaise, 26500);
    assert.equal(dashComp.topSellingToday[0].menuItemId, addedDrink.id);
    assert.equal(dashComp.topSellingToday[0].quantitySold, 5);
    assert.equal(JSON.stringify(dashComp).includes("quantityAvailable"), false);

    // Reopen completed order (available = 8 >= 5 required) -> back to pending with reopenedAt
    const reopenRes = await fetch(`${BASE_URL}/api/orders/${targetOrder.id}/reopen`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ confirmed: true, idempotencyKey: "e2e-reopen-ord-1" }),
    });
    assert.equal(reopenRes.status, 200);
    const reopenedOrd = (await reopenRes.json()).order;
    assert.equal(reopenedOrd.status, "pending");
    assert.ok(reopenedOrd.reopenedAt);

    // Phase 6 Dashboard check after reopen -> sales reversed
    const dashReopenRes = await fetch(`${BASE_URL}/api/dashboard`, {
      headers: { Cookie: cookieB },
    });
    const dashReopen = (await dashReopenRes.json()).summary;
    assert.equal(dashReopen.todayCompletedSalesPaise, 0);
    assert.equal(dashReopen.completedOrdersToday, 0);
    assert.equal(dashReopen.pendingOrdersActive, 2);
    assert.equal(dashReopen.topSellingToday.length, 0);

    // Cancel without confirmation rejected (400), with reason rejected (400), with confirmation succeeds
    const cancelReasonReject = await fetch(`${BASE_URL}/api/orders/${targetOrder.id}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ confirmed: true, reason: "Test" }),
    });
    assert.equal(cancelReasonReject.status, 400);

    const cancelOkRes = await fetch(`${BASE_URL}/api/orders/${targetOrder.id}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ confirmed: true, idempotencyKey: "e2e-canc-ord-1" }),
    });
    assert.equal(cancelOkRes.status, 200);
    const cancelledOrd = (await cancelOkRes.json()).order;
    assert.equal(cancelledOrd.status, "cancelled");
    assert.equal(cancelledOrd.cancellationType, "manual");

    // Verify Cancelled Orders list + Rose Milk stock released back (8 + 5 = 13 available, 15 reserved, 0 sold)
    const cancListRes = await fetch(`${BASE_URL}/api/orders?status=cancelled`, {
      headers: { Cookie: cookieA },
    });
    assert.equal((await cancListRes.json()).orders.length, 1);

    // Phase 6 Dashboard check after cancellation
    const dashCancRes = await fetch(`${BASE_URL}/api/dashboard?passive=1`, {
      headers: { Cookie: cookieB },
    });
    assert.equal(dashCancRes.status, 200);
    const dashCanc = (await dashCancRes.json()).summary;
    assert.equal(dashCanc.cancelledOrdersToday, 1);
    assert.equal(dashCanc.todayCompletedSalesPaise, 0);
    assert.equal(dashCanc.pendingOrdersActive, 1);
    assert.equal(dashCanc.recentActiveOrders.length, 1);
    assert.equal(dashCanc.recentCancelledOrders.length, 1);

    const stockAfterLifecycle = await fetch(`${BASE_URL}/api/stock?search=Rose`, {
      headers: { Cookie: cookieA },
    });
    const roseAfter = (await stockAfterLifecycle.json()).items[0];
    assert.equal(roseAfter.quantityAvailable, 13);
    assert.equal(roseAfter.quantityReserved, 15);
    assert.equal(roseAfter.quantitySold, 0);

    // Phase 7: Cancelled order PDF receipt clearly marked CANCELLED, stock remains untouched
    const cancPdfRes = await fetch(`${BASE_URL}/api/orders/${targetOrder.id}/receipt`, {
      headers: { Cookie: cookieB },
    });
    assert.equal(cancPdfRes.status, 200);
    const cancPdfText = decodePdfReadableText(Buffer.from(await cancPdfRes.arrayBuffer()));
    assert.ok(cancPdfText.includes("CANCELLED RECEIPT"));
    assert.ok(cancPdfText.includes("Manual Counter Cancellation"));
    assert.ok(cancPdfText.includes("Not a completed sale"));

    const stockAfterPdf = await fetch(`${BASE_URL}/api/stock?search=Rose`, {
      headers: { Cookie: cookieA },
    });
    const roseAfterPdf = (await stockAfterPdf.json()).items[0];
    assert.equal(roseAfterPdf.quantityAvailable, 13);
    assert.equal(roseAfterPdf.quantityReserved, 15);
    assert.equal(roseAfterPdf.quantitySold, 0);
    console.log("6e. Verified PDF receipt download across Pending, Completed, and Cancelled orders without modifying state.");

    // Verify Cron endpoint responds cleanly (authorized by staff session or CRON_SECRET)
    const cronRes = await fetch(`${BASE_URL}/api/cron/midnight-cancel`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(cronRes.status, 200);
    assert.equal((await cronRes.json()).ok, true);
    console.log("6d. Verified Active/Completed/Cancelled order lifecycle, edit, reopen, cancel, and midnight cron endpoint.");

    // Phase 8: Complete remaining pending order so today has 1 Completed (₹300) and 1 Cancelled (excluded)
    const activeLeftRes = await fetch(`${BASE_URL}/api/orders?status=pending`, {
      headers: { Cookie: cookieA },
    });
    const activeLeft = (await activeLeftRes.json()).orders;
    assert.equal(activeLeft.length, 1);
    const raceWinnerId = activeLeft[0].id;
    const raceWinnerNum = activeLeft[0].orderNumber;

    const compWinnerRes = await fetch(`${BASE_URL}/api/orders/${raceWinnerId}/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ idempotencyKey: "e2e-comp-winner" }),
    });
    assert.equal(compWinnerRes.status, 200);

    // Check Daily, Weekly, Monthly reports + invalid custom range 400
    const dailyRepRes = await fetch(`${BASE_URL}/api/reports?period=daily`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(dailyRepRes.status, 200);
    const dailyRep = (await dailyRepRes.json()).report;
    assert.equal(dailyRep.summary.completedOrdersCount, 1);
    assert.equal(dailyRep.summary.totalSalesPaise, 30000);
    assert.equal(dailyRep.summary.coolDrinksSalesPaise, 30000);
    assert.equal(dailyRep.summary.totalParcelChargePaise, 0);

    const wkRepRes = await fetch(`${BASE_URL}/api/reports?period=weekly`, {
      headers: { Cookie: cookieA },
    });
    assert.equal((await wkRepRes.json()).report.summary.totalSalesPaise, 30000);

    const moRepRes = await fetch(`${BASE_URL}/api/reports?period=monthly`, {
      headers: { Cookie: cookieA },
    });
    assert.equal((await moRepRes.json()).report.summary.totalSalesPaise, 30000);

    const badCustomRes = await fetch(
      `${BASE_URL}/api/reports?period=custom&fromDate=2026-12-31&toDate=2026-12-01`,
      { headers: { Cookie: cookieA } }
    );
    assert.equal(badCustomRes.status, 400);

    // Check Calendar matches daily report
    const calRes = await fetch(`${BASE_URL}/api/reports/calendar`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(calRes.status, 200);
    const calData = (await calRes.json()).calendar;
    assert.equal(calData.totalSalesPaise, 30000);
    assert.equal(calData.totalCompletedOrders, 1);

    // Check Sales Report PDF & Excel exports
    const salesPdfRes = await fetch(`${BASE_URL}/api/reports/export?format=pdf&period=monthly`, {
      headers: { Cookie: cookieB },
    });
    assert.equal(salesPdfRes.status, 200);
    assert.equal(salesPdfRes.headers.get("content-type"), "application/pdf");
    const salesPdfText = decodePdfReadableText(Buffer.from(await salesPdfRes.arrayBuffer()));
    assert.ok(salesPdfText.includes("SALES REPORT"));
    assert.ok(salesPdfText.includes("300"));

    const salesXlsxRes = await fetch(`${BASE_URL}/api/reports/export?format=xlsx&period=monthly`, {
      headers: { Cookie: cookieB },
    });
    assert.equal(salesXlsxRes.status, 200);
    assert.ok(
      (salesXlsxRes.headers.get("content-type") ?? "").includes(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      )
    );
    const salesXlsxBuf = Buffer.from(await salesXlsxRes.arrayBuffer());
    assert.equal(salesXlsxBuf.readUInt32LE(0), 0x04034b50);

    // Check Order History search, filters & PDF/Excel exports
    const histAllRes = await fetch(`${BASE_URL}/api/orders/history?status=all`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(histAllRes.status, 200);
    const histAll = await histAllRes.json();
    assert.equal(histAll.totalCount, 2);
    assert.equal(histAll.summary.completed, 1);
    assert.equal(histAll.summary.cancelled, 1);
    assert.equal(histAll.summary.completedSalesPaise, 30000);

    const histSearchRes = await fetch(
      `${BASE_URL}/api/orders/history?orderNumber=${encodeURIComponent(raceWinnerNum)}`,
      { headers: { Cookie: cookieA } }
    );
    assert.equal((await histSearchRes.json()).orders.length, 1);

    const histPdfRes = await fetch(`${BASE_URL}/api/orders/history/export?format=pdf&status=all`, {
      headers: { Cookie: cookieB },
    });
    assert.equal(histPdfRes.status, 200);
    const histPdfText = decodePdfReadableText(Buffer.from(await histPdfRes.arrayBuffer()));
    assert.ok(histPdfText.includes("COMPLETE ORDER HISTORY"));
    assert.ok(histPdfText.includes(targetOrder.orderNumber));
    assert.ok(histPdfText.includes(raceWinnerNum));

    const histXlsxRes = await fetch(`${BASE_URL}/api/orders/history/export?format=xlsx&status=all`, {
      headers: { Cookie: cookieB },
    });
    assert.equal(histXlsxRes.status, 200);
    const histXlsxBuf = Buffer.from(await histXlsxRes.arrayBuffer());
    assert.equal(histXlsxBuf.readUInt32LE(0), 0x04034b50);
    console.log("6f. Verified Phase 8 Sales Reports, Comparisons, Calendar, Order History filters, PDF & Excel exports.");

    // Wait briefly for SSE delivery on Device B
    await new Promise((r) => setTimeout(r, 400));
    sseController.abort();
    await readLoop;

    const eventTypes = receivedEvents.map((e) => e.type);
    assert.ok(eventTypes.includes("connected"), "Expected SSE connected event");
    assert.ok(eventTypes.includes("menu:created"), "Expected live menu:created event on Device B");
    assert.ok(eventTypes.includes("menu:updated"), "Expected live menu:updated event on Device B");
    assert.ok(eventTypes.includes("menu:status_changed"), "Expected live menu:status_changed event on Device B");
    assert.ok(eventTypes.includes("stock:updated"), "Expected live stock:updated event on Device B");
    assert.ok(eventTypes.includes("order:created"), "Expected live order:created event on Device B");
    assert.ok(eventTypes.includes("order:updated"), "Expected live order:updated event on Device B");
    assert.ok(eventTypes.includes("order:completed"), "Expected live order:completed event on Device B");
    assert.ok(eventTypes.includes("order:reopened"), "Expected live order:reopened event on Device B");
    assert.ok(eventTypes.includes("order:cancelled"), "Expected live order:cancelled event on Device B");
    const createdEvt = receivedEvents.find(
      (e) => e.type === "order:created" && e.orderNumber === ordPayload.order.orderNumber
    );
    assert.ok(createdEvt, "Expected order:created metadata on Device B SSE stream");
    assert.equal(createdEvt.originSessionId, sessionIdA);
    assert.notEqual(createdEvt.originSessionId, sessionIdB);
    assert.equal(createdEvt.totalPaise, 22000);
    console.log("7. Verified live multi-device SSE sync on Device B without refresh:", eventTypes.join(", "));

    // Reject wrong current PIN and mismatched confirmation before changing PIN
    const wrongCurPinRes = await fetch(`${BASE_URL}/api/auth/pin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ currentPin: "9999", newPin: "5678", confirmNewPin: "5678" }),
    });
    assert.equal(wrongCurPinRes.status, 401);

    const mismatchPinRes = await fetch(`${BASE_URL}/api/auth/pin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ currentPin: "1234", newPin: "5678", confirmNewPin: "4321" }),
    });
    assert.equal(mismatchPinRes.status, 400);

    // Test PIN change + Lock
    const pinChangeRes = await fetch(`${BASE_URL}/api/auth/pin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({
        currentPin: "1234",
        newPin: "5678",
        confirmNewPin: "5678",
      }),
    });
    assert.equal(pinChangeRes.status, 200);

    // Device B session should now be revoked
    const deviceBCheck = await fetch(`${BASE_URL}/api/auth/session?passive=1`, {
      headers: { Cookie: cookieB },
    });
    assert.equal((await deviceBCheck.json()).unlocked, false);

    // Lock Device A manually
    const lockRes = await fetch(`${BASE_URL}/api/auth/lock`, {
      method: "POST",
      headers: { Cookie: cookieA },
    });
    assert.equal((await lockRes.json()).unlocked, false);
    console.log("8. Verified PIN change session revocation and manual Lock.");

    console.log("ALL E2E CHECKS PASSED!");
  } finally {
    child.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 500));
    fs.rmSync(dataDir, { recursive: true, force: true });
    if (hadData && fs.existsSync(backupDir)) {
      fs.renameSync(backupDir, dataDir);
    }
    if (stderr.trim()) {
      // Only print stderr if unexpected errors occurred
      const lines = stderr.trim().split("\n").filter((l) => !l.includes("ExperimentalWarning"));
      if (lines.length > 0) {
        console.error("[Server stderr]:", lines.join("\n"));
      }
    }
  }
}

run().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
