import { NextRequest } from "next/server";
import { AUTH_CONSTANTS } from "@/config/shop";
import { handleApiError, jsonOk } from "@/lib/api-response";
import {
  getSessionCookieOptions,
  isHttpsRequest,
  requireStaffSession,
} from "@/lib/auth/session";
import { cookies } from "next/headers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const ctx = await requireStaffSession({ touch: true });
    const cookieStore = await cookies();
    const existingCookie = cookieStore.get(AUTH_CONSTANTS.sessionCookieName)?.value;

    const response = jsonOk({
      unlocked: true,
      expiresAt: ctx.session.expiresAt,
      lastActivityAt: ctx.session.lastActivityAt,
      timeoutMinutes: ctx.timeoutMinutes,
    });

    if (existingCookie) {
      response.cookies.set(
        AUTH_CONSTANTS.sessionCookieName,
        existingCookie,
        getSessionCookieOptions(new Date(ctx.session.expiresAt), isHttpsRequest(request))
      );
    }

    return response;
  } catch (error) {
    return handleApiError(error);
  }
}
