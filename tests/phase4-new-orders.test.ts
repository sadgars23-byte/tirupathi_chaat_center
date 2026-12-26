import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { SqliteRepository } from "../src/lib/db/sqlite-repository.ts";
import { getServerConfig, resetServerConfigCacheForTests } from "../src/lib/env.ts";
import { isAppError } from "../src/lib/errors.ts";
import {
  calculateOrderBill,
  parseCreateOrderPayload,
} from "../src/lib/validation/orders.ts";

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

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tcc-phase4-orders-"));
  dbFile = path.join(tempDir, "phase4.sqlite");
  repoA = new SqliteRepository(config, dbFile);
  repoB = new SqliteRepository(config, dbFile);
});

after(() => {
  repoA.close();
  repoB.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("Phase 4: New Order Management, Parcel Charges, Stock Reservation & Favourites", () => {
  it("4, 5, 6, 7, 8. Calculates live bills accurately across quantities, dine-in, parcel chaat (₹5/item), and cool drinks (₹0 parcel)", () => {
    // 2 Pani Puri (₹30, parcel) + 1 Masala Puri (₹35, dine_in) + 2 Cola 500 ML (₹20, parcel)
    const bill = calculateOrderBill([
      { category: "chaat_center", unitPricePaise: 3000, quantity: 2, orderType: "parcel" },
      { category: "chaat_center", unitPricePaise: 3500, quantity: 1, orderType: "dine_in" },
      { category: "cool_drinks", unitPricePaise: 2000, quantity: 2, orderType: "parcel" },
    ]);

    assert.equal(bill.itemSubtotalPaise, 2 * 3000 + 3500 + 2 * 2000); // ₹135 = 13500
    assert.equal(bill.parcelChaatQuantity, 2);
    assert.equal(bill.parcelChargePaise, 1000); // ₹10 (₹5 * 2 parcel chaat; ₹0 for dine-in chaat & parcel cool drinks)
    assert.equal(bill.finalTotalPaise, 14500); // ₹145
    assert.equal(bill.orderType, "mixed");

    // Changing quantity & switching Masala Puri from dine_in -> parcel updates immediately
    const updatedBill = calculateOrderBill([
      { category: "chaat_center", unitPricePaise: 3000, quantity: 3, orderType: "parcel" },
      { category: "chaat_center", unitPricePaise: 3500, quantity: 1, orderType: "parcel" },
      { category: "cool_drinks", unitPricePaise: 2000, quantity: 2, orderType: "dine_in" },
    ]);
    assert.equal(updatedBill.itemSubtotalPaise, 3 * 3000 + 3500 + 2 * 2000); // 16500
    assert.equal(updatedBill.parcelChaatQuantity, 4);
    assert.equal(updatedBill.parcelChargePaise, 2000); // ₹20
    assert.equal(updatedBill.finalTotalPaise, 18500); // ₹185
  });

  it("rejects forbidden customer fields, custom prices, discounts, manual order numbers, and non-cash payments", () => {
    assert.throws(
      () =>
        parseCreateOrderPayload({
          items: [{ menuItemId: "11111111-1111-1111-1111-111111111111", quantity: 1, orderType: "dine_in" }],
          customerName: "Ramesh",
        }),
      (err) => isAppError(err) && err.code === "FORBIDDEN_ORDER_FIELD"
    );

    assert.throws(
      () =>
        parseCreateOrderPayload({
          items: [{ menuItemId: "11111111-1111-1111-1111-111111111111", quantity: 1, orderType: "dine_in" }],
          paymentMethod: "upi",
        }),
      (err) => isAppError(err) && err.code === "INVALID_PAYMENT_METHOD"
    );

    assert.throws(
      () =>
        parseCreateOrderPayload({
          items: [
            {
              menuItemId: "11111111-1111-1111-1111-111111111111",
              quantity: 1,
              orderType: "dine_in",
              pricePaise: 100,
            },
          ],
        }),
      (err) => isAppError(err) && err.code === "FORBIDDEN_LINE_FIELD"
    );
  });

  it("1. Creates a Chaat-only order with Pending status, Cash payment, and zero stock impact", async () => {
    const paniPuri = (await repoA.listMenuItems({ category: "chaat_center", search: "Pani Puri" }))[0];
    const bhelPuri = (await repoA.listMenuItems({ category: "chaat_center", search: "Bhel Puri" }))[0];
    assert.ok(paniPuri && bhelPuri);

    const res = await repoA.createPendingOrder({
      items: [
        { menuItemId: paniPuri.id, quantity: 2, orderType: "parcel" },
        { menuItemId: bhelPuri.id, quantity: 1, orderType: "dine_in" },
      ],
      idempotencyKey: "ord-chaat-only-1",
    });

    assert.equal(res.replayed, false);
    assert.equal(res.order.status, "pending");
    assert.equal(res.order.paymentMethod, "cash");
    assert.equal(res.order.orderType, "mixed");
    assert.match(res.order.orderNumber, /^ORD-\d{8}-\d{4}$/);
    assert.equal(res.order.subtotalPaise, 2 * 3000 + 4000); // 10000
    assert.equal(res.order.parcelChargePaise, 1000); // ₹5 * 2 parcel Pani Puri
    assert.equal(res.order.totalPaise, 11000);

    // Chaat never creates stock movements
    const chaatMovements = await repoA.listStockMovements({ menuItemId: paniPuri.id });
    assert.equal(chaatMovements.length, 0);
  });

  it("2, 9, 10, 11. Creates a Cool-Drinks-only order, enforces stock limits, reserves stock, and charges ₹0 parcel", async () => {
    const cola = (await repoA.listCoolDrinkStock({ search: "Cola 500 ML" }))[0];
    const lemon = (await repoA.listCoolDrinkStock({ search: "Lemon 500 ML" }))[0];
    assert.ok(cola && lemon);

    // Lemon has 0 stock -> ordering out-of-stock drink must fail
    await assert.rejects(
      () =>
        repoA.createPendingOrder({
          items: [{ menuItemId: lemon.menuItemId, quantity: 1, orderType: "dine_in" }],
          idempotencyKey: "ord-oos-lemon",
        }),
      (err) => isAppError(err) && err.code === "INSUFFICIENT_STOCK"
    );

    // Add 8 bottles of Cola
    await repoA.receiveCoolDrinkStock({
      menuItemId: cola.menuItemId,
      quantityAdded: 8,
      idempotencyKey: "recv-cola-p4",
    });

    // Ordering 9 (exceeds 8 available) must fail
    await assert.rejects(
      () =>
        repoA.createPendingOrder({
          items: [{ menuItemId: cola.menuItemId, quantity: 9, orderType: "parcel" }],
          idempotencyKey: "ord-exceed-cola",
        }),
      (err) => isAppError(err) && err.code === "INSUFFICIENT_STOCK"
    );

    // Order 3 bottles (parcel) -> ₹0 parcel fee, 5 available, 3 reserved, 0 sold
    const res = await repoA.createPendingOrder({
      items: [{ menuItemId: cola.menuItemId, quantity: 3, orderType: "parcel" }],
      idempotencyKey: "ord-drinks-only-1",
    });

    assert.equal(res.order.status, "pending");
    assert.equal(res.order.orderType, "parcel");
    assert.equal(res.order.subtotalPaise, 3 * 2000);
    assert.equal(res.order.parcelChargePaise, 0);
    assert.equal(res.order.totalPaise, 6000);

    const stockAfter = await repoA.getCoolDrinkStockByMenuItemId(cola.menuItemId);
    assert.equal(stockAfter?.quantityAvailable, 5);
    assert.equal(stockAfter?.quantityReserved, 3);
    assert.equal(stockAfter?.quantitySold, 0);
  });

  it("3 & 12. Creates a mixed order (Chaat parcel + Chaat dine-in + Cool drink) and preserves snapshots even after menu edit", async () => {
    const masalaPuri = (await repoA.listMenuItems({ category: "chaat_center", search: "Masala Puri" }))[0];
    const sevPuri = (await repoA.listMenuItems({ category: "chaat_center", search: "Sev Puri" }))[0];
    const waterBig = (await repoA.listCoolDrinkStock({ search: "Water Big" }))[0];
    assert.ok(masalaPuri && sevPuri && waterBig);

    await repoA.receiveCoolDrinkStock({
      menuItemId: waterBig.menuItemId,
      quantityAdded: 10,
      idempotencyKey: "recv-water-p4",
    });

    const res = await repoA.createPendingOrder({
      items: [
        { menuItemId: masalaPuri.id, quantity: 2, orderType: "parcel" }, // 2 * ₹35 + 2 * ₹5 parcel
        { menuItemId: sevPuri.id, quantity: 1, orderType: "dine_in" }, // 1 * ₹40 + ₹0 parcel
        { menuItemId: waterBig.menuItemId, quantity: 2, orderType: "dine_in" }, // 2 * ₹20 + ₹0 parcel
      ],
      idempotencyKey: "ord-mixed-p4",
    });

    assert.equal(res.order.orderType, "mixed");
    assert.equal(res.order.subtotalPaise, 2 * 3500 + 4000 + 2 * 2000); // 15000
    assert.equal(res.order.parcelChargePaise, 1000); // ₹10
    assert.equal(res.order.totalPaise, 16000);

    // Rename Masala Puri later -> historical snapshot inside order remains intact
    await repoA.updateMenuItem(masalaPuri.id, {
      name: "Masala Puri Deluxe",
      category: "chaat_center",
    });

    const savedSnapshot = repoA
      .getRawConnectionForTests()
      .prepare("SELECT item_name_snapshot, unit_price_paise_snapshot FROM order_items WHERE order_id = ? AND menu_item_id = ?")
      .get(res.order.id, masalaPuri.id) as { item_name_snapshot: string; unit_price_paise_snapshot: number };

    assert.equal(savedSnapshot.item_name_snapshot, "Masala Puri");
    assert.equal(savedSnapshot.unit_price_paise_snapshot, 3500);
  });

  it("13. Duplicate submission with the same idempotencyKey returns original order without duplicating or double-reserving", async () => {
    const mangoBig = (await repoA.listCoolDrinkStock({ search: "Mango Big" }))[0];
    assert.ok(mangoBig);

    await repoA.receiveCoolDrinkStock({
      menuItemId: mangoBig.menuItemId,
      quantityAdded: 10,
      idempotencyKey: "recv-mango-p4",
    });

    const first = await repoA.createPendingOrder({
      items: [{ menuItemId: mangoBig.menuItemId, quantity: 4, orderType: "dine_in" }],
      idempotencyKey: "dup-order-key-1",
    });
    const retry = await repoB.createPendingOrder({
      items: [{ menuItemId: mangoBig.menuItemId, quantity: 4, orderType: "dine_in" }],
      idempotencyKey: "dup-order-key-1",
    });

    assert.equal(first.replayed, false);
    assert.equal(retry.replayed, true);
    assert.equal(retry.order.id, first.order.id);
    assert.equal(retry.order.orderNumber, first.order.orderNumber);

    const stock = await repoA.getCoolDrinkStockByMenuItemId(mangoBig.menuItemId);
    assert.equal(stock?.quantityAvailable, 6);
    assert.equal(stock?.quantityReserved, 4);
  });

  it("14. Handles simultaneous multi-device order creation safely without overselling and generates unique order numbers", async () => {
    const jeera = (await repoA.listCoolDrinkStock({ search: "Jeera" }))[0];
    const dahiPuri = (await repoA.listMenuItems({ category: "chaat_center", search: "Dahi Puri" }))[0];
    assert.ok(jeera && dahiPuri);

    await repoA.receiveCoolDrinkStock({
      menuItemId: jeera.menuItemId,
      quantityAdded: 5,
      idempotencyKey: "recv-jeera-p4",
    });

    // Two devices race for 3 bottles each out of 5 available
    const drinkRace = await Promise.allSettled([
      repoA.createPendingOrder({
        items: [{ menuItemId: jeera.menuItemId, quantity: 3, orderType: "dine_in" }],
        idempotencyKey: "race-jeera-dev-a",
      }),
      repoB.createPendingOrder({
        items: [{ menuItemId: jeera.menuItemId, quantity: 3, orderType: "dine_in" }],
        idempotencyKey: "race-jeera-dev-b",
      }),
    ]);

    const okRace = drinkRace.filter((r) => r.status === "fulfilled");
    const errRace = drinkRace.filter((r) => r.status === "rejected");
    assert.equal(okRace.length, 1);
    assert.equal(errRace.length, 1);

    const jeeraAfter = await repoA.getCoolDrinkStockByMenuItemId(jeera.menuItemId);
    assert.equal(jeeraAfter?.quantityAvailable, 2);
    assert.equal(jeeraAfter?.quantityReserved, 3);

    // Concurrent Chaat orders from two devices get distinct sequential order numbers
    const [o1, o2] = await Promise.all([
      repoA.createPendingOrder({
        items: [{ menuItemId: dahiPuri.id, quantity: 1, orderType: "dine_in" }],
        idempotencyKey: "conc-chaat-a",
      }),
      repoB.createPendingOrder({
        items: [{ menuItemId: dahiPuri.id, quantity: 1, orderType: "parcel" }],
        idempotencyKey: "conc-chaat-b",
      }),
    ]);
    assert.notEqual(o1.order.orderNumber, o2.order.orderNumber);
  });

  it("ranks favourites first and automatically ranks frequently ordered items by last 30 days completed sales", async () => {
    const gobiChat = (await repoA.listMenuItems({ category: "chaat_center", search: "Gobi Chat" }))[0];
    const samosaChat = (await repoA.listMenuItems({ category: "chaat_center", search: "Samosa Chat" }))[0];
    assert.ok(gobiChat && samosaChat);

    // Mark Samosa Chat as staff favourite
    await repoA.setMenuItemFavorite(samosaChat.id, true);

    // Record a completed order for Gobi Chat (qty 12) within last 30 days
    const created = await repoA.createPendingOrder({
      items: [{ menuItemId: gobiChat.id, quantity: 12, orderType: "dine_in" }],
      idempotencyKey: "ord-popular-gobi",
    });
    const now = new Date().toISOString();
    repoA
      .getRawConnectionForTests()
      .prepare("UPDATE orders SET status = 'completed', completed_at = ? WHERE id = ?")
      .run(now, created.order.id);

    const catalog = await repoA.listOrderableMenuCatalog();
    const chaatCatalog = catalog.filter((i) => i.category === "chaat_center");

    // Samosa Chat (favourite) must appear first, and Gobi Chat (12 sold in 30d) right after
    assert.equal(chaatCatalog[0].id, samosaChat.id);
    assert.equal(chaatCatalog[0].isFavorite, true);
    assert.equal(chaatCatalog[1].id, gobiChat.id);
    assert.equal(chaatCatalog[1].recentCompletedQty, 12);

    // Inactive items are excluded from orderable catalog & rejected on order creation
    await repoA.setMenuItemActiveStatus(gobiChat.id, false);
    const catalogAfterDeactivate = await repoA.listOrderableMenuCatalog();
    assert.equal(catalogAfterDeactivate.some((i) => i.id === gobiChat.id), false);

    await assert.rejects(
      () =>
        repoA.createPendingOrder({
          items: [{ menuItemId: gobiChat.id, quantity: 1, orderType: "dine_in" }],
          idempotencyKey: "ord-inactive-gobi",
        }),
      (err) => isAppError(err) && err.code === "ITEM_INACTIVE"
    );
  });
});
