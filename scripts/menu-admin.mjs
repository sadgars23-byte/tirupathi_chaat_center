#!/usr/bin/env node
/**
 * Controlled Developer / Database Menu Pricing Setup Tool
 * --------------------------------------------------------
 * Business rule: Selling prices are fixed during development/database setup
 * and cannot be edited by staff through the website.
 *
 * Usage:
 *   node scripts/menu-admin.mjs list
 *   node scripts/menu-admin.mjs add --name "Cheese Sev Puri" --category chaat_center --price 70
 *   node scripts/menu-admin.mjs set-price --name "Cheese Sev Puri" --category chaat_center --price 75
 */

import crypto from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const val = rest[i + 1];
      if (!val || val.startsWith("--")) {
        throw new Error(`Missing value for --${key}`);
      }
      opts[key] = val;
      i += 1;
    }
  }
  return { command, opts };
}

function normalize(name) {
  return String(name).trim().replace(/\s+/g, " ").toLowerCase();
}

function clean(name) {
  return String(name).trim().replace(/\s+/g, " ");
}

function openLocalDb() {
  const dbPath = path.join(process.cwd(), ".data", "shop.sqlite");
  if (!fs.existsSync(dbPath)) {
    throw new Error(
      `Local database not found at ${dbPath}. Start the app once (npm run dev) or visit the app first to initialize it.`
    );
  }
  return new DatabaseSync(dbPath);
}

function main() {
  const { command, opts } = parseArgs(process.argv.slice(2));
  if (!command || command === "--help" || command === "-h") {
    console.log(`Tirupati Chaat Centre — Controlled Menu Price Setup CLI

Commands:
  list
  add       --name "<Item Name>" --category <chaat_center|cool_drinks> --price <INR>
  set-price --name "<Item Name>" --category <chaat_center|cool_drinks> --price <INR>
`);
    process.exit(0);
  }

  const db = openLocalDb();
  const now = new Date().toISOString();

  if (command === "list") {
    const rows = db
      .prepare("SELECT id, category, name, price_paise, price_source, is_active FROM menu_items ORDER BY category, name")
      .all();
    console.table(
      rows.map((r) => ({
        id: r.id.slice(0, 8),
        category: r.category,
        name: r.name,
        priceInr: (r.price_paise / 100).toFixed(2),
        source: r.price_source,
        active: Boolean(r.is_active),
      }))
    );
    return;
  }

  const name = clean(opts.name ?? "");
  const category = opts.category;
  const priceInr = Number(opts.price);

  if (name.length < 2 || name.length > 80) {
    throw new Error("--name must be 2 to 80 characters.");
  }
  if (category !== "chaat_center" && category !== "cool_drinks") {
    throw new Error("--category must be 'chaat_center' or 'cool_drinks'.");
  }
  if (!Number.isFinite(priceInr) || priceInr <= 0 || priceInr > 10000) {
    throw new Error("--price must be a positive INR amount (e.g. 50 or 35.5).");
  }

  const pricePaise = Math.round(priceInr * 100);
  const norm = normalize(name);

  if (command === "add") {
    db.prepare(
      `INSERT INTO controlled_price_catalog (id, category, normalized_name, display_name, price_paise, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(category, normalized_name) DO UPDATE SET
         display_name = excluded.display_name,
         price_paise = excluded.price_paise`
    ).run(crypto.randomUUID(), category, norm, name, pricePaise, now);

    db.prepare(
      `INSERT INTO menu_items (id, name, normalized_name, category, price_paise, price_source, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'dev_setup', 1, ?, ?)`
    ).run(crypto.randomUUID(), name, norm, category, pricePaise, now, now);

    console.log(`Added "${name}" (${category}) at ₹${(pricePaise / 100).toFixed(2)} via controlled setup.`);
    return;
  }

  if (command === "set-price") {
    db.prepare(
      `INSERT INTO controlled_price_catalog (id, category, normalized_name, display_name, price_paise, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(category, normalized_name) DO UPDATE SET
         display_name = excluded.display_name,
         price_paise = excluded.price_paise`
    ).run(crypto.randomUUID(), category, norm, name, pricePaise, now);

    const res = db
      .prepare(
        `UPDATE menu_items
         SET price_paise = ?, price_source = 'dev_setup', updated_at = ?
         WHERE category = ? AND normalized_name = ?`
      )
      .run(pricePaise, now, category, norm);

    if (res.changes === 0) {
      console.log(`Updated controlled catalog for "${name}" (${category}) to ₹${(pricePaise / 100).toFixed(2)}.`);
    } else {
      console.log(`Updated "${name}" (${category}) fixed price to ₹${(pricePaise / 100).toFixed(2)}.`);
    }
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

try {
  main();
} catch (err) {
  console.error("Error:", err instanceof Error ? err.message : String(err));
  process.exit(1);
}
