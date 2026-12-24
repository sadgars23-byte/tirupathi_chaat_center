import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { emitShopSyncEvent } from "@/lib/realtime/event-bus";
import { parseIdempotencyKey } from "@/lib/validation/stock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffSession({ touch: true });
    const { id } = await context.params;
    const body = await request.json().catch(() => ({}));
    const record = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;

    if ("reason" in record || "cancellationReason" in record) {
      throw new AppError(
        "Cancellation reason is not collected for manual order cancellations.",
        400,
        "FORBIDDEN_FIELD"
      );
    }

    if (record.confirmed !== true) {
      throw new AppError(
        "Order cancellation requires explicit confirmation.",
        400,
        "CONFIRMATION_REQUIRED"
      );
    }

    const idempotencyKey = parseIdempotencyKey(record.idempotencyKey, `cancel:${id}`);

    const repo = getDbRepository();
    const result = await repo.cancelPendingOrder({
      orderId: id,
      idempotencyKey,
      cancellationType: "manual",
    });

    if (!result.replayed) {
      emitShopSyncEvent("order:cancelled", { entityId: result.order.id });
      if (result.order.items.some((i) => i.categorySnapshot === "cool_drinks")) {
        emitShopSyncEvent("stock:updated", { category: "cool_drinks" });
      }
    }

    return jsonOk({
      message: result.replayed
        ? `Order ${result.order.orderNumber} was already cancelled.`
        : `Cancelled order ${result.order.orderNumber} and released reserved drinks.`,
      replayed: result.replayed,
      order: result.order,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
