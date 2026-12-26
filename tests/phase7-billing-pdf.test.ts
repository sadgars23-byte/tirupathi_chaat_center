import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { inflateSync } from "node:zlib";
import { SqliteRepository } from "../src/lib/db/sqlite-repository.ts";
import type { OrderRecord } from "../src/lib/db/types.ts";
import { getServerConfig, resetServerConfigCacheForTests } from "../src/lib/env.ts";
import { isAppError } from "../src/lib/errors.ts";
import {
  buildValidatedReceiptData,
  getReceiptFilename,
} from "../src/lib/orders/receipt.ts";
import { generateOrderReceiptPdf } from "../src/lib/pdf/receipt-pdf.ts";

let tempDir: string;
let dbFile: string;
let repo: SqliteRepository;

function extractPdfContentStreams(pdfBuffer: Buffer): string[] {
  const raw = pdfBuffer.toString("latin1");
  const streams: string[] = [];
  const marker = "/Filter /FlateDecode >>\nstream\n";
  let cursor = 0;

  while (true) {
    const startIdx = raw.indexOf(marker, cursor);
    if (startIdx === -1) break;
    const dataStart = startIdx + marker.length;
    const endIdx = raw.indexOf("\nendstream", dataStart);
    assert.ok(endIdx !== -1, "PDF stream block missing endstream marker");
    const compressedSlice = pdfBuffer.subarray(dataStart, endIdx);
    streams.push(inflateSync(compressedSlice).toString("latin1"));
    cursor = endIdx + 10;
  }

  return streams;
}

function extractReadableTextFromStreams(streams: string[]): string {
  const chunks: string[] = [];
  for (const stream of streams) {
    // Reconstruct /F3 'R' glyph back as literal '₹' for readability assertions
    const regex = /\/(F[123])\s+[\d.]+\s+Tf\s+[^\n]*?\(([^()]*(?:\\.[^()]*)*)\)\s+Tj/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(stream)) !== null) {
      const font = match[1];
      const decoded = match[2].replace(/\\([()\\])/g, "$1");
      chunks.push(font === "F3" && decoded === "R" ? "₹" : decoded);
    }
  }
  return chunks.join(" ");
}

function assertValidPdfStructure(pdfBuffer: Buffer, expectedMinPages = 1) {
  const text = pdfBuffer.toString("latin1");
  assert.ok(text.startsWith("%PDF-1.4\n"), "Must start with valid %PDF-1.4 header");
  assert.ok(text.trimEnd().endsWith("%%EOF"), "Must end with %%EOF trailer");
  assert.ok(text.includes("/Type /Catalog"), "Must contain PDF Catalog");
  assert.ok(text.includes("/Type /Pages"), "Must contain PDF Pages object");
  assert.ok(text.includes("/Subtype /Type3"), "Must contain custom vector Type3 Rupee font");
  assert.ok(text.includes("<20B9>"), "Must include ToUnicode mapping for Indian Rupee U+20B9");
  assert.ok(text.includes("xref\n"), "Must include xref table");
  assert.ok(text.includes("startxref\n"), "Must include startxref byte offset");

  // Android-friendly portrait page width (280 pt)
  assert.ok(text.includes("/MediaBox [0 0 280 "), "Receipt must use compact mobile portrait width");

  // Verify xref table points cleanly inside file bounds
  const startXrefMatch = /startxref\s+(\d+)\s+%%EOF/.exec(text);
  assert.ok(startXrefMatch, "startxref offset missing");
  const xrefPos = Number(startXrefMatch[1]);
  assert.equal(text.slice(xrefPos, xrefPos + 4), "xref", "startxref byte offset must match xref header");

  const streams = extractPdfContentStreams(pdfBuffer);
  assert.ok(streams.length >= expectedMinPages, `Expected at least ${expectedMinPages} page stream(s)`);
  return extractReadableTextFromStreams(streams);
}

