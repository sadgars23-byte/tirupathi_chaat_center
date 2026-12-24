"use client";

import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, RotateCcw } from "lucide-react";
import { formatPaiseToInr } from "@/config/initial-menu";
import { SHOP_BRANDING } from "@/config/shop";
import { mutateJson } from "@/lib/client/network";
import type { OrderRecord } from "@/lib/db/types";
import { useShop } from "@/components/ShopProvider";
import { useToast } from "@/components/ToastProvider";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { DownloadReceiptButton } from "@/components/orders/DownloadReceiptButton";

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat(SHOP_BRANDING.locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: SHOP_BRANDING.timeZone,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function CompletedOrdersView() {
  const { lockNow, subscribeSync } = useShop();
  const { showToast } = useToast();

  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [reopenTarget, setReopenTarget] = useState<OrderRecord | null>(null);
  const [reopenKey, setReopenKey] = useState("");
  const [reopenBusy, setReopenBusy] = useState(false);

  const fetchOrders = useCallback(async (passive = false) => {
    try {
      const res = await fetch(`/api/orders?status=completed${passive ? "&passive=1" : ""}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to load completed orders.");
      }
      setOrders(data.orders ?? []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load completed orders.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchOrders(false);
    return subscribeSync((event) => {
      if (event.type.startsWith("order:")) {
        void fetchOrders(true);
      }
    });
  }, [fetchOrders, subscribeSync]);

  const openReopenConfirm = (order: OrderRecord) => {
    setReopenTarget(order);
    setReopenKey(`reopen:${order.id}:${crypto.randomUUID()}`);
  };

  const handleConfirmReopen = async () => {
    if (!reopenTarget || reopenBusy) return;
    setReopenBusy(true);
    try {
      const data = await mutateJson<{ message: string }>(`/api/orders/${reopenTarget.id}/reopen`, {
        method: "POST",
        body: { confirmed: true, idempotencyKey: reopenKey },
        actionDescription: "reopen this order",
        onUnauthorized: () => lockNow("Session expired. Unlock counter to modify orders."),
      });
      setReopenTarget(null);
      await fetchOrders(false);
      showToast("warning", "Order reopened to Pending", data.message);
    } catch (err) {
      showToast(
        "error",
        "Cannot reopen order",
        err instanceof Error ? err.message : "Unable to reopen completed order."
      );
      setReopenTarget(null);
    } finally {
      setReopenBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs sm:p-5">
        <h1 className="flex items-center gap-2 text-xl font-bold text-[var(--text)] sm:text-2xl">
          <CheckCircle2 className="h-6 w-6 text-[var(--success)]" />
          Completed Orders ({orders.length})
        </h1>
        <p className="mt-1 text-xs text-[var(--text-muted)] sm:text-sm">
          Completed orders cannot be edited directly. You may reopen an order (after confirmation
          and stock availability check) to move it back to Pending.
        </p>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] p-4 text-sm font-medium text-[var(--danger)]"
        >
          {error}
        </div>
      ) : null}

      {loading ? (
        <div className="grid gap-4 md:grid-cols-2">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div key={idx} className="h-52 animate-pulse rounded-2xl border bg-[var(--surface)]" />
          ))}
        </div>
      ) : orders.length === 0 ? (
        <div className="rounded-2xl border border-dashed bg-[var(--surface)] px-6 py-12 text-center">
          <p className="text-base font-semibold text-[var(--text)]">No completed orders yet</p>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {orders.map((order) => (
            <article
              key={order.id}
              className="flex flex-col justify-between rounded-2xl border bg-[var(--surface)] p-4 shadow-xs"
            >
              <div>
                <div className="flex items-start justify-between gap-2 border-b pb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="font-mono text-base font-extrabold text-[var(--text)]">
                        {order.orderNumber}
                      </h2>
                      <span className="rounded-md bg-[var(--success-soft)] px-2 py-0.5 text-[11px] font-bold uppercase text-[var(--success)]">
                        Completed
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[var(--text-muted)]">
                      Created: {formatDateTime(order.createdAt)}
                    </p>
                    <p className="text-xs text-[var(--text-muted)]">
                      Completed: {formatDateTime(order.completedAt)}
                    </p>
                  </div>

                  <p className="text-lg font-extrabold tabular-nums text-[var(--accent)]">
                    {formatPaiseToInr(order.totalPaise)}
                  </p>
                </div>

                <ul className="mt-3 space-y-1.5">
                  {order.items.map((item) => (
                    <li
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg)] px-3 py-2 text-sm"
                    >
                      <span className="truncate">
                        <strong>{item.quantity}×</strong> {item.itemNameSnapshot}{" "}
                        <span className="text-xs text-[var(--text-muted)]">
                          ({item.orderType === "parcel" ? "Parcel" : "Dine-in"})
                        </span>
                      </span>
                      <span className="shrink-0 font-semibold tabular-nums">
                        {formatPaiseToInr(item.lineTotalPaise)}
                      </span>
                    </li>
                  ))}
                </ul>

                {order.parcelChargePaise > 0 ? (
                  <p className="mt-2 text-xs text-[var(--text-muted)]">
                    Includes {formatPaiseToInr(order.parcelChargePaise)} parcel charge
                  </p>
                ) : null}
              </div>

              <div className="mt-4 grid grid-cols-1 gap-2 border-t pt-3 sm:grid-cols-2">
                <DownloadReceiptButton
                  orderId={order.id}
                  orderNumber={order.orderNumber}
                  fullWidth
                />
                <button
                  type="button"
                  onClick={() => openReopenConfirm(order)}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[var(--warning)] bg-[var(--warning-soft)] px-4 text-sm font-bold text-[var(--warning)] hover:opacity-90"
                >
                  <RotateCcw className="h-4 w-4" />
                  Reopen Order
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(reopenTarget)}
        title={`Reopen Order ${reopenTarget?.orderNumber ?? ""}?`}
        description="Warning: Reopening this completed order reverses its completed sales contribution, checks cool-drink stock availability to restore reservations, moves it back to Pending, and sets a new midnight auto-cancellation deadline."
        confirmLabel="Confirm Reopen Order"
        tone="warning"
        busy={reopenBusy}
        onConfirm={() => void handleConfirmReopen()}
        onCancel={() => setReopenTarget(null)}
      />
    </div>
  );
}
