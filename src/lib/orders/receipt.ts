import { type MenuCategorySlug } from "@/config/initial-menu";
import {
  SHOP_BRANDING,
  getConfiguredShopBranding,
  type ResolvedShopBranding,
} from "@/config/shop";
import type { OrderCancellationType, OrderItemType, OrderRecord } from "@/lib/db/types";
import { AppError } from "@/lib/errors";
import { parcelChargeForLine, calculateOrderBill } from "@/lib/validation/orders";

export type NormalizedReceiptStatus = "pending" | "completed" | "cancelled";

export interface ValidatedReceiptLine {
  id: string;
  itemName: string;
  category: MenuCategorySlug;
  quantity: number;
  unitPricePaise: number;
  lineSubtotalPaise: number;
  parcelChargePaise: number;
  orderType: OrderItemType;
  orderTypeLabel: "Dine-in" | "Parcel";
}

export interface ValidatedReceiptData {
  orderId: string;
  orderNumber: string;
  status: NormalizedReceiptStatus;
  statusLabel: "PENDING" | "COMPLETED" | "CANCELLED";
  cancellationType: OrderCancellationType | null;
  cancellationLabel: string | null;
  paymentMethodLabel: string;
  createdAt: string;
  createdAtIstLabel: string;
  completedAt: string | null;
  completedAtIstLabel: string | null;
  cancelledAt: string | null;
  cancelledAtIstLabel: string | null;
  reopenedAt: string | null;
  reopenedAtIstLabel: string | null;
  items: ValidatedReceiptLine[];
  itemSubtotalPaise: number;
  parcelChaatQuantity: number;
  parcelChargePaise: number;
  finalTotalPaise: number;
  shop: ResolvedShopBranding;
}

export function getReceiptFilename(orderNumber: string): string {
  const safeOrderNumber = orderNumber.replace(/[^A-Za-z0-9_-]/g, "") || "Order";
  return `Receipt-${safeOrderNumber}.pdf`;
}

export function formatReceiptCurrency(paise: number): string {
  const whole = paise % 100 === 0;
  const rupees = paise / 100;
  const formatted = new Intl.NumberFormat(SHOP_BRANDING.locale, {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  })
    .format(rupees)
    .replace(/[\u00A0\u202F\u2009]/g, " ");
  return `₹${formatted}`;
}

export function formatIstReceiptTimestamp(iso: string | null): string | null {
  if (!iso) return null;
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;

  const formatted = new Intl.DateTimeFormat(SHOP_BRANDING.locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: SHOP_BRANDING.timeZone,
  })
    .format(dt)
    .replace(/[\u00A0\u202F\u2009]/g, " ");

  return `${formatted} IST`;
}

/**
 * Builds and validates a receipt strictly from the historical snapshots saved on the OrderRecord.
 * Never consults the current menu catalog or alters order/stock/sales state.
 */
