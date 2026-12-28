import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { emitShopSyncEvent } from "@/lib/realtime/event-bus";
import {
  parseIdempotencyKey,
  sanitizeOptionalNote,
  validateNonNegativeWholeQuantity,
} from "@/lib/validation/stock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffSession({ touch: true });
    const { id } = await context.params;
    const body = await request.json().catch(() => null);

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new AppError("Invalid JSON request body.", 400, "INVALID_PAYLOAD");
    }

    const record = body as Record<string, unknown>;
    if (record.confirmed !== true) {
      throw new AppError(
        "Stock correction requires explicit confirmation.",
        400,
        "CONFIRMATION_REQUIRED"
      );
    }

    const qtyCheck = validateNonNegativeWholeQuantity(
      record.correctedAvailableQuantity,
      "Corrected available quantity"
    );
    if (!qtyCheck.ok) {
      throw new AppError(qtyCheck.error, 400, "INVALID_QUANTITY");
    }

    const idempotencyKey = parseIdempotencyKey(record.idempotencyKey, `correct:${id}`);
    const note = sanitizeOptionalNote(record.note);

    const repo = getDbRepository();
    const result = await repo.correctCoolDrinkStock({
      menuItemId: id,
      correctedAvailableQuantity: qtyCheck.value,
      idempotencyKey,
      note,
    });

    if (!result.replayed) {
      emitShopSyncEvent("stock:updated", {
        entityId: result.stock.menuItemId,
        category: "cool_drinks",
      });
    }

    return jsonOk({
      message: result.replayed
        ? `Stock correction already applied for "${result.stock.name}". Available: ${result.stock.quantityAvailable}.`
        : `Corrected "${result.stock.name}" available stock to ${result.stock.quantityAvailable} (${result.stock.quantityReserved} reserved preserved).`,
      replayed: result.replayed,
      stock: result.stock,
      movementId: result.movementId,
      difference: result.difference,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
