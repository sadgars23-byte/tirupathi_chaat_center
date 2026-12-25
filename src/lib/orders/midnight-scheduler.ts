import { getDbRepository } from "@/lib/db";
import { getNextIstMidnightIso } from "@/lib/date/ist";
import { emitShopSyncEvent } from "@/lib/realtime/event-bus";

const globalForScheduler = globalThis as typeof globalThis & {
  __tccMidnightTimerStarted?: boolean;
  __tccMidnightTimer?: ReturnType<typeof setTimeout>;
};

export async function runMidnightAutoCancelSweep(): Promise<{
  cancelledOrderCount: number;
  releasedDrinkLines: number;
}> {
  const repo = getDbRepository();
  const result = await repo.autoCancelExpiredPendingOrders();
  if (result.cancelledOrderCount > 0) {
    emitShopSyncEvent("order:cancelled");
    if (result.releasedDrinkLines > 0) {
      emitShopSyncEvent("stock:updated", { category: "cool_drinks" });
    }
  }
  return result;
}

export function startMidnightAutoCancelScheduler(): void {
  if (globalForScheduler.__tccMidnightTimerStarted) {
    return;
  }
  globalForScheduler.__tccMidnightTimerStarted = true;

  const scheduleNextRun = () => {
    const nextMidnightMs = Date.parse(getNextIstMidnightIso(new Date()));
    const delayMs = Math.max(5_000, nextMidnightMs - Date.now() + 2_000);

    const timer = setTimeout(async () => {
      try {
        await runMidnightAutoCancelSweep();
      } catch (err) {
        console.error("[Midnight Auto-Cancel Sweep Error]", err);
      } finally {
        scheduleNextRun();
      }
    }, delayMs);

    if (typeof timer.unref === "function") {
      timer.unref();
    }
    globalForScheduler.__tccMidnightTimer = timer;
  };

  // Run an initial catch-up sweep asynchronously at server boot
  void runMidnightAutoCancelSweep().catch((err) => {
    console.error("[Initial Midnight Catch-Up Error]", err);
  });

  scheduleNextRun();
}
