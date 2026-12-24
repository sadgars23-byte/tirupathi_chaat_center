import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { changeShopPinForSession, requireStaffSession } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { emitShopSyncEvent } from "@/lib/realtime/event-bus";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const ctx = await requireStaffSession({ touch: true });
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      throw new AppError("Invalid JSON request body.", 400, "INVALID_PAYLOAD");
    }

    const { currentPin, newPin, confirmNewPin } = body as {
      currentPin?: unknown;
      newPin?: unknown;
      confirmNewPin?: unknown;
    };

    const result = await changeShopPinForSession(ctx.session.id, {
      currentPin,
      newPin,
      confirmNewPin,
    });

    emitShopSyncEvent("auth:pin_changed");

    return jsonOk({
      message: "Shop PIN updated successfully. Other devices will require the new PIN.",
      pinUpdatedAt: result.pinUpdatedAt,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
