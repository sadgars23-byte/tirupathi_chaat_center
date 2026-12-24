import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { emitShopSyncEvent } from "@/lib/realtime/event-bus";
import { parseEditOrderPayload } from "@/lib/validation/orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffSession({ touch: true });
    const { id } = await context.params;
    const repo = getDbRepository();
    const order = await repo.getOrderById(id);
    if (!order) {
      throw new AppError("Order not found.", 404, "NOT_FOUND");
    }
    return jsonOk({ order });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffSession({ touch: true });
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const parsed = parseEditOrderPayload(body);

    const repo = getDbRepository();
    const result = await repo.editPendingOrder({
      orderId: id,
      items: parsed.items,
      idempotencyKey: parsed.idempotencyKey,
    });

    if (!result.replayed) {
      emitShopSyncEvent("order:updated", { entityId: result.order.id });
      emitShopSyncEvent("stock:updated", { category: "cool_drinks" });
    }

    return jsonOk({
      message: result.replayed
        ? `Order ${result.order.orderNumber} edits were already saved.`
        : `Updated pending order ${result.order.orderNumber}.`,
      replayed: result.replayed,
      order: result.order,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
