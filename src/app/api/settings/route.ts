import { NextRequest } from "next/server";
import { handleApiError, jsonOk } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { emitShopSyncEvent } from "@/lib/realtime/event-bus";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireStaffSession({ touch: true });
    const repo = getDbRepository();
    const [settings, dbStatus, activeDevices] = await Promise.all([
      repo.getOperationalSettings(),
      repo.getDatabaseStatus(),
      repo.countActiveStaffSessions(),
    ]);

    return jsonOk({
      settings,
      dbStatus,
      activeDevices,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    await requireStaffSession({ touch: true });
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new AppError("Invalid settings payload.", 400, "INVALID_PAYLOAD");
    }

    const record = body as Record<string, unknown>;
    const forbiddenFields = [
      "shopName",
      "name",
      "tagline",
      "inactivityTimeoutMinutes",
      "defaultChaatPricePaise",
      "defaultCoolDrinkPricePaise",
    ];
    for (const field of forbiddenFields) {
      if (field in record) {
        throw new AppError(
          `Setting "${field}" is fixed by shop policy and cannot be changed through the website.`,
          400,
          "SETTING_LOCKED"
        );
      }
    }

    const soundAlertsEnabled =
      typeof record.soundAlertsEnabled === "boolean" ? record.soundAlertsEnabled : undefined;
    const compactCardsEnabled =
      typeof record.compactCardsEnabled === "boolean" ? record.compactCardsEnabled : undefined;

    if (soundAlertsEnabled === undefined && compactCardsEnabled === undefined) {
      throw new AppError("No valid operational settings provided.", 400, "NO_CHANGES");
    }

    const repo = getDbRepository();
    const updated = await repo.updateOperationalSettings({
      soundAlertsEnabled,
      compactCardsEnabled,
    });

    emitShopSyncEvent("settings:updated");

    return jsonOk({
      message: "Operational preferences saved.",
      settings: updated,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
