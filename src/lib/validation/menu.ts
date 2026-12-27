import { cleanMenuItemName, type MenuCategorySlug } from "@/config/initial-menu";
import { AppError } from "@/lib/errors";

const MAX_PRICE_PAISE = 1_000_000; // ₹10,000.00

export function isValidMenuCategory(value: unknown): value is MenuCategorySlug {
  return value === "chaat_center" || value === "cool_drinks";
}

export function validateMenuItemName(rawName: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof rawName !== "string") {
    return { ok: false, error: "Item name is required." };
  }
  const cleaned = cleanMenuItemName(rawName);
  if (cleaned.length < 2) {
    return { ok: false, error: "Item name must be at least 2 characters." };
  }
  if (cleaned.length > 80) {
    return { ok: false, error: "Item name must be 80 characters or fewer." };
  }
  return { ok: true, value: cleaned };
}

export function validateMenuItemPriceInr(rawPrice: unknown): { ok: true; valuePaise: number } | { ok: false; error: string } {
  const num =
    typeof rawPrice === "number"
      ? rawPrice
      : typeof rawPrice === "string" && rawPrice.trim() !== ""
        ? Number(rawPrice.trim())
        : NaN;

  if (!Number.isFinite(num) || num <= 0) {
    return { ok: false, error: "Price must be a positive number." };
  }

  const paise = Math.round(num * 100);
  if (paise <= 0 || paise > MAX_PRICE_PAISE) {
    return { ok: false, error: "Price must be between ₹0.01 and ₹10,000." };
  }

  return { ok: true, valuePaise: paise };
}

function parseOptionalPricePaise(record: Record<string, unknown>): number | undefined {
  if (record.pricePaise !== undefined && record.pricePaise !== null && record.pricePaise !== "") {
    const num = Number(record.pricePaise);
    if (!Number.isInteger(num) || num <= 0 || num > MAX_PRICE_PAISE) {
      throw new AppError("Price must be between ₹0.01 and ₹10,000.", 400, "INVALID_ITEM_PRICE");
    }
    return num;
  }

  const rawInr =
    record.priceInr !== undefined
      ? record.priceInr
      : record.price !== undefined
        ? record.price
        : undefined;

  if (rawInr !== undefined && rawInr !== null && rawInr !== "") {
    const priceValidation = validateMenuItemPriceInr(rawInr);
    if (!priceValidation.ok) {
      throw new AppError(priceValidation.error, 400, "INVALID_ITEM_PRICE");
    }
    return priceValidation.valuePaise;
  }

  return undefined;
}

export function parseMenuItemMutationPayload(body: unknown): {
  name: string;
  category: MenuCategorySlug;
  pricePaise?: number;
} {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new AppError("Invalid JSON request body.", 400, "INVALID_PAYLOAD");
  }

  const record = body as Record<string, unknown>;

  const nameValidation = validateMenuItemName(record.name);
  if (!nameValidation.ok) {
    throw new AppError(nameValidation.error, 400, "INVALID_ITEM_NAME");
  }

  if (!isValidMenuCategory(record.category)) {
    throw new AppError(
      "Category must be either 'chaat_center' (Chaat Center) or 'cool_drinks' (Cool Drinks).",
      400,
      "INVALID_CATEGORY"
    );
  }

  const pricePaise = parseOptionalPricePaise(record);

  return {
    name: nameValidation.value,
    category: record.category,
    ...(pricePaise !== undefined ? { pricePaise } : {}),
  };
}
