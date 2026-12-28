"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  FileSpreadsheet,
  History,
  Loader2,
  Search,
  X,
} from "lucide-react";
import { CATEGORY_LABEL_MAP, formatPaiseToInr } from "@/config/initial-menu";
import { SHOP_BRANDING } from "@/config/shop";
import { readCache, writeCache } from "@/lib/client/cache";
import { downloadAuthenticatedFile } from "@/lib/client/download";
import { getIstDateString } from "@/lib/date/ist";
import type { OrderHistoryResult, OrderRecord } from "@/lib/db/types";
import { useShop } from "@/components/ShopProvider";
import { useToast } from "@/components/ToastProvider";
import { DownloadReceiptButton } from "@/components/orders/DownloadReceiptButton";

type HistoryStatusFilter = "all" | "pending" | "completed" | "cancelled";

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

function getStatusBadge(order: OrderRecord): { label: string; classes: string } {
  if (order.status === "completed") {
    if (order.paymentMethod === "credit") {
      return {
        label: order.creditCustomerName
          ? `Credit (Unpaid) • ${order.creditCustomerName}`
          : "Credit (Unpaid)",
        classes: "bg-[var(--warning-soft)] text-[var(--warning)]",
      };
    }
    return { label: "Completed", classes: "bg-[var(--success-soft)] text-[var(--success)]" };
  }
  if (order.status === "cancelled") {
    return {
      label: order.cancellationType === "automatic" ? "Cancelled (Auto)" : "Cancelled (Manual)",
      classes: "bg-[var(--danger-soft)] text-[var(--danger)]",
    };
  }
  return {
    label: order.reopenedAt ? "Pending (Reopened)" : "Pending",
    classes: "bg-[var(--warning-soft)] text-[var(--warning)]",
  };
}

