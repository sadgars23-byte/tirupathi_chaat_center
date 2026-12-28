"use client";

import React, { useCallback, useEffect, useState } from "react";
import { XCircle } from "lucide-react";
import { formatPaiseToInr } from "@/config/initial-menu";
import { SHOP_BRANDING } from "@/config/shop";
import { readCache, writeCache } from "@/lib/client/cache";
import type { OrderRecord } from "@/lib/db/types";
import { useShop } from "@/components/ShopProvider";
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

const CANCELLED_ORDERS_CACHE_KEY = "orders:cancelled";

export function CancelledOrdersView() {
  const { subscribeSync } = useShop();
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchOrders = useCallback(async (passive = false) => {
    try {
      const res = await fetch(`/api/orders?status=cancelled${passive ? "&passive=1" : ""}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to load cancelled orders.");
      }
      const nextOrders: OrderRecord[] = data.orders ?? [];
      writeCache(CANCELLED_ORDERS_CACHE_KEY, nextOrders);
      setOrders(nextOrders);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load cancelled orders.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const cached = readCache<OrderRecord[]>(CANCELLED_ORDERS_CACHE_KEY);
    if (cached) {
      setOrders(cached);
      setLoading(false);
    }
    void fetchOrders(false);
    return subscribeSync((event) => {
      if (event.type.startsWith("order:")) {
        void fetchOrders(true);
      }
    });
  }, [fetchOrders, subscribeSync]);

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs sm:p-5">
        <h1 className="flex items-center gap-2 text-xl font-bold text-[var(--text)] sm:text-2xl">
          <XCircle className="h-6 w-6 text-[var(--danger)]" />
          Cancelled Orders ({orders.length})
        </h1>
        <p className="mt-1 text-xs text-[var(--text-muted)] sm:text-sm">
          Shows today&apos;s cancelled orders only. Older cancelled orders are automatically removed from the database. Cancelled orders are excluded from completed sales and reserved cool-drink stock is released.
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
          <p className="text-base font-semibold text-[var(--text)]">No cancelled orders recorded</p>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {orders.map((order) => {
            const isAutomatic = order.cancellationType === "automatic";
            return (
              <article
                key={order.id}
                className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs"
              >
                <div className="flex items-start justify-between gap-2 border-b pb-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-mono text-base font-extrabold text-[var(--text)]">
                        {order.orderNumber}
                      </h2>
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-bold uppercase ${
                          isAutomatic
                            ? "bg-[var(--warning-soft)] text-[var(--warning)]"
                            : "bg-[var(--danger-soft)] text-[var(--danger)]"
                        }`}
                      >
                        {isAutomatic ? "Automatic" : "Manual"}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[var(--text-muted)]">
                      Created: {formatDateTime(order.createdAt)}
                    </p>
                    <p className="text-xs text-[var(--text-muted)]">
                      Cancelled: {formatDateTime(order.cancelledAt)}
                    </p>
                  </div>

                  <div className="text-right">
                    <p className="text-xs text-[var(--text-muted)]">Original Total</p>
                    <p className="text-lg font-extrabold tabular-nums text-[var(--text)]">
                      {formatPaiseToInr(order.totalPaise)}
                    </p>
                  </div>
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

                <div className="mt-4 border-t pt-3">
                  <DownloadReceiptButton
                    orderId={order.id}
                    orderNumber={order.orderNumber}
                    fullWidth
                  />
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
