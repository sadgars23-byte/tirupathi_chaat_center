import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const passive = sp.get("passive") === "1";
    await requireStaffSession({ touch: !passive });

    const statusParam = (sp.get("status") ?? "all") as
      | "all"
      | "pending"
      | "completed"
      | "cancelled";
    const orderNumber = sp.get("orderNumber") ?? undefined;
    const fromDate = sp.get("fromDate") ?? undefined;
    const toDate = sp.get("toDate") ?? undefined;
    const page = sp.get("page") ? Number(sp.get("page")) : 1;
    const pageSize = sp.get("pageSize") ? Number(sp.get("pageSize")) : 25;

    const repo = getDbRepository();
    const result = await repo.searchOrderHistory({
      orderNumber,
      status: statusParam,
      fromDate,
      toDate,
      page: Number.isFinite(page) ? page : 1,
      pageSize: Number.isFinite(pageSize) ? pageSize : 25,
    });

    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
