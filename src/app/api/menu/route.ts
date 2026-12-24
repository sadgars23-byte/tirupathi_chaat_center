import { NextRequest } from "next/server";
import { MENU_CATEGORIES, type MenuCategorySlug } from "@/config/initial-menu";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { emitShopSyncEvent } from "@/lib/realtime/event-bus";
import { isValidMenuCategory, parseMenuItemMutationPayload } from "@/lib/validation/menu";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const passive = request.nextUrl.searchParams.get("passive") === "1";
    await requireStaffSession({ touch: !passive });

    const categoryParam = request.nextUrl.searchParams.get("category");
    const statusParam = request.nextUrl.searchParams.get("status");
    const searchParam = request.nextUrl.searchParams.get("search") ?? undefined;
    const orderableOnly = request.nextUrl.searchParams.get("orderableOnly") === "1";

    let category: MenuCategorySlug | undefined;
    if (categoryParam && categoryParam !== "all") {
      if (!isValidMenuCategory(categoryParam)) {
        throw new AppError("Invalid category filter.", 400, "INVALID_CATEGORY");
      }
      category = categoryParam;
    }

    let status: "active" | "inactive" | "all" = "all";
    if (orderableOnly || statusParam === "active") {
      status = "active";
    } else if (statusParam === "inactive") {
      status = "inactive";
    }

    const repo = getDbRepository();
    const [items, counts] = await Promise.all([
      repo.listMenuItems({ category, status, search: searchParam, orderableOnly }),
      repo.getMenuSummaryCounts(),
    ]);

    return jsonOk({
      categories: MENU_CATEGORIES,
      items,
      counts,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffSession({ touch: true });
    const body = await request.json().catch(() => null);
    const parsed = parseMenuItemMutationPayload(body);

    const repo = getDbRepository();
    const created = await repo.createMenuItem(parsed);
    const counts = await repo.getMenuSummaryCounts();

    emitShopSyncEvent("menu:created", {
      entityId: created.id,
      category: created.category,
    });

    return jsonOk(
      {
        message: `Added "${created.name}" to ${created.category === "chaat_center" ? "Chaat Center" : "Cool Drinks"}.`,
        item: created,
        counts,
      },
      201
    );
  } catch (error) {
    return handleApiError(error);
  }
}
