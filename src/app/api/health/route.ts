import { getDbRepository } from "@/lib/db";
import { handleApiError, jsonOk } from "@/lib/api-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const repo = getDbRepository();
    const dbStatus = await repo.getDatabaseStatus();
    return jsonOk({
      ok: dbStatus.healthy,
      mode: dbStatus.mode,
      realtimeMode: dbStatus.realtimeMode,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
