import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { inflateRawSync, inflateSync } from "node:zlib";
import { SqliteRepository } from "../src/lib/db/sqlite-repository.ts";
import { getServerConfig, resetServerConfigCacheForTests } from "../src/lib/env.ts";
import { isAppError } from "../src/lib/errors.ts";
import {
  generateOrderHistoryExcel,
  generateSalesReportExcel,
} from "../src/lib/excel/report-excel.ts";
import {
  generateOrderHistoryPdf,
  generateSalesReportPdf,
} from "../src/lib/pdf/report-pdf.ts";

let tempDir: string;
let dbFile: string;
let boundaryDbFile: string;
let repo: SqliteRepository;
let boundaryRepo: SqliteRepository;

function extractPdfStreamsText(pdfBuf: Buffer): { pageCount: number; text: string } {
  const raw = pdfBuf.toString("latin1");
  assert.ok(raw.startsWith("%PDF-1.4\n"), "Must have valid PDF 1.4 header");
  assert.ok(raw.trimEnd().endsWith("%%EOF"), "Must end with %%EOF");

  const marker = "/Filter /FlateDecode >>\nstream\n";
  let cursor = 0;
  let pageCount = 0;
  const textParts: string[] = [];

  while (true) {
    const startIdx = raw.indexOf(marker, cursor);
    if (startIdx === -1) break;
    const dataStart = startIdx + marker.length;
    const endIdx = raw.indexOf("\nendstream", dataStart);
    assert.ok(endIdx !== -1);
    pageCount += 1;

    const stream = inflateSync(pdfBuf.subarray(dataStart, endIdx)).toString("latin1");
    const regex = /\/(F[123])\s+[\d.]+\s+Tf\s+[^\n]*?\(([^()]*(?:\\.[^()]*)*)\)\s+Tj/g;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(stream)) !== null) {
      textParts.push(m[1] === "F3" && m[2] === "R" ? "₹" : m[2].replace(/\\([()\\])/g, "$1"));
    }
    cursor = endIdx + 10;
  }

  return { pageCount, text: textParts.join(" ") };
}

function unzipEntriesForTest(zipBuf: Buffer): Map<string, string> {
  assert.equal(zipBuf.readUInt32LE(0), 0x04034b50, "Must start with ZIP Local File Header");
  const files = new Map<string, string>();
  let offset = 0;

  while (offset + 30 <= zipBuf.length) {
    const sig = zipBuf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const compSize = zipBuf.readUInt32LE(offset + 18);
    const nameLen = zipBuf.readUInt16LE(offset + 26);
    const extraLen = zipBuf.readUInt16LE(offset + 28);
    const name = zipBuf.subarray(offset + 30, offset + 30 + nameLen).toString("utf8");
    const dataStart = offset + 30 + nameLen + extraLen;
    const compSlice = zipBuf.subarray(dataStart, dataStart + compSize);
    files.set(name, inflateRawSync(compSlice).toString("utf8"));
    offset = dataStart + compSize;
  }

  return files;
}

before(() => {
  process.env.DATABASE_MODE = "local";
  process.env.SESSION_SECRET = "test-session-secret-key-32-chars-minimum";
  process.env.INITIAL_SHOP_PIN = "1234";
  process.env.SHOP_ADDRESS = "14-2-99 Gandhi Road, Tirupati, AP";
  process.env.SHOP_CONTACT_NUMBER = "+91 98765 00001";
  resetServerConfigCacheForTests();
  const config = getServerConfig();

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tcc-phase8-reports-"));
  dbFile = path.join(tempDir, "phase8.sqlite");
  boundaryDbFile = path.join(tempDir, "phase8-boundaries.sqlite");
  repo = new SqliteRepository(config, dbFile);
  boundaryRepo = new SqliteRepository(config, boundaryDbFile);
});

