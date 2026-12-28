import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const isPassive = request.nextUrl.searchParams.get("passive") === "1";
    await requireStaffSession({ touch: !isPassive });
    const { id } = await context.params;
    const repo = getDbRepository();
    const detail = await repo.getCreditCustomerDetail(id);
    return jsonOk(detail);
  } catch (error) {
    return handleApiError(error);
  }
}
