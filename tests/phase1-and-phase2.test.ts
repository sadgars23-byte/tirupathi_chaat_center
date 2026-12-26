import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, describe, it } from "node:test";
import { INITIAL_MENU_SEED } from "../src/config/initial-menu.ts";
import { hashPin, validatePinFormat, verifyPinHash } from "../src/lib/auth/pin.ts";
import {
  changeShopPinForSession,
  resolveSessionFromCookieValue,
  unlockShopWithPin,
} from "../src/lib/auth/service.ts";
import { SqliteRepository } from "../src/lib/db/sqlite-repository.ts";
import { getServerConfig, resetServerConfigCacheForTests } from "../src/lib/env.ts";
import { isAppError } from "../src/lib/errors.ts";
import { parseMenuItemMutationPayload } from "../src/lib/validation/menu.ts";

let repo: SqliteRepository;

before(() => {
  process.env.DATABASE_MODE = "local";
  process.env.SESSION_SECRET = "test-session-secret-key-32-chars-minimum";
  process.env.INITIAL_SHOP_PIN = "2468";
  resetServerConfigCacheForTests();
  const config = getServerConfig();
  repo = new SqliteRepository(config, ":memory:");
});

after(() => {
  repo.close();
});

describe("Phase 1: Database Seed & Shared PIN Authentication", () => {
  it("imports all 26 Chaat Center items and 23 Cool Drinks items with exact prices", async () => {
    const counts = await repo.getMenuSummaryCounts();
    assert.equal(counts.chaatTotal, 26);
    assert.equal(counts.coolDrinksTotal, 23);
    assert.equal(counts.totalItems, 49);
    assert.equal(counts.activeItems, 49);

    const items = await repo.listMenuItems();
    for (const seed of INITIAL_MENU_SEED) {
      const match = items.find(
        (i) => i.category === seed.category && i.name === seed.name
      );
      assert.ok(match, `Missing seeded item ${seed.name}`);
      assert.equal(match.pricePaise, seed.priceInr * 100);
      assert.equal(match.isActive, true);
    }
  });

  it("hashes PINs with random salt and never stores plaintext PIN", async () => {
    const h1 = hashPin("2468");
    const h2 = hashPin("2468");
    assert.notEqual(h1, h2);
    assert.ok(!h1.includes("2468"));
    assert.equal(verifyPinHash("2468", h1), true);
    assert.equal(verifyPinHash("9999", h1), false);
    assert.equal(validatePinFormat("12").ok, false);
    assert.equal(validatePinFormat("abcd").ok, false);
    assert.equal(validatePinFormat("123456").ok, true);
  });

  it("unlocks with valid PIN, tracks 30-minute sliding expiration, and locks on expiration", async () => {
    const result = await unlockShopWithPin("2468", "Test Device", repo);
    assert.ok(result.cookieValue.includes("."));
    assert.equal(result.timeoutMinutes, 30);

    // Passive check validates without changing timestamp
    const passiveCtx = await resolveSessionFromCookieValue(result.cookieValue, {
      touch: false,
      repo,
    });
    assert.ok(passiveCtx);
    assert.equal(passiveCtx.session.id, result.session.id);

    // Simulate 31 minutes of inactivity in DB -> must auto-lock/reject
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    repo
      .getRawConnectionForTests()
      .prepare("UPDATE staff_sessions SET expires_at = ? WHERE id = ?")
      .run(pastIso, result.session.id);

    const expiredCtx = await resolveSessionFromCookieValue(result.cookieValue, {
      touch: true,
      repo,
    });
    assert.equal(expiredCtx, null);
  });

  it("changes PIN only with valid current PIN and confirmation, and revokes other sessions", async () => {
    const device1 = await unlockShopWithPin("2468", "Device 1", repo);
    const device2 = await unlockShopWithPin("2468", "Device 2", repo);

    await assert.rejects(
      () =>
        changeShopPinForSession(
          device1.session.id,
          { currentPin: "0000", newPin: "5678", confirmNewPin: "5678" },
          repo
        ),
      (err) => isAppError(err) && err.code === "INVALID_CURRENT_PIN"
    );

    await assert.rejects(
      () =>
        changeShopPinForSession(
          device1.session.id,
          { currentPin: "2468", newPin: "5678", confirmNewPin: "9999" },
          repo
        ),
      (err) => isAppError(err) && err.code === "PIN_MISMATCH"
    );

    await changeShopPinForSession(
      device1.session.id,
      { currentPin: "2468", newPin: "5678", confirmNewPin: "5678" },
      repo
    );

    // Device 1 remains valid, Device 2 is revoked
    const d1Check = await resolveSessionFromCookieValue(device1.cookieValue, { touch: false, repo });
    const d2Check = await resolveSessionFromCookieValue(device2.cookieValue, { touch: false, repo });
    assert.ok(d1Check);
    assert.equal(d2Check, null);

    // Old PIN rejected, new PIN works
    await assert.rejects(
      () => unlockShopWithPin("2468", "Device 3", repo),
      (err) => isAppError(err) && err.code === "INVALID_PIN"
    );
    const d3 = await unlockShopWithPin("5678", "Device 3", repo);
    assert.ok(d3.session.id);
  });
});

