import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { getCurrentStaffSession } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { runMidnightAutoCancelSweep } from "@/lib/orders/midnight-scheduler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function timingSafeEqualsString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function handleCronSweep(request: NextRequest) {
  try {
    const configuredSecret = process.env.CRON_SECRET?.trim();
    const authHeader = request.headers.get("authorization");
    const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
    const headerSecret = request.headers.get("x-cron-secret")?.trim() ?? null;
    const providedSecret = bearerToken || headerSecret;

    let authorized = false;
    if (configuredSecret && providedSecret && timingSafeEqualsString(providedSecret, configuredSecret)) {
      authorized = true;
    } else {
      const staffSession = await getCurrentStaffSession({ touch: false });
      if (staffSession) {
        authorized = true;
      }
    }

    if (!authorized) {
      throw new AppError("Unauthorized midnight cron invocation.", 401, "UNAUTHORIZED");
    }

    const result = await runMidnightAutoCancelSweep();
    return jsonOk({
      ok: true,
      ...result,
      executedAt: new Date().toISOString(),
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function GET(request: NextRequest) {
  return handleCronSweep(request);
}

export async function POST(request: NextRequest) {
  return handleCronSweep(request);
}
