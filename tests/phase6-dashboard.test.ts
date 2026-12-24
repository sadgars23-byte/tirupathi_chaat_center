import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { SqliteRepository } from "../src/lib/db/sqlite-repository.ts";
import { getServerConfig, resetServerConfigCacheForTests } from "../src/lib/env.ts";
import type { ShopSyncEvent } from "../src/lib/realtime/event-bus.ts";
import { shouldNotifyForIncomingEvent } from "../src/lib/realtime/notifications.ts";

let tempDir: string;
let dbFile: string;
let midnightDbFile: string;
let repo: SqliteRepository;
let midnightRepo: SqliteRepository;

before(() => {
  process.env.DATABASE_MODE = "local";
  process.env.SESSION_SECRET = "test-session-secret-key-32-chars-minimum";
  process.env.INITIAL_SHOP_PIN = "1234";
  resetServerConfigCacheForTests();
  const config = getServerConfig();

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tcc-phase6-dashboard-"));
  dbFile = path.join(tempDir, "phase6.sqlite");
  midnightDbFile = path.join(tempDir, "phase6-midnight.sqlite");
  repo = new SqliteRepository(config, dbFile);
  midnightRepo = new SqliteRepository(config, midnightDbFile);
});

after(() => {
  repo.close();
  midnightRepo.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("Phase 6: Dashboard Summary, Sales Accuracy, Midnight Boundaries & Notifications", () => {
  it("1-6. Reflects empty, pending, completed, cancelled, reopened/re-completed orders and top-selling ranking without stock fields", async () => {
    // 1. Empty dashboard
    const emptySummary = await repo.getDashboardSummary();
    assert.equal(emptySummary.todayCompletedSalesPaise, 0);
    assert.equal(emptySummary.totalOrdersCreatedToday, 0);
    assert.equal(emptySummary.completedOrdersToday, 0);
    assert.equal(emptySummary.pendingOrdersActive, 0);
    assert.equal(emptySummary.cancelledOrdersToday, 0);
    assert.equal(emptySummary.averageCompletedOrderPaise, 0);
    assert.equal(emptySummary.topSellingToday.length, 0);
    assert.equal(emptySummary.recentActiveOrders.length, 0);
    assert.equal(emptySummary.recentCompletedOrders.length, 0);
    assert.equal(emptySummary.recentCancelledOrders.length, 0);

    const paniPuri = (await repo.listMenuItems({ category: "chaat_center", search: "Pani Puri" }))[0];
    const bhelPuri = (await repo.listMenuItems({ category: "chaat_center", search: "Bhel Puri" }))[0];
    const cola = (await repo.listCoolDrinkStock({ search: "Cola 500 ML" }))[0];
    assert.ok(paniPuri && bhelPuri && cola);

    await repo.receiveCoolDrinkStock({
      menuItemId: cola.menuItemId,
      quantityAdded: 30,
      idempotencyKey: "p6-recv-cola-30",
    });

    // Mark Bhel Puri favourite to verify 30d/favourite integration
    await repo.setMenuItemFavorite(bhelPuri.id, true);

    // 2. Create two pending orders (pending must NOT contribute to completed sales or top-selling)
    const ord1 = await repo.createPendingOrder({
      items: [
        { menuItemId: paniPuri.id, quantity: 2, orderType: "parcel" }, // 2*3000 + 2*500 parcel = 7000
        { menuItemId: cola.menuItemId, quantity: 3, orderType: "dine_in" }, // 3*cola.pricePaise
      ],
      idempotencyKey: "p6-ord-1",
    });
    const ord2 = await repo.createPendingOrder({
      items: [{ menuItemId: bhelPuri.id, quantity: 4, orderType: "dine_in" }],
      idempotencyKey: "p6-ord-2",
    });

    // Ensure ord1 createdAt < ord2 createdAt strictly for deterministic oldest-first check
    const olderIso = new Date(Date.now() - 60_000).toISOString();
    repo
      .getRawConnectionForTests()
      .prepare("UPDATE orders SET created_at = ? WHERE id = ?")
      .run(olderIso, ord1.order.id);

    const pendingDash = await repo.getDashboardSummary();
    assert.equal(pendingDash.totalOrdersCreatedToday, 2);
    assert.equal(pendingDash.pendingOrdersActive, 2);
    assert.equal(pendingDash.completedOrdersToday, 0);
    assert.equal(pendingDash.todayCompletedSalesPaise, 0);
    assert.equal(pendingDash.topSellingToday.length, 0);
    assert.equal(pendingDash.recentActiveOrders.length, 2);
    assert.equal(pendingDash.recentActiveOrders[0].id, ord1.order.id, "Oldest pending order must appear first");
    assert.equal(pendingDash.recentActiveOrders[1].id, ord2.order.id);

    // 3. Complete Order 1 -> counts toward todayCompletedSalesPaise & topSellingToday
    await repo.completePendingOrder({
      orderId: ord1.order.id,
      idempotencyKey: "p6-comp-1",
    });

    const completedDash = await repo.getDashboardSummary();
    assert.equal(completedDash.totalOrdersCreatedToday, 2);
    assert.equal(completedDash.completedOrdersToday, 1);
    assert.equal(completedDash.pendingOrdersActive, 1);
    assert.equal(completedDash.todayCompletedSalesPaise, ord1.order.totalPaise);
    assert.equal(completedDash.averageCompletedOrderPaise, ord1.order.totalPaise);
    assert.equal(completedDash.recentCompletedOrders[0].id, ord1.order.id);
    assert.deepEqual(
      completedDash.topSellingToday.map((t) => ({ id: t.menuItemId, qty: t.quantitySold })),
      [
        { id: cola.menuItemId, qty: 3 },
        { id: paniPuri.id, qty: 2 },
      ]
    );

    // 4. Cancel Order 2 -> never contributes to sales or top-selling
    await repo.cancelPendingOrder({
      orderId: ord2.order.id,
      idempotencyKey: "p6-canc-2",
      cancellationType: "manual",
    });

    const cancelledDash = await repo.getDashboardSummary();
    assert.equal(cancelledDash.cancelledOrdersToday, 1);
    assert.equal(cancelledDash.pendingOrdersActive, 0);
    assert.equal(cancelledDash.completedOrdersToday, 1);
    assert.equal(cancelledDash.todayCompletedSalesPaise, ord1.order.totalPaise);
    assert.equal(cancelledDash.recentCancelledOrders[0].id, ord2.order.id);
    assert.equal(
      cancelledDash.topSellingToday.some((t) => t.menuItemId === bhelPuri.id),
      false,
      "Cancelled order items must not appear in topSellingToday"
    );

    // 5. Reopen Order 1 -> completed sales & top-selling reversed; re-completing counts once
    await repo.reopenCompletedOrder({
      orderId: ord1.order.id,
      idempotencyKey: "p6-reopen-1",
    });

    const reopenedDash = await repo.getDashboardSummary();
    assert.equal(reopenedDash.completedOrdersToday, 0);
    assert.equal(reopenedDash.todayCompletedSalesPaise, 0);
    assert.equal(reopenedDash.averageCompletedOrderPaise, 0);
    assert.equal(reopenedDash.pendingOrdersActive, 1);
    assert.equal(reopenedDash.topSellingToday.length, 0);
    assert.equal(reopenedDash.recentCompletedOrders.length, 0);

    await repo.completePendingOrder({
      orderId: ord1.order.id,
      idempotencyKey: "p6-recomp-1",
    });

    // Complete a third order with Bhel Puri (qty 5) & Pani Puri (qty 1) -> tests multi-order top-selling merge + average
    const ord3 = await repo.createPendingOrder({
      items: [
        { menuItemId: bhelPuri.id, quantity: 5, orderType: "dine_in" },
        { menuItemId: paniPuri.id, quantity: 1, orderType: "dine_in" },
      ],
      idempotencyKey: "p6-ord-3",
    });
    await repo.completePendingOrder({
      orderId: ord3.order.id,
      idempotencyKey: "p6-comp-3",
    });

    const finalDash = await repo.getDashboardSummary();
    assert.equal(finalDash.completedOrdersToday, 2);
    assert.equal(finalDash.todayCompletedSalesPaise, ord1.order.totalPaise + ord3.order.totalPaise);
    assert.equal(
      finalDash.averageCompletedOrderPaise,
      Math.round((ord1.order.totalPaise + ord3.order.totalPaise) / 2)
    );
    // Ranking across Chaat + Cool Drinks: Bhel Puri (5) > Pani Puri (2+1=3) == Cola (3)
    assert.equal(finalDash.topSellingToday[0].menuItemId, bhelPuri.id);
    assert.equal(finalDash.topSellingToday[0].quantitySold, 5);
    assert.equal(finalDash.topSellingToday[0].category, "chaat_center");
    assert.equal(
      finalDash.topSellingToday.find((t) => t.menuItemId === cola.menuItemId)?.quantitySold,
      3
    );
    assert.equal(
      finalDash.topSellingToday.find((t) => t.menuItemId === paniPuri.id)?.quantitySold,
      3
    );

    // Verify favourites + 30d sales summary preserves favourite first
    assert.ok(finalDash.frequentlyOrdered30d.length >= 3);
    assert.equal(finalDash.frequentlyOrdered30d[0].menuItemId, bhelPuri.id);
    assert.equal(finalDash.frequentlyOrdered30d[0].isFavorite, true);

    // Verify cool-drink stock quantities are NEVER exposed in dashboard summary
    const serialized = JSON.stringify(finalDash);
    assert.equal(serialized.includes("quantityAvailable"), false);
    assert.equal(serialized.includes("quantityReserved"), false);
    assert.equal(serialized.includes("quantitySold30d"), true);
  });

  it("7. Calculates sales across Asia/Kolkata midnight using actual completion date and auto-cancels expired pending orders", async () => {
    const masalaPuri = (await midnightRepo.listMenuItems({ category: "chaat_center", search: "Masala Puri" }))[0];
    const jeera = (await midnightRepo.listCoolDrinkStock({ search: "Jeera" }))[0];
    assert.ok(masalaPuri && jeera);

    await midnightRepo.receiveCoolDrinkStock({
      menuItemId: jeera.menuItemId,
      quantityAdded: 12,
      idempotencyKey: "p6m-recv-jeera-12",
    });

    // Order A created Dec 23 23:50 IST and completed Dec 24 02:00 IST (= Dec 23 20:30 UTC!)
    // Proves Asia/Kolkata completion date governs sales, NOT UTC date and NOT creation date.
    const ordA = await midnightRepo.createPendingOrder({
      items: [{ menuItemId: masalaPuri.id, quantity: 2, orderType: "parcel" }], // 2*3500 + 2*500 = 8000 paise
      idempotencyKey: "p6m-ord-a",
    });
    await midnightRepo.completePendingOrder({
      orderId: ordA.order.id,
      idempotencyKey: "p6m-comp-a",
    });

    const dec23NightUtc = new Date("2026-01-10T23:50:00.000+05:30").toISOString();
    const dec24EarlyIst = new Date("2026-01-11T02:00:00.000+05:30").toISOString(); // 2026-01-10T20:30:00.000Z in UTC!
    const dec24Deadline = new Date("2026-01-11T00:00:00.000+05:30").toISOString();

    midnightRepo
      .getRawConnectionForTests()
      .prepare("UPDATE orders SET created_at = ?, completed_at = ?, pending_deadline_at = ? WHERE id = ?")
      .run(dec23NightUtc, dec24EarlyIst, dec24Deadline, ordA.order.id);

    // Order B created Dec 23 23:40 IST and left pending across midnight -> should auto-cancel on Dec 24
    const ordB = await midnightRepo.createPendingOrder({
      items: [{ menuItemId: jeera.menuItemId, quantity: 4, orderType: "dine_in" }],
      idempotencyKey: "p6m-ord-b",
    });
    midnightRepo
      .getRawConnectionForTests()
      .prepare("UPDATE orders SET created_at = ?, pending_deadline_at = ? WHERE id = ?")
      .run(new Date("2026-01-10T23:40:00.000+05:30").toISOString(), dec24Deadline, ordB.order.id);

    // View dashboard BEFORE midnight (2026-01-10 23:55 IST)
    const jan10Dash = await midnightRepo.getDashboardSummary("2026-01-10T23:55:00.000+05:30");
    assert.equal(jan10Dash.businessDateIst, "2026-01-10");
    assert.equal(jan10Dash.totalOrdersCreatedToday, 2);
    assert.equal(jan10Dash.completedOrdersToday, 0, "Dec 24 completion must NOT count on Jan 10 IST");
    assert.equal(jan10Dash.todayCompletedSalesPaise, 0);
    assert.equal(jan10Dash.pendingOrdersActive, 1);

    // View dashboard AFTER midnight (2026-01-11 02:30 IST):
    // - sweeps Ord B automatically
    // - counts Ord A in Jan 11 sales despite UTC timestamp still being Jan 10 20:30Z!
    const jan11Dash = await midnightRepo.getDashboardSummary("2026-01-11T02:30:00.000+05:30");
    assert.equal(jan11Dash.businessDateIst, "2026-01-11");
    assert.equal(jan11Dash.totalOrdersCreatedToday, 0, "Both orders were created on Jan 10 IST");
    assert.equal(jan11Dash.completedOrdersToday, 1);
    assert.equal(jan11Dash.todayCompletedSalesPaise, ordA.order.totalPaise);
    assert.equal(jan11Dash.pendingOrdersActive, 0);
    assert.equal(jan11Dash.cancelledOrdersToday, 1);
    assert.equal(jan11Dash.recentCancelledOrders[0].id, ordB.order.id);
    assert.equal(jan11Dash.recentCancelledOrders[0].cancellationType, "automatic");
    assert.equal(jan11Dash.topSellingToday[0].menuItemId, masalaPuri.id);
    assert.equal(jan11Dash.topSellingToday[0].quantitySold, 2);
  });

  it("9 & 10. Triggers visual notification only on other devices for order:created and blocks duplicate notifications", () => {
    const seenDeviceA = new Set<string>();
    const seenDeviceB = new Set<string>();

    const createdFromDeviceA: ShopSyncEvent = {
      eventId: "evt-new-order-1",
      type: "order:created",
      entityId: "ord-123",
      originSessionId: "session-device-a",
      orderNumber: "ORD-20261224-0001",
      totalPaise: 14000,
      timestamp: new Date().toISOString(),
    };

    // Originating device A must NOT get an incoming visual notification toast
    assert.equal(shouldNotifyForIncomingEvent(createdFromDeviceA, "session-device-a", seenDeviceA), false);

    // Other connected device B MUST receive notification once
    assert.equal(shouldNotifyForIncomingEvent(createdFromDeviceA, "session-device-b", seenDeviceB), true);

    // Duplicate delivery of same eventId must NOT trigger duplicate notification
    assert.equal(shouldNotifyForIncomingEvent(createdFromDeviceA, "session-device-b", seenDeviceB), false);

    // Other sync events (completed, updated, menu) refresh dashboard quietly without toast notification
    const completedEvent: ShopSyncEvent = {
      eventId: "evt-comp-1",
      type: "order:completed",
      entityId: "ord-123",
      originSessionId: "session-device-a",
      timestamp: new Date().toISOString(),
    };
    assert.equal(shouldNotifyForIncomingEvent(completedEvent, "session-device-b", seenDeviceB), false);
  });
});
