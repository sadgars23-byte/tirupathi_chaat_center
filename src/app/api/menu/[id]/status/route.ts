import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { emitShopSyncEvent } from "@/lib/realtime/event-bus";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffSession({ touch: true });
    const { id } = await context.params;
    const body = await request.json().catch(() => null);

    if (!body || typeof body !== "object" || typeof (body as { isActive?: unknown }).isActive !== "boolean") {
      throw new AppError("'isActive' boolean field is required.", 400, "INVALID_PAYLOAD");
    }

    const isActive = (body as { isActive: boolean }).isActive;
    const repo = getDbRepository();
    const updated = await repo.setMenuItemActiveStatus(id, isActive);
    const counts = await repo.getMenuSummaryCounts();

    emitShopSyncEvent("menu:status_changed", {
      entityId: updated.id,
      category: updated.category,
    });

    return jsonOk({
      message: isActive
        ? `Reactivated "${updated.name}". It is now available for orders.`
        : `Deactivated "${updated.name}". It cannot be added to new orders, while past records remain intact.`,
      item: updated,
      counts,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
