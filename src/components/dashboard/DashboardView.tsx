"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Award,
  Bell,
  CheckCircle2,
  Clock,
  Flame,
  IndianRupee,
  PlusCircle,
  Star,
  TrendingUp,
  X,
  XCircle,
} from "lucide-react";
import { CATEGORY_LABEL_MAP, formatPaiseToInr } from "@/config/initial-menu";
import { SHOP_BRANDING } from "@/config/shop";
import { readCache, writeCache } from "@/lib/client/cache";
import { formatWaitingTime } from "@/lib/date/ist";
import type { DashboardSummaryData, OrderRecord } from "@/lib/db/types";
import { shouldNotifyForIncomingEvent } from "@/lib/realtime/notifications";
import { useShop } from "@/components/ShopProvider";

function formatTime(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat(SHOP_BRANDING.locale, {
      timeStyle: "short",
      dateStyle: "short",
      timeZone: SHOP_BRANDING.timeZone,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

const DASHBOARD_CACHE_KEY = "dashboard:summary";

export function DashboardView() {
  const { sessionId, subscribeSync } = useShop();
  const [summary, setSummary] = useState<DashboardSummaryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [liveAlert, setLiveAlert] = useState<{
    eventId: string;
    orderNumber: string;
    totalPaise?: number;
  } | null>(null);

  const seenBannerEventsRef = React.useRef<Set<string>>(new Set());

  const fetchDashboard = useCallback(async (passive = false) => {
    try {
      const res = await fetch(`/api/dashboard${passive ? "?passive=1" : ""}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to load dashboard.");
      }
      setSummary(data.summary);
      writeCache(DASHBOARD_CACHE_KEY, data.summary);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load dashboard summary.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const cached = readCache<DashboardSummaryData>(DASHBOARD_CACHE_KEY);
    if (cached) {
      setSummary(cached);
      setLoading(false);
    }
    void fetchDashboard(false);
    return subscribeSync((event) => {
      if (
        event.type.startsWith("order:") ||
        event.type.startsWith("menu:")
      ) {
        void fetchDashboard(true);
      }

      if (shouldNotifyForIncomingEvent(event, sessionId, seenBannerEventsRef.current)) {
        setLiveAlert({
          eventId: event.eventId,
          orderNumber: event.orderNumber ?? "New Order",
          totalPaise: event.totalPaise,
        });
      }
    });
  }, [fetchDashboard, sessionId, subscribeSync]);

  // Update pending order waiting times client-side every 1 second without querying DB
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const renderCompactOrderCard = (
    order: OrderRecord,
    variant: "pending" | "completed" | "cancelled"
  ) => (
    <div key={order.id} className="rounded-xl border bg-[var(--bg)] p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-sm font-extrabold text-[var(--text)]">
              {order.orderNumber}
            </span>
            {variant === "pending" ? (
              <span className="rounded bg-[var(--warning-soft)] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[var(--warning)]">
                Pending
              </span>
            ) : variant === "completed" ? (
              <span className="rounded bg-[var(--success-soft)] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[var(--success)]">
                Completed
              </span>
            ) : (
              <span className="rounded bg-[var(--danger-soft)] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[var(--danger)]">
                {order.cancellationType === "automatic" ? "Auto Cancelled" : "Manual Cancelled"}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            Created: {formatTime(order.createdAt)}
          </p>
        </div>

        <div className="shrink-0 text-right">
          <p className="text-sm font-extrabold tabular-nums text-[var(--accent)]">
            {formatPaiseToInr(order.totalPaise)}
          </p>
          {variant === "pending" ? (
            <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-bold tabular-nums text-[var(--text)]">
              <Clock className="h-3 w-3 text-[var(--accent)]" />
              {formatWaitingTime(order.reopenedAt ?? order.createdAt, nowMs)}
            </p>
          ) : null}
        </div>
      </div>

      <p className="mt-2 truncate text-xs text-[var(--text)]">
        {order.items.map((i) => `${i.quantity}× ${i.itemNameSnapshot}`).join(", ")}
      </p>
    </div>
  );

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      {/* Cross-Device Visual Order Alert Banner (No Audio) */}
      {liveAlert ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--accent)] bg-[var(--accent-soft)] px-4 py-3 shadow-xs"
        >
          <div className="flex items-center gap-2.5">
            <Bell className="h-5 w-5 shrink-0 text-[var(--accent)]" />
            <p className="text-sm font-semibold text-[var(--text)]">
              New order <span className="font-mono font-bold">{liveAlert.orderNumber}</span>{" "}
              {typeof liveAlert.totalPaise === "number"
                ? `(${formatPaiseToInr(liveAlert.totalPaise)}) `
                : ""}
              received from another device.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/orders/active"
              className="inline-flex min-h-[38px] items-center gap-1 rounded-xl bg-[var(--accent)] px-3.5 text-xs font-bold text-[var(--accent-text)]"
            >
              View Active
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <button
              type="button"
              onClick={() => setLiveAlert(null)}
              aria-label="Dismiss new order alert"
              className="flex h-9 w-9 items-center justify-center rounded-xl hover:bg-[var(--surface)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      ) : null}

      {/* Top Shop Banner & Quick Actions */}
      <section className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs sm:p-6">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            {summary?.businessDateIst ? (
              <span className="inline-flex rounded-full bg-[var(--bg)] px-3 py-1 text-xs font-semibold text-[var(--text-muted)]">
                Shop Date (IST): {summary.businessDateIst}
              </span>
            ) : null}
            <h1 className="mt-2.5 text-2xl font-bold tracking-tight text-[var(--text)] sm:text-3xl">
              {SHOP_BRANDING.name}
            </h1>
            <p className="mt-0.5 text-sm text-[var(--text-muted)]">
              {SHOP_BRANDING.subtitle} • Daily Cash Counter Overview
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:flex sm:flex-wrap">
            <Link
              href="/orders/new"
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-sm font-bold text-[var(--accent-text)] hover:bg-[var(--accent-hover)]"
            >
              <PlusCircle className="h-4 w-4" />
              New Order
            </Link>
            <Link
              href="/orders/active"
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl border bg-[var(--surface)] px-4 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]"
            >
              <Flame className="h-4 w-4 text-[var(--accent)]" />
              Active Orders
            </Link>
          </div>
        </div>
      </section>

      {error ? (
        <div
          role="alert"
          className="rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] p-4 text-sm font-medium text-[var(--danger)]"
        >
          {error}
        </div>
      ) : null}

      {/* Today's Sales & Order Summary Cards (Completed orders only for sales; no stock quantities) */}
      <section className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <div className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Today&apos;s Sales
            </span>
            <IndianRupee className="h-4 w-4 text-[var(--success)]" />
          </div>
          <p className="mt-2.5 text-2xl font-extrabold tabular-nums text-[var(--text)]">
            {loading ? "..." : formatPaiseToInr(summary?.todayCompletedSalesPaise ?? 0)}
          </p>
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">Completed orders today</p>
        </div>

        <div className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Avg Order Value
            </span>
            <TrendingUp className="h-4 w-4 text-[var(--accent)]" />
          </div>
          <p className="mt-2.5 text-2xl font-extrabold tabular-nums text-[var(--text)]">
            {loading ? "..." : formatPaiseToInr(summary?.averageCompletedOrderPaise ?? 0)}
          </p>
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">Across completed bills</p>
        </div>

        <div className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Created Today
            </span>
            <PlusCircle className="h-4 w-4 text-[var(--accent)]" />
          </div>
          <p className="mt-2.5 text-2xl font-extrabold tabular-nums text-[var(--text)]">
            {loading ? "..." : summary?.totalOrdersCreatedToday ?? 0}
          </p>
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">All statuses combined</p>
        </div>

        <div className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Completed Today
            </span>
            <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
          </div>
          <p className="mt-2.5 text-2xl font-extrabold tabular-nums text-[var(--text)]">
            {loading ? "..." : summary?.completedOrdersToday ?? 0}
          </p>
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">By completion date</p>
        </div>

        <div className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Pending Active
            </span>
            <Flame className="h-4 w-4 text-[var(--warning)]" />
          </div>
          <p className="mt-2.5 text-2xl font-extrabold tabular-nums text-[var(--text)]">
            {loading ? "..." : summary?.pendingOrdersActive ?? 0}
          </p>
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">Waiting at counter</p>
        </div>

        <div className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Cancelled Today
            </span>
            <XCircle className="h-4 w-4 text-[var(--danger)]" />
          </div>
          <p className="mt-2.5 text-2xl font-extrabold tabular-nums text-[var(--text)]">
            {loading ? "..." : summary?.cancelledOrdersToday ?? 0}
          </p>
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">Excluded from sales</p>
        </div>
      </section>

      {/* Recent Orders Overview (Active, Completed, Cancelled) */}
      <section className="grid gap-4 lg:grid-cols-3">
        {/* Recent Active Orders */}
        <div className="flex flex-col rounded-2xl border bg-[var(--surface)] p-4 shadow-xs">
          <div className="flex items-center justify-between border-b pb-3">
            <h2 className="flex items-center gap-2 text-base font-bold text-[var(--text)]">
              <Flame className="h-4 w-4 text-[var(--warning)]" />
              Recent Active Orders
            </h2>
            <Link
              href="/orders/active"
              className="inline-flex items-center gap-1 text-xs font-bold text-[var(--accent)] hover:underline"
            >
              View All
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="mt-3 flex-1 space-y-2.5">
            {loading ? (
              <div className="h-28 animate-pulse rounded-xl bg-[var(--bg)]" />
            ) : !summary || summary.recentActiveOrders.length === 0 ? (
              <p className="rounded-xl border border-dashed bg-[var(--bg)] px-4 py-8 text-center text-xs text-[var(--text-muted)]">
                No active pending orders right now.
              </p>
            ) : (
              summary.recentActiveOrders.map((o) => renderCompactOrderCard(o, "pending"))
            )}
          </div>
        </div>

        {/* Recently Completed Orders */}
        <div className="flex flex-col rounded-2xl border bg-[var(--surface)] p-4 shadow-xs">
          <div className="flex items-center justify-between border-b pb-3">
            <h2 className="flex items-center gap-2 text-base font-bold text-[var(--text)]">
              <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
              Recently Completed
            </h2>
            <Link
              href="/orders/completed"
              className="inline-flex items-center gap-1 text-xs font-bold text-[var(--accent)] hover:underline"
            >
              View All
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="mt-3 flex-1 space-y-2.5">
            {loading ? (
              <div className="h-28 animate-pulse rounded-xl bg-[var(--bg)]" />
            ) : !summary || summary.recentCompletedOrders.length === 0 ? (
              <p className="rounded-xl border border-dashed bg-[var(--bg)] px-4 py-8 text-center text-xs text-[var(--text-muted)]">
                No completed orders yet.
              </p>
            ) : (
              summary.recentCompletedOrders.map((o) => renderCompactOrderCard(o, "completed"))
            )}
          </div>
        </div>

        {/* Recently Cancelled Orders */}
        <div className="flex flex-col rounded-2xl border bg-[var(--surface)] p-4 shadow-xs">
          <div className="flex items-center justify-between border-b pb-3">
            <h2 className="flex items-center gap-2 text-base font-bold text-[var(--text)]">
              <XCircle className="h-4 w-4 text-[var(--danger)]" />
              Recently Cancelled
            </h2>
            <Link
              href="/orders/cancelled"
              className="inline-flex items-center gap-1 text-xs font-bold text-[var(--accent)] hover:underline"
            >
              View All
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="mt-3 flex-1 space-y-2.5">
            {loading ? (
              <div className="h-28 animate-pulse rounded-xl bg-[var(--bg)]" />
            ) : !summary || summary.recentCancelledOrders.length === 0 ? (
              <p className="rounded-xl border border-dashed bg-[var(--bg)] px-4 py-8 text-center text-xs text-[var(--text-muted)]">
                No cancelled orders recorded.
              </p>
            ) : (
              summary.recentCancelledOrders.map((o) => renderCompactOrderCard(o, "cancelled"))
            )}
          </div>
        </div>
      </section>

      {/* Top-Selling Today & Frequently Ordered (Last 30 Days) */}
      <section className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border bg-[var(--surface)] p-5 shadow-xs">
          <div className="flex items-center justify-between border-b pb-3">
            <div className="flex items-center gap-2">
              <Award className="h-5 w-5 text-[var(--accent)]" />
              <h2 className="text-base font-bold text-[var(--text)]">
                Top-Selling Menu Items Today
              </h2>
            </div>
            <span className="text-xs text-[var(--text-muted)]">Completed orders only</span>
          </div>

          {loading ? (
            <div className="mt-4 h-36 animate-pulse rounded-xl bg-[var(--bg)]" />
          ) : !summary || summary.topSellingToday.length === 0 ? (
            <p className="mt-4 rounded-xl border border-dashed bg-[var(--bg)] px-4 py-8 text-center text-xs text-[var(--text-muted)]">
              No completed sales recorded today yet.
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {summary.topSellingToday.map((item, idx) => (
                <li
                  key={`${item.menuItemId}:${item.category}`}
                  className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg)] px-3.5 py-2.5 text-sm"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--surface)] text-xs font-extrabold text-[var(--accent)]">
                      {idx + 1}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-[var(--text)]">{item.itemName}</p>
                      <p className="text-[11px] text-[var(--text-muted)]">
                        {CATEGORY_LABEL_MAP[item.category]}
                      </p>
                    </div>
                  </div>
                  <span className="shrink-0 rounded-lg bg-[var(--success-soft)] px-2.5 py-1 text-xs font-bold tabular-nums text-[var(--success)]">
                    {item.quantitySold} sold
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-2xl border bg-[var(--surface)] p-5 shadow-xs">
          <div className="flex items-center justify-between border-b pb-3">
            <div className="flex items-center gap-2">
              <Star className="h-5 w-5 text-[var(--warning)]" />
              <h2 className="text-base font-bold text-[var(--text)]">
                Frequently Ordered & Favourites (30d)
              </h2>
            </div>
            <Link
              href="/orders/new"
              className="text-xs font-bold text-[var(--accent)] hover:underline"
            >
              Order Now
            </Link>
          </div>

          {loading ? (
            <div className="mt-4 h-36 animate-pulse rounded-xl bg-[var(--bg)]" />
          ) : !summary || summary.frequentlyOrdered30d.length === 0 ? (
            <p className="mt-4 rounded-xl border border-dashed bg-[var(--bg)] px-4 py-8 text-center text-xs text-[var(--text-muted)]">
              No completed 30-day sales or pinned favourites yet.
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {summary.frequentlyOrdered30d.map((item) => (
                <li
                  key={item.menuItemId}
                  className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg)] px-3.5 py-2.5 text-sm"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {item.isFavorite ? (
                      <Star className="h-4 w-4 shrink-0 fill-current text-[var(--warning)]" />
                    ) : null}
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-[var(--text)]">{item.itemName}</p>
                      <p className="text-[11px] text-[var(--text-muted)]">
                        {CATEGORY_LABEL_MAP[item.category]}
                      </p>
                    </div>
                  </div>
                  <span className="shrink-0 rounded-lg bg-[var(--surface)] px-2.5 py-1 text-xs font-bold tabular-nums text-[var(--text)]">
                    {item.quantitySold30d} sold (30d)
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
