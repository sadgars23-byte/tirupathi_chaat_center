import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { SqliteRepository } from "../src/lib/db/sqlite-repository.ts";
import { getServerConfig, resetServerConfigCacheForTests } from "../src/lib/env.ts";
import { isAppError } from "../src/lib/errors.ts";
import {
  completeOrderStock,
  releaseCancelledOrderStock,
  releaseMidnightPendingOrdersStock,
  reopenCompletedOrderStock,
  reserveOrderStock,
} from "../src/lib/stock/order-integration.ts";

let tempDir: string;
let dbFile: string;
let repoDeviceA: SqliteRepository;
let repoDeviceB: SqliteRepository;

before(() => {
  process.env.DATABASE_MODE = "local";
  process.env.SESSION_SECRET = "test-session-secret-key-32-chars-minimum";
  process.env.INITIAL_SHOP_PIN = "1234";
  resetServerConfigCacheForTests();
  const config = getServerConfig();

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tcc-stock-test-"));
  dbFile = path.join(tempDir, "stock-concurrency.sqlite");

  // Two separate repository connections simulating two staff counter devices
  repoDeviceA = new SqliteRepository(config, dbFile);
  repoDeviceB = new SqliteRepository(config, dbFile);
});

after(() => {
  repoDeviceA.close();
  repoDeviceB.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("Phase 3: Cool Drinks Stock Management & Concurrency", () => {
  it("tracks stock only for Cool Drinks and creates initial_stock entries", async () => {
    const stocks = await repoDeviceA.listCoolDrinkStock();
    assert.equal(stocks.length, 23);

    const chaatItems = await repoDeviceA.listMenuItems({ category: "chaat_center" });
    const paniPuri = chaatItems.find((i) => i.name === "Pani Puri");
    assert.ok(paniPuri);

    await assert.rejects(
      () => repoDeviceA.getCoolDrinkStockByMenuItemId(paniPuri.id),
      (err) => isAppError(err) && err.code === "NON_DRINK_ITEM"
    );

    const initialMovements = await repoDeviceA.listStockMovements({
      movementType: "initial_stock",
    });
    assert.equal(initialMovements.length, 23);
  });

  it("1 & 2. Adds 20 bottles to existing stock of 10 -> resulting stock is 30, rejecting negative/zero", async () => {
    const stocks = await repoDeviceA.listCoolDrinkStock({ search: "Cola 500 ML" });
    const cola = stocks[0];
    assert.ok(cola);

    // Reject zero or negative or fractional quantities
    await assert.rejects(
      () =>
        repoDeviceA.receiveCoolDrinkStock({
          menuItemId: cola.menuItemId,
          quantityAdded: 0,
          idempotencyKey: "recv-zero-test",
        }),
      (err) => isAppError(err) && err.code === "INVALID_QUANTITY"
    );
    await assert.rejects(
      () =>
        repoDeviceA.receiveCoolDrinkStock({
          menuItemId: cola.menuItemId,
          quantityAdded: -5,
          idempotencyKey: "recv-neg-test",
        }),
      (err) => isAppError(err) && err.code === "INVALID_QUANTITY"
    );

    // Establish initial 10 bottles
    const first = await repoDeviceA.receiveCoolDrinkStock({
      menuItemId: cola.menuItemId,
      quantityAdded: 10,
      idempotencyKey: "recv-cola-10",
      note: "Opening stock",
    });
    assert.equal(first.stock.quantityAvailable, 10);
    assert.equal(first.stock.stockStatus, "available");

    // Add 20 bottles -> resulting stock must be 30
    const second = await repoDeviceA.receiveCoolDrinkStock({
      menuItemId: cola.menuItemId,
      quantityAdded: 20,
      idempotencyKey: "recv-cola-20",
      note: "Afternoon crate",
    });
    assert.equal(second.replayed, false);
    assert.equal(second.stock.quantityAvailable, 30);
  });

  it("3. Corrects a stock discrepancy without overwriting reserved stock or going negative", async () => {
    const mango = (await repoDeviceA.listCoolDrinkStock({ search: "Mango Big" }))[0];
    assert.ok(mango);

    await repoDeviceA.receiveCoolDrinkStock({
      menuItemId: mango.menuItemId,
      quantityAdded: 25,
      idempotencyKey: "recv-mango-25",
    });

    // Reserve 5 units via pending order ORD-CORR-1 -> available becomes 20, reserved becomes 5
    await reserveOrderStock(
      {
        orderNumber: "ORD-CORR-1",
        items: [{ menuItemId: mango.menuItemId, quantity: 5 }],
        idempotencyKey: "res-ord-corr-1",
      },
      repoDeviceA
    );

    // Negative correction rejected
    await assert.rejects(
      () =>
        repoDeviceA.correctCoolDrinkStock({
          menuItemId: mango.menuItemId,
          correctedAvailableQuantity: -1,
          idempotencyKey: "corr-neg",
        }),
      (err) => isAppError(err) && err.code === "INVALID_QUANTITY"
    );

    // Correct physical available from 20 -> 18 while preserving reserved = 5
    const corrected = await repoDeviceA.correctCoolDrinkStock({
      menuItemId: mango.menuItemId,
      correctedAvailableQuantity: 18,
      idempotencyKey: "corr-mango-18",
      note: "2 broken bottles",
    });
    assert.equal(corrected.stock.quantityAvailable, 18);
    assert.equal(corrected.stock.quantityReserved, 5);
    assert.equal(corrected.difference, -2);
  });

  it("4, 5, 6, 7. Reserves, prevents double-reserve, cancels/releases, completes/sells, and reopens/restores", async () => {
    const waterBig = (await repoDeviceA.listCoolDrinkStock({ search: "Water Big" }))[0];
    assert.ok(waterBig);

    await repoDeviceA.receiveCoolDrinkStock({
      menuItemId: waterBig.menuItemId,
      quantityAdded: 10,
      idempotencyKey: "recv-water-10",
    });

    // Reserve 7 bottles for ORD-101
    await reserveOrderStock(
      {
        orderNumber: "ORD-101",
        items: [{ menuItemId: waterBig.menuItemId, quantity: 7 }],
        idempotencyKey: "res-101",
      },
      repoDeviceA
    );
    let current = await repoDeviceA.getCoolDrinkStockByMenuItemId(waterBig.menuItemId);
    assert.equal(current?.quantityAvailable, 3);
    assert.equal(current?.quantityReserved, 7);
    assert.equal(current?.quantitySold, 0);

    // Another order asking for 4 (more than remaining 3) cannot reserve the reserved 7
    await assert.rejects(
      () =>
        reserveOrderStock(
          {
            orderNumber: "ORD-102",
            items: [{ menuItemId: waterBig.menuItemId, quantity: 4 }],
            idempotencyKey: "res-102",
          },
          repoDeviceB
        ),
      (err) => isAppError(err) && err.code === "INSUFFICIENT_STOCK"
    );

    // Cancel ORD-101 -> releases 7 back to available (10 available, 0 reserved)
    await releaseCancelledOrderStock(
      { orderNumber: "ORD-101", idempotencyKey: "rel-101" },
      repoDeviceA
    );
    current = await repoDeviceA.getCoolDrinkStockByMenuItemId(waterBig.menuItemId);
    assert.equal(current?.quantityAvailable, 10);
    assert.equal(current?.quantityReserved, 0);

    // Reserve 4 for ORD-103 and complete -> reserved becomes sold
    await reserveOrderStock(
      {
        orderNumber: "ORD-103",
        items: [{ menuItemId: waterBig.menuItemId, quantity: 4 }],
        idempotencyKey: "res-103",
      },
      repoDeviceA
    );
    await completeOrderStock(
      { orderNumber: "ORD-103", idempotencyKey: "comp-103" },
      repoDeviceA
    );
    current = await repoDeviceA.getCoolDrinkStockByMenuItemId(waterBig.menuItemId);
    assert.equal(current?.quantityAvailable, 6);
    assert.equal(current?.quantityReserved, 0);
    assert.equal(current?.quantitySold, 4);

    // Reopen completed ORD-103 -> restores sold back to reserved (4 reserved, 0 sold, 6 available)
    await reopenCompletedOrderStock(
      { orderNumber: "ORD-103", idempotencyKey: "reopen-103" },
      repoDeviceA
    );
    current = await repoDeviceA.getCoolDrinkStockByMenuItemId(waterBig.menuItemId);
    assert.equal(current?.quantityAvailable, 6);
    assert.equal(current?.quantityReserved, 4);
    assert.equal(current?.quantitySold, 0);

    // Midnight auto-cancel test: insert a stale active order before today's boundary and release
    const staleDate = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
    const todayBoundary = new Date(Date.now() - 12 * 3600 * 1000).toISOString();
    repoDeviceA
      .getRawConnectionForTests()
      .prepare(
        `INSERT INTO orders (id, order_number, status, order_type, subtotal_paise, parcel_charge_paise, total_paise, created_at, updated_at)
         VALUES (?, 'ORD-103', 'active', 'dine_in', 8000, 0, 8000, ?, ?)`
      )
      .run(crypto.randomUUID(), staleDate, staleDate);

    const midnightResult = await releaseMidnightPendingOrdersStock(
      { businessDayStartIso: todayBoundary, idempotencyKeyPrefix: "midnight-test" },
      repoDeviceA
    );
    assert.equal(midnightResult.cancelledOrderCount, 1);
    assert.equal(midnightResult.releasedItemCount, 1);

    current = await repoDeviceA.getCoolDrinkStockByMenuItemId(waterBig.menuItemId);
    assert.equal(current?.quantityAvailable, 10);
    assert.equal(current?.quantityReserved, 0);
  });

  it("8. Confirms Chaat items never affect stock quantities", async () => {
    const paniPuri = (await repoDeviceA.listMenuItems({ category: "chaat_center", search: "Pani Puri" }))[0];
    const jeera = (await repoDeviceA.listCoolDrinkStock({ search: "Jeera" }))[0];
    assert.ok(paniPuri && jeera);

    await repoDeviceA.receiveCoolDrinkStock({
      menuItemId: jeera.menuItemId,
      quantityAdded: 5,
      idempotencyKey: "recv-jeera-5",
    });

    await assert.rejects(
      () =>
        repoDeviceA.receiveCoolDrinkStock({
          menuItemId: paniPuri.id,
          quantityAdded: 10,
          idempotencyKey: "recv-chaat-forbidden",
        }),
      (err) => isAppError(err) && err.code === "NON_DRINK_ITEM"
    );

    const mixedRes = await reserveOrderStock(
      {
        orderNumber: "ORD-MIXED-1",
        items: [
          { menuItemId: paniPuri.id, quantity: 4 },
          { menuItemId: jeera.menuItemId, quantity: 2 },
        ],
        idempotencyKey: "res-mixed-1",
      },
      repoDeviceA
    );
    assert.equal(mixedRes.affectedDrinks, 1);

    const chaatMovements = await repoDeviceA.listStockMovements({ menuItemId: paniPuri.id });
    assert.equal(chaatMovements.length, 0);
  });

  it("9. Prevents overselling during simultaneous stock reservations from two devices", async () => {
    const nimbo = (await repoDeviceA.listCoolDrinkStock({ search: "Nimbo" }))[0];
    assert.ok(nimbo);

    await repoDeviceA.receiveCoolDrinkStock({
      menuItemId: nimbo.menuItemId,
      quantityAdded: 10,
      idempotencyKey: "recv-nimbo-10",
    });

    // Two different devices simultaneously attempt to reserve 6 bottles each when only 10 exist
    const results = await Promise.allSettled([
      reserveOrderStock(
        {
          orderNumber: "ORD-CONC-A",
          items: [{ menuItemId: nimbo.menuItemId, quantity: 6 }],
          idempotencyKey: "res-conc-a",
        },
        repoDeviceA
      ),
      reserveOrderStock(
        {
          orderNumber: "ORD-CONC-B",
          items: [{ menuItemId: nimbo.menuItemId, quantity: 6 }],
          idempotencyKey: "res-conc-b",
        },
        repoDeviceB
      ),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1, "Exactly one simultaneous reservation must succeed");
    assert.equal(rejected.length, 1, "Second simultaneous reservation must fail safely");

    const finalStock = await repoDeviceA.getCoolDrinkStockByMenuItemId(nimbo.menuItemId);
    assert.equal(finalStock?.quantityAvailable, 4);
    assert.equal(finalStock?.quantityReserved, 6);
  });

  it("10. Guarantees idempotency on repeated stock and order-stock requests", async () => {
    const apple = (await repoDeviceA.listCoolDrinkStock({ search: "Apple" }))[0];
    assert.ok(apple);

    // Retry receive twice with same key
    const r1 = await repoDeviceA.receiveCoolDrinkStock({
      menuItemId: apple.menuItemId,
      quantityAdded: 12,
      idempotencyKey: "idem-apple-recv-1",
    });
    const r2 = await repoDeviceB.receiveCoolDrinkStock({
      menuItemId: apple.menuItemId,
      quantityAdded: 12,
      idempotencyKey: "idem-apple-recv-1",
    });
    assert.equal(r1.replayed, false);
    assert.equal(r2.replayed, true);
    assert.equal(r2.stock.quantityAvailable, 12);

    // Retry reserve twice with same key
    const o1 = await reserveOrderStock(
      {
        orderNumber: "ORD-IDEM-1",
        items: [{ menuItemId: apple.menuItemId, quantity: 3 }],
        idempotencyKey: "idem-ord-res-1",
      },
      repoDeviceA
    );
    const o2 = await reserveOrderStock(
      {
        orderNumber: "ORD-IDEM-1",
        items: [{ menuItemId: apple.menuItemId, quantity: 3 }],
        idempotencyKey: "idem-ord-res-1",
      },
      repoDeviceB
    );
    assert.equal(o1.replayed, false);
    assert.equal(o2.replayed, true);

    const check = await repoDeviceA.getCoolDrinkStockByMenuItemId(apple.menuItemId);
    assert.equal(check?.quantityAvailable, 9);
    assert.equal(check?.quantityReserved, 3);
  });

  it("11. Maintains accurate permanent stock movement history with all 7 types and filters", async () => {
    const waterBig = (await repoDeviceA.listCoolDrinkStock({ search: "Water Big" }))[0];
    const mango = (await repoDeviceA.listCoolDrinkStock({ search: "Mango Big" }))[0];
    assert.ok(waterBig && mango);

    const waterMovements = await repoDeviceA.listStockMovements({ menuItemId: waterBig.menuItemId });
    const typesSeen = new Set(waterMovements.map((m) => m.movementType));
    assert.ok(typesSeen.has("initial_stock"));
    assert.ok(typesSeen.has("received_stock"));
    assert.ok(typesSeen.has("order_reserved"));
    assert.ok(typesSeen.has("order_released"));
    assert.ok(typesSeen.has("order_sold"));
    assert.ok(typesSeen.has("order_restored"));

    const correctionMovements = await repoDeviceA.listStockMovements({
      menuItemId: mango.menuItemId,
      movementType: "stock_correction",
    });
    assert.equal(correctionMovements.length, 1);
    assert.equal(correctionMovements[0].itemNameSnapshot, "Mango Big");
    assert.equal(correctionMovements[0].previousAvailable, 20);
    assert.equal(correctionMovements[0].newAvailable, 18);
    assert.equal(correctionMovements[0].quantityChanged, -2);

    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    const todayMovements = await repoDeviceA.listStockMovements({
      fromDate: `${today}T00:00:00.000+05:30`,
      toDate: `${today}T23:59:59.999+05:30`,
    });
    assert.ok(todayMovements.length > 0);
  });
});