after(() => {
  delete process.env.SHOP_ADDRESS;
  delete process.env.SHOP_CONTACT_NUMBER;
  repo.close();
  boundaryRepo.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("Phase 8: Sales Reports, Comparisons, Calendar, Boundaries, Exports & Order History", () => {
  it("1-10 & 14. Computes accurate Daily/Weekly/Monthly/Custom sales, calendar reconciliation, comparisons, reopen reversal, and IST month boundaries", async () => {
    const paniPuri = (await boundaryRepo.listMenuItems({ category: "chaat_center", search: "Pani Puri" }))[0];
    const masalaPuri = (await boundaryRepo.listMenuItems({ category: "chaat_center", search: "Masala Puri" }))[0];
    const cola = (await boundaryRepo.listCoolDrinkStock({ search: "Cola 500 ML" }))[0];
    assert.ok(paniPuri && masalaPuri && cola);

    await boundaryRepo.receiveCoolDrinkStock({
      menuItemId: cola.menuItemId,
      quantityAdded: 40,
      idempotencyKey: "p8-recv-cola-40",
    });

    // Helper to stamp created_at / completed_at for deterministic IST historical dates
    const setOrderTimes = (orderId: string, createdIst: string, completedIst?: string) => {
      const cUtc = new Date(createdIst).toISOString();
      const compUtc = completedIst ? new Date(completedIst).toISOString() : null;
      boundaryRepo
        .getRawConnectionForTests()
        .prepare("UPDATE orders SET created_at = ?, completed_at = ?, pending_deadline_at = ? WHERE id = ?")
        .run(
          cUtc,
          compUtc,
          new Date(createdIst.slice(0, 10) + "T23:59:59.000+05:30").toISOString(),
          orderId
        );
    };

    // Ord 1 (Dec 29 IST, completed Dec 29 IST): 2x Pani Puri (Parcel => ₹60 + ₹10 parcel) + 1x Cola (Dine-in => ₹20) = ₹90
    const o1 = await boundaryRepo.createPendingOrder({
      items: [
        { menuItemId: paniPuri.id, quantity: 2, orderType: "parcel" },
        { menuItemId: cola.menuItemId, quantity: 1, orderType: "dine_in" },
      ],
      idempotencyKey: "p8-ord-1",
    });
    await boundaryRepo.completePendingOrder({ orderId: o1.order.id, idempotencyKey: "p8-comp-1" });
    setOrderTimes(o1.order.id, "2026-12-29T14:00:00.000+05:30", "2026-12-29T14:15:00.000+05:30");

    // Ord 2 (Dec 30 IST, completed Dec 30 IST): 3x Masala Puri (Dine-in => ₹105, ₹0 parcel) = ₹105
    const o2 = await boundaryRepo.createPendingOrder({
      items: [{ menuItemId: masalaPuri.id, quantity: 3, orderType: "dine_in" }],
      idempotencyKey: "p8-ord-2",
    });
    await boundaryRepo.completePendingOrder({ orderId: o2.order.id, idempotencyKey: "p8-comp-2" });
    setOrderTimes(o2.order.id, "2026-12-30T19:00:00.000+05:30", "2026-12-30T19:10:00.000+05:30");

    // Ord 3 (Created Dec 31 23:50 IST, Completed Jan 01 2027 00:45 IST [= Dec 31 19:15 UTC!]):
    // 1x Pani Puri (Parcel => ₹30 + ₹5 parcel) + 2x Cola (Parcel => ₹40 + ₹0 parcel) = ₹75
    // Must appear ONLY in 2027-01-01 daily report and 2027-01 monthly report, NOT Dec 2026!
    const o3 = await boundaryRepo.createPendingOrder({
      items: [
        { menuItemId: paniPuri.id, quantity: 1, orderType: "parcel" },
        { menuItemId: cola.menuItemId, quantity: 2, orderType: "parcel" },
      ],
      idempotencyKey: "p8-ord-3",
    });
    await boundaryRepo.completePendingOrder({ orderId: o3.order.id, idempotencyKey: "p8-comp-3" });
    setOrderTimes(o3.order.id, "2026-12-31T23:50:00.000+05:30", "2027-01-01T00:45:00.000+05:30");

    // Ord 4 (Cancelled Dec 30 IST) -> MUST BE EXCLUDED from all sales reports & calendar
    const o4 = await boundaryRepo.createPendingOrder({
      items: [{ menuItemId: cola.menuItemId, quantity: 5, orderType: "parcel" }],
      idempotencyKey: "p8-ord-4",
    });
    await boundaryRepo.cancelPendingOrder({
      orderId: o4.order.id,
      idempotencyKey: "p8-canc-4",
      cancellationType: "manual",
    });
    setOrderTimes(o4.order.id, "2026-12-30T16:00:00.000+05:30");

    // 1. Daily report for Dec 29 (prev day Dec 28 has ₹0 -> safe zero-denominator label)
    const dec29 = await boundaryRepo.getSalesReport({
      period: "daily",
      date: "2026-12-29",
      nowIso: "2026-12-29T22:00:00.000+05:30",
    });
    assert.equal(dec29.summary.totalSalesPaise, 9000);
    assert.equal(dec29.summary.completedOrdersCount, 1);
    assert.equal(dec29.summary.chaatSalesPaise, 6000);
    assert.equal(dec29.summary.coolDrinksSalesPaise, 2000);
    assert.equal(dec29.summary.totalParcelChargePaise, 1000);
    assert.equal(
      dec29.summary.chaatSalesPaise +
        dec29.summary.coolDrinksSalesPaise +
        dec29.summary.totalParcelChargePaise,
      dec29.summary.totalSalesPaise
    );
    assert.equal(dec29.comparison?.previousSalesPaise, 0);
    assert.equal(dec29.comparison?.percentageChange, null);
    assert.equal(dec29.comparison?.percentageLabel, "New sales (₹0 in previous period)");

    // Daily report for Dec 30 vs Dec 29 (+16.7% from 9000 -> 10500)
    const dec30 = await boundaryRepo.getSalesReport({
      period: "daily",
      date: "2026-12-30",
      nowIso: "2026-12-30T22:00:00.000+05:30",
    });
    assert.equal(dec30.summary.totalSalesPaise, 10500);
    assert.equal(dec30.comparison?.previousSalesPaise, 9000);
    assert.equal(dec30.comparison?.differencePaise, 1500);
    assert.equal(dec30.comparison?.percentageChange, 16.7);

    // 14. Check month & midnight IST boundary: Dec 31 has ₹0 completed; Jan 01 has ₹75!
    const dec31 = await boundaryRepo.getSalesReport({
      period: "daily",
      date: "2026-12-31",
      nowIso: "2027-01-02T12:00:00.000+05:30",
    });
    assert.equal(dec31.summary.totalSalesPaise, 0);
    assert.equal(dec31.summary.completedOrdersCount, 0);

    const jan01 = await boundaryRepo.getSalesReport({
      period: "daily",
      date: "2027-01-01",
      nowIso: "2027-01-02T12:00:00.000+05:30",
    });
    assert.equal(jan01.summary.totalSalesPaise, 7500);
    assert.equal(jan01.summary.completedOrdersCount, 1);
    assert.equal(jan01.summary.chaatSalesPaise, 3000);
    assert.equal(jan01.summary.coolDrinksSalesPaise, 4000);
    assert.equal(jan01.summary.totalParcelChargePaise, 500);

    // 2. Weekly report for week Mon Dec 28 2026 – Sun Jan 03 2027 -> o1 + o2 + o3 = ₹270
    const wk = await boundaryRepo.getSalesReport({
      period: "weekly",
      date: "2026-12-31",
      nowIso: "2027-01-02T12:00:00.000+05:30",
    });
    assert.equal(wk.fromDate, "2026-12-28");
    assert.equal(wk.toDate, "2027-01-03");
    assert.equal(wk.summary.totalSalesPaise, 9000 + 10500 + 7500);
    assert.equal(wk.summary.completedOrdersCount, 3);
    assert.equal(wk.dailyBreakdown.length, 7);
    assert.equal(
      wk.dailyBreakdown.reduce((acc, d) => acc + d.totalSalesPaise, 0),
      wk.summary.totalSalesPaise
    );
    // Top item sold by quantity: Pani Puri (2+1=3), Masala Puri (3), Cola (1+2=3) -> total items = 9
    assert.equal(wk.summary.totalItemsSold, 9);

    // 3. Monthly report for Jan 2027 vs Dec 2026
    const janMonth = await boundaryRepo.getSalesReport({
      period: "monthly",
      month: "2027-01",
      nowIso: "2027-01-02T12:00:00.000+05:30",
    });
    assert.equal(janMonth.summary.totalSalesPaise, 7500);
    assert.equal(janMonth.comparison?.previousSalesPaise, 19500);
    assert.equal(janMonth.comparison?.differencePaise, -12000);
    assert.equal(janMonth.dailyBreakdown.length, 31);

    // 5. Calendar reconciliation vs daily reports (Dec 2026)
    const decCal = await boundaryRepo.getSalesCalendar("2026-12", "2027-01-02T12:00:00.000+05:30");
    assert.equal(decCal.days.length, 31);
    assert.equal(decCal.totalSalesPaise, 19500);
    assert.equal(decCal.totalCompletedOrders, 2);
    assert.equal(decCal.days.find((d) => d.dateIst === "2026-12-29")?.totalSalesPaise, 9000);
    assert.equal(decCal.days.find((d) => d.dateIst === "2026-12-30")?.totalSalesPaise, 10500);
    assert.equal(decCal.days.find((d) => d.dateIst === "2026-12-31")?.totalSalesPaise, 0);

    // 4. Custom range report + validation error checks
    const customRep = await boundaryRepo.getSalesReport({
      period: "custom",
      fromDate: "2026-12-29",
      toDate: "2026-12-30",
      nowIso: "2027-01-02T12:00:00.000+05:30",
    });
    assert.equal(customRep.summary.totalSalesPaise, 19500);
    assert.equal(customRep.comparison, null);

    await assert.rejects(
      () =>
        boundaryRepo.getSalesReport({
          period: "custom",
          fromDate: "2026-12-31",
          toDate: "2026-12-01",
        }),
      (err) => isAppError(err) && err.code === "INVALID_DATE_RANGE"
    );
    await assert.rejects(
      () =>
        boundaryRepo.getSalesReport({
          period: "custom",
          fromDate: "2026-02-29", // 2026 is not a leap year
          toDate: "2026-03-01",
        }),
      (err) => isAppError(err) && err.code === "INVALID_DATE_RANGE"
    );

    // 9 & 10. Reopen Ord 1 -> reversed from Dec 29; Re-complete under NEW timestamp (Jan 02 IST) -> moves to Jan 02!
    await boundaryRepo.reopenCompletedOrder({
      orderId: o1.order.id,
      idempotencyKey: "p8-reopen-o1",
    });
    boundaryRepo
      .getRawConnectionForTests()
      .prepare("UPDATE orders SET reopened_at = ?, pending_deadline_at = ? WHERE id = ?")
      .run(
        new Date("2027-01-02T10:30:00.000+05:30").toISOString(),
        new Date("2027-01-03T00:00:00.000+05:30").toISOString(),
        o1.order.id
      );
    const dec29AfterReopen = await boundaryRepo.getSalesReport({
      period: "daily",
      date: "2026-12-29",
      nowIso: "2027-01-02T12:00:00.000+05:30",
    });
    assert.equal(dec29AfterReopen.summary.totalSalesPaise, 0);
    assert.equal(dec29AfterReopen.summary.completedOrdersCount, 0);

    await boundaryRepo.completePendingOrder({
      orderId: o1.order.id,
      idempotencyKey: "p8-recomp-o1",
    });
    boundaryRepo
      .getRawConnectionForTests()
      .prepare("UPDATE orders SET completed_at = ? WHERE id = ?")
      .run(new Date("2027-01-02T11:00:00.000+05:30").toISOString(), o1.order.id);

    const dec29AfterMove = await boundaryRepo.getSalesReport({
      period: "daily",
      date: "2026-12-29",
      nowIso: "2027-01-02T12:00:00.000+05:30",
    });
    const jan02AfterMove = await boundaryRepo.getSalesReport({
      period: "daily",
      date: "2027-01-02",
      nowIso: "2027-01-02T12:00:00.000+05:30",
    });
    assert.equal(dec29AfterMove.summary.totalSalesPaise, 0);
    assert.equal(jan02AfterMove.summary.totalSalesPaise, 9000);
    assert.equal(jan02AfterMove.summary.completedOrdersCount, 1);
  });

  it("11-13. Verifies Order History filters/search and valid PDF + multi-sheet Excel exports", async () => {
    const paniPuri = (await repo.listMenuItems({ category: "chaat_center", search: "Pani Puri" }))[0];
    const cola = (await repo.listCoolDrinkStock({ search: "Cola 500 ML" }))[0];
    assert.ok(paniPuri && cola);

    await repo.receiveCoolDrinkStock({
      menuItemId: cola.menuItemId,
      quantityAdded: 20,
      idempotencyKey: "p8h-recv-cola",
    });

    const pOrd = await repo.createPendingOrder({
      items: [
        { menuItemId: paniPuri.id, quantity: 2, orderType: "parcel" },
        { menuItemId: cola.menuItemId, quantity: 1, orderType: "dine_in" },
      ],
      idempotencyKey: "p8h-pending",
    });

    const cOrd = await repo.createPendingOrder({
      items: [{ menuItemId: cola.menuItemId, quantity: 3, orderType: "parcel" }],
      idempotencyKey: "p8h-comp-ord",
    });
    await repo.completePendingOrder({ orderId: cOrd.order.id, idempotencyKey: "p8h-comp" });

    const xOrd = await repo.createPendingOrder({
      items: [{ menuItemId: paniPuri.id, quantity: 1, orderType: "dine_in" }],
      idempotencyKey: "p8h-canc-ord",
    });
    await repo.cancelPendingOrder({
      orderId: xOrd.order.id,
      idempotencyKey: "p8h-canc",
      cancellationType: "manual",
    });

    // Search & filter checks
    const allHist = await repo.searchOrderHistory({ status: "all", page: 1, pageSize: 25 });
    assert.equal(allHist.totalCount, 3);
    assert.equal(allHist.summary.pending, 1);
    assert.equal(allHist.summary.completed, 1);
    assert.equal(allHist.summary.cancelled, 1);
    assert.equal(allHist.summary.completedSalesPaise, cOrd.order.totalPaise);

    const exactSearch = await repo.searchOrderHistory({
      orderNumber: cOrd.order.orderNumber,
      status: "all",
    });
    assert.equal(exactSearch.orders.length, 1);
    assert.equal(exactSearch.orders[0].id, cOrd.order.id);

    const cancOnly = await repo.searchOrderHistory({ status: "cancelled" });
    assert.equal(cancOnly.orders.length, 1);
    assert.equal(cancOnly.orders[0].id, xOrd.order.id);
    assert.equal(cancOnly.summary.completedSalesPaise, 0);

    // Pagination check
    const paged = await repo.searchOrderHistory({ page: 2, pageSize: 2 });
    assert.equal(paged.totalPages, 2);
    assert.equal(paged.orders.length, 1);

    // PDF Exports check (Sales Report PDF & Order History PDF)
    const todayRep = await repo.getSalesReport({ period: "daily" });
    const salesPdf = generateSalesReportPdf(todayRep);
    const salesPdfParsed = extractPdfStreamsText(salesPdf);
    assert.ok(salesPdfParsed.text.includes("SALES REPORT"));
    assert.ok(salesPdfParsed.text.includes("TIRUPATI CHAAT CENTRE"));
    assert.ok(salesPdfParsed.text.includes("Cola 500 ML"));
    assert.ok(salesPdfParsed.text.includes("60"));

    const histPdf = generateOrderHistoryPdf(allHist.orders, {
      filterDescription: "Status: ALL",
      summary: allHist.summary,
    });
    const histPdfParsed = extractPdfStreamsText(histPdf);
    assert.ok(histPdfParsed.text.includes("COMPLETE ORDER HISTORY"));
    assert.ok(histPdfParsed.text.includes(pOrd.order.orderNumber));
    assert.ok(histPdfParsed.text.includes(cOrd.order.orderNumber));
    assert.ok(histPdfParsed.text.includes(xOrd.order.orderNumber));
    assert.ok(histPdfParsed.text.includes("Excluded"));
    assert.ok(histPdfParsed.text.includes("Cancelled (Manual)"));

    // Excel Exports check (.xlsx OOXML multi-sheet parsing)
    const salesXlsx = generateSalesReportExcel(todayRep);
    const salesZip = unzipEntriesForTest(salesXlsx);
    assert.ok(salesZip.has("[Content_Types].xml"));
    assert.ok(salesZip.has("xl/workbook.xml"));
    assert.ok(salesZip.has("xl/styles.xml"));
    const wbXml = salesZip.get("xl/workbook.xml") ?? "";
    assert.ok(wbXml.includes('name="Summary"'));
    assert.ok(wbXml.includes('name="Item Sales"'));
    assert.ok(wbXml.includes('name="Daily Breakdown"'));
    assert.ok((salesZip.get("xl/worksheets/sheet2.xml") ?? "").includes("Cola 500 ML"));

    const histXlsx = generateOrderHistoryExcel(allHist.orders, {
      filterDescription: "Status: ALL",
      summary: allHist.summary,
    });
    const histZip = unzipEntriesForTest(histXlsx);
    const histWb = histZip.get("xl/workbook.xml") ?? "";
    assert.ok(histWb.includes('name="Summary"'));
    assert.ok(histWb.includes('name="Orders"'));
    assert.ok(histWb.includes('name="Order Items"'));
    const ordersSheetXml = histZip.get("xl/worksheets/sheet2.xml") ?? "";
    assert.ok(ordersSheetXml.includes(pOrd.order.orderNumber));
    assert.ok(ordersSheetXml.includes(cOrd.order.orderNumber));
    assert.ok(ordersSheetXml.includes(xOrd.order.orderNumber));
    assert.ok(ordersSheetXml.includes("No (Excluded)"));
    assert.ok(ordersSheetXml.includes("Yes"));
  });
});
