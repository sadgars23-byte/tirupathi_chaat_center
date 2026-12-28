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
    const body = (await request.json().catch(() => ({}))) as {
      amountPaise?: unknown;
      paymentMethod?: unknown;
      note?: unknown;
      idempotencyKey?: unknown;
    };

    const rawAmount = Number(body?.amountPaise);
    if (!Number.isFinite(rawAmount) || Math.trunc(rawAmount) <= 0) {
      throw new AppError("Enter a valid payment amount greater than ₹0.", 400, "INVALID_AMOUNT");
    }

    const paymentMethod = body?.paymentMethod;
    if (paymentMethod !== "cash" && paymentMethod !== "phonepe") {
      throw new AppError("Payment method must be Cash or PhonePe.", 400, "INVALID_PAYMENT_METHOD");
    }

    const note = typeof body?.note === "string" ? body.note.trim() : undefined;
    const idempotencyKey = parseIdempotencyKey(body?.idempotencyKey, `credit_pay:${id}`);

    const repo = getDbRepository();
    const result = await repo.recordCreditPayment({
      customerId: id,
      amountPaise: Math.trunc(rawAmount),
      paymentMethod,
      note,
      idempotencyKey,
    });

    if (!result.replayed) {
      emitShopSyncEvent("order:completed", { entityId: result.payment.id });
    }

    const rupees = (result.payment.amountPaise / 100).toFixed(2);
    return jsonOk({
      message: result.replayed
        ? `Payment of ₹${rupees} was already recorded.`
        : `Recorded ₹${rupees} (${paymentMethod === "phonepe" ? "PhonePe" : "Cash"}) for ${result.customer.name}. Added to today's sales.`,
      replayed: result.replayed,
      payment: result.payment,
      customer: result.customer,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
