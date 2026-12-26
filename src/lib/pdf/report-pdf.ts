import { CATEGORY_LABEL_MAP } from "@/config/initial-menu";
import { getConfiguredShopBranding, type ResolvedShopBranding } from "@/config/shop";
import { formatIstShortDate } from "@/lib/date/ist";
import type {
  OrderHistoryStatusCounts,
  OrderRecord,
  SalesReportData,
} from "@/lib/db/types";
import { formatIstReceiptTimestamp, formatReceiptCurrency } from "@/lib/orders/receipt";
import {
  measureTextWidth,
  pushCenteredTextOp,
  pushRectOp,
  pushRightTextOp,
  pushRuleOp,
  pushTextOp,
  pushImageLogoOp,
  serializePdfDocument,
  wrapText,
  type PdfPageCanvas,
  type SerializedPdfPage,
} from "@/lib/pdf/pdf-core";

export function getSalesReportFilename(
  report: SalesReportData,
  ext: "pdf" | "xlsx"
): string {
  const safeRange =
    report.fromDate === report.toDate
      ? report.fromDate
      : `${report.fromDate}_to_${report.toDate}`;
  return `Sales-Report-${report.period}-${safeRange}.${ext}`;
}

export function getOrderHistoryExportFilename(
  status: string,
  fromDate: string | undefined,
  toDate: string | undefined,
  ext: "pdf" | "xlsx"
): string {
  const parts = ["Order-History", status || "all"];
  if (fromDate) parts.push(fromDate);
  if (toDate && toDate !== fromDate) parts.push("to", toDate);
  const safe = parts.join("-").replace(/[^A-Za-z0-9_-]/g, "");
  return `${safe}.${ext}`;
}

function finalizeDocumentPages(
  canvases: PdfPageCanvas[],
  width: number,
  height: number,
  marginX: number,
  footerLabel: string
): SerializedPdfPage[] {
  const totalPages = canvases.length;
  return canvases.map((canvas, idx) => {
    pushRuleOp(canvas, marginX, width - marginX, height - 30, false, [0.8, 0.8, 0.84], 0.5);
    pushTextOp(canvas, footerLabel, marginX, height - 16, 7.5, { rgb: [0.45, 0.45, 0.5] });
    pushRightTextOp(
      canvas,
      `Page ${idx + 1} of ${totalPages}`,
      width - marginX,
      height - 16,
      7.5,
      { bold: true, rgb: [0.38, 0.38, 0.42] }
    );
    return {
      width,
      height,
      streamContent: canvas.ops.map((op) => op.render(height)).join("\n"),
    };
  });
}

function drawDocumentBrandHeader(
  page: PdfPageCanvas,
  pageWidth: number,
  marginX: number,
  title: string,
  subtitleLine: string,
  generatedAtIso: string,
  shop: ResolvedShopBranding
) {
  const rightEdge = pageWidth - marginX;
  pushImageLogoOp(page, marginX + 18, page.cursorTop + 18, 36);

  pushTextOp(page, shop.name.toUpperCase(), marginX + 44, page.cursorTop + 13, 13, {
    bold: true,
    rgb: [0.09, 0.09, 0.11],
  });
  pushTextOp(
    page,
    `${shop.subtitle}  •  ${shop.address}  •  ${shop.contactNumber}`,
    marginX + 44,
    page.cursorTop + 25,
    8,
    { rgb: [0.36, 0.36, 0.42] }
  );

  pushRightTextOp(page, title, rightEdge, page.cursorTop + 13, 12, {
    bold: true,
    rgb: [0.71, 0.33, 0.04],
  });
  pushRightTextOp(
    page,
    `Generated: ${formatIstReceiptTimestamp(generatedAtIso) ?? generatedAtIso}`,
    rightEdge,
    page.cursorTop + 25,
    7.8,
    { rgb: [0.38, 0.38, 0.42] }
  );

  page.cursorTop += 42;
  pushRectOp(page, marginX, page.cursorTop, pageWidth - marginX * 2, 20, {
    fillRgb: [0.98, 0.96, 0.9],
    strokeRgb: [0.85, 0.47, 0.02],
    lineWidth: 0.6,
  });
  pushTextOp(page, subtitleLine, marginX + 8, page.cursorTop + 13, 8.5, {
    bold: true,
    rgb: [0.35, 0.2, 0.04],
  });
  page.cursorTop += 28;
}

/**
 * Generates an A4 Portrait Sales Report PDF covering summary metrics,
 * previous-period comparisons, item-wise sales ranking, and daily breakdown.
 */
