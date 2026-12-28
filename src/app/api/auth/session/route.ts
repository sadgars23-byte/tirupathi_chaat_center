import { NextRequest } from "next/server";
import { AUTH_CONSTANTS } from "@/config/shop";
import { handleApiError, jsonOk } from "@/lib/api-response";
import {
  getClearedSessionCookieOptions,
  getCurrentStaffSession,
  isHttpsRequest,
} from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
import { getServerConfig } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const passive = request.nextUrl.searchParams.get("passive") === "1";
    const ctx = await getCurrentStaffSession({ touch: !passive });
    const repo = getDbRepository();
    const config = getServerConfig();
    const supabaseRealtimeConfig =
      config.databaseMode === "supabase" && config.supabaseUrl && config.supabaseAnonKey
        ? { url: config.supabaseUrl, anonKey: config.supabaseAnonKey }
        : null;

    if (!ctx) {
      const dbStatus = await repo.getDatabaseStatus();
      const res = jsonOk({
        unlocked: false,
        timeoutMinutes: AUTH_CONSTANTS.inactivityTimeoutMinutes,
        dbStatus,
        supabaseRealtimeConfig,
      });
      res.cookies.set(
        AUTH_CONSTANTS.sessionCookieName,
        "",
        getClearedSessionCookieOptions(isHttpsRequest(request))
      );
      return res;
    }

    // Session resolution already proved the database is reachable; skip redundant health ping.
    const activeDevices = await repo.countActiveStaffSessions();
    const dbStatus = {
      mode: config.databaseMode,
      engineLabel:
        config.databaseMode === "supabase"
          ? "Supabase Cloud PostgreSQL"
          : "Local SQLite Database",
      realtimeMode:
        config.databaseMode === "supabase" && config.supabaseAnonKey
          ? "Supabase Realtime + Server-Sent Events"
          : "Server-Sent Events (SSE)",
      supabaseConfigured: config.databaseMode === "supabase",
      healthy: true,
    };

    return jsonOk({
      unlocked: true,
      sessionId: ctx.session.id,
      expiresAt: ctx.session.expiresAt,
      lastActivityAt: ctx.session.lastActivityAt,
      timeoutMinutes: ctx.timeoutMinutes,
      activeDevices,
      dbStatus,
      supabaseRealtimeConfig,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
