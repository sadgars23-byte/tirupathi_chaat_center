import { cookies } from "next/headers";
import { AUTH_CONSTANTS } from "@/config/shop";
import {
  changeShopPinForSession,
  resolveSessionFromCookieValue,
  unlockShopWithPin,
  type ActiveSessionContext,
} from "@/lib/auth/service";
import { AppError } from "@/lib/errors";

export {
  changeShopPinForSession,
  resolveSessionFromCookieValue,
  unlockShopWithPin,
  type ActiveSessionContext,
};

export function isHttpsRequest(request?: { headers: Headers; nextUrl?: URL }): boolean {
  if (!request) return false;
  const forwardedProto = request.headers.get("x-forwarded-proto");
  if (forwardedProto) {
    return forwardedProto.split(",")[0]?.trim().toLowerCase() === "https";
  }
  return request.nextUrl?.protocol === "https:";
}

export function getSessionCookieOptions(expiresAt: Date, secure = false) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure,
    expires: expiresAt,
  };
}

export function getClearedSessionCookieOptions(secure = false) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure,
    maxAge: 0,
  };
}

export async function getCurrentStaffSession(options?: { touch?: boolean }): Promise<ActiveSessionContext | null> {
  const cookieStore = await cookies();
  const cookieVal = cookieStore.get(AUTH_CONSTANTS.sessionCookieName)?.value;
  return resolveSessionFromCookieValue(cookieVal, options);
}

export async function requireStaffSession(options?: { touch?: boolean }): Promise<ActiveSessionContext> {
  const ctx = await getCurrentStaffSession(options);
  if (!ctx) {
    throw new AppError("Shop counter is locked or session expired. Enter PIN to unlock.", 401, "SESSION_LOCKED");
  }
  return ctx;
}