export function generateSalesReportPdf(
  report: SalesReportData,
  brandingOverride?: Partial<ResolvedShopBranding>
): Buffer {
  const PAGE_W = 595.28;
  const PAGE_H = 841.89;
  const MARGIN_X = 34;
  const CONTENT_W = PAGE_W - MARGIN_X * 2;
  const RIGHT_EDGE = PAGE_W - MARGIN_X;
  const BOTTOM_LIMIT = PAGE_H - 44;

  const shop: ResolvedShopBranding = {
    ...getConfiguredShopBranding(),
    ...brandingOverride,
  };

  const pages: PdfPageCanvas[] = [{ cursorTop: 26, ops: [] }];
  const currentPage = () => pages[pages.length - 1];

  const startNewPage = () => {
    const next: PdfPageCanvas = { cursorTop: 26, ops: [] };
    pages.push(next);
    pushTextOp(
      next,
      `${shop.name} — ${report.label} (Continued)`,
      MARGIN_X,
      next.cursorTop + 10,
      9,
      { bold: true, rgb: [0.35, 0.35, 0.4] }
    );
    next.cursorTop += 18;
    pushRuleOp(next, MARGIN_X, RIGHT_EDGE, next.cursorTop, false, [0.8, 0.8, 0.84], 0.6);
    next.cursorTop += 10;
    return next;
  };

  const ensureSpace = (needed: number, onNewPage?: () => void) => {
    if (currentPage().cursorTop + needed > BOTTOM_LIMIT) {
      startNewPage();
      onNewPage?.();
    }
  };

  drawDocumentBrandHeader(
    currentPage(),
    PAGE_W,
    MARGIN_X,
    "SALES REPORT",
    `${report.label}  (${formatIstShortDate(report.fromDate)} to ${formatIstShortDate(report.toDate)} IST)  •  Completed Orders Only`,
    report.generatedAt,
    shop
  );

  // --- SUMMARY GRID ---
  const p0 = currentPage();
  const boxH = report.comparison ? 104 : 74;
  pushRectOp(p0, MARGIN_X, p0.cursorTop, CONTENT_W, boxH, {
    fillRgb: [0.97, 0.98, 0.99],
    strokeRgb: [0.82, 0.84, 0.88],
    lineWidth: 0.7,
  });

  const colW = CONTENT_W / 4;
  const drawKpi = (colIdx: number, rowOffsetY: number, label: string, val: string, accent = false) => {
    const x = MARGIN_X + colIdx * colW + 10;
    pushTextOp(p0, label, x, p0.cursorTop + rowOffsetY + 11, 7.5, { rgb: [0.42, 0.44, 0.48] });
    pushTextOp(p0, val, x, p0.cursorTop + rowOffsetY + 24, 11, {
      bold: true,
      rgb: accent ? [0.71, 0.33, 0.04] : [0.1, 0.11, 0.14],
    });
  };

  drawKpi(0, 4, "Total Sales (Completed)", formatReceiptCurrency(report.summary.totalSalesPaise), true);
  drawKpi(1, 4, "Completed Orders", String(report.summary.completedOrdersCount));
  drawKpi(2, 4, "Total Items Sold", String(report.summary.totalItemsSold));
  drawKpi(3, 4, "Avg Order Value", formatReceiptCurrency(report.summary.averageCompletedOrderPaise));

  drawKpi(0, 38, "Chaat Center Sales (incl. parcel)", formatReceiptCurrency(report.summary.totalSalesPaise - report.summary.coolDrinksSalesPaise));
  drawKpi(1, 38, "Cool Drinks Sales", formatReceiptCurrency(report.summary.coolDrinksSalesPaise));
  drawKpi(2, 38, "Cash Sales", formatReceiptCurrency(report.summary.cashSalesPaise ?? 0));
  drawKpi(3, 38, "PhonePe Sales", formatReceiptCurrency(report.summary.phonePeSalesPaise ?? 0));

  if (report.comparison) {
    const cmp = report.comparison;
    const diffPrefix = cmp.differencePaise > 0 ? "+" : cmp.differencePaise < 0 ? "-" : "";
    const diffAbs = formatReceiptCurrency(Math.abs(cmp.differencePaise));
    const cmpLine =
      `${cmp.previousLabel}: ${formatReceiptCurrency(cmp.previousSalesPaise)}   |   ` +
      `Change: ${diffPrefix}${diffAbs} (${cmp.percentageLabel})`;
    pushRuleOp(p0, MARGIN_X + 8, RIGHT_EDGE - 8, p0.cursorTop + 75, true, [0.8, 0.82, 0.86], 0.5);
    pushTextOp(p0, cmpLine, MARGIN_X + 10, p0.cursorTop + 92, 8.2, {
      bold: true,
      rgb: cmp.direction === "down" ? [0.72, 0.11, 0.11] : [0.06, 0.45, 0.22],
    });
  }

  p0.cursorTop += boxH + 18;

  // --- CASH & PHONEPE SALES BY CATEGORY TABLE ---
  const cashChaat = report.summary.cashChaatSalesPaise ?? 0;
  const cashDrinks = report.summary.cashCoolDrinksSalesPaise ?? 0;
  const phonePeChaat = report.summary.phonePeChaatSalesPaise ?? 0;
  const phonePeDrinks = report.summary.phonePeCoolDrinksSalesPaise ?? 0;
  const totalCash = report.summary.cashSalesPaise ?? cashChaat + cashDrinks;
  const totalPhonePe = report.summary.phonePeSalesPaise ?? phonePeChaat + phonePeDrinks;
  const grandTotal = report.summary.totalSalesPaise;

  const drawPaymentCategorySection = () => {
    const p = currentPage();
    pushTextOp(p, "CASH & PHONEPE SALES BY CATEGORY", MARGIN_X, p.cursorTop + 10, 9.5, {
      bold: true,
      rgb: [0.1, 0.1, 0.14],
    });
    p.cursorTop += 16;

    // Table header: Payment Method | Chaat Sales | Cool Drinks
    pushRectOp(p, MARGIN_X, p.cursorTop, CONTENT_W, 20, {
      fillRgb: [0.95, 0.95, 0.97],
      strokeRgb: [0.82, 0.82, 0.86],
      lineWidth: 0.5,
    });
    pushTextOp(p, "Payment Method", MARGIN_X + 10, p.cursorTop + 13, 8, { bold: true });
    pushRightTextOp(p, "Chaat Sales (incl. parcel)", MARGIN_X + 365, p.cursorTop + 13, 8, {
      bold: true,
    });
    pushRightTextOp(p, "Cool Drinks", RIGHT_EDGE - 10, p.cursorTop + 13, 8, { bold: true });
    p.cursorTop += 20;

    // Row 1: Cash Sales
    pushRectOp(p, MARGIN_X, p.cursorTop, CONTENT_W, 20, {
      fillRgb: [1, 1, 1],
      strokeRgb: [0.88, 0.88, 0.91],
      lineWidth: 0.4,
    });
    pushTextOp(p, "Cash Sales", MARGIN_X + 10, p.cursorTop + 13, 8.2, { bold: true });
    pushRightTextOp(p, formatReceiptCurrency(cashChaat), MARGIN_X + 365, p.cursorTop + 13, 8.2, {
      bold: true,
    });
    pushRightTextOp(p, formatReceiptCurrency(cashDrinks), RIGHT_EDGE - 10, p.cursorTop + 13, 8.2, {
      bold: true,
    });
    p.cursorTop += 20;

    // Row 2: PhonePe Sales
    pushRectOp(p, MARGIN_X, p.cursorTop, CONTENT_W, 20, {
      fillRgb: [0.985, 0.985, 0.99],
      strokeRgb: [0.88, 0.88, 0.91],
      lineWidth: 0.4,
    });
    pushTextOp(p, "PhonePe Sales", MARGIN_X + 10, p.cursorTop + 13, 8.2, { bold: true });
    pushRightTextOp(p, formatReceiptCurrency(phonePeChaat), MARGIN_X + 365, p.cursorTop + 13, 8.2, {
      bold: true,
    });
    pushRightTextOp(
      p,
      formatReceiptCurrency(phonePeDrinks),
      RIGHT_EDGE - 10,
      p.cursorTop + 13,
      8.2,
      { bold: true }
    );
    p.cursorTop += 28;

    // Separate totals summary block at bottom of the table
    const tBoxW = (CONTENT_W - 16) / 3;
    const drawTotalCard = (idx: number, label: string, val: string, accent = false) => {
      const x = MARGIN_X + idx * (tBoxW + 8);
      pushRectOp(p, x, p.cursorTop, tBoxW, 38, {
        fillRgb: accent ? [0.98, 0.95, 0.89] : [0.97, 0.98, 0.99],
        strokeRgb: accent ? [0.85, 0.47, 0.02] : [0.82, 0.84, 0.88],
        lineWidth: accent ? 0.7 : 0.5,
      });
      pushTextOp(p, label, x + 10, p.cursorTop + 13, 7.5, {
        bold: true,
        rgb: accent ? [0.71, 0.33, 0.04] : [0.42, 0.44, 0.48],
      });
      pushTextOp(p, val, x + 10, p.cursorTop + 28, 10.5, {
        bold: true,
        rgb: accent ? [0.71, 0.33, 0.04] : [0.1, 0.11, 0.14],
      });
    };

    drawTotalCard(0, "Total Cash", formatReceiptCurrency(totalCash));
    drawTotalCard(1, "Total PhonePe", formatReceiptCurrency(totalPhonePe));
    drawTotalCard(2, "Total Sales", formatReceiptCurrency(grandTotal), true);
    p.cursorTop += 52;
  };

  ensureSpace(130);
  drawPaymentCategorySection();

  // --- ITEM-WISE SALES TABLE ---
  const drawItemTableHeader = () => {
    const p = currentPage();
    pushTextOp(p, "ITEM-WISE SALES (SORTED BY QUANTITY SOLD)", MARGIN_X, p.cursorTop + 10, 9.5, {
      bold: true,
      rgb: [0.1, 0.1, 0.14],
    });
    p.cursorTop += 16;

    pushRectOp(p, MARGIN_X, p.cursorTop, CONTENT_W, 20, {
      fillRgb: [0.95, 0.95, 0.97],
      strokeRgb: [0.82, 0.82, 0.86],
      lineWidth: 0.5,
    });
    pushTextOp(p, "#", MARGIN_X + 6, p.cursorTop + 13, 8, { bold: true });
    pushTextOp(p, "Item Name", MARGIN_X + 30, p.cursorTop + 13, 8, { bold: true });
    pushTextOp(p, "Category", MARGIN_X + 275, p.cursorTop + 13, 8, { bold: true });
    pushRightTextOp(p, "Qty Sold", MARGIN_X + 415, p.cursorTop + 13, 8, { bold: true });
    pushRightTextOp(p, "Item Sales (INR)", RIGHT_EDGE - 8, p.cursorTop + 13, 8, { bold: true });
    p.cursorTop += 22;
  };

  drawItemTableHeader();

  if (report.itemBreakdown.length === 0) {
    const p = currentPage();
    pushTextOp(
      p,
      "No completed orders recorded in this reporting period.",
      MARGIN_X + 8,
      p.cursorTop + 14,
      8.5,
      { rgb: [0.45, 0.45, 0.5] }
    );
    p.cursorTop += 26;
  } else {
    report.itemBreakdown.forEach((item, idx) => {
      const nameLines = wrapText(item.itemName, 230, 8.2);
      const rowH = Math.max(18, nameLines.length * 10 + 8);
      ensureSpace(rowH + 6, drawItemTableHeader);

      const p = currentPage();
      if (idx % 2 === 1) {
        pushRectOp(p, MARGIN_X, p.cursorTop, CONTENT_W, rowH, {
          fillRgb: [0.985, 0.985, 0.99],
        });
      }
      pushTextOp(p, String(idx + 1), MARGIN_X + 6, p.cursorTop + 12, 8, {
        rgb: [0.4, 0.4, 0.46],
      });
      nameLines.forEach((line, lIdx) => {
        pushTextOp(p, line, MARGIN_X + 30, p.cursorTop + 12 + lIdx * 10, 8.2, { bold: true });
      });
      pushTextOp(p, CATEGORY_LABEL_MAP[item.category], MARGIN_X + 275, p.cursorTop + 12, 8, {
        rgb: [0.35, 0.35, 0.42],
      });
      pushRightTextOp(p, String(item.quantitySold), MARGIN_X + 415, p.cursorTop + 12, 8.2, {
        bold: true,
      });
      pushRightTextOp(
        p,
        formatReceiptCurrency(item.totalSalesPaise),
        RIGHT_EDGE - 8,
        p.cursorTop + 12,
        8.2,
        { bold: true }
      );
      p.cursorTop += rowH;
    });

    ensureSpace(26);
    const pTot = currentPage();
    pushRectOp(pTot, MARGIN_X, pTot.cursorTop, CONTENT_W, 22, {
      fillRgb: [0.94, 0.95, 0.96],
      strokeRgb: [0.75, 0.77, 0.8],
      lineWidth: 0.6,
    });
    pushTextOp(pTot, "Total Items & Item Revenue", MARGIN_X + 8, pTot.cursorTop + 14, 8.5, {
      bold: true,
    });
    pushRightTextOp(
      pTot,
      String(report.summary.totalItemsSold),
      MARGIN_X + 415,
      pTot.cursorTop + 14,
      8.5,
      { bold: true }
    );
    pushRightTextOp(
      pTot,
      formatReceiptCurrency(report.summary.totalSalesPaise - report.summary.totalParcelChargePaise),
      RIGHT_EDGE - 8,
      pTot.cursorTop + 14,
      8.5,
      { bold: true }
    );
    pTot.cursorTop += 34;
  }

  // --- DAILY BREAKDOWN TABLE (Weekly / Monthly / Custom or multi-day ranges) ---
  if (report.period !== "daily" || report.dailyBreakdown.length > 1) {
    const drawDailyHeader = () => {
      const p = currentPage();
      pushTextOp(p, "DAILY BREAKDOWN (ASIA/KOLKATA)", MARGIN_X, p.cursorTop + 10, 9.5, {
        bold: true,
        rgb: [0.1, 0.1, 0.14],
      });
      p.cursorTop += 16;
      pushRectOp(p, MARGIN_X, p.cursorTop, CONTENT_W, 20, {
        fillRgb: [0.95, 0.95, 0.97],
        strokeRgb: [0.82, 0.82, 0.86],
        lineWidth: 0.5,
      });
      pushTextOp(p, "Date (IST)", MARGIN_X + 8, p.cursorTop + 13, 8, { bold: true });
      pushRightTextOp(p, "Completed Orders", MARGIN_X + 335, p.cursorTop + 13, 8, { bold: true });
      pushRightTextOp(p, "Total Sales (incl. Parcel)", RIGHT_EDGE - 8, p.cursorTop + 13, 8, {
        bold: true,
      });
      p.cursorTop += 22;
    };

    ensureSpace(64);
    drawDailyHeader();

    report.dailyBreakdown.forEach((day, idx) => {
      ensureSpace(20, drawDailyHeader);
      const p = currentPage();
      if (idx % 2 === 1) {
        pushRectOp(p, MARGIN_X, p.cursorTop, CONTENT_W, 18, { fillRgb: [0.985, 0.985, 0.99] });
      }
      pushTextOp(
        p,
        `${formatIstShortDate(day.dateIst)} (${day.dateIst})`,
        MARGIN_X + 8,
        p.cursorTop + 12,
        8.2
      );
      pushRightTextOp(
        p,
        String(day.completedOrdersCount),
        MARGIN_X + 335,
        p.cursorTop + 12,
        8.2
      );
      pushRightTextOp(
        p,
        formatReceiptCurrency(day.totalSalesPaise),
        RIGHT_EDGE - 8,
        p.cursorTop + 12,
        8.2,
        { bold: day.totalSalesPaise > 0 }
      );
      p.cursorTop += 18;
    });

    ensureSpace(26);
    const pFin = currentPage();
    pushRectOp(pFin, MARGIN_X, pFin.cursorTop, CONTENT_W, 22, {
      fillRgb: [0.94, 0.95, 0.96],
      strokeRgb: [0.75, 0.77, 0.8],
      lineWidth: 0.6,
    });
    pushTextOp(pFin, "Period Total", MARGIN_X + 8, pFin.cursorTop + 14, 8.5, { bold: true });
    pushRightTextOp(
      pFin,
      String(report.summary.completedOrdersCount),
      MARGIN_X + 335,
      pFin.cursorTop + 14,
      8.5,
      { bold: true }
    );
    pushRightTextOp(
      pFin,
      formatReceiptCurrency(report.summary.totalSalesPaise),
      RIGHT_EDGE - 8,
      pFin.cursorTop + 14,
      8.5,
      { bold: true, rgb: [0.71, 0.33, 0.04] }
    );
    pFin.cursorTop += 28;
  }

  const finalized = finalizeDocumentPages(
    pages,
    PAGE_W,
    PAGE_H,
    MARGIN_X,
    `${shop.name} • Completed Sales Only • Asia/Kolkata (IST)`
  );
  return serializePdfDocument(finalized, `${report.label} - ${shop.name}`);
}

