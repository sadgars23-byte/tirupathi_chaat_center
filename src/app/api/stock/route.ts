import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const passive = request.nextUrl.searchParams.get("passive") === "1";
    await requireStaffSession({ touch: !passive });

    const search = request.nextUrl.searchParams.get("search") ?? undefined;
    const repo = getDbRepository();
    const items = await repo.listCoolDrinkStock({ search });

    return jsonOk({ items });
  } catch (error) {
    return handleApiError(error);
  }
}
