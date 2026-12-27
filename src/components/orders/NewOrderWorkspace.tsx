"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Banknote,
  CheckCircle2,
  Coffee,
  Minus,
  PackageCheck,
  Plus,
  Search,
  ShoppingBag,
  Sparkles,
  Star,
  Store,
  Trash2,
  X,
} from "lucide-react";
import {
  CATEGORY_LABEL_MAP,
  MENU_CATEGORIES,
  formatPaiseToInr,
  type MenuCategorySlug,
} from "@/config/initial-menu";
import { readCache, writeCache } from "@/lib/client/cache";
import { mutateJson } from "@/lib/client/network";
import type { OrderItemType, OrderRecord, OrderableMenuItem } from "@/lib/db/types";
import {
  PARCEL_CHARGE_PER_CHAAT_PAISE,
  calculateOrderBill,
} from "@/lib/validation/orders";
import { useShop } from "@/components/ShopProvider";
import { useToast } from "@/components/ToastProvider";
import { DownloadReceiptButton } from "@/components/orders/DownloadReceiptButton";

const ORDER_CATALOG_CACHE_KEY = "orders:catalog";

interface CartLine {
  lineKey: string; // `${menuItemId}:${orderType}`
  menuItemId: string;
  name: string;
  category: MenuCategorySlug;
  unitPricePaise: number;
  quantity: number;
  orderType: OrderItemType;
}

