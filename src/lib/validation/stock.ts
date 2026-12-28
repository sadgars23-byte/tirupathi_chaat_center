import type { StockMovementType } from "@/lib/db/types";
import { AppError } from "@/lib/errors";

export const STOCK_MOVEMENT_TYPES: readonly StockMovementType[] = [
  "initial_stock",
  "received_stock",
  "stock_correction",
  "order_reserved",
  "order_released",
  "order_sold",
  "order_restored",
] as const;

export const STOCK_MOVEMENT_LABELS: Record<StockMovementType, string> = {
  initial_stock: "Initial Stock",
  received_stock: "Received Stock",
  stock_correction: "Stock Correction",
  order_reserved: "Reserved (Pending Order)",
  order_released: "Released (Cancelled)",
  order_sold: "Sold (Order Completed)",
  order_restored: "Restored (Order Reopened)",
};

export function isValidStockMovementType(value: unknown): value is StockMovementType {
  return typeof value === "string" && (STOCK_MOVEMENT_TYPES as readonly string[]).includes(value);
}

export function validatePositiveWholeQuantity(
  raw: unknown,
  fieldLabel = "Quantity"
): { ok: true; value: number } | { ok: false; error: string } {
  const num = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  if (typeof num !== "number" || !Number.isFinite(num) || !Number.isInteger(num)) {
    return { ok: false, error: `${fieldLabel} must be a whole number.` };
  }
  if (num <= 0) {
    return { ok: false, error: `${fieldLabel} must be a positive whole number greater than 0.` };
  }
  if (num > 100_000) {
    return { ok: false, error: `${fieldLabel} cannot exceed 100,000 units at once.` };
  }
  return { ok: true, value: num };
}

export function validateNonNegativeWholeQuantity(
  raw: unknown,
  fieldLabel = "Quantity"
): { ok: true; value: number } | { ok: false; error: string } {
  const num = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  if (typeof num !== "number" || !Number.isFinite(num) || !Number.isInteger(num)) {
    return { ok: false, error: `${fieldLabel} must be a whole number.` };
  }
  if (num < 0) {
    return { ok: false, error: `${fieldLabel} cannot be negative.` };
  }
  if (num > 1_000_000) {
    return { ok: false, error: `${fieldLabel} is unreasonably large.` };
  }
  return { ok: true, value: num };
}

export function parseIdempotencyKey(raw: unknown, fallbackPrefix: string): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.length >= 8 && trimmed.length <= 128 && /^[a-zA-Z0-9:_-]+$/.test(trimmed)) {
      return trimmed;
    }
    if (trimmed.length > 0) {
      throw new AppError("Invalid idempotency key format.", 400, "INVALID_IDEMPOTENCY_KEY");
    }
  }
  return `${fallbackPrefix}:${crypto.randomUUID()}`;
}

export function sanitizeOptionalNote(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    throw new AppError("Note must be text.", 400, "INVALID_NOTE");
  }
  const trimmed = raw.trim().replace(/\s+/g, " ");
  if (trimmed.length === 0) return undefined;
  if (trimmed.length > 200) {
    throw new AppError("Note must be 200 characters or fewer.", 400, "INVALID_NOTE");
  }
  return trimmed;
}

/**
 * Converts a YYYY-MM-DD calendar date in Asia/Kolkata (+05:30) into UTC ISO range bounds.
 */
export function parseShopDateBound(
  rawDate: string | null,
  boundary: "start" | "end"
): string | undefined {
  if (!rawDate || rawDate.trim() === "") return undefined;
  const trimmed = rawDate.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new AppError("Date filter must use YYYY-MM-DD format.", 400, "INVALID_DATE_FILTER");
  }
  const iso =
    boundary === "start" ? `${trimmed}T00:00:00.000+05:30` : `${trimmed}T23:59:59.999+05:30`;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError("Invalid calendar date.", 400, "INVALID_DATE_FILTER");
  }
  return parsed.toISOString();
}