describe("Phase 2: Menu Management Business Rules", () => {
  it("1 & 2. Adds a new Chaat item and Cool Drink with controlled pricing and prevents duplicates", async () => {
    const newChaat = await repo.createMenuItem({
      name: "  Cheese   Sev Puri ",
      category: "chaat_center",
    });
    assert.equal(newChaat.name, "Cheese Sev Puri");
    assert.equal(newChaat.category, "chaat_center");
    assert.equal(newChaat.pricePaise, 5000);
    assert.equal(newChaat.priceSource, "controlled_default");
    assert.equal(newChaat.isActive, true);
    assert.ok(newChaat.id.length >= 32);

    const newDrink = await repo.createMenuItem({
      name: "Badam Milk",
      category: "cool_drinks",
    });
    assert.equal(newDrink.name, "Badam Milk");
    assert.equal(newDrink.category, "cool_drinks");
    assert.equal(newDrink.pricePaise, 2000);
    assert.equal(newDrink.isActive, true);

    // Duplicate prevention (case & spacing insensitive)
    await assert.rejects(
      () => repo.createMenuItem({ name: "cheese sev puri", category: "chaat_center" }),
      (err) => isAppError(err) && err.statusCode === 409 && err.code === "DUPLICATE_MENU_ITEM"
    );
  });

  it("3. Edits item name, category, and selling price", async () => {
    const created = await repo.createMenuItem({
      name: "Corn Masala",
      category: "chaat_center",
      pricePaise: 4500,
    });
    assert.equal(created.pricePaise, 4500);

    const updated = await repo.updateMenuItem(created.id, {
      name: "Special Corn Masala",
      category: "chaat_center",
      pricePaise: 5500,
    });
    assert.equal(updated.id, created.id);
    assert.equal(updated.name, "Special Corn Masala");
    assert.equal(updated.pricePaise, 5500);

    // Omitting pricePaise keeps existing price unchanged
    const renamed = await repo.updateMenuItem(created.id, {
      name: "Royal Corn Masala",
      category: "chaat_center",
    });
    assert.equal(renamed.name, "Royal Corn Masala");
    assert.equal(renamed.pricePaise, 5500);
  });

  it("4 & 5. Deactivates and reactivates items, and blocks inactive items from new orders", async () => {
    const items = await repo.listMenuItems({ category: "chaat_center", search: "Pani Puri" });
    const paniPuri = items[0];
    assert.ok(paniPuri);

    const deactivated = await repo.setMenuItemActiveStatus(paniPuri.id, false);
    assert.equal(deactivated.isActive, false);

    await assert.rejects(
      () => repo.assertMenuItemOrderable(paniPuri.id),
      (err) => isAppError(err) && err.code === "ITEM_INACTIVE"
    );

    const reactivated = await repo.setMenuItemActiveStatus(paniPuri.id, true);
    assert.equal(reactivated.isActive, true);

    const orderable = await repo.assertMenuItemOrderable(paniPuri.id);
    assert.equal(orderable.id, paniPuri.id);
  });

  it("6. Searches and filters active/inactive items accurately by category", async () => {
    const items = await repo.listMenuItems({ category: "cool_drinks", search: "500 ML" });
    assert.equal(items.length, 5);

    const sample = items[0];
    await repo.setMenuItemActiveStatus(sample.id, false);

    const activeOnly = await repo.listMenuItems({
      category: "cool_drinks",
      status: "active",
      search: "500 ML",
    });
    const inactiveOnly = await repo.listMenuItems({
      category: "cool_drinks",
      status: "inactive",
      search: "500 ML",
    });

    assert.equal(activeOnly.length, 4);
    assert.equal(inactiveOnly.length, 1);
    assert.equal(inactiveOnly[0].id, sample.id);

    await repo.setMenuItemActiveStatus(sample.id, true);
  });

  it("7. Accepts valid selling prices and rejects invalid prices via API payload validation", () => {
    assert.deepEqual(
      parseMenuItemMutationPayload({ name: "Pani Puri", category: "chaat_center", price: 10 }),
      { name: "Pani Puri", category: "chaat_center", pricePaise: 1000 }
    );
    assert.deepEqual(
      parseMenuItemMutationPayload({
        name: "Pani Puri",
        category: "chaat_center",
        pricePaise: 3500,
      }),
      { name: "Pani Puri", category: "chaat_center", pricePaise: 3500 }
    );
    assert.deepEqual(
      parseMenuItemMutationPayload({
        name: "Pani Puri",
        category: "chaat_center",
        priceInr: 99.5,
      }),
      { name: "Pani Puri", category: "chaat_center", pricePaise: 9950 }
    );
    assert.throws(
      () =>
        parseMenuItemMutationPayload({
          name: "Pani Puri",
          category: "chaat_center",
          pricePaise: 0,
        }),
      (err) => isAppError(err) && err.code === "INVALID_ITEM_PRICE"
    );
    assert.throws(
      () =>
        parseMenuItemMutationPayload({
          name: "Pani Puri",
          category: "chaat_center",
          priceInr: -5,
        }),
      (err) => isAppError(err) && err.code === "INVALID_ITEM_PRICE"
    );
  });

  it("8. Prevents permanent deletion and preserves historical order item snapshots", async () => {
    const db = repo.getRawConnectionForTests();
    const sevPuri = (
      await repo.listMenuItems({ category: "chaat_center", search: "Sev Puri" })
    ).find((item) => item.name === "Sev Puri");
    assert.ok(sevPuri);

    const orderId = crypto.randomUUID();
    const orderItemId = crypto.randomUUID();
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO orders (id, order_number, status, order_type, subtotal_paise, parcel_charge_paise, total_paise, created_at, updated_at)
       VALUES (?, 'ORD-TEST-001', 'completed', 'dine_in', 4000, 0, 4000, ?, ?)`
    ).run(orderId, now, now);

    db.prepare(
      `INSERT INTO order_items (id, order_id, menu_item_id, item_name_snapshot, category_snapshot, unit_price_paise_snapshot, quantity, line_total_paise, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      orderItemId,
      orderId,
      sevPuri.id,
      sevPuri.name,
      sevPuri.category,
      sevPuri.pricePaise,
      sevPuri.pricePaise,
      now
    );

    // Foreign key ON DELETE RESTRICT must block physical deletion
    assert.throws(() => {
      db.prepare("DELETE FROM menu_items WHERE id = ?").run(sevPuri.id);
    }, /FOREIGN KEY constraint failed/);

    // Rename and deactivate menu item -> historical snapshot retains original name & price
    await repo.updateMenuItem(sevPuri.id, {
      name: "Sev Puri Special",
      category: "chaat_center",
    });
    await repo.setMenuItemActiveStatus(sevPuri.id, false);

    const historicalRow = db
      .prepare("SELECT item_name_snapshot, unit_price_paise_snapshot FROM order_items WHERE id = ?")
      .get(orderItemId) as { item_name_snapshot: string; unit_price_paise_snapshot: number };

    assert.equal(historicalRow.item_name_snapshot, "Sev Puri");
    assert.equal(historicalRow.unit_price_paise_snapshot, 4000);
  });
});