export function buildValidatedReceiptData(
  order: OrderRecord,
  brandingOverride?: Partial<ResolvedShopBranding>
): ValidatedReceiptData {
  if (!order.orderNumber || !Array.isArray(order.items) || order.items.length === 0) {
    throw new AppError("Order cannot produce a receipt because it has no saved items.", 400, "INVALID_ORDER");
  }

  const lines: ValidatedReceiptLine[] = [];

  for (const item of order.items) {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new AppError("Invalid saved item quantity in order record.", 500, "RECEIPT_INTEGRITY_ERROR");
    }
    if (!Number.isInteger(item.unitPricePaiseSnapshot) || item.unitPricePaiseSnapshot < 0) {
      throw new AppError("Invalid saved item unit price in order record.", 500, "RECEIPT_INTEGRITY_ERROR");
    }

    const expectedLineSubtotal = item.unitPricePaiseSnapshot * item.quantity;
    if (item.lineTotalPaise !== expectedLineSubtotal) {
      throw new AppError(
        `Saved line subtotal mismatch for ${item.itemNameSnapshot}.`,
        500,
        "RECEIPT_INTEGRITY_ERROR"
      );
    }

    const expectedLineParcel =
      item.categorySnapshot === "chaat_center" && item.orderType === "parcel"
        ? parcelChargeForLine(item.itemNameSnapshot, item.categorySnapshot, item.orderType) * item.quantity
        : 0;
    if (item.parcelChargePaise !== expectedLineParcel) {
      throw new AppError(
        `Saved parcel charge mismatch for ${item.itemNameSnapshot}.`,
        500,
        "RECEIPT_INTEGRITY_ERROR"
      );
    }

    lines.push({
      id: item.id,
      itemName: item.itemNameSnapshot,
      category: item.categorySnapshot,
      quantity: item.quantity,
      unitPricePaise: item.unitPricePaiseSnapshot,
      lineSubtotalPaise: item.lineTotalPaise,
      parcelChargePaise: item.parcelChargePaise,
      orderType: item.orderType,
      orderTypeLabel: item.orderType === "parcel" ? "Parcel" : "Dine-in",
    });
  }

  const verifiedBill = calculateOrderBill(
    order.items.map((item) => ({
      category: item.categorySnapshot,
      name: item.itemNameSnapshot,
      unitPricePaise: item.unitPricePaiseSnapshot,
      quantity: item.quantity,
      orderType: item.orderType,
    }))
  );

  if (
    verifiedBill.itemSubtotalPaise !== order.subtotalPaise ||
    verifiedBill.parcelChargePaise !== order.parcelChargePaise ||
    verifiedBill.finalTotalPaise !== order.totalPaise
  ) {
    throw new AppError(
      `Saved totals for order ${order.orderNumber} failed billing verification.`,
      500,
      "RECEIPT_INTEGRITY_ERROR"
    );
  }

  const normalizedStatus: NormalizedReceiptStatus =
    order.status === "completed"
      ? "completed"
      : order.status === "cancelled"
        ? "cancelled"
        : "pending";

  const statusLabel: ValidatedReceiptData["statusLabel"] =
    normalizedStatus === "completed"
      ? "COMPLETED"
      : normalizedStatus === "cancelled"
        ? "CANCELLED"
        : "PENDING";

  const cancellationLabel =
    normalizedStatus === "cancelled"
      ? order.cancellationType === "automatic"
        ? "Automatic Midnight Cancellation"
        : "Manual Counter Cancellation"
      : null;

  const baseShop = getConfiguredShopBranding();

  return {
    orderId: order.id,
    orderNumber: order.orderNumber,
    status: normalizedStatus,
    statusLabel,
    cancellationType: order.cancellationType,
    cancellationLabel,
    paymentMethodLabel:
      order.paymentMethod === "credit"
        ? order.creditCustomerName
          ? `Credit (${order.creditCustomerName})`
          : "Credit (Pay Later)"
        : order.paymentMethod === "phonepe"
          ? "PhonePe"
          : "Cash",
    createdAt: order.createdAt,
    createdAtIstLabel: formatIstReceiptTimestamp(order.createdAt) ?? order.createdAt,
    completedAt: order.completedAt,
    completedAtIstLabel: formatIstReceiptTimestamp(order.completedAt),
    cancelledAt: order.cancelledAt,
    cancelledAtIstLabel: formatIstReceiptTimestamp(order.cancelledAt),
    reopenedAt: order.reopenedAt,
    reopenedAtIstLabel: formatIstReceiptTimestamp(order.reopenedAt),
    items: lines,
    itemSubtotalPaise: order.subtotalPaise,
    parcelChaatQuantity: verifiedBill.parcelChaatQuantity,
    parcelChargePaise: order.parcelChargePaise,
    finalTotalPaise: order.totalPaise,
    shop: {
      ...baseShop,
      ...brandingOverride,
    },
  };
}
