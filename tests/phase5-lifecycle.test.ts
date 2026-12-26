import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { getNextIstMidnightIso } from "../src/lib/date/ist.ts";
import { SqliteRepository } from "../src/lib/db/sqlite-repository.ts";
import { getServerConfig, resetServerConfigCacheForTests } from "../src/lib/env.ts";
import { isAppError } from "../src/lib/errors.ts";

let tempDir: string;
let dbFile: string;
let repoA: SqliteRepository;
let repoB: SqliteRepository;

before(() => {
  process.env.DATABASE_MODE = "local";
  process.env.SESSION_SECRET = "test-session-secret-key-32-chars-minimum";
  process.env.INITIAL_SHOP_PIN = "1234";
  resetServerConfigCacheForTests();
  const config = getServerConfig();

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tcc-phase5-lifecycle-"));
  dbFile = path.join(tempDir, "phase5.sqlite");
  repoA = new SqliteRepository(config, dbFile);
  repoB = new SqliteRepository(config, dbFile);
});

after(() => {
  repoA.close();
  repoB.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("Phase 5: Complete Order Lifecycle, Editing, Reopen, Midnight Auto-Cancel & Concurrency", () => {
  it("1 & 2 & 14. Completes and manually cancels pending orders, preserving timestamps and history", async () => {
    const paniPuri = (await repoA.listMenuItems({ category: "chaat_center", search: "Pani Puri" }))[0];
    const cola = (await repoA.listCoolDrinkStock({ search: "Cola 500 ML" }))[0];
    assert.ok(paniPuri && cola);

    await repoA.receiveCoolDrinkStock({
      menuItemId: cola.menuItemId,
      quantityAdded: 15,
      idempotencyKey: "p5-recv-cola-15",
    });

    // Order 1 -> Complete
    const o1 = await repoA.createPendingOrder({
      items: [
        { menuItemId: paniPuri.id, quantity: 2, orderType: "parcel" },
        { menuItemId: cola.menuItemId, quantity: 3, orderType: "dine_in" },
      ],
      idempotencyKey: "p5-ord-1",
    });
    const comp = await repoA.completePendingOrder({
      orderId: o1.order.id,
      idempotencyKey: "p5-comp-1",
    });
    assert.equal(comp.order.status, "completed");
    assert.ok(comp.order.completedAt);
    assert.equal(comp.order.createdAt, o1.order.createdAt);

    let colaStock = await repoA.getCoolDrinkStockByMenuItemId(cola.menuItemId);
    assert.equal(colaStock?.quantityAvailable, 12);
    assert.equal(colaStock?.quantityReserved, 0);
    assert.equal(colaStock?.quantitySold, 3);

    // Order 2 -> Manual Cancel
    const o2 = await repoA.createPendingOrder({
      items: [{ menuItemId: cola.menuItemId, quantity: 4, orderType: "parcel" }],
      idempotencyKey: "p5-ord-2",
    });
    colaStock = await repoA.getCoolDrinkStockByMenuItemId(cola.menuItemId);
    assert.equal(colaStock?.quantityAvailable, 8);
    assert.equal(colaStock?.quantityReserved, 4);

    const canc = await repoA.cancelPendingOrder({
      orderId: o2.order.id,
      idempotencyKey: "p5-canc-2",
      cancellationType: "manual",
    });
    assert.equal(canc.order.status, "cancelled");
    assert.equal(canc.order.cancellationType, "manual");
    assert.ok(canc.order.cancelledAt);

    colaStock = await repoA.getCoolDrinkStockByMenuItemId(cola.menuItemId);
    assert.equal(colaStock?.quantityAvailable, 12);
    assert.equal(colaStock?.quantityReserved, 0);
    assert.equal(colaStock?.quantitySold, 3);

    const completedList = await repoA.listOrdersByStatus("completed");
    const cancelledList = await repoA.listOrdersByStatus("cancelled");
    assert.ok(completedList.some((o) => o.id === o1.order.id));
    assert.ok(cancelledList.some((o) => o.id === o2.order.id && o.cancellationType === "manual"));
  });

  it("3, 4, 5, 6. Edits pending order (add/remove/qty/dine-in<->parcel), recalculates parcel charges, and adjusts cool-drink reservations", async () => {
    const masalaPuri = (await repoA.listMenuItems({ category: "chaat_center", search: "Masala Puri" }))[0];
    const sevPuri = (await repoA.listMenuItems({ category: "chaat_center", search: "Sev Puri" }))[0];
    const mangoBig = (await repoA.listCoolDrinkStock({ search: "Mango Big" }))[0];
    const lemon500 = (await repoA.listCoolDrinkStock({ search: "Lemon 500 ML" }))[0];
    assert.ok(masalaPuri && sevPuri && mangoBig && lemon500);

    await repoA.receiveCoolDrinkStock({
      menuItemId: mangoBig.menuItemId,
      quantityAdded: 10,
      idempotencyKey: "p5-recv-mango-10",
    });

    // Create initial order: 1 Masala Puri (dine_in ₹35) + 4 Mango Big (dine_in ₹20*4 = ₹80)
    const created = await repoA.createPendingOrder({
      items: [
        { menuItemId: masalaPuri.id, quantity: 1, orderType: "dine_in" },
        { menuItemId: mangoBig.menuItemId, quantity: 4, orderType: "dine_in" },
      ],
      idempotencyKey: "p5-edit-ord-init",
    });
    assert.equal(created.order.parcelChargePaise, 0);

    // Out-of-stock Lemon 500 ML cannot be added during edit
    await assert.rejects(
      () =>
        repoA.editPendingOrder({
          orderId: created.order.id,
          items: [
            { menuItemId: masalaPuri.id, quantity: 1, orderType: "dine_in" },
            { menuItemId: lemon500.menuItemId, quantity: 1, orderType: "dine_in" },
          ],
          idempotencyKey: "p5-edit-oos-lemon",
        }),
      (err) => isAppError(err) && err.code === "INSUFFICIENT_STOCK"
    );

    // Edit 1: Increase Mango 4 -> 6, switch Masala Puri dine_in -> parcel, add 2 Sev Puri (parcel)
    const edit1 = await repoA.editPendingOrder({
      orderId: created.order.id,
      items: [
        { menuItemId: masalaPuri.id, quantity: 1, orderType: "parcel" }, // +₹5 parcel
        { menuItemId: sevPuri.id, quantity: 2, orderType: "parcel" }, // +₹10 parcel
        { menuItemId: mangoBig.menuItemId, quantity: 6, orderType: "parcel" }, // +₹0 parcel
      ],
      idempotencyKey: "p5-edit-1",
    });

    assert.equal(edit1.order.subtotalPaise, 3500 + 2 * 4000 + 6 * 2000); // 23500
    assert.equal(edit1.order.parcelChargePaise, 1500); // 3 parcel chaat * ₹5
    assert.equal(edit1.order.totalPaise, 25000);

    let mangoStock = await repoA.getCoolDrinkStockByMenuItemId(mangoBig.menuItemId);
    assert.equal(mangoStock?.quantityAvailable, 4);
    assert.equal(mangoStock?.quantityReserved, 6);

    // Edit 2: Decrease Mango 6 -> 2, remove Sev Puri
    const edit2 = await repoA.editPendingOrder({
      orderId: created.order.id,
      items: [
        { menuItemId: masalaPuri.id, quantity: 1, orderType: "parcel" },
        { menuItemId: mangoBig.menuItemId, quantity: 2, orderType: "dine_in" },
      ],
      idempotencyKey: "p5-edit-2",
    });
    assert.equal(edit2.order.parcelChargePaise, 500);
    assert.equal(edit2.order.subtotalPaise, 3500 + 2 * 2000);
    assert.equal(edit2.order.totalPaise, 8000);

    mangoStock = await repoA.getCoolDrinkStockByMenuItemId(mangoBig.menuItemId);
    assert.equal(mangoStock?.quantityAvailable, 8);
    assert.equal(mangoStock?.quantityReserved, 2);

    // Clean up order
    await repoA.cancelPendingOrder({
      orderId: created.order.id,
      idempotencyKey: "p5-edit-cleanup",
    });
  });

  it("7, 8, 9, 10, 11, 12. Handles Asia/Kolkata midnight auto-cancel, reopen stock check, sales reversal, and reopened next-midnight deadline", async () => {
    const gobiChat = (await repoA.listMenuItems({ category: "chaat_center", search: "Gobi Chat" }))[0];
    const jeera = (await repoA.listCoolDrinkStock({ search: "Jeera" }))[0];
    assert.ok(gobiChat && jeera);

    await repoA.receiveCoolDrinkStock({
      menuItemId: jeera.menuItemId,
      quantityAdded: 10,
      idempotencyKey: "p5-recv-jeera-10",
    });

    // Simulate an order created at 2026-12-23 23:50 IST (deadline = 2026-12-24 00:00 IST)
    const dec23NightIst = "2026-12-23T23:50:00.000+05:30";
    const dec24MidnightDeadline = getNextIstMidnightIso(new Date(dec23NightIst));

    const ordA = await repoA.createPendingOrder({
      items: [
        { menuItemId: gobiChat.id, quantity: 2, orderType: "dine_in" },
        { menuItemId: jeera.menuItemId, quantity: 4, orderType: "dine_in" },
      ],
      idempotencyKey: "p5-midnight-ord-a",
    });

    repoA
      .getRawConnectionForTests()
      .prepare("UPDATE orders SET created_at = ?, pending_deadline_at = ? WHERE id = ?")
      .run(new Date(dec23NightIst).toISOString(), dec24MidnightDeadline, ordA.order.id);

    // Before midnight (23:59:59 IST) -> NOT auto-cancelled
    const sweepBefore = await repoA.autoCancelExpiredPendingOrders(
      new Date("2026-12-23T23:59:59.000+05:30").toISOString()
    );
    assert.equal(sweepBefore.cancelledOrderCount, 0);

    // At 00:00:01 IST Dec 24 -> order MUST remain active (no midnight auto-cancel)
    const sweepAtMidnight = await repoA.autoCancelExpiredPendingOrders(
      new Date("2026-12-24T00:00:01.000+05:30").toISOString()
    );
    assert.equal(sweepAtMidnight.cancelledOrderCount, 0);

    const ordAAfterMidnight = await repoA.getOrderById(ordA.order.id);
    assert.equal(ordAAfterMidnight?.status, "pending");
    assert.equal(ordAAfterMidnight?.cancellationType, null);
    assert.equal(ordAAfterMidnight?.createdAt, new Date(dec23NightIst).toISOString());

    let jeeraStock = await repoA.getCoolDrinkStockByMenuItemId(jeera.menuItemId);
    assert.equal(jeeraStock?.quantityAvailable, 6);
    assert.equal(jeeraStock?.quantityReserved, 4);

    // Staff manually cancels Ord A -> stock restored (6 -> 10)
    await repoA.cancelPendingOrder({
      orderId: ordA.order.id,
      idempotencyKey: "p5-manual-after-midnight",
    });
    jeeraStock = await repoA.getCoolDrinkStockByMenuItemId(jeera.menuItemId);
    assert.equal(jeeraStock?.quantityAvailable, 10);
    assert.equal(jeeraStock?.quantityReserved, 0);

    // Now test Completion after midnight preserving original createdAt, Reopen refusal when insufficient stock, and Reopen persistence across midnight
    const ordB = await repoA.createPendingOrder({
      items: [
        { menuItemId: gobiChat.id, quantity: 3, orderType: "dine_in" },
        { menuItemId: jeera.menuItemId, quantity: 4, orderType: "dine_in" },
      ],
      idempotencyKey: "p5-reopen-ord-b",
    });

    // Preserve pre-midnight created_at, complete after midnight
    repoA
      .getRawConnectionForTests()
      .prepare("UPDATE orders SET created_at = ? WHERE id = ?")
      .run(new Date(dec23NightIst).toISOString(), ordB.order.id);

    const compB = await repoA.completePendingOrder({
      orderId: ordB.order.id,
      idempotencyKey: "p5-comp-b",
    });
    assert.equal(compB.order.createdAt, new Date(dec23NightIst).toISOString());
    assert.ok(compB.order.completedAt);

    // Verify completed sales reflected in 30d ranking & stock sold
    let catalogBeforeReopen = await repoA.listOrderableMenuCatalog();
    const gobiSalesBefore = catalogBeforeReopen.find((i) => i.id === gobiChat.id)?.recentCompletedQty ?? 0;
    assert.ok(gobiSalesBefore >= 3);

    // Test 10: Reduce Jeera available stock to 2 (< 4 required) -> reopen MUST refuse!
    await repoA.correctCoolDrinkStock({
      menuItemId: jeera.menuItemId,
      correctedAvailableQuantity: 2,
      idempotencyKey: "p5-corr-jeera-low",
    });
    await assert.rejects(
      () =>
        repoA.reopenCompletedOrder({
          orderId: ordB.order.id,
          idempotencyKey: "p5-reopen-fail-low",
        }),
      (err) => isAppError(err) && err.code === "INSUFFICIENT_STOCK"
    );
    const stillCompleted = await repoA.getOrderById(ordB.order.id);
    assert.equal(stillCompleted?.status, "completed");

    // Restore Jeera stock to 6 (>= 4) -> Reopen succeeds and reverses sales
    await repoA.correctCoolDrinkStock({
      menuItemId: jeera.menuItemId,
      correctedAvailableQuantity: 6,
      idempotencyKey: "p5-corr-jeera-ok",
    });
    const reopenedB = await repoA.reopenCompletedOrder({
      orderId: ordB.order.id,
      idempotencyKey: "p5-reopen-ok",
    });
    assert.equal(reopenedB.order.status, "pending");
    assert.ok(reopenedB.order.reopenedAt);
    assert.equal(reopenedB.order.completedAt, null);
    assert.equal(reopenedB.order.createdAt, new Date(dec23NightIst).toISOString());

    jeeraStock = await repoA.getCoolDrinkStockByMenuItemId(jeera.menuItemId);
    assert.equal(jeeraStock?.quantitySold, 0);
    assert.equal(jeeraStock?.quantityReserved, 4);

    // Sales contribution reversed in 30d completed sales
    const catalogAfterReopen = await repoA.listOrderableMenuCatalog();
    const gobiSalesAfter = catalogAfterReopen.find((i) => i.id === gobiChat.id)?.recentCompletedQty ?? 0;
    assert.equal(gobiSalesAfter, gobiSalesBefore - 3);

    // Reopened order stays pending even after next midnight
    const nextMidnightMs = Date.parse(reopenedB.order.pendingDeadlineAt!);
    const afterNewMidnight = await repoA.autoCancelExpiredPendingOrders(
      new Date(nextMidnightMs + 1000).toISOString()
    );
    assert.equal(afterNewMidnight.cancelledOrderCount, 0);

    const finalB = await repoA.getOrderById(ordB.order.id);
    assert.equal(finalB?.status, "pending");

    // Simulate previous-day active orders remaining pending when today begins:
    // listOrdersByStatus('pending') clears their active_queue_id and new orders today start at #1.
    const yesterdayIso = new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString();
    repoA
      .getRawConnectionForTests()
      .prepare("UPDATE orders SET created_at = ?, reopened_at = NULL, active_queue_id = 7 WHERE id = ?")
      .run(yesterdayIso, ordB.order.id);

    const pendingNow = await repoA.listOrdersByStatus("pending");
    const carriedOver = pendingNow.find((o) => o.id === ordB.order.id);
    assert.ok(carriedOver);
    assert.equal(carriedOver.activeQueueId, null, "Previous day active order queue index must be cleared");

    const todayFirst = await repoA.createPendingOrder({
      items: [{ menuItemId: gobiChat.id, quantity: 1, orderType: "dine_in" }],
      idempotencyKey: "p5-today-first-index-1",
    });
    assert.equal(todayFirst.order.activeQueueId, 1, "Today's first order must start at index #1");
  });

  it("13. Prevents simultaneous complete vs cancel race and duplicate replay mutations", async () => {
    const apple = (await repoA.listCoolDrinkStock({ search: "Apple" }))[0];
    assert.ok(apple);

    await repoA.receiveCoolDrinkStock({
      menuItemId: apple.menuItemId,
      quantityAdded: 10,
      idempotencyKey: "p5-recv-apple-10",
    });

    const ord = await repoA.createPendingOrder({
      items: [{ menuItemId: apple.menuItemId, quantity: 3, orderType: "dine_in" }],
      idempotencyKey: "p5-race-ord",
    });

    // Two staff devices simultaneously try to Complete (Device A) and Cancel (Device B) the same order
    const raceResults = await Promise.allSettled([
      repoA.completePendingOrder({ orderId: ord.order.id, idempotencyKey: "p5-race-comp" }),
      repoB.cancelPendingOrder({ orderId: ord.order.id, idempotencyKey: "p5-race-canc" }),
    ]);

    const succeeded = raceResults.filter((r) => r.status === "fulfilled");
    const failed = raceResults.filter((r) => r.status === "rejected");
    assert.equal(succeeded.length, 1, "Only one terminal transition may win");
    assert.equal(failed.length, 1, "Conflicting transition must fail cleanly");

    // Duplicate retry of the winning operation replays cleanly without double-changing stock
    const winner = (succeeded[0] as PromiseFulfilledResult<{ replayed: boolean; order: { status: string } }>).value;
    if (winner.order.status === "completed") {
      const replayComp = await repoB.completePendingOrder({
        orderId: ord.order.id,
        idempotencyKey: "p5-race-comp",
      });
      assert.equal(replayComp.replayed, true);
      const st = await repoA.getCoolDrinkStockByMenuItemId(apple.menuItemId);
      assert.equal(st?.quantitySold, 3);
      assert.equal(st?.quantityReserved, 0);
      assert.equal(st?.quantityAvailable, 7);
    } else {
      const replayCanc = await repoA.cancelPendingOrder({
        orderId: ord.order.id,
        idempotencyKey: "p5-race-canc",
      });
      assert.equal(replayCanc.replayed, true);
      const st = await repoA.getCoolDrinkStockByMenuItemId(apple.menuItemId);
      assert.equal(st?.quantitySold, 0);
      assert.equal(st?.quantityReserved, 0);
      assert.equal(st?.quantityAvailable, 10);
    }
  });
});
