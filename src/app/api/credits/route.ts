import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { emitShopSyncEvent } from "@/lib/realtime/event-bus";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const isPassive = request.nextUrl.searchParams.get("passive") === "1";
    await requireStaffSession({ touch: !isPassive });
    const search = request.nextUrl.searchParams.get("search") ?? undefined;
    const repo = getDbRepository();
    const data = await repo.listCreditCustomers(search);
    return jsonOk(data);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffSession({ touch: true });
    const body = (await request.json().catch(() => ({}))) as {
      name?: unknown;
      phone?: unknown;
    };
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!name) {
      throw new AppError("Person name is required.", 400, "VALIDATION_ERROR");
    }
    const phone =
      typeof body?.phone === "string" && body.phone.trim().length > 0
        ? body.phone.trim()
        : undefined;

    const repo = getDbRepository();
    const customer = await repo.createCreditCustomer({ name, phone });
    emitShopSyncEvent("order:completed", { entityId: customer.id });

    return jsonOk(
      {
        message: `Added ${customer.name} to Credits.`,
        customer,
      },
      201
    );
  } catch (error) {
    return handleApiError(error);
  }
}
