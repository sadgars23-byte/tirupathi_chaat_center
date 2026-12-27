"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDownUp,
  CheckCircle2,
  ClipboardCheck,
  History,
  Lock,
  Package,
  Plus,
  Search,
  SlidersHorizontal,
  X,
  XCircle,
} from "lucide-react";
import { SHOP_BRANDING } from "@/config/shop";
import { readCache, writeCache } from "@/lib/client/cache";
import { mutateJson } from "@/lib/client/network";
import type {
  CoolDrinkStockRecord,
  StockMovementRecord,
  StockMovementType,
} from "@/lib/db/types";
import {
  STOCK_MOVEMENT_LABELS,
  STOCK_MOVEMENT_TYPES,
  validateNonNegativeWholeQuantity,
  validatePositiveWholeQuantity,
} from "@/lib/validation/stock";
import { useShop } from "@/components/ShopProvider";
import { useToast } from "@/components/ToastProvider";

type ActiveTab = "stock" | "history";

function formatDateTime(iso: string): string {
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

function getMovementBadgeStyle(type: StockMovementType): string {
  switch (type) {
    case "received_stock":
    case "order_released":
      return "bg-[var(--success-soft)] text-[var(--success)]";
    case "stock_correction":
    case "order_restored":
      return "bg-[var(--warning-soft)] text-[var(--warning)]";
    case "order_reserved":
      return "bg-[var(--accent-soft)] text-[var(--accent)]";
    case "order_sold":
      return "bg-[var(--surface-muted)] text-[var(--text)]";
    case "initial_stock":
    default:
      return "bg-[var(--surface-muted)] text-[var(--text-muted)]";
  }
}

function formatQuantityDelta(movement: StockMovementRecord): string {
  if (movement.movementType === "order_sold") {
    return `${movement.quantityChanged} sold`;
  }
  if (movement.movementType === "order_restored") {
    return `${movement.quantityChanged} restored`;
  }
  if (movement.quantityChanged > 0) {
    return `+${movement.quantityChanged}`;
  }
  return String(movement.quantityChanged);
}

const STOCK_ITEMS_CACHE_KEY = "stock:items";
const STOCK_MOVEMENTS_CACHE_KEY_PREFIX = "stock:movements:";

export function StockManager() {
  const { lockNow, subscribeSync } = useShop();
  const { showToast } = useToast();

  const [tab, setTab] = useState<ActiveTab>("stock");
  const [searchQuery, setSearchQuery] = useState("");
  const [stockItems, setStockItems] = useState<CoolDrinkStockRecord[]>([]);
  const [loadingStock, setLoadingStock] = useState(true);
  const [stockError, setStockError] = useState<string | null>(null);

  // Movement history state & filters
  const [movements, setMovements] = useState<StockMovementRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [filterDrinkId, setFilterDrinkId] = useState<string>("all");
  const [filterType, setFilterType] = useState<string>("all");
  const [fromDate, setFromDate] = useState<string>("");
  const [toDate, setToDate] = useState<string>("");

  // Add Received Stock Modal state
  const [receiveTarget, setReceiveTarget] = useState<CoolDrinkStockRecord | null>(null);
  const [receiveQty, setReceiveQty] = useState("");
  const [receiveNote, setReceiveNote] = useState("");
  const [receiveKey, setReceiveKey] = useState("");
  const [receiveBusy, setReceiveBusy] = useState(false);
  const [receiveError, setReceiveError] = useState<string | null>(null);

  // Stock Correction Modal state (separate from Add Stock, requires explicit confirmation)
  const [correctTarget, setCorrectTarget] = useState<CoolDrinkStockRecord | null>(null);
  const [correctQty, setCorrectQty] = useState("");
  const [correctNote, setCorrectNote] = useState("");
  const [correctKey, setCorrectKey] = useState("");
  const [correctStep, setCorrectStep] = useState<"edit" | "confirm">("edit");
  const [correctBusy, setCorrectBusy] = useState(false);
  const [correctError, setCorrectError] = useState<string | null>(null);

  const fetchStock = useCallback(async (passive = false) => {
    try {
      const res = await fetch(`/api/stock${passive ? "?passive=1" : ""}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Unable to load stock items.");
      }
      const nextItems: CoolDrinkStockRecord[] = data.items ?? [];
      writeCache(STOCK_ITEMS_CACHE_KEY, nextItems);
      setStockItems(nextItems);
      setStockError(null);
    } catch (err) {
      setStockError(err instanceof Error ? err.message : "Failed to load Cool Drinks stock.");
    } finally {
      setLoadingStock(false);
    }
  }, []);

  const fetchHistory = useCallback(
    async (passive = false) => {
      const cacheKey = `${STOCK_MOVEMENTS_CACHE_KEY_PREFIX}${filterDrinkId}:${filterType}:${fromDate}:${toDate}`;
      try {
        const params = new URLSearchParams();
        if (passive) params.set("passive", "1");
        if (filterDrinkId !== "all") params.set("menuItemId", filterDrinkId);
        if (filterType !== "all") params.set("movementType", filterType);
        if (fromDate) params.set("fromDate", fromDate);
        if (toDate) params.set("toDate", toDate);

        const qs = params.toString();
        const res = await fetch(`/api/stock/movements${qs ? `?${qs}` : ""}`, {
          cache: "no-store",
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Unable to load stock movement history.");
        }
        const nextMovements: StockMovementRecord[] = data.movements ?? [];
        writeCache(cacheKey, nextMovements);
        setMovements(nextMovements);
        setHistoryError(null);
      } catch (err) {
        setHistoryError(err instanceof Error ? err.message : "Failed to load stock history.");
      } finally {
        setLoadingHistory(false);
      }
    },
    [filterDrinkId, filterType, fromDate, toDate]
  );

  useEffect(() => {
    const cached = readCache<CoolDrinkStockRecord[]>(STOCK_ITEMS_CACHE_KEY);
    if (cached) {
      setStockItems(cached);
      setLoadingStock(false);
    }
    void fetchStock(false);
  }, [fetchStock]);

  useEffect(() => {
    const cacheKey = `${STOCK_MOVEMENTS_CACHE_KEY_PREFIX}${filterDrinkId}:${filterType}:${fromDate}:${toDate}`;
    const cached = readCache<StockMovementRecord[]>(cacheKey);
    if (cached) {
      setMovements(cached);
      setLoadingHistory(false);
    }
    void fetchHistory(false);
  }, [fetchHistory, filterDrinkId, filterType, fromDate, toDate]);

  useEffect(() => {
    return subscribeSync((event) => {
      if (event.type === "stock:updated" || event.type.startsWith("menu:")) {
        void fetchStock(true);
        void fetchHistory(true);
      }
    });
  }, [fetchStock, fetchHistory, subscribeSync]);

  const filteredStock = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return stockItems;
    return stockItems.filter((item) => item.name.toLowerCase().includes(q));
  }, [stockItems, searchQuery]);

  const openReceiveModal = (item: CoolDrinkStockRecord) => {
    setReceiveTarget(item);
    setReceiveQty("");
    setReceiveNote("");
    setReceiveKey(`receive:${item.menuItemId}:${crypto.randomUUID()}`);
    setReceiveError(null);
  };

  const handleReceiveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!receiveTarget || receiveBusy) return;

    const check = validatePositiveWholeQuantity(receiveQty, "Received quantity");
    if (!check.ok) {
      setReceiveError(check.error);
      return;
    }

    setReceiveBusy(true);
    setReceiveError(null);
    try {
      const data = await mutateJson<{ message: string }>(
        `/api/stock/${receiveTarget.menuItemId}/receive`,
        {
          method: "POST",
          body: {
            quantityAdded: check.value,
            idempotencyKey: receiveKey,
            note: receiveNote.trim() || undefined,
          },
          actionDescription: "record received stock",
          onUnauthorized: () => lockNow("Session expired. Unlock counter to update stock."),
        }
      );
      setReceiveTarget(null);
      await Promise.all([fetchStock(false), fetchHistory(false)]);
      showToast("success", "Received stock recorded", data.message);
    } catch (err) {
      setReceiveError(err instanceof Error ? err.message : "Failed to add stock.");
    } finally {
      setReceiveBusy(false);
    }
  };

  const openCorrectModal = (item: CoolDrinkStockRecord) => {
    setCorrectTarget(item);
    setCorrectQty(String(item.quantityAvailable));
    setCorrectNote("");
    setCorrectKey(`correct:${item.menuItemId}:${crypto.randomUUID()}`);
    setCorrectStep("edit");
    setCorrectError(null);
  };

  const handleCorrectReview = (e: React.FormEvent) => {
    e.preventDefault();
    if (!correctTarget) return;

    const check = validateNonNegativeWholeQuantity(correctQty, "Corrected available quantity");
    if (!check.ok) {
      setCorrectError(check.error);
      return;
    }
    if (check.value === correctTarget.quantityAvailable) {
      setCorrectError("Corrected quantity matches the current available stock. Enter a different whole number.");
      return;
    }
    setCorrectError(null);
    setCorrectStep("confirm");
  };

  const handleCorrectConfirm = async () => {
    if (!correctTarget || correctBusy) return;

    const check = validateNonNegativeWholeQuantity(correctQty, "Corrected available quantity");
    if (!check.ok) {
      setCorrectError(check.error);
      setCorrectStep("edit");
      return;
    }

    setCorrectBusy(true);
    setCorrectError(null);
    try {
      const data = await mutateJson<{ message: string }>(
        `/api/stock/${correctTarget.menuItemId}/correct`,
        {
          method: "POST",
          body: {
            correctedAvailableQuantity: check.value,
            confirmed: true,
            idempotencyKey: correctKey,
            note: correctNote.trim() || undefined,
          },
          actionDescription: "apply stock correction",
          onUnauthorized: () => lockNow("Session expired. Unlock counter to correct stock."),
        }
      );
      setCorrectTarget(null);
      await Promise.all([fetchStock(false), fetchHistory(false)]);
      showToast("warning", "Stock correction applied", data.message);
    } catch (err) {
      setCorrectError(err instanceof Error ? err.message : "Failed to apply stock correction.");
      setCorrectStep("edit");
    } finally {
      setCorrectBusy(false);
    }
  };

  const parsedReceivePreview = validatePositiveWholeQuantity(receiveQty);
  const parsedCorrectPreview = validateNonNegativeWholeQuantity(correctQty);

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      {/* Header Banner */}
      <div className="flex flex-col justify-between gap-4 rounded-2xl border bg-[var(--surface)] p-4 shadow-xs sm:flex-row sm:items-center sm:p-5">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[var(--text)] sm:text-2xl">
            Cool Drinks Stock Management
          </h1>
          <p className="mt-1 text-xs text-[var(--text-muted)] sm:text-sm">
            Tracks whole-unit inventory for Cool Drinks only. Chaat Center items do not track stock.
          </p>
        </div>

        {/* Section Tabs */}
        <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[var(--bg)] p-1 sm:w-auto" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "stock"}
            onClick={() => setTab("stock")}
            className={`inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold transition ${
              tab === "stock"
                ? "bg-[var(--surface)] text-[var(--text)] shadow-xs"
                : "text-[var(--text-muted)] hover:text-[var(--text)]"
            }`}
          >
            <Package className="h-4 w-4" />
            <span>Current Stock ({stockItems.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "history"}
            onClick={() => setTab("history")}
            className={`inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold transition ${
              tab === "history"
                ? "bg-[var(--surface)] text-[var(--text)] shadow-xs"
                : "text-[var(--text-muted)] hover:text-[var(--text)]"
            }`}
          >
            <History className="h-4 w-4" />
            <span>Movement History</span>
          </button>
        </div>
      </div>

      {tab === "stock" ? (
        <>
          {/* Search Bar */}
          <div className="rounded-2xl border bg-[var(--surface)] p-3.5 shadow-xs">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search cool drinks by name..."
                aria-label="Search cool drinks by name"
                className="min-h-[46px] w-full rounded-xl border bg-[var(--bg)] pr-10 pl-10 text-base text-[var(--text)] placeholder:text-sm placeholder:text-[var(--text-muted)] focus:outline-2 focus:outline-[var(--accent)]"
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label="Clear drink search"
                  className="absolute top-1/2 right-2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
                >
                  <X className="h-4 w-4" />
                </button>
              ) : null}
            </div>
          </div>

          {stockError ? (
            <div
              role="alert"
              className="rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] p-4 text-sm font-medium text-[var(--danger)]"
            >
              {stockError}
            </div>
          ) : null}

          {loadingStock ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="h-44 animate-pulse rounded-2xl border bg-[var(--surface)]" />
              ))}
            </div>
          ) : filteredStock.length === 0 ? (
            <div className="rounded-2xl border border-dashed bg-[var(--surface)] px-6 py-12 text-center">
              <p className="text-base font-semibold text-[var(--text)]">
                No cool drinks found{searchQuery ? ` matching "${searchQuery}"` : ""}.
              </p>
            </div>
          ) : (
            <>
              {/* Desktop / Tablet Table */}
              <div className="hidden overflow-hidden rounded-2xl border bg-[var(--surface)] shadow-xs md:block">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b bg-[var(--bg)] text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
                      <tr>
                        <th className="px-4 py-3.5">Cool Drink</th>
                        <th className="px-4 py-3.5 text-right">Available</th>
                        <th className="px-4 py-3.5 text-right">Reserved (Pending)</th>
                        <th className="px-4 py-3.5 text-right">Total Sold</th>
                        <th className="px-4 py-3.5">Last Stock Update</th>
                        <th className="px-4 py-3.5">Status</th>
                        <th className="px-4 py-3.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {filteredStock.map((item) => (
                        <tr key={item.menuItemId} className="hover:bg-[var(--surface-hover)]">
                          <td className="px-4 py-3.5">
                            <p className="font-bold text-[var(--text)]">{item.name}</p>
                            {!item.isActive ? (
                              <span className="mt-0.5 inline-block rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                                Inactive in Menu
                              </span>
                            ) : null}
                          </td>
                          <td className="px-4 py-3.5 text-right text-base font-extrabold tabular-nums text-[var(--text)]">
                            {item.quantityAvailable}
                          </td>
                          <td className="px-4 py-3.5 text-right font-semibold tabular-nums text-[var(--text-muted)]">
                            {item.quantityReserved}
                          </td>
                          <td className="px-4 py-3.5 text-right font-semibold tabular-nums text-[var(--text-muted)]">
                            {item.quantitySold}
                          </td>
                          <td className="px-4 py-3.5 text-xs text-[var(--text-muted)]">
                            {formatDateTime(item.updatedAt)}
                          </td>
                          <td className="px-4 py-3.5">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${
                                item.stockStatus === "available"
                                  ? "bg-[var(--success-soft)] text-[var(--success)]"
                                  : "bg-[var(--danger-soft)] text-[var(--danger)]"
                              }`}
                            >
                              {item.stockStatus === "available" ? (
                                <>
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  Available
                                </>
                              ) : (
                                <>
                                  <XCircle className="h-3.5 w-3.5" />
                                  Out of Stock
                                </>
                              )}
                            </span>
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => openReceiveModal(item)}
                                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 text-xs font-bold text-[var(--accent-text)] hover:bg-[var(--accent-hover)]"
                              >
                                <Plus className="h-3.5 w-3.5" />
                                Add Stock
                              </button>
                              <button
                                type="button"
                                onClick={() => openCorrectModal(item)}
                                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border bg-[var(--surface)] px-3.5 text-xs font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]"
                              >
                                <SlidersHorizontal className="h-3.5 w-3.5" />
                                Correct
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Mobile Touch Cards */}
              <div className="grid gap-3 md:hidden">
                {filteredStock.map((item) => (
                  <article
                    key={item.menuItemId}
                    className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h2 className="text-base font-bold text-[var(--text)]">{item.name}</h2>
                        {!item.isActive ? (
                          <span className="mt-1 inline-block rounded bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                            Inactive in Menu
                          </span>
                        ) : null}
                      </div>
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${
                          item.stockStatus === "available"
                            ? "bg-[var(--success-soft)] text-[var(--success)]"
                            : "bg-[var(--danger-soft)] text-[var(--danger)]"
                        }`}
                      >
                        {item.stockStatus === "available" ? "Available" : "Out of Stock"}
                      </span>
                    </div>

                    <div className="mt-3 grid grid-cols-3 gap-2 rounded-xl bg-[var(--bg)] p-3 text-center">
                      <div>
                        <p className="text-[11px] text-[var(--text-muted)]">Available</p>
                        <p className="mt-0.5 text-lg font-extrabold tabular-nums text-[var(--text)]">
                          {item.quantityAvailable}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-[var(--text-muted)]">Reserved</p>
                        <p className="mt-0.5 text-lg font-bold tabular-nums text-[var(--text-muted)]">
                          {item.quantityReserved}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-[var(--text-muted)]">Sold</p>
                        <p className="mt-0.5 text-lg font-bold tabular-nums text-[var(--text-muted)]">
                          {item.quantitySold}
                        </p>
                      </div>
                    </div>

                    <p className="mt-2.5 text-xs text-[var(--text-muted)]">
                      Last updated: {formatDateTime(item.updatedAt)}
                    </p>

                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => openReceiveModal(item)}
                        className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 text-sm font-bold text-[var(--accent-text)] hover:bg-[var(--accent-hover)]"
                      >
                        <Plus className="h-4 w-4" />
                        Add Stock
                      </button>
                      <button
                        type="button"
                        onClick={() => openCorrectModal(item)}
                        className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border bg-[var(--surface)] px-3 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]"
                      >
                        <SlidersHorizontal className="h-4 w-4" />
                        Correct
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}
        </>
      ) : (
        /* Permanent Stock Movement History Tab */
        <div className="space-y-4">
          <div className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
              <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--text)]">
                <ArrowDownUp className="h-4 w-4 text-[var(--accent)]" />
                Permanent Stock Movement Ledger (Cannot Be Deleted)
              </p>
              {(filterDrinkId !== "all" || filterType !== "all" || fromDate || toDate) ? (
                <button
                  type="button"
                  onClick={() => {
                    setFilterDrinkId("all");
                    setFilterType("all");
                    setFromDate("");
                    setToDate("");
                  }}
                  className="text-xs font-semibold text-[var(--accent)] hover:underline"
                >
                  Clear Filters
                </button>
              ) : null}
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label htmlFor="filter-drink" className="block text-xs font-semibold text-[var(--text-muted)]">
                  Cool Drink
                </label>
                <select
                  id="filter-drink"
                  value={filterDrinkId}
                  onChange={(e) => setFilterDrinkId(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border bg-[var(--bg)] px-3 text-sm text-[var(--text)] focus:outline-2 focus:outline-[var(--accent)]"
                >
                  <option value="all">All Cool Drinks</option>
                  {stockItems.map((drink) => (
                    <option key={drink.menuItemId} value={drink.menuItemId}>
                      {drink.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="filter-type" className="block text-xs font-semibold text-[var(--text-muted)]">
                  Movement Type
                </label>
                <select
                  id="filter-type"
                  value={filterType}
                  onChange={(e) => setFilterType(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border bg-[var(--bg)] px-3 text-sm text-[var(--text)] focus:outline-2 focus:outline-[var(--accent)]"
                >
                  <option value="all">All Movement Types</option>
                  {STOCK_MOVEMENT_TYPES.map((typeKey) => (
                    <option key={typeKey} value={typeKey}>
                      {STOCK_MOVEMENT_LABELS[typeKey]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="filter-from" className="block text-xs font-semibold text-[var(--text-muted)]">
                  From Date
                </label>
                <input
                  id="filter-from"
                  type="date"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border bg-[var(--bg)] px-3 text-sm text-[var(--text)] focus:outline-2 focus:outline-[var(--accent)]"
                />
              </div>

              <div>
                <label htmlFor="filter-to" className="block text-xs font-semibold text-[var(--text-muted)]">
                  To Date
                </label>
                <input
                  id="filter-to"
                  type="date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border bg-[var(--bg)] px-3 text-sm text-[var(--text)] focus:outline-2 focus:outline-[var(--accent)]"
                />
              </div>
            </div>
          </div>

          {historyError ? (
            <div
              role="alert"
              className="rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] p-4 text-sm font-medium text-[var(--danger)]"
            >
              {historyError}
            </div>
          ) : null}

          {loadingHistory ? (
            <div className="h-56 animate-pulse rounded-2xl border bg-[var(--surface)]" />
          ) : movements.length === 0 ? (
            <div className="rounded-2xl border border-dashed bg-[var(--surface)] px-6 py-12 text-center">
              <p className="text-base font-semibold text-[var(--text)]">
                No stock movements match your current filters.
              </p>
            </div>
          ) : (
            <>
              {/* Desktop Historical Ledger Table */}
              <div className="hidden overflow-hidden rounded-2xl border bg-[var(--surface)] shadow-xs md:block">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b bg-[var(--bg)] text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
                      <tr>
                        <th className="px-4 py-3">Date & Time</th>
                        <th className="px-4 py-3">Cool Drink</th>
                        <th className="px-4 py-3">Movement Type</th>
                        <th className="px-4 py-3 text-right">Changed</th>
                        <th className="px-4 py-3 text-right">Previous Avail</th>
                        <th className="px-4 py-3 text-right">New Avail</th>
                        <th className="px-4 py-3">Order # / Note</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {movements.map((m) => (
                        <tr key={m.id} className="hover:bg-[var(--surface-hover)]">
                          <td className="px-4 py-3 text-xs whitespace-nowrap text-[var(--text-muted)]">
                            {formatDateTime(m.createdAt)}
                          </td>
                          <td className="px-4 py-3">
                            <p className="font-semibold text-[var(--text)]">{m.itemNameSnapshot}</p>
                            <p className="font-mono text-[11px] text-[var(--text-muted)]">
                              ID: {m.menuItemId.slice(0, 8)}
                            </p>
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`inline-block rounded-lg px-2.5 py-1 text-xs font-semibold ${getMovementBadgeStyle(
                                m.movementType
                              )}`}
                            >
                              {STOCK_MOVEMENT_LABELS[m.movementType]}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right font-bold tabular-nums text-[var(--text)]">
                            {formatQuantityDelta(m)}
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums text-[var(--text-muted)]">
                            {m.previousAvailable}
                          </td>
                          <td className="px-4 py-3 text-right font-bold tabular-nums text-[var(--text)]">
                            {m.newAvailable}
                          </td>
                          <td className="px-4 py-3 text-xs text-[var(--text-muted)]">
                            {m.relatedOrderNumber ? (
                              <span className="font-mono font-semibold text-[var(--text)]">
                                {m.relatedOrderNumber}
                              </span>
                            ) : (
                              <span>—</span>
                            )}
                            {m.note ? <p className="mt-0.5">{m.note}</p> : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Mobile Movement Cards */}
              <div className="grid gap-3 md:hidden">
                {movements.map((m) => (
                  <article key={m.id} className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-bold text-[var(--text)]">{m.itemNameSnapshot}</p>
                        <p className="font-mono text-[11px] text-[var(--text-muted)]">
                          ID: {m.menuItemId.slice(0, 8)}
                        </p>
                      </div>
                      <span
                        className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${getMovementBadgeStyle(
                          m.movementType
                        )}`}
                      >
                        {STOCK_MOVEMENT_LABELS[m.movementType]}
                      </span>
                    </div>

                    <div className="mt-3 flex items-center justify-between rounded-xl bg-[var(--bg)] px-3 py-2 text-xs">
                      <span>
                        Avail:{" "}
                        <strong className="tabular-nums text-[var(--text)]">
                          {m.previousAvailable} → {m.newAvailable}
                        </strong>
                      </span>
                      <span className="font-bold tabular-nums text-[var(--text)]">
                        {formatQuantityDelta(m)}
                      </span>
                    </div>

                    <div className="mt-2 flex items-center justify-between text-xs text-[var(--text-muted)]">
                      <span>{formatDateTime(m.createdAt)}</span>
                      {m.relatedOrderNumber ? (
                        <span className="font-mono font-semibold text-[var(--text)]">
                          {m.relatedOrderNumber}
                        </span>
                      ) : null}
                    </div>
                    {m.note ? (
                      <p className="mt-1 text-xs text-[var(--text-muted)]">{m.note}</p>
                    ) : null}
                  </article>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Add Received Stock Modal */}
      {receiveTarget ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="receive-stock-title"
        >
          <div className="w-full max-w-md rounded-2xl border bg-[var(--surface)] p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 id="receive-stock-title" className="text-lg font-bold text-[var(--text)]">
                Add Received Stock
              </h2>
              <button
                type="button"
                onClick={() => setReceiveTarget(null)}
                disabled={receiveBusy}
                aria-label="Close add received stock modal"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleReceiveSubmit} className="mt-4 space-y-4">
              <div className="rounded-xl border bg-[var(--bg)] p-3.5">
                <p className="text-sm font-bold text-[var(--text)]">{receiveTarget.name}</p>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  Current available stock:{" "}
                  <strong className="tabular-nums text-[var(--text)]">
                    {receiveTarget.quantityAvailable}
                  </strong>
                </p>
              </div>

              <div>
                <label htmlFor="receive-qty" className="block text-sm font-semibold text-[var(--text)]">
                  Additional Quantity Received
                </label>
                <input
                  id="receive-qty"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  step={1}
                  required
                  value={receiveQty}
                  onChange={(e) => setReceiveQty(e.target.value)}
                  placeholder="Enter positive whole number (e.g., 20)"
                  className="mt-1.5 min-h-[46px] w-full rounded-xl border bg-[var(--bg)] px-3.5 text-base tabular-nums text-[var(--text)] focus:outline-2 focus:outline-[var(--accent)]"
                />
              </div>

              {parsedReceivePreview.ok ? (
                <div className="rounded-xl border border-[var(--success)] bg-[var(--success-soft)] px-3.5 py-2.5 text-sm font-semibold text-[var(--success)]">
                  Updated available stock will be:{" "}
                  <span className="tabular-nums">
                    {receiveTarget.quantityAvailable + parsedReceivePreview.value}
                  </span>
                </div>
              ) : null}

              <div>
                <label htmlFor="receive-note" className="block text-sm font-semibold text-[var(--text)]">
                  Delivery Note (Optional)
                </label>
                <input
                  id="receive-note"
                  type="text"
                  maxLength={200}
                  value={receiveNote}
                  onChange={(e) => setReceiveNote(e.target.value)}
                  placeholder="e.g., Morning crate delivery"
                  className="mt-1.5 min-h-[46px] w-full rounded-xl border bg-[var(--bg)] px-3.5 text-base text-[var(--text)] focus:outline-2 focus:outline-[var(--accent)]"
                />
              </div>

              {receiveError ? (
                <div
                  role="alert"
                  className="rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] px-3.5 py-2.5 text-sm font-medium text-[var(--danger)]"
                >
                  {receiveError}
                </div>
              ) : null}

              <div className="flex flex-col-reverse gap-2.5 pt-2 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => setReceiveTarget(null)}
                  disabled={receiveBusy}
                  className="min-h-[46px] rounded-xl border px-5 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={receiveBusy}
                  className="min-h-[46px] rounded-xl bg-[var(--accent)] px-5 text-sm font-bold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                >
                  {receiveBusy ? "Recording..." : "Add Stock"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* Stock Correction Modal (Separate flow with confirmation & reserved stock protection) */}
      {correctTarget ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="correct-stock-title"
        >
          <div className="w-full max-w-md rounded-2xl border bg-[var(--surface)] p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 id="correct-stock-title" className="text-lg font-bold text-[var(--text)]">
                Correct Stock Count
              </h2>
              <button
                type="button"
                onClick={() => setCorrectTarget(null)}
                disabled={correctBusy}
                aria-label="Close stock correction modal"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 rounded-xl border bg-[var(--bg)] p-3.5 text-xs">
              <p className="text-sm font-bold text-[var(--text)]">{correctTarget.name}</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <div>
                  <span className="text-[var(--text-muted)]">Current Available: </span>
                  <strong className="tabular-nums text-[var(--text)]">
                    {correctTarget.quantityAvailable}
                  </strong>
                </div>
                <div className="flex items-center gap-1">
                  <Lock className="h-3 w-3 text-[var(--accent)]" />
                  <span className="text-[var(--text-muted)]">Reserved (Preserved): </span>
                  <strong className="tabular-nums text-[var(--text)]">
                    {correctTarget.quantityReserved}
                  </strong>
                </div>
              </div>
            </div>

            {correctStep === "edit" ? (
              <form onSubmit={handleCorrectReview} className="mt-4 space-y-4">
                <div>
                  <label htmlFor="correct-qty" className="block text-sm font-semibold text-[var(--text)]">
                    Corrected Available Quantity
                  </label>
                  <input
                    id="correct-qty"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    step={1}
                    required
                    value={correctQty}
                    onChange={(e) => setCorrectQty(e.target.value)}
                    className="mt-1.5 min-h-[46px] w-full rounded-xl border bg-[var(--bg)] px-3.5 text-base tabular-nums text-[var(--text)] focus:outline-2 focus:outline-[var(--accent)]"
                  />
                  <p className="mt-1 text-xs text-[var(--text-muted)]">
                    Enter actual unreserved available count (0 or higher). Pending reservations (
                    {correctTarget.quantityReserved}) cannot be overwritten.
                  </p>
                </div>

                <div>
                  <label htmlFor="correct-note" className="block text-sm font-semibold text-[var(--text)]">
                    Reason / Audit Note (Optional)
                  </label>
                  <input
                    id="correct-note"
                    type="text"
                    maxLength={200}
                    value={correctNote}
                    onChange={(e) => setCorrectNote(e.target.value)}
                    placeholder="e.g., Physical shelf recount / damaged bottle"
                    className="mt-1.5 min-h-[46px] w-full rounded-xl border bg-[var(--bg)] px-3.5 text-base text-[var(--text)] focus:outline-2 focus:outline-[var(--accent)]"
                  />
                </div>

                {correctError ? (
                  <div
                    role="alert"
                    className="rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] px-3.5 py-2.5 text-sm font-medium text-[var(--danger)]"
                  >
                    {correctError}
                  </div>
                ) : null}

                <div className="flex flex-col-reverse gap-2.5 pt-2 sm:flex-row sm:justify-end">
                  <button
                    type="button"
                    onClick={() => setCorrectTarget(null)}
                    className="min-h-[46px] rounded-xl border px-5 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="inline-flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl bg-[var(--warning)] px-5 text-sm font-bold text-white hover:opacity-90"
                  >
                    <ClipboardCheck className="h-4 w-4" />
                    Review Correction
                  </button>
                </div>
              </form>
            ) : (
              <div className="mt-4 space-y-4">
                <div className="rounded-xl border border-[var(--warning)] bg-[var(--warning-soft)] p-4 text-sm text-[var(--text)]">
                  <p className="flex items-center gap-2 font-bold text-[var(--warning)]">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    Confirm Stock Discrepancy Correction
                  </p>
                  {parsedCorrectPreview.ok ? (
                    <dl className="mt-3 space-y-1.5 text-xs">
                      <div className="flex justify-between">
                        <dt className="text-[var(--text-muted)]">Previous Available:</dt>
                        <dd className="font-bold tabular-nums">{correctTarget.quantityAvailable}</dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-[var(--text-muted)]">Corrected Available:</dt>
                        <dd className="font-bold tabular-nums">{parsedCorrectPreview.value}</dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-[var(--text-muted)]">Difference:</dt>
                        <dd className="font-bold tabular-nums">
                          {parsedCorrectPreview.value - correctTarget.quantityAvailable > 0
                            ? `+${parsedCorrectPreview.value - correctTarget.quantityAvailable}`
                            : parsedCorrectPreview.value - correctTarget.quantityAvailable}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-[var(--text-muted)]">Reserved (Preserved):</dt>
                        <dd className="font-bold tabular-nums">{correctTarget.quantityReserved}</dd>
                      </div>
                    </dl>
                  ) : null}
                </div>

                {correctError ? (
                  <div
                    role="alert"
                    className="rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] px-3.5 py-2.5 text-sm font-medium text-[var(--danger)]"
                  >
                    {correctError}
                  </div>
                ) : null}

                <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
                  <button
                    type="button"
                    onClick={() => setCorrectStep("edit")}
                    disabled={correctBusy}
                    className="min-h-[46px] rounded-xl border px-5 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCorrectConfirm()}
                    disabled={correctBusy}
                    className="min-h-[46px] rounded-xl bg-[var(--warning)] px-5 text-sm font-bold text-white hover:opacity-90 disabled:opacity-50"
                  >
                    {correctBusy ? "Applying..." : "Confirm Correction"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