export function OrderHistoryView() {
  const { lockNow, subscribeSync } = useShop();
  const { showToast } = useToast();

  const [orderNumberQuery, setOrderNumberQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<HistoryStatusFilter>("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [page, setPage] = useState(1);

  const [result, setResult] = useState<OrderHistoryResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedOrder, setSelectedOrder] = useState<OrderRecord | null>(null);
  const [exportBusy, setExportBusy] = useState<"pdf" | "xlsx" | null>(null);

  const queryParamsString = useMemo(() => {
    const params = new URLSearchParams({
      status: statusFilter,
      page: String(page),
      pageSize: "25",
    });
    if (orderNumberQuery.trim()) params.set("orderNumber", orderNumberQuery.trim());
    if (fromDate) params.set("fromDate", fromDate);
    if (toDate) params.set("toDate", toDate);
    return params.toString();
  }, [orderNumberQuery, statusFilter, fromDate, toDate, page]);

  const fetchHistory = useCallback(
    async (passive = false) => {
      if (fromDate && toDate && fromDate > toDate) {
        setError("From date cannot be later than To date.");
        setLoading(false);
        return;
      }

      const cacheKey = `orders:history:${queryParamsString}`;
      const cached = passive ? null : readCache<OrderHistoryResult>(cacheKey);
      if (cached) {
        setResult(cached);
        setLoading(false);
      } else if (!passive) {
        setLoading(true);
      }
      try {
        const res = await fetch(
          `/api/orders/history?${queryParamsString}${passive ? "&passive=1" : ""}`,
          { cache: "no-store" }
        );
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Failed to load order history.");
        }
        writeCache(cacheKey, data);
        setResult(data);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load order history.");
      } finally {
        setLoading(false);
      }
    },
    [fromDate, toDate, queryParamsString]
  );

  useEffect(() => {
    void fetchHistory(false);
  }, [fetchHistory]);

  useEffect(() => {
    return subscribeSync((event) => {
      if (event.type.startsWith("order:")) {
        void fetchHistory(true);
      }
    });
  }, [fetchHistory, subscribeSync]);

  const handleExport = async (format: "pdf" | "xlsx") => {
    if (exportBusy) return;
    if (fromDate && toDate && fromDate > toDate) {
      showToast("error", "Invalid range", "From date cannot be later than To date.");
      return;
    }

    setExportBusy(format);
    try {
      const mime =
        format === "pdf"
          ? "application/pdf"
          : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
      const params = new URLSearchParams({ format, status: statusFilter });
      if (orderNumberQuery.trim()) params.set("orderNumber", orderNumberQuery.trim());
      if (fromDate) params.set("fromDate", fromDate);
      if (toDate) params.set("toDate", toDate);

      const res = await downloadAuthenticatedFile({
        url: `/api/orders/history/export?${params.toString()}`,
        fallbackFilename: `Order-History-${statusFilter}.${format}`,
        expectedMimeSubstring: mime,
        onUnauthorized: () => lockNow("Session locked. Unlock to export order history."),
      });
      if (res) {
        showToast("success", `History ${format.toUpperCase()} Exported`, res.filename);
      }
    } catch (err) {
      showToast(
        "error",
        "Export failed",
        err instanceof Error ? err.message : "Unable to export order history."
      );
    } finally {
      setExportBusy(null);
    }
  };

  const todayIst = getIstDateString(new Date());

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      {/* Header & Exports */}
      <section className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs sm:p-6">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-bold text-[var(--text)] sm:text-2xl">
              <History className="h-6 w-6 text-[var(--accent)]" />
              Complete Order History
            </h1>
            <p className="mt-1 text-xs text-[var(--text-muted)] sm:text-sm">
              Search and export historical Pending, Completed, and Cancelled orders. Only Completed
              orders contribute to completed sales.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exportBusy !== null || loading}
              onClick={() => void handleExport("pdf")}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border bg-[var(--bg)] px-4 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)] disabled:opacity-50"
            >
              {exportBusy === "pdf" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4 text-[var(--accent)]" />
              )}
              {exportBusy === "pdf" ? "Generating PDF..." : "Export PDF"}
            </button>
            <button
              type="button"
              disabled={exportBusy !== null || loading}
              onClick={() => void handleExport("xlsx")}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-sm font-bold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              {exportBusy === "xlsx" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileSpreadsheet className="h-4 w-4" />
              )}
              {exportBusy === "xlsx" ? "Generating Excel..." : "Export Excel"}
            </button>
          </div>
        </div>

        {/* Search by Order Number + Status Filter + IST Date Filter (NO Customer Fields) */}
        <div className="mt-5 grid gap-3 border-t pt-4 md:grid-cols-4">
          <div className="md:col-span-2">
            <label htmlFor="order-number-search" className="block text-xs font-semibold text-[var(--text-muted)]">
              Search by Order Number
            </label>
            <div className="relative mt-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                id="order-number-search"
                type="text"
                value={orderNumberQuery}
                onChange={(e) => {
                  setOrderNumberQuery(e.target.value);
                  setPage(1);
                }}
                placeholder="e.g. ORD-20261224-0001"
                className="min-h-[42px] w-full rounded-xl border bg-[var(--bg)] py-2 pr-3 pl-9 text-sm text-[var(--text)]"
              />
            </div>
          </div>

          <div>
            <label htmlFor="history-from-date" className="block text-xs font-semibold text-[var(--text-muted)]">
              From Date (IST Created)
            </label>
            <input
              id="history-from-date"
              type="date"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(1);
              }}
              className="mt-1 min-h-[42px] w-full rounded-xl border bg-[var(--bg)] px-3 text-sm text-[var(--text)]"
            />
          </div>

          <div>
            <label htmlFor="history-to-date" className="block text-xs font-semibold text-[var(--text-muted)]">
              To Date (IST Created)
            </label>
            <input
              id="history-to-date"
              type="date"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(1);
              }}
              className="mt-1 min-h-[42px] w-full rounded-xl border bg-[var(--bg)] px-3 text-sm text-[var(--text)]"
            />
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Order Status Filter">
            {(
              [
                { id: "all", label: "All" },
                { id: "pending", label: "Pending" },
                { id: "completed", label: "Completed" },
                { id: "cancelled", label: "Cancelled" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setStatusFilter(opt.id);
                  setPage(1);
                }}
                className={`min-h-[38px] rounded-xl border px-3.5 text-xs font-bold transition ${
                  statusFilter === opt.id
                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-text)]"
                    : "bg-[var(--bg)] text-[var(--text)] hover:bg-[var(--surface-muted)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setFromDate(todayIst);
                setToDate(todayIst);
                setPage(1);
              }}
              className="min-h-[36px] rounded-xl border bg-[var(--bg)] px-3 text-xs font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]"
            >
              Today Only
            </button>
            {(orderNumberQuery || statusFilter !== "all" || fromDate || toDate) ? (
              <button
                type="button"
                onClick={() => {
                  setOrderNumberQuery("");
                  setStatusFilter("all");
                  setFromDate("");
                  setToDate("");
                  setPage(1);
                }}
                className="min-h-[36px] rounded-xl border bg-[var(--bg)] px-3 text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text)]"
              >
                Reset Filters
              </button>
            ) : null}
          </div>
        </div>
      </section>

      {/* Counts Summary Strip */}
      {result ? (
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="rounded-xl border bg-[var(--surface)] p-3.5">
            <p className="text-[11px] font-bold uppercase text-[var(--text-muted)]">Matching Orders</p>
            <p className="mt-1 text-xl font-extrabold tabular-nums">{result.summary.all}</p>
          </div>
          <div className="rounded-xl border bg-[var(--surface)] p-3.5">
            <p className="text-[11px] font-bold uppercase text-[var(--success)]">Completed</p>
            <p className="mt-1 text-xl font-extrabold tabular-nums">{result.summary.completed}</p>
          </div>
          <div className="rounded-xl border bg-[var(--surface)] p-3.5">
            <p className="text-[11px] font-bold uppercase text-[var(--warning)]">Pending</p>
            <p className="mt-1 text-xl font-extrabold tabular-nums">{result.summary.pending}</p>
          </div>
          <div className="rounded-xl border bg-[var(--surface)] p-3.5">
            <p className="text-[11px] font-bold uppercase text-[var(--danger)]">Cancelled</p>
            <p className="mt-1 text-xl font-extrabold tabular-nums">{result.summary.cancelled}</p>
          </div>
          <div className="col-span-2 rounded-xl border bg-[var(--surface)] p-3.5 sm:col-span-1">
            <p className="text-[11px] font-bold uppercase text-[var(--text-muted)]">Completed Sales</p>
            <p className="mt-1 text-xl font-extrabold tabular-nums text-[var(--accent)]">
              {formatPaiseToInr(result.summary.completedSalesPaise)}
            </p>
          </div>
        </section>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] p-4 text-sm font-medium text-[var(--danger)]"
        >
          {error}
        </div>
      ) : null}

      {/* Ledger Table (Desktop) + Cards (Mobile) */}
      <section className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs">
        {loading ? (
          <div className="h-64 animate-pulse rounded-xl bg-[var(--bg)]" />
        ) : !result || result.orders.length === 0 ? (
          <div className="rounded-xl border border-dashed bg-[var(--bg)] px-6 py-12 text-center">
            <p className="text-base font-semibold text-[var(--text)]">No matching orders found</p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Adjust your Order Number, Date, or Status filters above.
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b text-xs uppercase text-[var(--text-muted)]">
                    <th className="py-2.5 pr-3">Order No</th>
                    <th className="py-2.5 px-2">Status</th>
                    <th className="py-2.5 px-2">Created (IST)</th>
                    <th className="py-2.5 px-2">Completed (IST)</th>
                    <th className="py-2.5 px-2">Items</th>
                    <th className="py-2.5 px-2 text-right">Parcel</th>
                    <th className="py-2.5 px-2 text-right">Total</th>
                    <th className="py-2.5 pl-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {result.orders.map((order) => {
                    const badge = getStatusBadge(order);
                    return (
                      <tr key={order.id} className="hover:bg-[var(--bg)]">
                        <td className="py-3 pr-3 font-mono text-xs font-extrabold text-[var(--text)]">
                          {order.orderNumber}
                        </td>
                        <td className="py-3 px-2">
                          <span className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-bold ${badge.classes}`}>
                            {badge.label}
                          </span>
                        </td>
                        <td className="py-3 px-2 text-xs text-[var(--text-muted)]">
                          {formatDateTime(order.createdAt)}
                        </td>
                        <td className="py-3 px-2 text-xs text-[var(--text-muted)]">
                          {formatDateTime(order.completedAt)}
                        </td>
                        <td className="max-w-xs py-3 px-2 text-xs text-[var(--text)]">
                          <span className="line-clamp-2">
                            {order.items
                              .map(
                                (i) =>
                                  `${i.quantity}× ${i.itemNameSnapshot} (${i.orderType === "parcel" ? "Parcel" : "Dine-in"})`
                              )
                              .join(", ")}
                          </span>
                        </td>
                        <td className="py-3 px-2 text-right text-xs tabular-nums">
                          {formatPaiseToInr(order.parcelChargePaise)}
                        </td>
                        <td className="py-3 px-2 text-right font-extrabold tabular-nums text-[var(--accent)]">
                          {formatPaiseToInr(order.totalPaise)}
                        </td>
                        <td className="py-3 pl-3">
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setSelectedOrder(order)}
                              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border bg-[var(--surface)] px-3 text-xs font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              Details
                            </button>
                            <DownloadReceiptButton
                              orderId={order.id}
                              orderNumber={order.orderNumber}
                              className="!min-h-[38px] !px-3 !text-xs"
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards */}
            <div className="space-y-3 lg:hidden">
              {result.orders.map((order) => {
                const badge = getStatusBadge(order);
                return (
                  <article key={order.id} className="rounded-xl border bg-[var(--bg)] p-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-mono text-sm font-extrabold text-[var(--text)]">
                          {order.orderNumber}
                        </p>
                        <span className={`mt-1 inline-block rounded px-2 py-0.5 text-[10px] font-bold uppercase ${badge.classes}`}>
                          {badge.label}
                        </span>
                      </div>
                      <p className="text-base font-extrabold tabular-nums text-[var(--accent)]">
                        {formatPaiseToInr(order.totalPaise)}
                      </p>
                    </div>
                    <p className="mt-2 text-xs text-[var(--text-muted)]">
                      Created: {formatDateTime(order.createdAt)}
                      {order.completedAt ? ` • Completed: ${formatDateTime(order.completedAt)}` : ""}
                    </p>
                    <p className="mt-1.5 text-xs text-[var(--text)]">
                      {order.items
                        .map(
                          (i) =>
                            `${i.quantity}× ${i.itemNameSnapshot} (${i.orderType === "parcel" ? "Parcel" : "Dine-in"})`
                        )
                        .join(", ")}
                    </p>
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedOrder(order)}
                        className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border bg-[var(--surface)] px-3 text-xs font-semibold text-[var(--text)]"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        View Details
                      </button>
                      <DownloadReceiptButton
                        orderId={order.id}
                        orderNumber={order.orderNumber}
                        fullWidth
                        className="!min-h-[42px] !text-xs"
                      />
                    </div>
                  </article>
                );
              })}
            </div>

            {/* Pagination Footer */}
            {result.totalPages > 1 ? (
              <div className="mt-4 flex items-center justify-between border-t pt-4">
                <p className="text-xs text-[var(--text-muted)]">
                  Page <strong>{result.page}</strong> of <strong>{result.totalPages}</strong> (
                  {result.totalCount} total orders)
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border bg-[var(--bg)] px-3 text-xs font-semibold disabled:opacity-40"
                  >
                    <ChevronLeft className="h-4 w-4" />
                    Prev
                  </button>
                  <button
                    type="button"
                    disabled={page >= result.totalPages}
                    onClick={() => setPage((p) => p + 1)}
                    className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border bg-[var(--bg)] px-3 text-xs font-semibold disabled:opacity-40"
                  >
                    Next
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </section>

      {/* Order Details & Individual Receipt Modal */}
      {selectedOrder ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="history-order-detail-title"
        >
          <div className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border bg-[var(--surface)] shadow-2xl">
            <div className="flex items-center justify-between border-b px-5 py-4">
              <div>
                <h2 id="history-order-detail-title" className="font-mono text-lg font-extrabold text-[var(--text)]">
                  {selectedOrder.orderNumber}
                </h2>
                <p className="text-xs text-[var(--text-muted)]">
                  Created: {formatDateTime(selectedOrder.createdAt)} •{" "}
                  {selectedOrder.paymentMethod === "credit"
                    ? `Credit (Pay Later)${selectedOrder.creditCustomerName ? ` — ${selectedOrder.creditCustomerName}` : ""}`
                    : selectedOrder.paymentMethod === "phonepe"
                      ? "PhonePe Payment"
                      : "Cash Payment"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedOrder(null)}
                aria-label="Close order details"
                className="flex h-10 w-10 items-center justify-center rounded-xl hover:bg-[var(--surface-muted)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              {(() => {
                const badge = getStatusBadge(selectedOrder);
                return (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-[var(--bg)] p-3">
                    <span className={`rounded-md px-2.5 py-1 text-xs font-bold uppercase ${badge.classes}`}>
                      {badge.label}
                    </span>
                    <div className="text-right text-xs text-[var(--text-muted)]">
                      {selectedOrder.completedAt ? (
                        <p>Completed: {formatDateTime(selectedOrder.completedAt)}</p>
                      ) : null}
                      {selectedOrder.cancelledAt ? (
                        <p>Cancelled: {formatDateTime(selectedOrder.cancelledAt)}</p>
                      ) : null}
                      {selectedOrder.reopenedAt ? (
                        <p>Reopened: {formatDateTime(selectedOrder.reopenedAt)}</p>
                      ) : null}
                    </div>
                  </div>
                );
              })()}

              <ul className="space-y-2">
                {selectedOrder.items.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-xl border bg-[var(--bg)] px-3.5 py-2.5 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-bold text-[var(--text)]">
                        {item.quantity}× {item.itemNameSnapshot}
                      </p>
                      <p className="text-xs text-[var(--text-muted)]">
                        {CATEGORY_LABEL_MAP[item.categorySnapshot]} •{" "}
                        {formatPaiseToInr(item.unitPricePaiseSnapshot)} each •{" "}
                        <strong>{item.orderType === "parcel" ? "Parcel" : "Dine-in"}</strong>
                      </p>
                    </div>
                    <span className="shrink-0 font-extrabold tabular-nums">
                      {formatPaiseToInr(item.lineTotalPaise)}
                    </span>
                  </li>
                ))}
              </ul>

              <dl className="space-y-1.5 rounded-xl border bg-[var(--bg)] p-4 text-sm">
                <div className="flex justify-between">
                  <dt className="text-[var(--text-muted)]">Item Subtotal</dt>
                  <dd className="font-semibold tabular-nums">
                    {formatPaiseToInr(selectedOrder.subtotalPaise)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[var(--text-muted)]">Parcel Charges</dt>
                  <dd className="font-semibold tabular-nums">
                    {formatPaiseToInr(selectedOrder.parcelChargePaise)}
                  </dd>
                </div>
                <div className="flex justify-between border-t pt-2 text-base font-extrabold">
                  <dt>{selectedOrder.status === "cancelled" ? "Original Total" : "Final Total"}</dt>
                  <dd className="tabular-nums text-[var(--accent)]">
                    {formatPaiseToInr(selectedOrder.totalPaise)}
                  </dd>
                </div>
              </dl>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t px-5 py-3.5">
              <DownloadReceiptButton
                orderId={selectedOrder.id}
                orderNumber={selectedOrder.orderNumber}
              />
              <button
                type="button"
                onClick={() => setSelectedOrder(null)}
                className="min-h-[44px] rounded-xl border px-4 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
