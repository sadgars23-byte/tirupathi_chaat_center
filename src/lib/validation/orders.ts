import type { MenuCategorySlug } from "@/config/initial-menu";
import type { CreateOrderLineInput, OrderItemType } from "@/lib/db/types";
import { AppError } from "@/lib/errors";
import { parseIdempotencyKey, validatePositiveWholeQuantity } from "@/lib/validation/stock";

export const PARCEL_CHARGE_PER_CHAAT_PAISE = 500; // ₹5 standard parcel charge
export const DAHI_PURI_PARCEL_CHARGE_PAISE = 1000; // ₹10 per Dahi Puri plate
export function parcelChargeForLine(name: string, category: MenuCategorySlug, orderType: OrderItemType): number {
  if (category !== "chaat_center" || orderType !== "parcel") return 0;
  return /dahi\s*puri/i.test(name) ? DAHI_PURI_PARCEL_CHARGE_PAISE : PARCEL_CHARGE_PER_CHAAT_PAISE;
}

const FORBIDDEN_ORDER_FIELDS = [
  "customerName",
  "customer_name",
  "customerPhone",
  "customer_phone",
  "phone",
  "customerEmail",
  "customer_email",
  "email",
  "specialInstructions",
  "special_instructions",
  "notes",
  "discount",
  "discounts",
  "discountPaise",
  "discount_paise",
  "orderNumber",
  "order_number",
  "customItem",
  "customItems",
  "customName",
  "customPrice",
  "price",
  "pricePaise",
  "price_paise",
  "subtotal",
  "subtotalPaise",
  "total",
  "totalPaise",
  "parcelCharge",
  "parcelChargePaise",
  "status",
];

const FORBIDDEN_LINE_FIELDS = [
  "price",
  "pricePaise",
  "price_paise",
  "unitPrice",
  "unitPricePaise",
  "customName",
  "name",
  "discount",
  "notes",
  "specialInstructions",
];

export interface BillCalculationLineInput {
  category: MenuCategorySlug;
  name?: string;
  unitPricePaise: number;
  quantity: number;
  orderType: OrderItemType;
}

export interface CalculatedBillSummary {
  itemSubtotalPaise: number;
  parcelChargePaise: number;
  finalTotalPaise: number;
  parcelChaatQuantity: number;
  totalItemCount: number;
  orderType: "dine_in" | "parcel" | "mixed";
}

export function calculateOrderBill(lines: readonly BillCalculationLineInput[]): CalculatedBillSummary {
  let itemSubtotalPaise = 0;
  let parcelChargePaise = 0;
  let parcelChaatQuantity = 0;
  let totalItemCount = 0;
  let hasDineIn = false;
  let hasParcel = false;

  for (const line of lines) {
    const qty = Math.max(0, Math.trunc(line.quantity));
    if (qty === 0) continue;

    totalItemCount += qty;
    itemSubtotalPaise += line.unitPricePaise * qty;

    if (line.orderType === "dine_in") {
      hasDineIn = true;
    } else {
      hasParcel = true;
      if (line.category === "chaat_center") {
        parcelChaatQuantity += qty;
        parcelChargePaise += parcelChargeForLine(line.name ?? "", line.category, line.orderType) * qty;
      }
    }
  }

  return {
    itemSubtotalPaise,
    parcelChargePaise,
    finalTotalPaise: itemSubtotalPaise + parcelChargePaise,
    parcelChaatQuantity,
    totalItemCount,
    orderType: hasDineIn && hasParcel ? "mixed" : hasParcel ? "parcel" : "dine_in",
  };
}

export function parseCreateOrderPayload(body: unknown): {
  items: CreateOrderLineInput[];
  idempotencyKey: string;
} {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new AppError("Invalid JSON request body.", 400, "INVALID_PAYLOAD");
  }

  const record = body as Record<string, unknown>;

  for (const field of FORBIDDEN_ORDER_FIELDS) {
    if (field in record && record[field] !== undefined) {
      throw new AppError(
        `Field "${field}" is not permitted. Orders use fixed menu prices, automatic order numbers, and cash payment without customer details.`,
        400,
        "FORBIDDEN_ORDER_FIELD"
      );
    }
  }

  if ("paymentMethod" in record && record.paymentMethod !== undefined && record.paymentMethod !== "cash" && record.paymentMethod !== "phonepe") {
    throw new AppError("Only Cash or PhonePe manual payment categories are supported.", 400, "INVALID_PAYMENT_METHOD");
  }

  if (!Array.isArray(record.items) || record.items.length === 0) {
    throw new AppError("Select at least one menu item to create an order.", 400, "EMPTY_ORDER");
  }

  if (record.items.length > 100) {
    throw new AppError("Order cannot contain more than 100 item lines.", 400, "TOO_MANY_ITEMS");
  }

  const parsedItems: CreateOrderLineInput[] = [];
  for (const rawLine of record.items) {
    if (!rawLine || typeof rawLine !== "object" || Array.isArray(rawLine)) {
      throw new AppError("Each order line must be an object.", 400, "INVALID_LINE");
    }
    const lineObj = rawLine as Record<string, unknown>;

    for (const badField of FORBIDDEN_LINE_FIELDS) {
      if (badField in lineObj && lineObj[badField] !== undefined) {
        throw new AppError(
          `Field "${badField}" is not permitted on order items.`,
          400,
          "FORBIDDEN_LINE_FIELD"
        );
      }
    }

    if (typeof lineObj.menuItemId !== "string" || lineObj.menuItemId.trim().length < 8) {
      throw new AppError("Each order line must include a valid menuItemId.", 400, "INVALID_MENU_ITEM_ID");
    }

    const qtyCheck = validatePositiveWholeQuantity(lineObj.quantity, "Item quantity");
    if (!qtyCheck.ok) {
      throw new AppError(qtyCheck.error, 400, "INVALID_QUANTITY");
    }

    if (lineObj.orderType !== "dine_in" && lineObj.orderType !== "parcel") {
      throw new AppError("Each item orderType must be 'dine_in' or 'parcel'.", 400, "INVALID_ORDER_TYPE");
    }

    parsedItems.push({
      menuItemId: lineObj.menuItemId.trim(),
      quantity: qtyCheck.value,
      orderType: lineObj.orderType,
    });
  }

  const idempotencyKey = parseIdempotencyKey(record.idempotencyKey, "create_order");
  return { items: parsedItems, idempotencyKey };
}

export function parseEditOrderPayload(body: unknown): {
  items: CreateOrderLineInput[];
  idempotencyKey: string;
} {
  return parseCreateOrderPayload(body);
}
