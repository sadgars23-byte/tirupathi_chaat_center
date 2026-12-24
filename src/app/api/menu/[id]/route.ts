import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { emitShopSyncEvent } from "@/lib/realtime/event-bus";
import { parseMenuItemMutationPayload } from "@/lib/validation/menu";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffSession({ touch: true });
    const { id } = await context.params;
    const repo = getDbRepository();
    const item = await repo.getMenuItemById(id);
    if (!item) {
      throw new AppError("Menu item not found.", 404, "NOT_FOUND");
    }
    return jsonOk({ item });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffSession({ touch: true });
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const parsed = parseMenuItemMutationPayload(body);

    const repo = getDbRepository();
    const updated = await repo.updateMenuItem(id, parsed);
    const counts = await repo.getMenuSummaryCounts();

    emitShopSyncEvent("menu:updated", {
      entityId: updated.id,
      category: updated.category,
    });

    return jsonOk({
      message: `Updated "${updated.name}". Selling price remains locked.`,
      item: updated,
      counts,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE() {
  try {
    await requireStaffSession({ touch: true });
    throw new AppError(
      "Permanent deletion of menu items is disabled to preserve historical order records. Use deactivation instead.",
      405,
      "METHOD_NOT_ALLOWED"
    );
  } catch (error) {
    return handleApiError(error);
  }
}
