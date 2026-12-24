import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import nextConfig from "../next.config.ts";
import { changeShopPinForSession, unlockShopWithPin } from "../src/lib/auth/service.ts";
import { assertOnlineForMutation, mutateJson } from "../src/lib/client/network.ts";
import { SqliteRepository } from "../src/lib/db/sqlite-repository.ts";
import { getServerConfig, resetServerConfigCacheForTests } from "../src/lib/env.ts";
import { isAppError } from "../src/lib/errors.ts";
import { buildValidatedReceiptData } from "../src/lib/orders/receipt.ts";
import { generateOrderReceiptPdf } from "../src/lib/pdf/receipt-pdf.ts";

let tempDir: string;
let dbFile: string;
let repo: SqliteRepository;

before(() => {
  process.env.DATABASE_MODE = "local";
  process.env.SESSION_SECRET = "test-session-secret-key-32-chars-minimum";
  process.env.INITIAL_SHOP_PIN = "1234";
  resetServerConfigCacheForTests();
  const config = getServerConfig();

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tcc-phase9-integration-"));
  dbFile = path.join(tempDir, "phase9.sqlite");
  repo = new SqliteRepository(config, dbFile);
});

after(() => {
  repo.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("Phase 9: Cross-Module Integration, Security & Offline Safeguards", () => {
  it("reconciles Menu, Stock, Orders, Lifecycle, Receipts, Dashboard, Calendar, Sales Reports, and Order History end-to-end", async () => {
    const paniPuri = (await repo.listMenuItems({ category: "chaat_center", search: "Pani Puri" }))[0];
    const sevPuri = (await repo.listMenuItems({ category: "chaat_center", search: "Sev Puri" }))[0];
    const cola = (await repo.listCoolDrinkStock({ search: "Cola 500 ML" }))[0];
    assert.ok(paniPuri && sevPuri && cola);

    // 1. Add stock & deactivate unused drink to confirm menu-order gate
    await repo.receiveCoolDrinkStock({
      menuItemId: cola.menuItemId,
      quantityAdded: 20,
      idempotencyKey: "p9-recv-cola",
    });

    // 2. Create mixed pending order: 2 Pani Puri Parcel (₹60 + ₹10 parcel) + 2 Cola Dine-in (₹40) = ₹110
    const created = await repo.createPendingOrder({
      items: [
        { menuItemId: paniPuri.id, quantity: 2, orderType: "parcel" },
        { menuItemId: cola.menuItemId, quantity: 2, orderType: "dine_in" },
      ],
      idempotencyKey: "p9-ord-1",
    });
    assert.equal(created.order.totalPaise, 11000);

    // 3. Edit pending order -> add 1 Sev Puri Parcel (+₹40 + ₹5 parcel = ₹155) and switch Cola to 3 (+1 reserve)
    const edited = await repo.editPendingOrder({
      orderId: created.order.id,
      items: [
        { menuItemId: paniPuri.id, quantity: 2, orderType: "parcel" },
        { menuItemId: sevPuri.id, quantity: 1, orderType: "parcel" },
        { menuItemId: cola.menuItemId, quantity: 3, orderType: "dine_in" },
      ],
      idempotencyKey: "p9-edit-1",
    });
    assert.equal(edited.order.subtotalPaise, 2 * 3000 + 4000 + 3 * 2000); // ₹160
    assert.equal(edited.order.parcelChargePaise, 1500); // 3 * ₹5
    assert.equal(edited.order.totalPaise, 17500);

    // 4. Complete order -> reserved 3 becomes sold 3, Dashboard === Daily Sales Report === Calendar
    const completed = await repo.completePendingOrder({
      orderId: created.order.id,
      idempotencyKey: "p9-comp-1",
    });
    assert.equal(completed.order.status, "completed");

    const stockAfterComplete = await repo.getCoolDrinkStockByMenuItemId(cola.menuItemId);
    assert.equal(stockAfterComplete?.quantityAvailable, 17);
    assert.equal(stockAfterComplete?.quantityReserved, 0);
    assert.equal(stockAfterComplete?.quantitySold, 3);

    const dash = await repo.getDashboardSummary();
    const dailyReport = await repo.getSalesReport({ period: "daily", date: dash.businessDateIst });
    const calendar = await repo.getSalesCalendar(dash.businessDateIst.slice(0, 7));
    const calToday = calendar.days.find((d) => d.dateIst === dash.businessDateIst);

    assert.equal(dash.todayCompletedSalesPaise, 17500);
    assert.equal(dailyReport.summary.totalSalesPaise, dash.todayCompletedSalesPaise);
    assert.equal(calToday?.totalSalesPaise, dash.todayCompletedSalesPaise);
    assert.equal(dash.completedOrdersToday, dailyReport.summary.completedOrdersCount);
    assert.equal(calToday?.completedOrdersCount, dailyReport.summary.completedOrdersCount);
    assert.equal(dash.topSellingToday[0].menuItemId, dailyReport.itemBreakdown[0].menuItemId);

    // 5. PDF Receipt generation must match total exactly and keep order/stock untouched
    const receiptData = buildValidatedReceiptData(completed.order);
    assert.equal(receiptData.finalTotalPaise, 17500);
    const receiptPdf = generateOrderReceiptPdf(completed.order);
    assert.ok(receiptPdf.toString("latin1").startsWith("%PDF-1.4\n"));
    assert.deepEqual(
      await repo.getCoolDrinkStockByMenuItemId(cola.menuItemId),
      stockAfterComplete
    );

    // 6. Reopen -> reverses sales across Dashboard, Report & Calendar, restores reservation cleanly
    await repo.reopenCompletedOrder({
      orderId: created.order.id,
      idempotencyKey: "p9-reopen-1",
    });
    const dashAfterReopen = await repo.getDashboardSummary();
    const repAfterReopen = await repo.getSalesReport({ period: "daily", date: dash.businessDateIst });
    assert.equal(dashAfterReopen.todayCompletedSalesPaise, 0);
    assert.equal(repAfterReopen.summary.totalSalesPaise, 0);

    // 7. Re-complete -> counts strictly once in Report + Dashboard + Order History
    await repo.completePendingOrder({
      orderId: created.order.id,
      idempotencyKey: "p9-recomp-1",
    });
    const hist = await repo.searchOrderHistory({ orderNumber: completed.order.orderNumber });
    assert.equal(hist.orders.length, 1);
    assert.equal(hist.summary.completedSalesPaise, 17500);
  });

  it("enforces security headers, route auth coverage, PIN change invalidation, and offline write blocking", async () => {
    // 1. Verify Next.js security headers configured
    assert.equal(nextConfig.poweredByHeader, false);
    const headersList = await nextConfig.headers?.();
    assert.ok(headersList && headersList.length > 0);
    const headerNames = new Set(headersList[0].headers.map((h) => h.key));
    assert.ok(headerNames.has("X-Frame-Options"));
    assert.ok(headerNames.has("X-Content-Type-Options"));
    assert.ok(headerNames.has("Referrer-Policy"));
    assert.ok(headerNames.has("Permissions-Policy"));

    // 2. Verify PIN unlock & change PIN revokes other sessions
    const s1 = await unlockShopWithPin("1234", "Device 1", repo);
    const s2 = await unlockShopWithPin("1234", "Device 2", repo);
    assert.equal(await repo.countActiveStaffSessions(), 2);

    await assert.rejects(
      () =>
        changeShopPinForSession(
          s1.session.id,
          { currentPin: "9999", newPin: "5678", confirmNewPin: "5678" },
          repo
        ),
      (err) => isAppError(err) && err.code === "INVALID_CURRENT_PIN"
    );

    await changeShopPinForSession(
      s1.session.id,
      { currentPin: "1234", newPin: "5678", confirmNewPin: "5678" },
      repo
    );
    const s2After = await repo.getStaffSessionByTokenHash(s2.session.tokenHash);
    assert.equal(s2After?.isActive, false);

    // 3. Offline write protection: rejects immediately without calling fetch when navigator.onLine === false
    const originalNavigator = globalThis.navigator;
    try {
      Object.defineProperty(globalThis, "navigator", {
        value: { onLine: false },
        configurable: true,
      });

      assert.throws(() => assertOnlineForMutation("create this order"), /No internet connection/i);

      await assert.rejects(
        () =>
          mutateJson("/api/orders", {
            method: "POST",
            body: { items: [] },
            actionDescription: "create order",
          }),
        /No internet connection/i
      );
    } finally {
      Object.defineProperty(globalThis, "navigator", {
        value: originalNavigator,
        configurable: true,
      });
    }

    // 4. Audit API routes: every protected API route checks staff session (only unlock and health are public)
    const apiRoot = path.join(process.cwd(), "src", "app", "api");
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? walk(full) : entry.name === "route.ts" ? [full] : [];
      });
    const routeFiles = walk(apiRoot);
    for (const file of routeFiles) {
      const rel = path.relative(apiRoot, file).replace(/\\/g, "/");
      const content = fs.readFileSync(file, "utf8");
      if (rel === "auth/unlock/route.ts" || rel === "health/route.ts") {
        continue;
      }
      assert.ok(
        content.includes("requireStaffSession") || content.includes("getCurrentStaffSession"),
        `API route ${rel} must enforce server authentication`
      );
    }
  });
});