export function NewOrderWorkspace() {
  const { lockNow, subscribeSync } = useShop();
  const { showToast } = useToast();

  const [catalog, setCatalog] = useState<OrderableMenuItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [activeCategory, setActiveCategory] = useState<MenuCategorySlug>("chaat_center");
  const [searchQuery, setSearchQuery] = useState("");
  const [defaultOrderType, setDefaultOrderType] = useState<OrderItemType>("dine_in");

  const [cart, setCart] = useState<CartLine[]>([]);
  const [draftIdempotencyKey, setDraftIdempotencyKey] = useState(() => `ord_${crypto.randomUUID()}`);

  const [mobileSummaryOpen, setMobileSummaryOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [lastCreatedOrder, setLastCreatedOrder] = useState<OrderRecord | null>(null);
  const [favoriteBusyId, setFavoriteBusyId] = useState<string | null>(null);

  const fetchCatalog = useCallback(async (passive = false) => {
    try {
      const res = await fetch(`/api/orders/catalog${passive ? "?passive=1" : ""}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Unable to load active menu.");
      }
      const nextItems: OrderableMenuItem[] = data.items ?? [];
      writeCache(ORDER_CATALOG_CACHE_KEY, nextItems);
      setCatalog(nextItems);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to load menu catalog.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const cached = readCache<OrderableMenuItem[]>(ORDER_CATALOG_CACHE_KEY);
    if (cached) {
      setCatalog(cached);
      setLoading(false);
    }
    void fetchCatalog(false);
    return subscribeSync((event) => {
      if (
        event.type.startsWith("menu:") ||
        event.type === "stock:updated" ||
        event.type === "order:created"
      ) {
        void fetchCatalog(true);
      }
    });
  }, [fetchCatalog, subscribeSync]);

  // Keep cart line prices/availability synced if catalog updates live
  const catalogById = useMemo(() => {
    const map = new Map<string, OrderableMenuItem>();
    for (const item of catalog) {
      map.set(item.id, item);
    }
    return map;
  }, [catalog]);

  // Total reserved quantity inside the current draft cart per menuItemId (across dine-in + parcel lines)
  const cartQtyByMenuId = useMemo(() => {
    const map = new Map<string, number>();
    for (const line of cart) {
      map.set(line.menuItemId, (map.get(line.menuItemId) ?? 0) + line.quantity);
    }
    return map;
  }, [cart]);

  const bill = useMemo(
    () =>
      calculateOrderBill(
        cart.map((line) => ({
          category: line.category,
          name: line.name,
          unitPricePaise: line.unitPricePaise,
          quantity: line.quantity,
          orderType: line.orderType,
        }))
      ),
    [cart]
  );

  const categoryCounts = useMemo(() => {
    let chaat = 0;
    let drinks = 0;
    for (const item of catalog) {
      if (item.category === "chaat_center") chaat += 1;
      else drinks += 1;
    }
    return { chaat, drinks };
  }, [catalog]);

  const visibleMenuItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return catalog.filter((item) => {
      if (item.category !== activeCategory) return false;
      if (q && !item.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [catalog, activeCategory, searchQuery]);

  const handleToggleFavorite = async (item: OrderableMenuItem) => {
    if (favoriteBusyId) return;
    const nextFav = !item.isFavorite;
    setFavoriteBusyId(item.id);
    try {
      const data = await mutateJson<{ message: string }>(`/api/menu/${item.id}/favorite`, {
        method: "PATCH",
        body: { isFavorite: nextFav },
        actionDescription: "update favourite status",
        onUnauthorized: () => lockNow("Session expired. Unlock counter to update menu."),
      });
      await fetchCatalog(false);
      showToast("success", nextFav ? "Marked favourite" : "Removed favourite", data.message);
    } catch (err) {
      showToast(
        "error",
        "Favourite update failed",
        err instanceof Error ? err.message : "Failed to update favourite status."
      );
    } finally {
      setFavoriteBusyId(null);
    }
  };

  const handleAddItem = (item: OrderableMenuItem, chosenType: OrderItemType = defaultOrderType) => {
    setSubmitError(null);
    setLastCreatedOrder(null);

    if (item.category === "cool_drinks") {
      const available = item.stockAvailable ?? 0;
      const inCart = cartQtyByMenuId.get(item.id) ?? 0;
      if (available <= 0) {
        showToast("warning", "Out of stock", `"${item.name}" is out of stock and cannot be added.`);
        return;
      }
      if (inCart >= available) {
        showToast(
          "warning",
          "Stock limit reached",
          `Only ${available} unit${available === 1 ? "" : "s"} of "${item.name}" available.`
        );
        return;
      }
    }

    const lineKey = `${item.id}:${chosenType}`;
    setCart((prev) => {
      const existingIdx = prev.findIndex((l) => l.lineKey === lineKey);
      if (existingIdx >= 0) {
        return prev.map((l, idx) =>
          idx === existingIdx ? { ...l, quantity: l.quantity + 1 } : l
        );
      }
      return [
        ...prev,
        {
          lineKey,
          menuItemId: item.id,
          name: item.name,
          category: item.category,
          unitPricePaise: item.pricePaise,
          quantity: 1,
          orderType: chosenType,
        },
      ];
    });
  };

  const handleIncrementLine = (lineKey: string) => {
    setSubmitError(null);
    const target = cart.find((l) => l.lineKey === lineKey);
    if (!target) return;

    if (target.category === "cool_drinks") {
      const catalogItem = catalogById.get(target.menuItemId);
      const available = catalogItem?.stockAvailable ?? 0;
      const totalInCart = cartQtyByMenuId.get(target.menuItemId) ?? 0;
      if (totalInCart >= available) {
        showToast(
          "warning",
          "Insufficient stock",
          `Cannot exceed available stock (${available}) for "${target.name}".`
        );
        return;
      }
    }

    setCart((prev) =>
      prev.map((l) => (l.lineKey === lineKey ? { ...l, quantity: l.quantity + 1 } : l))
    );
  };

  const handleDecrementLine = (lineKey: string) => {
    setSubmitError(null);
    setCart((prev) =>
      prev
        .map((l) => (l.lineKey === lineKey ? { ...l, quantity: l.quantity - 1 } : l))
        .filter((l) => l.quantity > 0)
    );
  };

  const handleSwitchLineOrderType = (lineKey: string, nextType: OrderItemType) => {
    setSubmitError(null);
    setCart((prev) => {
      const source = prev.find((l) => l.lineKey === lineKey);
      if (!source || source.orderType === nextType) return prev;

      const targetKey = `${source.menuItemId}:${nextType}`;
      const existingTarget = prev.find((l) => l.lineKey === targetKey);

      if (existingTarget) {
        return prev
          .filter((l) => l.lineKey !== lineKey)
          .map((l) =>
            l.lineKey === targetKey ? { ...l, quantity: l.quantity + source.quantity } : l
          );
      }

      return prev.map((l) =>
        l.lineKey === lineKey
          ? { ...l, lineKey: targetKey, orderType: nextType }
          : l
      );
    });
  };

  const handleClearCart = () => {
    setCart([]);
    setSubmitError(null);
    setDraftIdempotencyKey(`ord_${crypto.randomUUID()}`);
    setMobileSummaryOpen(false);
  };

  const handleConfirmCreateOrder = async () => {
    if (cart.length === 0 || submitting) return;

    setSubmitting(true);
    setSubmitError(null);
    try {
      const data = await mutateJson<{ order: OrderRecord }>("/api/orders", {
        method: "POST",
        body: {
          items: cart.map((line) => ({
            menuItemId: line.menuItemId,
            quantity: line.quantity,
            orderType: line.orderType,
          })),
          idempotencyKey: draftIdempotencyKey,
        },
        actionDescription: "create this order",
        onUnauthorized: () => lockNow("Session expired. Re-enter PIN to submit order."),
      });

      setMobileSummaryOpen(false);
      setLastCreatedOrder(data.order);
      setCart([]);
      setDraftIdempotencyKey(`ord_${crypto.randomUUID()}`);
      await fetchCatalog(false);
      showToast(
        "success",
        `Order ${data.order.orderNumber} Created`,
        `Pending • Cash ${formatPaiseToInr(data.order.totalPaise)}`
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Network error while creating order. Check your connection and retry.";
      setSubmitError(msg);
      showToast("error", "Order not created", msg);
    } finally {
      setSubmitting(false);
    }
  };

  const renderOrderSummaryPanel = (isMobileSheet = false) => (
    <div
      className={`flex flex-col rounded-2xl border bg-[var(--surface)] shadow-xs ${
        isMobileSheet ? "h-full max-h-[85vh]" : "lg:sticky lg:top-20 lg:max-h-[calc(100vh-6.5rem)]"
      }`}
    >
      <div className="flex items-center justify-between border-b px-4 py-3.5">
        <div className="flex items-center gap-2">
          <ShoppingBag className="h-5 w-5 text-[var(--accent)]" />
          <h2 className="text-base font-bold text-[var(--text)]">
            Order Summary ({bill.totalItemCount})
          </h2>
        </div>
        <div className="flex items-center gap-2">
          {cart.length > 0 ? (
            <button
              type="button"
              onClick={handleClearCart}
              disabled={submitting}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-[var(--danger)] hover:bg-[var(--danger-soft)]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear
            </button>
          ) : null}
          {isMobileSheet ? (
            <button
              type="button"
              onClick={() => setMobileSummaryOpen(false)}
              aria-label="Close order summary"
              className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-[var(--surface-muted)]"
            >
              <X className="h-5 w-5" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Cart Lines */}
      <div className="flex-1 overflow-y-auto p-3.5">
        {cart.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed bg-[var(--bg)] px-4 py-12 text-center">
            <ShoppingBag className="h-8 w-8 text-[var(--text-muted)]" />
            <p className="mt-3 text-sm font-semibold text-[var(--text)]">No items selected yet</p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Tap items from Chaat Center or Cool Drinks to start a new cash order.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {cart.map((line) => {
              const lineSubtotal = line.unitPricePaise * line.quantity;
              const lineParcel =
                line.category === "chaat_center" && line.orderType === "parcel"
                  ? (/dahi\s*puri/i.test(line.name) ? 1000 : PARCEL_CHARGE_PER_CHAAT_PAISE) * line.quantity
                  : 0;
              const catalogItem = catalogById.get(line.menuItemId);
              const drinkLimitReached =
                line.category === "cool_drinks" &&
                (cartQtyByMenuId.get(line.menuItemId) ?? 0) >= (catalogItem?.stockAvailable ?? 0);

              return (
                <div
                  key={line.lineKey}
                  className="rounded-xl border bg-[var(--bg)] p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-[var(--text)]">{line.name}</p>
                      <p className="text-xs text-[var(--text-muted)]">
                        {formatPaiseToInr(line.unitPricePaise)} each •{" "}
                        {CATEGORY_LABEL_MAP[line.category]}
                      </p>
                    </div>
                    <p className="shrink-0 text-sm font-extrabold tabular-nums text-[var(--text)]">
                      {formatPaiseToInr(lineSubtotal)}
                    </p>
                  </div>

                  {/* Per-item Dine-in / Parcel Toggle & +/- Controls */}
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="grid grid-cols-2 gap-1 rounded-lg bg-[var(--surface)] p-0.5 border">
                      <button
                        type="button"
                        onClick={() => handleSwitchLineOrderType(line.lineKey, "dine_in")}
                        className={`inline-flex min-h-[34px] items-center gap-1 rounded-md px-2.5 text-xs font-semibold transition ${
                          line.orderType === "dine_in"
                            ? "bg-[var(--accent)] text-[var(--accent-text)]"
                            : "text-[var(--text-muted)] hover:text-[var(--text)]"
                        }`}
                      >
                        <Store className="h-3 w-3" />
                        Dine-in
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSwitchLineOrderType(line.lineKey, "parcel")}
                        className={`inline-flex min-h-[34px] items-center gap-1 rounded-md px-2.5 text-xs font-semibold transition ${
                          line.orderType === "parcel"
                            ? "bg-[var(--accent)] text-[var(--accent-text)]"
                            : "text-[var(--text-muted)] hover:text-[var(--text)]"
                        }`}
                      >
                        <PackageCheck className="h-3 w-3" />
                        Parcel
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleDecrementLine(line.lineKey)}
                        aria-label={`Decrease quantity of ${line.name}`}
                        className="flex h-10 w-10 items-center justify-center rounded-xl border bg-[var(--surface)] text-[var(--text)] active:scale-95 hover:bg-[var(--surface-muted)]"
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <span
                        aria-label="Item quantity"
                        className="min-w-[28px] text-center text-sm font-extrabold tabular-nums text-[var(--text)]"
                      >
                        {line.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleIncrementLine(line.lineKey)}
                        disabled={drinkLimitReached}
                        aria-label={`Increase quantity of ${line.name}`}
                        className="flex h-10 w-10 items-center justify-center rounded-xl border bg-[var(--surface)] text-[var(--text)] active:scale-95 hover:bg-[var(--surface-muted)] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  {lineParcel > 0 ? (
                    <p className="mt-1.5 text-[11px] font-medium text-[var(--accent)]">
                      Parcel charge: +{formatPaiseToInr(lineParcel)} (₹5 × {line.quantity})
                    </p>
                  ) : line.orderType === "parcel" && line.category === "cool_drinks" ? (
                    <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
                      Cool drinks incur ₹0 parcel charge
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Live Bill Footer */}
      <div className="border-t bg-[var(--bg)] p-4">
        <dl className="space-y-1.5 text-sm">
          <div className="flex justify-between">
            <dt className="text-[var(--text-muted)]">Item Subtotal</dt>
            <dd className="font-semibold tabular-nums text-[var(--text)]">
              {formatPaiseToInr(bill.itemSubtotalPaise)}
            </dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-[var(--text-muted)]">
              Parcel Charge{" "}
              {bill.parcelChaatQuantity > 0 ? `(₹5 × ${bill.parcelChaatQuantity})` : ""}
            </dt>
            <dd className="font-semibold tabular-nums text-[var(--text)]">
              {formatPaiseToInr(bill.parcelChargePaise)}
            </dd>
          </div>
          <div className="flex justify-between border-t pt-2 text-base font-extrabold">
            <dt className="text-[var(--text)]">Final Total</dt>
            <dd className="tabular-nums text-[var(--accent)]">
              {formatPaiseToInr(bill.finalTotalPaise)}
            </dd>
          </div>
        </dl>

        <div className="mt-3 flex items-center justify-between rounded-xl border bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text-muted)]">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text)]">
            <Banknote className="h-4 w-4 text-[var(--success)]" />
            Cash Only
          </span>
          <span>Status on submit: Pending</span>
        </div>

        {submitError ? (
          <div
            role="alert"
            className="mt-3 rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] px-3 py-2 text-xs font-medium text-[var(--danger)]"
          >
            {submitError}
          </div>
        ) : null}

        <button
          type="button"
          disabled={cart.length === 0 || submitting}
          onClick={() => void handleConfirmCreateOrder()}
          className="mt-3 flex min-h-[50px] w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-base font-bold text-[var(--accent-text)] shadow-xs transition hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {submitting
            ? "Creating Order..."
            : `Create Order • ${formatPaiseToInr(bill.finalTotalPaise)}`}
        </button>
      </div>
    </div>
  );

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      {/* Order Created Confirmation Banner */}
      {lastCreatedOrder ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--success)] bg-[var(--success-soft)] p-4 shadow-xs"
        >
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-[var(--success)]" />
            <div>
              <p className="text-base font-bold text-[var(--text)]">
                Order {lastCreatedOrder.orderNumber} Created!
              </p>
              <p className="text-xs text-[var(--text-muted)]">
                Status: <strong className="uppercase">{lastCreatedOrder.status}</strong> •
                Payment: <strong>Cash</strong> • Items Subtotal:{" "}
                <strong>{formatPaiseToInr(lastCreatedOrder.subtotalPaise)}</strong> • Parcel:{" "}
                <strong>{formatPaiseToInr(lastCreatedOrder.parcelChargePaise)}</strong> • Final Total:{" "}
                <strong>{formatPaiseToInr(lastCreatedOrder.totalPaise)}</strong>
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <DownloadReceiptButton
              orderId={lastCreatedOrder.id}
              orderNumber={lastCreatedOrder.orderNumber}
              variant="banner"
            />
            <button
              type="button"
              onClick={() => setLastCreatedOrder(null)}
              className="min-h-[42px] rounded-xl border bg-[var(--surface)] px-3.5 text-xs font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]"
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_400px] xl:grid-cols-[minmax(0,1fr)_430px]">
        {/* Left: Menu Browsing */}
        <div className="min-w-0 space-y-4">
          {/* Category Tabs */}
          <div className="grid grid-cols-2 gap-3" role="tablist" aria-label="Order Menu Categories">
            {MENU_CATEGORIES.map((cat) => {
              const selected = activeCategory === cat.slug;
              const Icon = cat.slug === "chaat_center" ? Sparkles : Coffee;
              const count =
                cat.slug === "chaat_center" ? categoryCounts.chaat : categoryCounts.drinks;
              return (
                <button
                  key={cat.slug}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveCategory(cat.slug)}
                  className={`flex min-h-[60px] items-center justify-between gap-2 rounded-2xl border px-3.5 py-3 text-left transition ${
                    selected
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] shadow-xs"
                      : "bg-[var(--surface)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                        selected
                          ? "bg-[var(--accent)] text-[var(--accent-text)]"
                          : "bg-[var(--surface-muted)] text-[var(--text-muted)]"
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                    </div>
                    <span className="truncate text-sm font-bold text-[var(--text)] sm:text-base">
                      {cat.name}
                    </span>
                  </div>
                  <span className="shrink-0 rounded-lg bg-[var(--surface)] px-2 py-0.5 text-xs font-semibold tabular-nums">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Search & Default Add Mode Bar */}
          <div className="flex flex-col gap-3 rounded-2xl border bg-[var(--surface)] p-3 shadow-xs sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={`Search ${CATEGORY_LABEL_MAP[activeCategory]}...`}
                aria-label="Search active menu items"
                className="min-h-[46px] w-full rounded-xl border bg-[var(--bg)] pr-10 pl-10 text-base text-[var(--text)] placeholder:text-sm placeholder:text-[var(--text-muted)] focus:outline-2 focus:outline-[var(--accent)]"
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label="Clear item search"
                  className="absolute top-1/2 right-2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-[var(--text-muted)]"
                >
                  <X className="h-4 w-4" />
                </button>
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg)] p-1 sm:justify-start">
              <span className="px-2 text-xs font-semibold text-[var(--text-muted)]">Add as:</span>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() => setDefaultOrderType("dine_in")}
                  className={`min-h-[38px] rounded-lg px-3 text-xs font-bold transition ${
                    defaultOrderType === "dine_in"
                      ? "bg-[var(--accent)] text-[var(--accent-text)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text)]"
                  }`}
                >
                  Dine-in
                </button>
                <button
                  type="button"
                  onClick={() => setDefaultOrderType("parcel")}
                  className={`min-h-[38px] rounded-lg px-3 text-xs font-bold transition ${
                    defaultOrderType === "parcel"
                      ? "bg-[var(--accent)] text-[var(--accent-text)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text)]"
                  }`}
                >
                  Parcel
                </button>
              </div>
            </div>
          </div>

          {loadError ? (
            <div
              role="alert"
              className="rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] p-4 text-sm font-medium text-[var(--danger)]"
            >
              {loadError}
            </div>
          ) : null}

          {/* Ranked Visual Menu Cards */}
          {loading ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="h-36 animate-pulse rounded-2xl border bg-[var(--surface)]" />
              ))}
            </div>
          ) : visibleMenuItems.length === 0 ? (
            <div className="rounded-2xl border border-dashed bg-[var(--surface)] px-6 py-12 text-center">
              <p className="text-base font-semibold text-[var(--text)]">
                No active items found in {CATEGORY_LABEL_MAP[activeCategory]}
                {searchQuery ? ` matching "${searchQuery}"` : ""}.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 pb-20 sm:grid-cols-2 lg:pb-4 xl:grid-cols-3">
              {visibleMenuItems.map((item) => {
                const isDrink = item.category === "cool_drinks";
                const available = item.stockAvailable ?? 0;
                const inCart = cartQtyByMenuId.get(item.id) ?? 0;
                const remainingSelectable = isDrink ? available - inCart : Infinity;
                const outOfStock = isDrink && available <= 0;
                const maxReached = isDrink && !outOfStock && remainingSelectable <= 0;

                return (
                  <article
                    key={item.id}
                    className={`flex flex-col justify-between rounded-2xl border bg-[var(--surface)] p-4 shadow-xs transition ${
                      outOfStock ? "opacity-70" : ""
                    }`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="truncate text-base font-bold text-[var(--text)]">
                            {item.name}
                          </h3>
                          <p className="mt-0.5 text-lg font-extrabold tabular-nums text-[var(--accent)]">
                            {formatPaiseToInr(item.pricePaise)}
                          </p>
                        </div>

                        <button
                          type="button"
                          onClick={() => void handleToggleFavorite(item)}
                          disabled={favoriteBusyId === item.id}
                          aria-label={
                            item.isFavorite
                              ? `Remove ${item.name} from favourites`
                              : `Mark ${item.name} as favourite`
                          }
                          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition ${
                            item.isFavorite
                              ? "border-[var(--warning)] bg-[var(--warning-soft)] text-[var(--warning)]"
                              : "bg-[var(--bg)] text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
                          }`}
                        >
                          <Star
                            className={`h-4 w-4 ${item.isFavorite ? "fill-current" : ""}`}
                          />
                        </button>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {item.isFavorite ? (
                          <span className="rounded-md bg-[var(--warning-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--warning)]">
                            Favourite
                          </span>
                        ) : null}
                        {item.recentCompletedQty > 0 ? (
                          <span className="rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
                            Popular ({item.recentCompletedQty} in 30d)
                          </span>
                        ) : null}
                        {isDrink ? (
                          outOfStock ? (
                            <span className="rounded-md bg-[var(--danger-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--danger)]">
                              Out of Stock
                            </span>
                          ) : (
                            <span className="rounded-md bg-[var(--success-soft)] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--success)]">
                              {available} in stock
                            </span>
                          )
                        ) : null}
                        {inCart > 0 ? (
                          <span className="rounded-md bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] font-bold tabular-nums text-[var(--text)]">
                            {inCart} in order
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={outOfStock || maxReached}
                      onClick={() => handleAddItem(item)}
                      className="mt-3.5 flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 text-sm font-bold text-[var(--accent-text)] transition active:scale-[0.98] hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:bg-[var(--surface-muted)] disabled:text-[var(--text-muted)]"
                    >
                      <Plus className="h-4 w-4" />
                      {outOfStock
                        ? "Out of Stock"
                        : maxReached
                          ? `Max Stock (${available})`
                          : `Add (${defaultOrderType === "parcel" ? "Parcel" : "Dine-in"})`}
                    </button>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {/* Desktop Sticky Right Order Summary */}
        <div className="hidden lg:block">{renderOrderSummaryPanel(false)}</div>
      </div>

      {/* Mobile Floating Order Summary Bar */}
      <div className="fixed inset-x-3 bottom-[68px] z-20 lg:hidden">
        <button
          type="button"
          onClick={() => setMobileSummaryOpen(true)}
          className="flex min-h-[54px] w-full items-center justify-between rounded-2xl bg-[var(--accent)] px-4 text-[var(--accent-text)] shadow-xl"
        >
          <span className="flex items-center gap-2 text-sm font-bold">
            <ShoppingBag className="h-5 w-5" />
            {bill.totalItemCount === 0
              ? "View Order (Empty)"
              : `${bill.totalItemCount} Item${bill.totalItemCount === 1 ? "" : "s"} • Review Order`}
          </span>
          <span className="text-base font-extrabold tabular-nums">
            {formatPaiseToInr(bill.finalTotalPaise)}
          </span>
        </button>
      </div>

      {/* Mobile Order Summary Sheet */}
      {mobileSummaryOpen ? (
        <div
          className="fixed inset-0 z-50 flex flex-col justify-end bg-black/60 backdrop-blur-xs lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Mobile Order Summary"
        >
          <div className="w-full p-2">{renderOrderSummaryPanel(true)}</div>
        </div>
      ) : null}

      {/* Order Submission Confirmation Dialog */}
      {false ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-create-order-title"
        >
          <div className="w-full max-w-md rounded-2xl border bg-[var(--surface)] p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 id="confirm-create-order-title" className="text-lg font-bold text-[var(--text)]">
                Confirm New Cash Order
              </h2>
              <button
                type="button"
                onClick={() => {}}
                disabled={submitting}
                aria-label="Close order confirmation"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 max-h-56 space-y-2 overflow-y-auto rounded-xl border bg-[var(--bg)] p-3 text-sm">
              {cart.map((line) => (
                <div key={line.lineKey} className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate">
                    <strong>{line.quantity}×</strong> {line.name}{" "}
                    <span className="text-xs text-[var(--text-muted)]">
                      ({line.orderType === "parcel" ? "Parcel" : "Dine-in"})
                    </span>
                  </span>
                  <span className="shrink-0 font-semibold tabular-nums">
                    {formatPaiseToInr(line.unitPricePaise * line.quantity)}
                  </span>
                </div>
              ))}
            </div>

            <dl className="mt-4 space-y-1.5 text-sm">
              <div className="flex justify-between">
                <dt className="text-[var(--text-muted)]">Item Subtotal</dt>
                <dd className="font-semibold tabular-nums">
                  {formatPaiseToInr(bill.itemSubtotalPaise)}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[var(--text-muted)]">
                  Parcel Charge {bill.parcelChaatQuantity > 0 ? `(₹5 × ${bill.parcelChaatQuantity})` : ""}
                </dt>
                <dd className="font-semibold tabular-nums">
                  {formatPaiseToInr(bill.parcelChargePaise)}
                </dd>
              </div>
              <div className="flex justify-between border-t pt-2 text-base font-extrabold">
                <dt>Cash Total</dt>
                <dd className="tabular-nums text-[var(--accent)]">
                  {formatPaiseToInr(bill.finalTotalPaise)}
                </dd>
              </div>
            </dl>

            <div className="mt-5 flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => {}}
                disabled={submitting}
                className="min-h-[46px] rounded-xl border px-5 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]"
              >
                Back to Edit
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmCreateOrder()}
                disabled={submitting}
                className="min-h-[46px] rounded-xl bg-[var(--accent)] px-5 text-sm font-bold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {submitting ? "Submitting..." : "Confirm & Create Order"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
