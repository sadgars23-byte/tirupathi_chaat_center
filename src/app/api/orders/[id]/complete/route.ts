import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
import type { PaymentMethod } from "@/lib/db/types";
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
    const body = (await request.json().catch(() => ({}))) as {
      idempotencyKey?: unknown;
      paymentMethod?: unknown;
      creditCustomerId?: unknown;
      newCreditCustomer?: unknown;
    };

    const rawMethod = body?.paymentMethod;
    let paymentMethod: PaymentMethod = "cash";
    if (rawMethod === undefined || rawMethod === "cash") {
      paymentMethod = "cash";
    } else if (rawMethod === "phonepe") {
      paymentMethod = "phonepe";
    } else if (rawMethod === "credit") {
      paymentMethod = "credit";
    } else {
      throw new AppError("Payment method must be Cash, PhonePe, or Credit.", 400, "INVALID_PAYMENT_METHOD");
    }

    let creditCustomerId: string | undefined;
    let newCreditCustomer: { name: string; phone?: string } | undefined;

    if (paymentMethod === "credit") {
      if (typeof body?.creditCustomerId === "string" && body.creditCustomerId.trim().length > 0) {
        creditCustomerId = body.creditCustomerId.trim();
      } else if (body?.newCreditCustomer && typeof body.newCreditCustomer === "object") {
        const rawCustomer = body.newCreditCustomer as { name?: unknown; phone?: unknown };
        const name = typeof rawCustomer.name === "string" ? rawCustomer.name.trim() : "";
        if (!name) {
          throw new AppError("Person name is required for Credit orders.", 400, "VALIDATION_ERROR");
        }
        const phone =
          typeof rawCustomer.phone === "string" && rawCustomer.phone.trim().length > 0
            ? rawCustomer.phone.trim()
            : undefined;
        newCreditCustomer = { name, phone };
      } else {
        throw new AppError(
          "Select an existing person or enter a new person name for Credit orders.",
          400,
          "CREDIT_CUSTOMER_REQUIRED"
        );
      }
    }

    const idempotencyKey = parseIdempotencyKey(body?.idempotencyKey, `complete:${id}`);

    const repo = getDbRepository();
    const result = await repo.completePendingOrder({
      orderId: id,
      idempotencyKey,
      paymentMethod,
      creditCustomerId,
      newCreditCustomer,
    });

    if (!result.replayed) {
      emitShopSyncEvent("order:completed", { entityId: result.order.id });
      if (result.order.items.some((i) => i.categorySnapshot === "cool_drinks")) {
        emitShopSyncEvent("stock:updated", { category: "cool_drinks" });
      }
    }

    const message = result.replayed
      ? `Order ${result.order.orderNumber} was already marked completed.`
      : paymentMethod === "credit"
        ? `Added order ${result.order.orderNumber} to ${result.order.creditCustomerName ?? "credit"} (not counted in sales until paid).`
        : `Completed order ${result.order.orderNumber}.`;

    return jsonOk({
      message,
      replayed: result.replayed,
      order: result.order,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
