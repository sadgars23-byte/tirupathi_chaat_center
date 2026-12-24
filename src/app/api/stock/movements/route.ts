import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
import type { StockMovementType } from "@/lib/db/types";
import { AppError } from "@/lib/errors";
import {
  isValidStockMovementType,
  parseShopDateBound,
} from "@/lib/validation/stock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const passive = request.nextUrl.searchParams.get("passive") === "1";
    await requireStaffSession({ touch: !passive });

    const menuItemId = request.nextUrl.searchParams.get("menuItemId")?.trim() || undefined;
    const rawType = request.nextUrl.searchParams.get("movementType")?.trim();
    const fromDateRaw = request.nextUrl.searchParams.get("fromDate");
    const toDateRaw = request.nextUrl.searchParams.get("toDate");

    let movementType: StockMovementType | undefined;
    if (rawType && rawType !== "all") {
      if (!isValidStockMovementType(rawType)) {
        throw new AppError("Invalid stock movement type filter.", 400, "INVALID_MOVEMENT_TYPE");
      }
      movementType = rawType;
    }

    const fromDate = parseShopDateBound(fromDateRaw, "start");
    const toDate = parseShopDateBound(toDateRaw, "end");
    if (fromDate && toDate && fromDate > toDate) {
      throw new AppError("Start date cannot be after end date.", 400, "INVALID_DATE_RANGE");
    }

    const repo = getDbRepository();
    const movements = await repo.listStockMovements({
      menuItemId,
      movementType,
      fromDate,
      toDate,
      limit: 250,
    });

    return jsonOk({ movements });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE() {
  try {
    await requireStaffSession({ touch: true });
    throw new AppError(
      "Stock movement history is permanent and cannot be deleted.",
      405,
      "METHOD_NOT_ALLOWED"
    );
  } catch (error) {
    return handleApiError(error);
  }
}
