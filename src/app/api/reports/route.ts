import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
import type { SalesReportPeriod } from "@/lib/db/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const passive = request.nextUrl.searchParams.get("passive") === "1";
    await requireStaffSession({ touch: !passive });

    const sp = request.nextUrl.searchParams;
    const period = (sp.get("period") ?? "daily") as SalesReportPeriod;
    const date = sp.get("date") ?? undefined;
    const month = sp.get("month") ?? undefined;
    const fromDate = sp.get("fromDate") ?? undefined;
    const toDate = sp.get("toDate") ?? undefined;

    const repo = getDbRepository();
    const report = await repo.getSalesReport({ period, date, month, fromDate, toDate });
    return jsonOk({ report });
  } catch (error) {
    return handleApiError(error);
  }
}
