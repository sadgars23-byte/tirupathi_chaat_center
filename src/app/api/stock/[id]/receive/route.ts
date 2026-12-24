import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { emitShopSyncEvent } from "@/lib/realtime/event-bus";
import {
  parseIdempotencyKey,
  sanitizeOptionalNote,
  validatePositiveWholeQuantity,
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
    const qtyCheck = validatePositiveWholeQuantity(record.quantityAdded, "Received quantity");
    if (!qtyCheck.ok) {
      throw new AppError(qtyCheck.error, 400, "INVALID_QUANTITY");
    }

    const idempotencyKey = parseIdempotencyKey(record.idempotencyKey, `receive:${id}`);
    const note = sanitizeOptionalNote(record.note);

    const repo = getDbRepository();
    const result = await repo.receiveCoolDrinkStock({
      menuItemId: id,
      quantityAdded: qtyCheck.value,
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
        ? `Stock addition already recorded for "${result.stock.name}". Available: ${result.stock.quantityAvailable}.`
        : `Added ${qtyCheck.value} to "${result.stock.name}". Updated available stock: ${result.stock.quantityAvailable}.`,
      replayed: result.replayed,
      stock: result.stock,
      movementId: result.movementId,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
