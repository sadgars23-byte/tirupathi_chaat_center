import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { emitShopSyncEvent } from "@/lib/realtime/event-bus";
import { parseCreateOrderPayload } from "@/lib/validation/orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const passive = request.nextUrl.searchParams.get("passive") === "1";
    await requireStaffSession({ touch: !passive });

    const statusParam = request.nextUrl.searchParams.get("status") ?? "pending";
    if (statusParam !== "pending" && statusParam !== "completed" && statusParam !== "cancelled") {
      throw new AppError(
        "Status filter must be 'pending', 'completed', or 'cancelled'.",
        400,
        "INVALID_STATUS"
      );
    }

    const repo = getDbRepository();
    const orders = await repo.listOrdersByStatus(statusParam);
    return jsonOk({ orders });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const sessionCtx = await requireStaffSession({ touch: true });
    const body = await request.json().catch(() => null);
    const parsed = parseCreateOrderPayload(body);

    const repo = getDbRepository();
    const result = await repo.createPendingOrder(parsed);

    if (!result.replayed) {
      emitShopSyncEvent("order:created", {
        entityId: result.order.id,
        originSessionId: sessionCtx.session.id,
        orderNumber: result.order.orderNumber,
        totalPaise: result.order.totalPaise,
      });
      const hasCoolDrinks = result.order.items.some(
        (item) => item.categorySnapshot === "cool_drinks"
      );
      if (hasCoolDrinks) {
        emitShopSyncEvent("stock:updated", { category: "cool_drinks" });
      }
    }

    return jsonOk(
      {
        message: result.replayed
          ? `Order ${result.order.orderNumber} was already submitted.`
          : `Order ${result.order.orderNumber} created (Pending • Cash).`,
        replayed: result.replayed,
        order: result.order,
      },
      result.replayed ? 200 : 201
    );
  } catch (error) {
    return handleApiError(error);
  }
}
