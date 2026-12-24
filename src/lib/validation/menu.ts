import { cleanMenuItemName, type MenuCategorySlug } from "@/config/initial-menu";
import { AppError } from "@/lib/errors";

const FORBIDDEN_PRICE_KEYS = ["price", "pricePaise", "price_paise", "priceInr", "price_inr", "priceSource"];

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

export function assertNoForbiddenPriceFields(payload: Record<string, unknown>): void {
  for (const key of FORBIDDEN_PRICE_KEYS) {
    if (key in payload && payload[key] !== undefined) {
      throw new AppError(
        "Selling prices are fixed during setup and cannot be set or modified by staff through the website.",
        400,
        "PRICE_EDIT_FORBIDDEN"
      );
    }
  }
}

export function parseMenuItemMutationPayload(body: unknown): {
  name: string;
  category: MenuCategorySlug;
} {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new AppError("Invalid JSON request body.", 400, "INVALID_PAYLOAD");
  }

  const record = body as Record<string, unknown>;
  assertNoForbiddenPriceFields(record);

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

  return {
    name: nameValidation.value,
    category: record.category,
  };
}
