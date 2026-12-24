import { getDbRepository } from "@/lib/db";
import type {
  DbRepository,
  OrderStockLineInput,
  OrderStockTransitionResult,
} from "@/lib/db/types";
import { emitShopSyncEvent } from "@/lib/realtime/event-bus";

/**
 * Backend Order-Lifecycle Stock Integration Service
 * Prepared in Phase 3 for seamless transactional use in Phase 4.
 * - Ignores Chaat Center items cleanly (never affects stock).
 * - Uses atomic DB transactions & idempotency keys to prevent double-mutations or overselling.
 */

export async function reserveOrderStock(
  input: {
    orderNumber: string;
    items: OrderStockLineInput[];
    idempotencyKey?: string;
    note?: string;
  },
  repoOverride?: DbRepository
): Promise<OrderStockTransitionResult> {
  const repo = repoOverride ?? getDbRepository();
  const result = await repo.reserveStockForOrder({
    orderNumber: input.orderNumber,
    items: input.items,
    idempotencyKey: input.idempotencyKey ?? `order:${input.orderNumber}:reserve`,
    note: input.note,
  });

  if (!result.replayed && result.affectedDrinks > 0 && !repoOverride) {
    emitShopSyncEvent("stock:updated", { category: "cool_drinks" });
  }
  return result;
}

export async function releaseCancelledOrderStock(
  input: {
    orderNumber: string;
    idempotencyKey?: string;
    note?: string;
  },
  repoOverride?: DbRepository
): Promise<OrderStockTransitionResult> {
  const repo = repoOverride ?? getDbRepository();
  const result = await repo.releaseStockForCancelledOrder({
    orderNumber: input.orderNumber,
    idempotencyKey: input.idempotencyKey ?? `order:${input.orderNumber}:release`,
    note: input.note ?? "Order cancelled",
  });

  if (!result.replayed && result.affectedDrinks > 0 && !repoOverride) {
    emitShopSyncEvent("stock:updated", { category: "cool_drinks" });
  }
  return result;
}

export async function completeOrderStock(
  input: {
    orderNumber: string;
    idempotencyKey?: string;
    note?: string;
  },
  repoOverride?: DbRepository
): Promise<OrderStockTransitionResult> {
  const repo = repoOverride ?? getDbRepository();
  const result = await repo.completeStockForOrder({
    orderNumber: input.orderNumber,
    idempotencyKey: input.idempotencyKey ?? `order:${input.orderNumber}:complete`,
    note: input.note ?? "Order completed",
  });

  if (!result.replayed && result.affectedDrinks > 0 && !repoOverride) {
    emitShopSyncEvent("stock:updated", { category: "cool_drinks" });
  }
  return result;
}

export async function reopenCompletedOrderStock(
  input: {
    orderNumber: string;
    idempotencyKey?: string;
    note?: string;
  },
  repoOverride?: DbRepository
): Promise<OrderStockTransitionResult> {
  const repo = repoOverride ?? getDbRepository();
  const result = await repo.reopenStockForCompletedOrder({
    orderNumber: input.orderNumber,
    idempotencyKey: input.idempotencyKey ?? `order:${input.orderNumber}:reopen`,
    note: input.note ?? "Completed order reopened",
  });

  if (!result.replayed && result.affectedDrinks > 0 && !repoOverride) {
    emitShopSyncEvent("stock:updated", { category: "cool_drinks" });
  }
  return result;
}

export async function releaseMidnightPendingOrdersStock(
  input: {
    businessDayStartIso: string;
    idempotencyKeyPrefix?: string;
  },
  repoOverride?: DbRepository
): Promise<{ cancelledOrderCount: number; releasedItemCount: number }> {
  const repo = repoOverride ?? getDbRepository();
  const dayKey = input.businessDayStartIso.slice(0, 10);
  const result = await repo.releaseMidnightPendingOrdersStock({
    businessDayStartIso: input.businessDayStartIso,
    idempotencyKeyPrefix: input.idempotencyKeyPrefix ?? `midnight_cancel:${dayKey}`,
  });

  if (result.releasedItemCount > 0 && !repoOverride) {
    emitShopSyncEvent("stock:updated", { category: "cool_drinks" });
  }
  return result;
}
