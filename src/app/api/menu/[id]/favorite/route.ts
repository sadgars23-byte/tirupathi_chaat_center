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

    if (!body || typeof body !== "object" || typeof (body as { isFavorite?: unknown }).isFavorite !== "boolean") {
      throw new AppError("'isFavorite' boolean field is required.", 400, "INVALID_PAYLOAD");
    }

    const isFavorite = (body as { isFavorite: boolean }).isFavorite;
    const repo = getDbRepository();
    const updated = await repo.setMenuItemFavorite(id, isFavorite);

    emitShopSyncEvent("menu:updated", {
      entityId: updated.id,
      category: updated.category,
    });

    return jsonOk({
      message: isFavorite
        ? `Marked "${updated.name}" as a favourite.`
        : `Removed "${updated.name}" from favourites.`,
      item: updated,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
