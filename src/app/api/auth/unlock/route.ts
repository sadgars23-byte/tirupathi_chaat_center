import { NextRequest } from "next/server";
import { AUTH_CONSTANTS } from "@/config/shop";
import { handleApiError, jsonOk } from "@/lib/api-response";
import {
  getSessionCookieOptions,
  isHttpsRequest,
  unlockShopWithPin,
} from "@/lib/auth/session";
import { AppError } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      throw new AppError("PIN is required.", 400, "INVALID_PAYLOAD");
    }

    const { pin, deviceLabel } = body as { pin?: unknown; deviceLabel?: unknown };
    const label =
      typeof deviceLabel === "string" && deviceLabel.trim().length > 0
        ? deviceLabel.trim()
        : request.headers.get("user-agent")?.includes("Mobile")
          ? "Android / Mobile Counter"
          : "Desktop / Laptop Counter";

    const result = await unlockShopWithPin(pin, label);
    const response = jsonOk({
      unlocked: true,
      sessionId: result.session.id,
      expiresAt: result.session.expiresAt,
      lastActivityAt: result.session.lastActivityAt,
      timeoutMinutes: result.timeoutMinutes,
    });

    response.cookies.set(
      AUTH_CONSTANTS.sessionCookieName,
      result.cookieValue,
      getSessionCookieOptions(new Date(result.session.expiresAt), isHttpsRequest(request))
    );

    return response;
  } catch (error) {
    return handleApiError(error);
  }
}
