import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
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
    const paymentMethod = (body as { paymentMethod?: unknown })?.paymentMethod;
    if (paymentMethod !== undefined && paymentMethod !== "cash" && paymentMethod !== "phonepe") {
      throw new Error("Payment method must be Cash or PhonePe.");
    }
    const idempotencyKey = parseIdempotencyKey(
      (body as { idempotencyKey?: unknown })?.idempotencyKey,
      `complete:${id}`
    );

    const repo = getDbRepository();
    const result = await repo.completePendingOrder({ orderId: id, idempotencyKey, paymentMethod: paymentMethod === "phonepe" ? "phonepe" : "cash" });

    if (!result.replayed) {
      emitShopSyncEvent("order:completed", { entityId: result.order.id });
      if (result.order.items.some((i) => i.categorySnapshot === "cool_drinks")) {
        emitShopSyncEvent("stock:updated", { category: "cool_drinks" });
      }
    }

    return jsonOk({
      message: result.replayed
        ? `Order ${result.order.orderNumber} was already marked completed.`
        : `Completed order ${result.order.orderNumber}.`,
      replayed: result.replayed,
      order: result.order,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
