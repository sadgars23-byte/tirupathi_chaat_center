import { NextRequest } from "next/server";
import { AUTH_CONSTANTS } from "@/config/shop";
import { handleApiError, jsonOk } from "@/lib/api-response";
import {
  getClearedSessionCookieOptions,
  getCurrentStaffSession,
  isHttpsRequest,
} from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const ctx = await getCurrentStaffSession({ touch: false });
    if (ctx) {
      const repo = getDbRepository();
      await repo.revokeStaffSession(ctx.session.id);
    }

    const response = jsonOk({ unlocked: false });
    response.cookies.set(
      AUTH_CONSTANTS.sessionCookieName,
      "",
      getClearedSessionCookieOptions(isHttpsRequest(request))
    );
    return response;
  } catch (error) {
    return handleApiError(error);
  }
}