before(() => {
  process.env.DATABASE_MODE = "local";
  process.env.SESSION_SECRET = "test-session-secret-key-32-chars-minimum";
  process.env.INITIAL_SHOP_PIN = "1234";
  process.env.SHOP_ADDRESS = "14-2-99 Gandhi Road, Tirupati, AP";
  process.env.SHOP_CONTACT_NUMBER = "+91 98765 00001";
  resetServerConfigCacheForTests();
  const config = getServerConfig();

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tcc-phase7-pdf-"));
  dbFile = path.join(tempDir, "phase7.sqlite");
  repo = new SqliteRepository(config, dbFile);
});

after(() => {
  delete process.env.SHOP_ADDRESS;
  delete process.env.SHOP_CONTACT_NUMBER;
  repo.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("Phase 7: Billing Validation & PDF Receipt Generation", () => {
  it("1 & 6. Generates valid PDF receipt for pending chaat-only order without parcel charges", async () => {
    const paniPuri = (await repo.listMenuItems({ category: "chaat_center", search: "Pani Puri" }))[0];
    const dahiPuri = (await repo.listMenuItems({ category: "chaat_center", search: "Dahi Puri" }))[0];
    assert.ok(paniPuri && dahiPuri);

    const created = await repo.createPendingOrder({
      items: [
        { menuItemId: paniPuri.id, quantity: 2, orderType: "dine_in" }, // 2 * ₹30 = ₹60
        { menuItemId: dahiPuri.id, quantity: 1, orderType: "dine_in" }, // 1 * ₹50 = ₹50
      ],
      idempotencyKey: "p7-chaat-only",
    });

    assert.equal(getReceiptFilename(created.order.orderNumber), `Receipt-${created.order.orderNumber}.pdf`);

    const receipt = buildValidatedReceiptData(created.order);
    assert.equal(receipt.status, "pending");
    assert.equal(receipt.itemSubtotalPaise, 11000);
    assert.equal(receipt.parcelChargePaise, 0);
    assert.equal(receipt.finalTotalPaise, 11000);
    assert.equal(receipt.shop.name, "Tirupati Chaat Centre");
    assert.equal(receipt.shop.address, "14-2-99 Gandhi Road, Tirupati, AP");
    assert.equal(receipt.shop.contactNumber, "+91 98765 00001");

    const pdf = generateOrderReceiptPdf(created.order);
    const readable = assertValidPdfStructure(pdf, 1);

    assert.ok(readable.includes("TIRUPATI CHAAT CENTRE"));
    assert.ok(readable.includes("14-2-99 Gandhi Road, Tirupati, AP"));
    assert.ok(readable.includes("+91 98765 00001"));
    assert.ok(readable.includes(created.order.orderNumber));
    assert.ok(readable.includes("PENDING"));
    assert.ok(readable.includes("Cash"));
    assert.ok(readable.includes("Pani Puri"));
    assert.ok(readable.includes("Dahi Puri"));
    assert.ok(readable.includes("Dine-in"));
    assert.ok(readable.includes("₹ 110") || readable.includes("₹110"));
    assert.equal(readable.includes("Parcel Charges"), false, "Must omit parcel charges when ₹0");
  });

  it("2. Generates valid PDF receipt for pending cool-drinks-only order (never incurs parcel charges)", async () => {
    const cola = (await repo.listCoolDrinkStock({ search: "Cola 500 ML" }))[0];
    assert.ok(cola);

    await repo.receiveCoolDrinkStock({
      menuItemId: cola.menuItemId,
      quantityAdded: 25,
      idempotencyKey: "p7-recv-cola-25",
    });

    const created = await repo.createPendingOrder({
      items: [{ menuItemId: cola.menuItemId, quantity: 4, orderType: "parcel" }], // 4 * ₹20 = ₹80, parcel charge ₹0
      idempotencyKey: "p7-drinks-only",
    });

    assert.equal(created.order.parcelChargePaise, 0);
    assert.equal(created.order.totalPaise, 8000);

    const stockBefore = await repo.getCoolDrinkStockByMenuItemId(cola.menuItemId);
    const pdf = generateOrderReceiptPdf(created.order);
    const readable = assertValidPdfStructure(pdf, 1);
    const stockAfter = await repo.getCoolDrinkStockByMenuItemId(cola.menuItemId);
    const orderAfter = await repo.getOrderById(created.order.id);

    // Must not alter order status or stock counts during PDF generation
    assert.equal(orderAfter?.status, "pending");
    assert.deepEqual(stockAfter, stockBefore);
    assert.ok(readable.includes("Cola 500 ML"));
    assert.ok(readable.includes("Parcel"));
    assert.equal(readable.includes("Parcel Charges"), false);
  });

  it("3, 4, 5. Handles mixed chaat + cool drinks, mixed dine-in + parcel on same item, and multiple parcel chaat quantities", async () => {
    const paniPuri = (await repo.listMenuItems({ category: "chaat_center", search: "Pani Puri" }))[0];
    const masalaPuri = (await repo.listMenuItems({ category: "chaat_center", search: "Masala Puri" }))[0];
    const cola = (await repo.listCoolDrinkStock({ search: "Cola 500 ML" }))[0];
    assert.ok(paniPuri && masalaPuri && cola);

    const created = await repo.createPendingOrder({
      items: [
        { menuItemId: paniPuri.id, quantity: 2, orderType: "parcel" }, // ₹60 + ₹10 parcel
        { menuItemId: paniPuri.id, quantity: 1, orderType: "dine_in" }, // ₹30 + ₹0 parcel
        { menuItemId: masalaPuri.id, quantity: 3, orderType: "parcel" }, // ₹105 + ₹15 parcel
        { menuItemId: cola.menuItemId, quantity: 2, orderType: "parcel" }, // ₹40 + ₹0 parcel
      ],
      idempotencyKey: "p7-mixed-parcel",
    });

    assert.equal(created.order.orderType, "mixed");
    assert.equal(created.order.subtotalPaise, 23500);
    assert.equal(created.order.parcelChargePaise, 2500); // 5 parcel chaat items * ₹5 = ₹25
    assert.equal(created.order.totalPaise, 26000);

    const receipt = buildValidatedReceiptData(created.order);
    assert.equal(receipt.parcelChaatQuantity, 5);
    assert.equal(receipt.items.filter((i) => i.itemName === "Pani Puri").length, 2);

    const pdf = generateOrderReceiptPdf(created.order);
    const readable = assertValidPdfStructure(pdf, 1);

    assert.ok(readable.includes("Parcel"));
    assert.ok(readable.includes("Dine-in"));
    assert.ok(readable.includes("Parcel Charges"));
    assert.ok(readable.includes("5"));
    assert.ok(readable.includes("235"));
    assert.ok(readable.includes("25"));
    assert.ok(readable.includes("260"));
  });

  it("7 & 8. Generates Completed receipt with completed timestamp, Cancelled receipt clearly marked CANCELLED, and Reopened receipt reflection", async () => {
    const sevPuri = (await repo.listMenuItems({ category: "chaat_center", search: "Sev Puri" }))[0];
    assert.ok(sevPuri);

    const ordA = await repo.createPendingOrder({
      items: [{ menuItemId: sevPuri.id, quantity: 2, orderType: "parcel" }], // ₹80 + ₹10 = ₹90
      idempotencyKey: "p7-ord-complete",
    });
    const completed = await repo.completePendingOrder({
      orderId: ordA.order.id,
      idempotencyKey: "p7-comp-a",
    });

    const completedPdf = generateOrderReceiptPdf(completed.order);
    const completedReadable = assertValidPdfStructure(completedPdf, 1);
    assert.ok(completedReadable.includes("COMPLETED"));
    assert.ok(completedReadable.includes("Completed:"));
    assert.equal(completedReadable.includes("CANCELLED RECEIPT"), false);

    // Reopen order A -> status back to PENDING (Reopened) and completed timestamp cleared
    const reopened = await repo.reopenCompletedOrder({
      orderId: ordA.order.id,
      idempotencyKey: "p7-reopen-a",
    });
    const reopenedPdf = generateOrderReceiptPdf(reopened.order);
    const reopenedReadable = assertValidPdfStructure(reopenedPdf, 1);
    assert.ok(reopenedReadable.includes("PENDING (Reopened)"));
    assert.equal(reopenedReadable.includes("Completed:"), false);

    // Cancel order B (both manual & automatic checks)
    const ordB = await repo.createPendingOrder({
      items: [{ menuItemId: sevPuri.id, quantity: 1, orderType: "dine_in" }],
      idempotencyKey: "p7-ord-cancel",
    });
    const cancelled = await repo.cancelPendingOrder({
      orderId: ordB.order.id,
      idempotencyKey: "p7-canc-b",
      cancellationType: "manual",
    });

    const cancelledPdf = generateOrderReceiptPdf(cancelled.order);
    const cancelledReadable = assertValidPdfStructure(cancelledPdf, 1);
    assert.ok(cancelledReadable.includes("CANCELLED RECEIPT"));
    assert.ok(cancelledReadable.includes("Manual Counter Cancellation"));
    assert.ok(cancelledReadable.includes("Not a completed sale"));
    assert.ok(cancelledReadable.includes("Original Total (Cancelled)"));
    assert.ok(cancelledReadable.includes("Cancelled order"));
  });

  it("9 & 10. Preserves historical receipt prices/names after menu updates and supports multi-page large orders cleanly", async () => {
    const bhelPuri = (await repo.listMenuItems({ category: "chaat_center", search: "Bhel Puri" }))[0];
    assert.ok(bhelPuri);

    const oldOrder = await repo.createPendingOrder({
      items: [{ menuItemId: bhelPuri.id, quantity: 3, orderType: "parcel" }], // 3 * ₹40 + ₹15 = ₹135
      idempotencyKey: "p7-historical-ord",
    });

    // Mutate menu item name & price in DB directly (simulating future controlled menu price revision)
    repo
      .getRawConnectionForTests()
      .prepare("UPDATE menu_items SET name = ?, price_paise = ? WHERE id = ?")
      .run("Royal Bhel Special", 9500, bhelPuri.id);

    const fetchedOrder = await repo.getOrderById(oldOrder.order.id);
    assert.ok(fetchedOrder);
    assert.equal(fetchedOrder.totalPaise, 13500);

    const pdf = generateOrderReceiptPdf(fetchedOrder);
    const readable = assertValidPdfStructure(pdf, 1);

    assert.ok(readable.includes("Bhel Puri"), "Receipt must preserve original item name snapshot");
    assert.ok(readable.includes("135"), "Receipt must preserve original ₹135 total");
    assert.equal(readable.includes("Royal Bhel Special"), false, "Updated menu name must not affect old receipt");
    assert.equal(readable.includes("95"), false, "Updated menu price must not recalculate old receipt");

    // Reject tampered/corrupt order totals before producing a receipt
    const tamperedOrder: OrderRecord = {
      ...fetchedOrder,
      totalPaise: 99900,
    };
    assert.throws(
      () => buildValidatedReceiptData(tamperedOrder),
      (err) => isAppError(err) && err.code === "RECEIPT_INTEGRITY_ERROR"
    );

    // Multi-page pagination check for large orders (e.g., 35 item rows)
    const manyItemsOrder: OrderRecord = {
      ...fetchedOrder,
      subtotalPaise: fetchedOrder.items[0].lineTotalPaise * 35,
      parcelChargePaise: fetchedOrder.items[0].parcelChargePaise * 35,
      totalPaise: (fetchedOrder.items[0].lineTotalPaise + fetchedOrder.items[0].parcelChargePaise) * 35,
      items: Array.from({ length: 35 }, (_, idx) => ({
        ...fetchedOrder.items[0],
        id: `synthetic-line-${idx + 1}`,
        itemNameSnapshot: `Bhel Puri Batch ${idx + 1}`,
      })),
    };
    const multiPagePdf = generateOrderReceiptPdf(manyItemsOrder);
    const multiReadable = assertValidPdfStructure(multiPagePdf, 2);
    assert.ok(multiReadable.includes("Bhel Puri Batch 1"));
    assert.ok(multiReadable.includes("Bhel Puri Batch 35"));
    assert.ok(multiReadable.includes("(Cont.)"));
  });
});