/**
 * Generates an A4 Landscape Complete Order History Ledger PDF
 * including Pending, Completed, and Cancelled orders cleanly distinguished.
 */
export function generateOrderHistoryPdf(
  orders: OrderRecord[],
  meta: {
    filterDescription: string;
    summary: OrderHistoryStatusCounts;
    generatedAtIso?: string;
  },
  brandingOverride?: Partial<ResolvedShopBranding>
): Buffer {
  const PAGE_W = 841.89; // A4 Landscape
  const PAGE_H = 595.28;
  const MARGIN_X = 28;
  const CONTENT_W = PAGE_W - MARGIN_X * 2;
  const RIGHT_EDGE = PAGE_W - MARGIN_X;
  const BOTTOM_LIMIT = PAGE_H - 42;
  const generatedAt = meta.generatedAtIso ?? new Date().toISOString();

  const shop: ResolvedShopBranding = {
    ...getConfiguredShopBranding(),
    ...brandingOverride,
  };

  const pages: PdfPageCanvas[] = [{ cursorTop: 22, ops: [] }];
  const currentPage = () => pages[pages.length - 1];

  const drawLedgerTableHeader = () => {
    const p = currentPage();
    pushRectOp(p, MARGIN_X, p.cursorTop, CONTENT_W, 20, {
      fillRgb: [0.95, 0.95, 0.97],
      strokeRgb: [0.8, 0.82, 0.86],
      lineWidth: 0.6,
    });
    pushTextOp(p, "Order Number", MARGIN_X + 6, p.cursorTop + 13, 7.8, { bold: true });
    pushTextOp(p, "Status", MARGIN_X + 108, p.cursorTop + 13, 7.8, { bold: true });
    pushTextOp(p, "Created (IST)", MARGIN_X + 190, p.cursorTop + 13, 7.8, { bold: true });
    pushTextOp(p, "Completed (IST)", MARGIN_X + 292, p.cursorTop + 13, 7.8, { bold: true });
    pushTextOp(p, "Items (Qty x Item • Type • Unit Price = Subtotal)", MARGIN_X + 394, p.cursorTop + 13, 7.8, { bold: true });
    pushRightTextOp(p, "Parcel", MARGIN_X + 712, p.cursorTop + 13, 7.8, { bold: true });
    pushRightTextOp(p, "Order Total", RIGHT_EDGE - 6, p.cursorTop + 13, 7.8, { bold: true });
    p.cursorTop += 22;
  };

  const ensureSpace = (needed: number) => {
    if (currentPage().cursorTop + needed > BOTTOM_LIMIT) {
      const next: PdfPageCanvas = { cursorTop: 22, ops: [] };
      pages.push(next);
      pushTextOp(
        next,
        `${shop.name} — Order History Ledger (Continued)`,
        MARGIN_X,
        next.cursorTop + 10,
        9,
        { bold: true, rgb: [0.35, 0.35, 0.4] }
      );
      next.cursorTop += 18;
      drawLedgerTableHeader();
    }
  };

  drawDocumentBrandHeader(
    currentPage(),
    PAGE_W,
    MARGIN_X,
    "COMPLETE ORDER HISTORY",
    meta.filterDescription,
    generatedAt,
    shop
  );

  // Summary strip showing Completed Sales vs Excluded non-completed counts
  const p0 = currentPage();
  pushRectOp(p0, MARGIN_X, p0.cursorTop, CONTENT_W, 24, {
    fillRgb: [0.96, 0.97, 0.99],
    strokeRgb: [0.82, 0.84, 0.88],
    lineWidth: 0.6,
  });
  pushTextOp(
    p0,
    `Matching Orders: ${meta.summary.all}   |   Completed: ${meta.summary.completed} (Sales: ${formatReceiptCurrency(meta.summary.completedSalesPaise)})   |   Pending: ${meta.summary.pending} (Excluded)   |   Cancelled: ${meta.summary.cancelled} (Excluded)`,
    MARGIN_X + 10,
    p0.cursorTop + 15,
    8.2,
    { bold: true }
  );
  p0.cursorTop += 32;

  drawLedgerTableHeader();

  if (orders.length === 0) {
    const p = currentPage();
    pushTextOp(p, "No orders match the selected filters.", MARGIN_X + 8, p.cursorTop + 16, 8.5, {
      rgb: [0.45, 0.45, 0.5],
    });
    p.cursorTop += 26;
  } else {
    orders.forEach((order, idx) => {
      const itemSublines: string[] = [];
      for (const item of order.items) {
        const typeLabel = item.orderType === "parcel" ? "Parcel" : "Dine-in";
        const rawLine = `${item.quantity} x ${item.itemNameSnapshot} [${typeLabel}] @ ${formatReceiptCurrency(item.unitPricePaiseSnapshot)} = ${formatReceiptCurrency(item.lineTotalPaise)}`;
        for (const wrapped of wrapText(rawLine, 260, 7.3)) {
          itemSublines.push(wrapped);
        }
      }
      if (itemSublines.length === 0) itemSublines.push("No items");

      const rowH = Math.max(24, itemSublines.length * 9.5 + 10);
      ensureSpace(rowH + 4);

      const p = currentPage();
      if (idx % 2 === 1) {
        pushRectOp(p, MARGIN_X, p.cursorTop, CONTENT_W, rowH, { fillRgb: [0.985, 0.985, 0.99] });
      }

      const statusLabel =
        order.status === "completed"
          ? "Completed"
          : order.status === "cancelled"
            ? `Cancelled (${order.cancellationType === "automatic" ? "Auto" : "Manual"})`
            : order.reopenedAt
              ? "Pending (Reop)"
              : "Pending";
      const statusRgb: [number, number, number] =
        order.status === "completed"
          ? [0.06, 0.48, 0.25]
          : order.status === "cancelled"
            ? [0.72, 0.11, 0.11]
            : [0.72, 0.42, 0.02];

      const createdStr = (formatIstReceiptTimestamp(order.createdAt) ?? order.createdAt).replace(" IST", "");
      const completedStr = order.completedAt
        ? (formatIstReceiptTimestamp(order.completedAt) ?? order.completedAt).replace(" IST", "")
        : "—";

      pushTextOp(p, order.orderNumber, MARGIN_X + 6, p.cursorTop + 12, 7.6, { bold: true });
      pushTextOp(p, statusLabel, MARGIN_X + 108, p.cursorTop + 12, 7.4, {
        bold: true,
        rgb: statusRgb,
      });
      pushTextOp(p, createdStr, MARGIN_X + 190, p.cursorTop + 12, 7.2, {
        rgb: [0.3, 0.3, 0.35],
      });
      pushTextOp(p, completedStr, MARGIN_X + 292, p.cursorTop + 12, 7.2, {
        rgb: [0.3, 0.3, 0.35],
      });

      itemSublines.forEach((sub, sIdx) => {
        pushTextOp(p, sub, MARGIN_X + 394, p.cursorTop + 11.5 + sIdx * 9.5, 7.3, {
          rgb: [0.15, 0.15, 0.18],
        });
      });

      pushRightTextOp(
        p,
        formatReceiptCurrency(order.parcelChargePaise),
        MARGIN_X + 712,
        p.cursorTop + 12,
        7.6
      );
      pushRightTextOp(
        p,
        formatReceiptCurrency(order.totalPaise),
        RIGHT_EDGE - 6,
        p.cursorTop + 12,
        8,
        {
          bold: true,
          rgb: order.status === "cancelled" ? [0.65, 0.15, 0.15] : [0.09, 0.09, 0.11],
        }
      );

      pushRuleOp(p, MARGIN_X, RIGHT_EDGE, p.cursorTop + rowH, false, [0.9, 0.9, 0.93], 0.4);
      p.cursorTop += rowH;
    });
  }

  // Category-wise item ledgers: only completed orders contribute to subtotals.
  const categoryItems = (category: "chaat_center" | "cool_drinks") =>
    orders.flatMap(order => order.items
      .filter(item => item.categorySnapshot === category)
      .map(item => ({ order, item })));
  const categorySubtotal = (category: "chaat_center" | "cool_drinks") =>
    orders.filter(order => order.status === "completed")
      .flatMap(order => order.items)
      .filter(item => item.categorySnapshot === category)
      .reduce((sum, item) => sum + item.lineTotalPaise, 0);

  const drawCategoryTable = (category: "chaat_center" | "cool_drinks", label: string) => {
    const rows = categoryItems(category);
    const subtotal = categorySubtotal(category);
    const drawHeader = () => {
      const p = currentPage();
      pushTextOp(p, `${label.toUpperCase()} — ITEM DETAILS`, MARGIN_X, p.cursorTop + 10, 9.5, { bold: true });
      p.cursorTop += 16;
      pushRectOp(p, MARGIN_X, p.cursorTop, CONTENT_W, 20, {
        fillRgb: [0.95, 0.95, 0.97], strokeRgb: [0.8, 0.82, 0.86], lineWidth: 0.5,
      });
      pushTextOp(p, "Order No.", MARGIN_X + 6, p.cursorTop + 13, 7.5, { bold: true });
      pushTextOp(p, "Status", MARGIN_X + 112, p.cursorTop + 13, 7.5, { bold: true });
      pushTextOp(p, "Item", MARGIN_X + 205, p.cursorTop + 13, 7.5, { bold: true });
      pushRightTextOp(p, "Qty", MARGIN_X + 520, p.cursorTop + 13, 7.5, { bold: true });
      pushRightTextOp(p, "Rate", MARGIN_X + 625, p.cursorTop + 13, 7.5, { bold: true });
      pushRightTextOp(p, "Amount", RIGHT_EDGE - 6, p.cursorTop + 13, 7.5, { bold: true });
      p.cursorTop += 22;
    };
    ensureSpace(48);
    drawHeader();
    if (!rows.length) {
      pushTextOp(currentPage(), "No matching items.", MARGIN_X + 8, currentPage().cursorTop + 14, 8);
      currentPage().cursorTop += 22;
    }
    rows.forEach(({ order, item }, idx) => {
      if (currentPage().cursorTop + 19 > BOTTOM_LIMIT) {
        const next: PdfPageCanvas = { cursorTop: 22, ops: [] };
        pages.push(next);
        pushTextOp(next, `${shop.name} — ${label} (Continued)`, MARGIN_X, next.cursorTop + 10, 9, {
          bold: true, rgb: [0.35, 0.35, 0.4],
        });
        next.cursorTop += 18;
        drawHeader();
      }
      const p = currentPage();
      if (idx % 2) pushRectOp(p, MARGIN_X, p.cursorTop, CONTENT_W, 18, { fillRgb: [0.985, 0.985, 0.99] });
      const status = order.status === "completed" ? "Completed" : order.status === "cancelled" ? "Cancelled" : "Pending";
      pushTextOp(p, order.orderNumber, MARGIN_X + 6, p.cursorTop + 12, 7.2, { bold: true });
      pushTextOp(p, status, MARGIN_X + 112, p.cursorTop + 12, 7.2, {
        rgb: order.status === "completed" ? [0.06, 0.48, 0.25] : order.status === "cancelled" ? [0.72, 0.11, 0.11] : [0.65, 0.4, 0.02],
      });
      pushTextOp(p, wrapText(item.itemNameSnapshot, 285, 7.2)[0] ?? "", MARGIN_X + 205, p.cursorTop + 12, 7.2);
      pushRightTextOp(p, String(item.quantity), MARGIN_X + 520, p.cursorTop + 12, 7.2);
      pushRightTextOp(p, formatReceiptCurrency(item.unitPricePaiseSnapshot), MARGIN_X + 625, p.cursorTop + 12, 7.2);
      pushRightTextOp(p, formatReceiptCurrency(item.lineTotalPaise), RIGHT_EDGE - 6, p.cursorTop + 12, 7.2, { bold: true });
      p.cursorTop += 18;
    });
    ensureSpace(26);
    const p = currentPage();
    pushRectOp(p, MARGIN_X, p.cursorTop, CONTENT_W, 22, {
      fillRgb: [0.94, 0.95, 0.96], strokeRgb: [0.75, 0.77, 0.8], lineWidth: 0.5,
    });
    pushTextOp(p, `${label} Subtotal (Completed Orders Only)`, MARGIN_X + 8, p.cursorTop + 14, 8, { bold: true });
    pushRightTextOp(p, formatReceiptCurrency(subtotal), RIGHT_EDGE - 6, p.cursorTop + 14, 8, { bold: true });
    p.cursorTop += 30;
  };

  drawCategoryTable("chaat_center", "Chaat");
  drawCategoryTable("cool_drinks", "Cool Drinks");

  const parcelTotal = orders.filter(order => order.status === "completed")
    .reduce((sum, order) => sum + order.parcelChargePaise, 0);
  const chaatTotal = categorySubtotal("chaat_center") + parcelTotal;
  const drinksTotal = categorySubtotal("cool_drinks");
  ensureSpace(58);
  const totalsPage = currentPage();
  pushRectOp(totalsPage, MARGIN_X, totalsPage.cursorTop, CONTENT_W, 48, {
    fillRgb: [0.96, 0.97, 0.99], strokeRgb: [0.78, 0.81, 0.86], lineWidth: 0.6,
  });
  pushTextOp(totalsPage, `Chaat Center Sales (including parcel): ${formatReceiptCurrency(chaatTotal)}    |    Cool Drinks: ${formatReceiptCurrency(drinksTotal)}`,
    MARGIN_X + 10, totalsPage.cursorTop + 16, 8, { bold: true });
  pushTextOp(totalsPage, `FINAL TOTAL: ${formatReceiptCurrency(chaatTotal + drinksTotal)}`,
    MARGIN_X + 10, totalsPage.cursorTop + 34, 9, { bold: true, rgb: [0.08, 0.28, 0.18] });
  totalsPage.cursorTop += 56;

  // Silence unused import warning cleanly if measureTextWidth is not called directly here
  void measureTextWidth;
  void pushCenteredTextOp;

  const finalized = finalizeDocumentPages(
    pages,
    PAGE_W,
    PAGE_H,
    MARGIN_X,
    `${shop.name} • Pending & Cancelled orders excluded from Completed Sales • Asia/Kolkata (IST)`
  );
  return serializePdfDocument(finalized, `Order History - ${shop.name}`);
}
