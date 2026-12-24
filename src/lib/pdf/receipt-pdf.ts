import type { ResolvedShopBranding } from "@/config/shop";
import type { OrderRecord } from "@/lib/db/types";
import {
  buildValidatedReceiptData,
  formatReceiptCurrency,
  type ValidatedReceiptData,
} from "@/lib/orders/receipt";
import {
  measureTextWidth,
  pushCenteredTextOp,
  pushRectOp,
  pushRightTextOp,
  pushRuleOp,
  pushTextOp,
  pushVectorLogoOp,
  serializePdfDocument,
  wrapText,
  type PdfPageCanvas,
  type SerializedPdfPage,
} from "@/lib/pdf/pdf-core";

const PAGE_WIDTH = 280; // ~99mm compact thermal/mobile-friendly portrait width
const MARGIN_X = 16;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2;
const RIGHT_EDGE = PAGE_WIDTH - MARGIN_X;
const MAX_MULTI_PAGE_HEIGHT = 720;
const MIN_SINGLE_PAGE_HEIGHT = 340;
const TOP_MARGIN = 18;
const BOTTOM_MARGIN = 22;

function buildReceiptPages(receipt: ValidatedReceiptData): SerializedPdfPage[] {
  const pages: PdfPageCanvas[] = [];
  let page: PdfPageCanvas = { cursorTop: TOP_MARGIN, ops: [] };
  pages.push(page);

  const ensureSpace = (neededHeight: number) => {
    if (page.cursorTop + neededHeight > MAX_MULTI_PAGE_HEIGHT - BOTTOM_MARGIN) {
      page = { cursorTop: TOP_MARGIN, ops: [] };
      pages.push(page);
      pushCenteredTextOp(
        page,
        `${receipt.shop.name} • ${receipt.orderNumber} (Cont.)`,
        PAGE_WIDTH,
        MARGIN_X,
        page.cursorTop + 9,
        8.5,
        { bold: true, rgb: [0.25, 0.25, 0.28] }
      );
      page.cursorTop += 15;
      pushRuleOp(page, MARGIN_X, RIGHT_EDGE, page.cursorTop, true);
      page.cursorTop += 10;
    }
  };

  // --- SHOP HEADER (Logo, Name, Subtitle, Address, Contact) ---
  pushVectorLogoOp(page, PAGE_WIDTH / 2, page.cursorTop + 14, receipt.shop.monogram);
  page.cursorTop += 34;

  pushCenteredTextOp(
    page,
    receipt.shop.name.toUpperCase(),
    PAGE_WIDTH,
    MARGIN_X,
    page.cursorTop + 10,
    11.5,
    { bold: true, rgb: [0.09, 0.09, 0.11] }
  );
  page.cursorTop += 14;

  pushCenteredTextOp(
    page,
    receipt.shop.subtitle,
    PAGE_WIDTH,
    MARGIN_X,
    page.cursorTop + 7.5,
    8,
    { rgb: [0.35, 0.35, 0.4] }
  );
  page.cursorTop += 11;

  for (const addrLine of wrapText(receipt.shop.address, CONTENT_WIDTH - 12, 7.5)) {
    pushCenteredTextOp(page, addrLine, PAGE_WIDTH, MARGIN_X, page.cursorTop + 7, 7.5, {
      rgb: [0.35, 0.35, 0.4],
    });
    page.cursorTop += 10;
  }

  for (const telLine of wrapText(`Contact: ${receipt.shop.contactNumber}`, CONTENT_WIDTH - 12, 7.5)) {
    pushCenteredTextOp(page, telLine, PAGE_WIDTH, MARGIN_X, page.cursorTop + 7, 7.5, {
      rgb: [0.35, 0.35, 0.4],
    });
    page.cursorTop += 10;
  }

  page.cursorTop += 3;
  pushRuleOp(page, MARGIN_X, RIGHT_EDGE, page.cursorTop, true);
  page.cursorTop += 9;

  // --- CANCELLED ORDER BANNER ---
  if (receipt.status === "cancelled") {
    pushRectOp(page, MARGIN_X, page.cursorTop, CONTENT_WIDTH, 28, {
      fillRgb: [0.99, 0.93, 0.93],
      strokeRgb: [0.8, 0.18, 0.18],
      lineWidth: 0.9,
    });
    pushCenteredTextOp(page, "CANCELLED RECEIPT", PAGE_WIDTH, MARGIN_X, page.cursorTop + 11, 10, {
      bold: true,
      rgb: [0.72, 0.11, 0.11],
    });
    pushCenteredTextOp(
      page,
      `${receipt.cancellationLabel ?? "Cancelled"} • Not a completed sale`,
      PAGE_WIDTH,
      MARGIN_X,
      page.cursorTop + 22,
      7.2,
      { bold: true, rgb: [0.55, 0.15, 0.15] }
    );
    page.cursorTop += 36;
  }

  // --- ORDER DETAILS BLOCK ---
  const drawMetaRow = (
    label: string,
    value: string,
    valueBold = false,
    valueRgb?: [number, number, number]
  ) => {
    pushTextOp(page, label, MARGIN_X, page.cursorTop + 8, 8, { rgb: [0.38, 0.38, 0.42] });
    pushRightTextOp(page, value, RIGHT_EDGE, page.cursorTop + 8, 8, {
      bold: valueBold,
      rgb: valueRgb ?? [0.1, 0.1, 0.12],
    });
    page.cursorTop += 12;
  };

  drawMetaRow("Order No:", receipt.orderNumber, true);

  const statusRgb: [number, number, number] =
    receipt.status === "completed"
      ? [0.06, 0.48, 0.25]
      : receipt.status === "cancelled"
        ? [0.72, 0.11, 0.11]
        : [0.72, 0.42, 0.02];

  const statusText =
    receipt.status === "pending" && receipt.reopenedAt
      ? "PENDING (Reopened)"
      : receipt.statusLabel;

  drawMetaRow("Order Status:", statusText, true, statusRgb);
  drawMetaRow("Created:", receipt.createdAtIstLabel);
  if (receipt.completedAtIstLabel) {
    drawMetaRow("Completed:", receipt.completedAtIstLabel);
  }
  if (receipt.cancelledAtIstLabel) {
    drawMetaRow("Cancelled:", receipt.cancelledAtIstLabel);
  }
  if (receipt.status === "pending" && receipt.reopenedAtIstLabel) {
    drawMetaRow("Reopened:", receipt.reopenedAtIstLabel);
  }
  drawMetaRow("Payment:", receipt.paymentMethodLabel, true);

  page.cursorTop += 2;
  pushRuleOp(page, MARGIN_X, RIGHT_EDGE, page.cursorTop, true);
  page.cursorTop += 11;

  // --- ITEMS HEADER ---
  pushTextOp(page, "ITEM & TYPE", MARGIN_X, page.cursorTop + 7.5, 7.5, {
    bold: true,
    rgb: [0.35, 0.35, 0.4],
  });
  pushRightTextOp(page, "AMOUNT", RIGHT_EDGE, page.cursorTop + 7.5, 7.5, {
    bold: true,
    rgb: [0.35, 0.35, 0.4],
  });
  page.cursorTop += 12;
  pushRuleOp(page, MARGIN_X, RIGHT_EDGE, page.cursorTop, false, [0.85, 0.85, 0.88], 0.5);
  page.cursorTop += 7;

  // --- ITEM LINES ---
  for (const line of receipt.items) {
    const amountLabel = formatReceiptCurrency(line.lineSubtotalPaise);
    const amountW = measureTextWidth(amountLabel, 8.5, true);
    const nameLines = wrapText(line.itemName, CONTENT_WIDTH - amountW - 10, 8.5, true);
    const blockHeight = nameLines.length * 10.5 + 12.5;

    ensureSpace(blockHeight + 8);

    for (let i = 0; i < nameLines.length; i++) {
      pushTextOp(page, nameLines[i], MARGIN_X, page.cursorTop + 8.5, 8.5, {
        bold: true,
        rgb: [0.1, 0.1, 0.12],
      });
      if (i === 0) {
        pushRightTextOp(page, amountLabel, RIGHT_EDGE, page.cursorTop + 8.5, 8.5, {
          bold: true,
          rgb: [0.1, 0.1, 0.12],
        });
      }
      page.cursorTop += 10.5;
    }

    const detailText = `${line.quantity} x ${formatReceiptCurrency(line.unitPricePaise)}  •  ${line.orderTypeLabel}`;
    pushTextOp(page, detailText, MARGIN_X + 4, page.cursorTop + 7, 7.4, {
      rgb: line.orderType === "parcel" ? [0.65, 0.33, 0.02] : [0.38, 0.38, 0.42],
    });
    page.cursorTop += 12.5;
  }

  // --- BILLING TOTALS ---
  ensureSpace(95);
  page.cursorTop += 1;
  pushRuleOp(page, MARGIN_X, RIGHT_EDGE, page.cursorTop, true);
  page.cursorTop += 11;

  pushTextOp(page, "Item Subtotal", MARGIN_X, page.cursorTop + 8.5, 8.5, {
    rgb: [0.25, 0.25, 0.28],
  });
  pushRightTextOp(
    page,
    formatReceiptCurrency(receipt.itemSubtotalPaise),
    RIGHT_EDGE,
    page.cursorTop + 8.5,
    8.5,
    { bold: true }
  );
  page.cursorTop += 13;

  if (receipt.parcelChargePaise > 0) {
    pushTextOp(
      page,
      `Parcel Charges (₹5 x ${receipt.parcelChaatQuantity})`,
      MARGIN_X,
      page.cursorTop + 8.5,
      8.5,
      { rgb: [0.25, 0.25, 0.28] }
    );
    pushRightTextOp(
      page,
      formatReceiptCurrency(receipt.parcelChargePaise),
      RIGHT_EDGE,
      page.cursorTop + 8.5,
      8.5,
      { bold: true }
    );
    page.cursorTop += 13;
  }

  pushRuleOp(page, MARGIN_X, RIGHT_EDGE, page.cursorTop, false, [0.2, 0.2, 0.24], 0.8);
  page.cursorTop += 13;

  const finalLabel =
    receipt.status === "cancelled" ? "Original Total (Cancelled)" : "Final Payable (Cash)";
  const finalRgb: [number, number, number] =
    receipt.status === "cancelled" ? [0.72, 0.11, 0.11] : [0.09, 0.09, 0.11];

  pushTextOp(page, finalLabel, MARGIN_X, page.cursorTop + 10, 10, {
    bold: true,
    rgb: finalRgb,
  });
  pushRightTextOp(
    page,
    formatReceiptCurrency(receipt.finalTotalPaise),
    RIGHT_EDGE,
    page.cursorTop + 10,
    10.5,
    { bold: true, rgb: finalRgb }
  );
  page.cursorTop += 17;

  pushRuleOp(page, MARGIN_X, RIGHT_EDGE, page.cursorTop, false, [0.2, 0.2, 0.24], 0.8);
  page.cursorTop += 14;

  // --- FOOTER ---
  const footerNote =
    receipt.status === "cancelled"
      ? "Cancelled order — excluded from completed sales."
      : `Thank you for visiting ${receipt.shop.name}!`;
  pushCenteredTextOp(page, footerNote, PAGE_WIDTH, MARGIN_X, page.cursorTop + 7.5, 7.6, {
    bold: receipt.status === "cancelled",
    rgb: receipt.status === "cancelled" ? [0.65, 0.15, 0.15] : [0.35, 0.35, 0.4],
  });
  page.cursorTop += 11;

  pushCenteredTextOp(
    page,
    "All timestamps shown in Asia/Kolkata (IST)",
    PAGE_WIDTH,
    MARGIN_X,
    page.cursorTop + 6.5,
    6.8,
    { rgb: [0.48, 0.48, 0.52] }
  );
  page.cursorTop += 12;

  return pages.map((p, index) => {
    const height =
      pages.length === 1
        ? Math.max(MIN_SINGLE_PAGE_HEIGHT, Math.ceil(p.cursorTop + BOTTOM_MARGIN))
        : index === pages.length - 1
          ? Math.max(MIN_SINGLE_PAGE_HEIGHT, Math.ceil(p.cursorTop + BOTTOM_MARGIN))
          : MAX_MULTI_PAGE_HEIGHT;

    return {
      width: PAGE_WIDTH,
      height,
      streamContent: p.ops.map((op) => op.render(height)).join("\n"),
    };
  });
}

/**
 * Generates a valid, compact PDF 1.4 shop receipt strictly from the OrderRecord snapshot.
 */
export function generateOrderReceiptPdf(
  order: OrderRecord,
  brandingOverride?: Partial<ResolvedShopBranding>
): Buffer {
  const receipt = buildValidatedReceiptData(order, brandingOverride);
  const pages = buildReceiptPages(receipt);
  return serializePdfDocument(pages, `Receipt ${receipt.orderNumber} - ${receipt.shop.name}`);
}
