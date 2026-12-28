"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  Clock,
  Edit3,
  Flame,
  Minus,
  PackageCheck,
  Plus,
  PlusCircle,
  Search,
  Store,
  X,
  XCircle,
} from "lucide-react";
import {
  CATEGORY_LABEL_MAP,
  MENU_CATEGORIES,
  formatPaiseToInr,
  type MenuCategorySlug,
} from "@/config/initial-menu";
import { SHOP_BRANDING } from "@/config/shop";
import { readCache, writeCache } from "@/lib/client/cache";
import { mutateJson } from "@/lib/client/network";
import { formatWaitingTime } from "@/lib/date/ist";
import type {
  CreditCustomerRecord,
  OrderItemType,
  OrderRecord,
  OrderableMenuItem,
  PaymentMethod,
} from "@/lib/db/types";
import {
  PARCEL_CHARGE_PER_CHAAT_PAISE,
  calculateOrderBill,
} from "@/lib/validation/orders";
import { useShop } from "@/components/ShopProvider";
import { useToast } from "@/components/ToastProvider";
import { DownloadReceiptButton } from "@/components/orders/DownloadReceiptButton";

const ACTIVE_ORDERS_CACHE_KEY = "orders:pending";

interface EditCartLine {
  lineKey: string;
  menuItemId: string;
  name: string;
  category: MenuCategorySlug;
  unitPricePaise: number;
  quantity: number;
  orderType: OrderItemType;
}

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

export function ActiveOrdersBoard() {
  const { lockNow, subscribeSync } = useShop();
  const { showToast } = useToast();

  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Action busy states
  const [completingOrderId, setCompletingOrderId] = useState<string | null>(null);
  const [paymentMethods, setPaymentMethods] = useState<Record<string, PaymentMethod>>({});
  const [creditCustomers, setCreditCustomers] = useState<CreditCustomerRecord[]>([]);
  const [creditModeByOrder, setCreditModeByOrder] = useState<Record<string, "existing" | "new">>({});
  const [selectedCreditIdByOrder, setSelectedCreditIdByOrder] = useState<Record<string, string>>({});
  const [newCreditNameByOrder, setNewCreditNameByOrder] = useState<Record<string, string>>({});
  const [newCreditPhoneByOrder, setNewCreditPhoneByOrder] = useState<Record<string, string>>({});
  const [cancelBusy, setCancelBusy] = useState(false);

  // Edit pending order modal state
  const [editingOrder, setEditingOrder] = useState<OrderRecord | null>(null);
  const [editLines, setEditLines] = useState<EditCartLine[]>([]);
  const [editKey, setEditKey] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<OrderableMenuItem[]>([]);
  const [addCategory, setAddCategory] = useState<MenuCategorySlug>("chaat_center");
  const [addSearch, setAddSearch] = useState("");

  const fetchOrders = useCallback(async (passive = false) => {
    try {
      const res = await fetch(`/api/orders?status=pending${passive ? "&passive=1" : ""}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to load active orders.");
      }
      const nextOrders: OrderRecord[] = data.orders ?? [];
      writeCache(ACTIVE_ORDERS_CACHE_KEY, nextOrders);
      setOrders(nextOrders);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load active orders.");
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchCreditCustomers = useCallback(async () => {
    try {
      const res = await fetch("/api/credits?passive=1", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      setCreditCustomers(data.customers ?? []);
    } catch {
      // Non-fatal: user can still add a new person
    }
  }, []);

  useEffect(() => {
    const cached = readCache<OrderRecord[]>(ACTIVE_ORDERS_CACHE_KEY);
    if (cached) {
      setOrders(cached);
      setLoading(false);
    }
    void fetchOrders(false);
    void fetchCreditCustomers();
    return subscribeSync((event) => {
      if (event.type.startsWith("order:") || event.type === "stock:updated") {
        void fetchOrders(true);
        void fetchCreditCustomers();
      }
    });
  }, [fetchOrders, fetchCreditCustomers, subscribeSync]);

  // Automatic 1-second waiting timer tick
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const handleCompleteOrder = async (order: OrderRecord) => {
    if (completingOrderId) return;
    const method: PaymentMethod = paymentMethods[order.id] ?? "cash";

    const payload: Record<string, unknown> = {
      idempotencyKey: `complete:${order.id}:${crypto.randomUUID()}`,
      paymentMethod: method,
    };

    if (method === "credit") {
      const mode = creditModeByOrder[order.id] ?? (creditCustomers.length > 0 ? "existing" : "new");
      if (mode === "existing") {
        const selectedId = selectedCreditIdByOrder[order.id] ?? "";
        if (!selectedId) {
          showToast("error", "Select a person", "Choose an existing person or switch to New Person.");
          return;
        }
        payload.creditCustomerId = selectedId;
      } else {
        const name = (newCreditNameByOrder[order.id] ?? "").trim();
        const phone = (newCreditPhoneByOrder[order.id] ?? "").trim();
        if (!name) {
          showToast("error", "Name required", "Enter the person's name to add this order to credit.");
          return;
        }
        payload.newCreditCustomer = { name, ...(phone ? { phone } : {}) };
      }
    }

    setCompletingOrderId(order.id);
    try {
      const data = await mutateJson<{ message: string }>(`/api/orders/${order.id}/complete`, {
        method: "POST",
        body: payload,
        actionDescription: method === "credit" ? "add this order to credit" : "complete this order",
        onUnauthorized: () => lockNow("Session expired. Unlock counter to modify orders."),
      });
      if (method === "credit") {
        setNewCreditNameByOrder((old) => ({ ...old, [order.id]: "" }));
        setNewCreditPhoneByOrder((old) => ({ ...old, [order.id]: "" }));
        await fetchCreditCustomers();
      }
      await fetchOrders(false);
      showToast("success", method === "credit" ? "Added to credit" : "Order completed", data.message);
    } catch (err) {
      showToast(
        "error",
        method === "credit" ? "Could not add to credit" : "Could not complete order",
        err instanceof Error ? err.message : "Could not mark order completed."
      );
    } finally {
      setCompletingOrderId(null);
    }
  };

  const openCancelDialog = async (order: OrderRecord) => {
    if (cancelBusy) return;
    setCancelBusy(true);
    try {
      const data = await mutateJson<{ message: string }>(`/api/orders/${order.id}/cancel`, {
        method: "POST",
        body: { confirmed: true, idempotencyKey: `cancel:${order.id}:${crypto.randomUUID()}` },
        actionDescription: "cancel this order",
        onUnauthorized: () => lockNow("Session expired. Unlock counter to cancel orders."),
      });
      await fetchOrders(false);
      showToast("warning", "Order cancelled", data.message);
    } catch (err) {
      showToast("error", "Cancellation failed", err instanceof Error ? err.message : "Unable to cancel order.");
    } finally {
      setCancelBusy(false);
    }
  };

  const openEditModal = async (order: OrderRecord) => {
    setEditingOrder(order);
    setEditLines(
      order.items.map((item) => ({
        lineKey: `${item.menuItemId}:${item.orderType}`,
        menuItemId: item.menuItemId,
        name: item.itemNameSnapshot,
        category: item.categorySnapshot,
        unitPricePaise: item.unitPricePaiseSnapshot,
        quantity: item.quantity,
        orderType: item.orderType,
      }))
    );
    setEditKey(`edit:${order.id}:${crypto.randomUUID()}`);
    setEditError(null);
    setAddSearch("");
    try {
      const res = await fetch("/api/orders/catalog?passive=1", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        setCatalog(data.items ?? []);
      }
    } catch {
      // Non-fatal: existing order lines remain editable
    }
  };

  // Original cool drink quantities reserved by the order currently being edited
  const originalDrinkReservedByOrder = useMemo(() => {
    const map = new Map<string, number>();
    if (!editingOrder) return map;
    for (const item of editingOrder.items) {
      if (item.categorySnapshot === "cool_drinks") {
        map.set(item.menuItemId, (map.get(item.menuItemId) ?? 0) + item.quantity);
      }
    }
    return map;
  }, [editingOrder]);

  const editDrinkQtyInDraft = useMemo(() => {
    const map = new Map<string, number>();
    for (const line of editLines) {
      if (line.category === "cool_drinks") {
        map.set(line.menuItemId, (map.get(line.menuItemId) ?? 0) + line.quantity);
      }
    }
    return map;
  }, [editLines]);

  const catalogById = useMemo(() => {
    const map = new Map<string, OrderableMenuItem>();
    for (const item of catalog) map.set(item.id, item);
    return map;
  }, [catalog]);

  const getMaxAllowedDrinkQty = useCallback(
    (menuItemId: string): number => {
      const availableInPool = catalogById.get(menuItemId)?.stockAvailable ?? 0;
      const alreadyHeldByThisOrder = originalDrinkReservedByOrder.get(menuItemId) ?? 0;
      return availableInPool + alreadyHeldByThisOrder;
    },
    [catalogById, originalDrinkReservedByOrder]
  );

  const editBill = useMemo(
    () =>
      calculateOrderBill(
        editLines.map((l) => ({
          category: l.category,
          name: l.name,
          unitPricePaise: l.unitPricePaise,
          quantity: l.quantity,
          orderType: l.orderType,
        }))
      ),
    [editLines]
  );

  const handleEditIncrement = (lineKey: string) => {
    setEditError(null);
    const target = editLines.find((l) => l.lineKey === lineKey);
    if (!target) return;
    if (target.category === "cool_drinks") {
      const maxAllowed = getMaxAllowedDrinkQty(target.menuItemId);
      const currentTotal = editDrinkQtyInDraft.get(target.menuItemId) ?? 0;
      if (currentTotal >= maxAllowed) {
        setEditError(`Only ${maxAllowed} total unit(s) available for "${target.name}".`);
        return;
      }
    }
    setEditLines((prev) =>
      prev.map((l) => (l.lineKey === lineKey ? { ...l, quantity: l.quantity + 1 } : l))
    );
  };

  const handleEditDecrement = (lineKey: string) => {
    setEditError(null);
    setEditLines((prev) =>
      prev
        .map((l) => (l.lineKey === lineKey ? { ...l, quantity: l.quantity - 1 } : l))
        .filter((l) => l.quantity > 0)
    );
  };

  const handleEditSwitchOrderType = (lineKey: string, nextType: OrderItemType) => {
    setEditError(null);
    setEditLines((prev) => {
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
        l.lineKey === lineKey ? { ...l, lineKey: targetKey, orderType: nextType } : l
      );
    });
  };

  const handleEditAddMenuItem = (item: OrderableMenuItem) => {
    setEditError(null);
    if (item.category === "cool_drinks") {
      const maxAllowed = getMaxAllowedDrinkQty(item.id);
      const currentTotal = editDrinkQtyInDraft.get(item.id) ?? 0;
      if (maxAllowed <= 0 || currentTotal >= maxAllowed) {
        setEditError(`No additional available stock for "${item.name}".`);
        return;
      }
    }
    const lineKey = `${item.id}:dine_in`;
    setEditLines((prev) => {
      const idx = prev.findIndex((l) => l.lineKey === lineKey);
      if (idx >= 0) {
        return prev.map((l, i) => (i === idx ? { ...l, quantity: l.quantity + 1 } : l));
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
          orderType: "dine_in",
        },
      ];
    });
  };

  const handleSaveEdit = async () => {
    if (!editingOrder || editBusy) return;
    if (editLines.length === 0) {
      setEditError("An order must have at least 1 item. Use Cancel Order instead.");
      return;
    }

    setEditBusy(true);
    setEditError(null);
    try {
      const data = await mutateJson<{ message: string }>(`/api/orders/${editingOrder.id}`, {
        method: "PATCH",
        body: {
          items: editLines.map((l) => ({
            menuItemId: l.menuItemId,
            quantity: l.quantity,
            orderType: l.orderType,
          })),
          idempotencyKey: editKey,
        },
        actionDescription: "save order edits",
        onUnauthorized: () => lockNow("Session expired. Unlock counter to edit orders."),
      });
      setEditingOrder(null);
      await fetchOrders(false);
      showToast("success", "Pending order updated", data.message);
    } catch (err) {
      setEditError(
        err instanceof Error ? err.message : "Network error while saving edits. Check your connection."
      );
    } finally {
      setEditBusy(false);
    }
  };

  const visibleAddCatalog = useMemo(() => {
    const q = addSearch.trim().toLowerCase();
    return catalog.filter((item) => {
      if (item.category !== addCategory) return false;
      if (q && !item.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [catalog, addCategory, addSearch]);

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="flex flex-col justify-between gap-3 rounded-2xl border bg-[var(--surface)] p-4 shadow-xs sm:flex-row sm:items-center sm:p-5">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-[var(--text)] sm:text-2xl">
            <Flame className="h-6 w-6 text-[var(--accent)]" />
            Active Pending Orders ({orders.length})
          </h1>
          <p className="mt-1 text-xs text-[var(--text-muted)] sm:text-sm">
            Oldest orders appear first. Active pending orders stay here into the next day without
            a queue number until completed or cancelled; today&apos;s orders start from #1.
          </p>
        </div>

        <Link
          href="/orders/new"
          className="inline-flex min-h-[46px] shrink-0 items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-sm font-bold text-[var(--accent-text)] hover:bg-[var(--accent-hover)]"
        >
          <PlusCircle className="h-4 w-4" />
          New Order
        </Link>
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
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 3 }).map((_, idx) => (
            <div key={idx} className="h-72 animate-pulse rounded-2xl border bg-[var(--surface)]" />
          ))}
        </div>
      ) : orders.length === 0 ? (
        <div className="rounded-2xl border border-dashed bg-[var(--surface)] px-6 py-14 text-center">
          <p className="text-base font-semibold text-[var(--text)]">No pending orders right now</p>
          <p className="mt-1 text-sm text-[var(--text-muted)]">
            Create a new order at the counter to see live order cards here.
          </p>
          <Link
            href="/orders/new"
            className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-sm font-bold text-[var(--accent-text)] hover:bg-[var(--accent-hover)]"
          >
            <PlusCircle className="h-4 w-4" />
            Create Order
          </Link>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {orders.map((order) => (
            <article
              key={order.id}
              className="flex flex-col justify-between rounded-2xl border bg-[var(--surface)] p-4 shadow-xs"
            >
              <div>
                {/* Card Header */}
                <div className="flex items-start justify-between gap-2 border-b pb-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {order.activeQueueId ? (
                        <span className="inline-flex h-7 min-w-[28px] items-center justify-center rounded-lg bg-[var(--accent)] px-2 text-sm font-black tabular-nums text-[var(--accent-text)]">
                          #{order.activeQueueId}
                        </span>
                      ) : null}
                      <h2 className="font-mono text-xs font-bold text-[var(--text-muted)]">
                        {order.orderNumber}
                      </h2>
                      <span className="rounded-md bg-[var(--warning-soft)] px-2 py-0.5 text-[11px] font-bold uppercase text-[var(--warning)]">
                        Pending
                      </span>
                      {order.reopenedAt ? (
                        <span className="rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
                          Reopened
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 text-xs text-[var(--text-muted)]">
                      Created: {formatDateTime(order.createdAt)}
                    </p>
                  </div>

                  {/* Live Waiting Timer (since creation or reopening) */}
                  <div className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[var(--bg)] px-2.5 py-1.5 text-xs font-bold tabular-nums text-[var(--text)]">
                    <Clock className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>{formatWaitingTime(order.reopenedAt ?? order.createdAt, nowMs)}</span>
                  </div>
                </div>

                {/* Items List */}
                <ul className="mt-3 space-y-2">
                  {order.items.map((item) => (
                    <li
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg)] px-3 py-2 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-[var(--text)]">
                          {item.quantity}× {item.itemNameSnapshot}
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-muted)]">
                          <span>{formatPaiseToInr(item.unitPricePaiseSnapshot)} each</span>
                          <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--text)]">
                            {item.orderType === "parcel" ? "Parcel" : "Dine-in"}
                          </span>
                        </div>
                      </div>
                      <span className="shrink-0 font-bold tabular-nums text-[var(--text)]">
                        {formatPaiseToInr(item.lineTotalPaise)}
                      </span>
                    </li>
                  ))}
                </ul>

                {/* Bill Breakdown */}
                <dl className="mt-3.5 space-y-1 border-t pt-3 text-xs">
                  <div className="flex justify-between">
                    <dt className="text-[var(--text-muted)]">Item Subtotal</dt>
                    <dd className="font-semibold tabular-nums">
                      {formatPaiseToInr(order.subtotalPaise)}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-[var(--text-muted)]">Parcel Charges</dt>
                    <dd className="font-semibold tabular-nums">
                      {formatPaiseToInr(order.parcelChargePaise)}
                    </dd>
                  </div>
                  <div className="flex justify-between pt-1 text-base font-extrabold">
                    <dt>Final Total</dt>
                    <dd className="tabular-nums text-[var(--accent)]">
                      {formatPaiseToInr(order.totalPaise)}
                    </dd>
                  </div>
                </dl>
              </div>

              {/* Action Controls */}
              <div className="mt-4 space-y-2 border-t pt-3">
                <label className="block text-xs font-semibold text-[var(--text-muted)]">
                  Payment method
                  <select
                    value={paymentMethods[order.id] ?? "cash"}
                    onChange={(e) => {
                      const next = e.target.value as PaymentMethod;
                      setPaymentMethods((old) => ({ ...old, [order.id]: next }));
                      if (next === "credit" && !creditModeByOrder[order.id]) {
                        setCreditModeByOrder((old) => ({
                          ...old,
                          [order.id]: creditCustomers.length > 0 ? "existing" : "new",
                        }));
                      }
                    }}
                    className="mt-1 min-h-[42px] w-full rounded-xl border bg-[var(--surface)] px-3 text-sm text-[var(--text)]"
                  >
                    <option value="cash">Cash</option>
                    <option value="phonepe">PhonePe</option>
                    <option value="credit">Credit (Pay Later)</option>
                  </select>
                </label>

                {(paymentMethods[order.id] ?? "cash") === "credit" ? (
                  <div className="space-y-2 rounded-xl border border-amber-500/40 bg-[var(--warning-soft)]/40 p-2.5">
                    <div className="grid grid-cols-2 gap-1 rounded-lg border bg-[var(--surface)] p-0.5">
                      <button
                        type="button"
                        onClick={() =>
                          setCreditModeByOrder((old) => ({ ...old, [order.id]: "existing" }))
                        }
                        className={`min-h-[34px] rounded-md px-2 text-xs font-bold ${
                          (creditModeByOrder[order.id] ?? (creditCustomers.length > 0 ? "existing" : "new")) ===
                          "existing"
                            ? "bg-[var(--accent)] text-[var(--accent-text)]"
                            : "text-[var(--text-muted)]"
                        }`}
                      >
                        Existing Person
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setCreditModeByOrder((old) => ({ ...old, [order.id]: "new" }))
                        }
                        className={`min-h-[34px] rounded-md px-2 text-xs font-bold ${
                          (creditModeByOrder[order.id] ?? (creditCustomers.length > 0 ? "existing" : "new")) ===
                          "new"
                            ? "bg-[var(--accent)] text-[var(--accent-text)]"
                            : "text-[var(--text-muted)]"
                        }`}
                      >
                        New Person
                      </button>
                    </div>

                    {(creditModeByOrder[order.id] ?? (creditCustomers.length > 0 ? "existing" : "new")) ===
                    "existing" ? (
                      <select
                        value={selectedCreditIdByOrder[order.id] ?? ""}
                        onChange={(e) =>
                          setSelectedCreditIdByOrder((old) => ({
                            ...old,
                            [order.id]: e.target.value,
                          }))
                        }
                        aria-label="Select existing person"
                        className="min-h-[40px] w-full rounded-xl border bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text)]"
                      >
                        <option value="">
                          {creditCustomers.length === 0
                            ? "No people yet — switch to New Person"
                            : "Choose person..."}
                        </option>
                        {creditCustomers.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                            {c.balancePaise > 0 ? ` (Due: ${formatPaiseToInr(c.balancePaise)})` : ""}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="space-y-1.5">
                        <input
                          type="text"
                          value={newCreditNameByOrder[order.id] ?? ""}
                          onChange={(e) =>
                            setNewCreditNameByOrder((old) => ({
                              ...old,
                              [order.id]: e.target.value,
                            }))
                          }
                          placeholder="Person name *"
                          aria-label="New person name"
                          className="min-h-[40px] w-full rounded-xl border bg-[var(--surface)] px-3 text-xs text-[var(--text)]"
                        />
                        <input
                          type="tel"
                          value={newCreditPhoneByOrder[order.id] ?? ""}
                          onChange={(e) =>
                            setNewCreditPhoneByOrder((old) => ({
                              ...old,
                              [order.id]: e.target.value,
                            }))
                          }
                          placeholder="Phone number (optional)"
                          aria-label="New person phone number"
                          className="min-h-[40px] w-full rounded-xl border bg-[var(--surface)] px-3 text-xs text-[var(--text)]"
                        />
                      </div>
                    )}

                    <p className="text-[11px] font-medium text-[var(--warning)]">
                      Not added to sales now. Amount is added to this person&apos;s credit balance.
                    </p>
                  </div>
                ) : null}

                <button
                  type="button"
                  disabled={completingOrderId === order.id}
                  onClick={() => void handleCompleteOrder(order)}
                  className={`flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold text-white transition hover:opacity-90 disabled:opacity-50 ${
                    (paymentMethods[order.id] ?? "cash") === "credit"
                      ? "bg-amber-600"
                      : "bg-[var(--success)]"
                  }`}
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {completingOrderId === order.id
                    ? "Saving..."
                    : (paymentMethods[order.id] ?? "cash") === "credit"
                      ? "Add to Credit"
                      : "Complete Order"}
                </button>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => void openEditModal(order)}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border bg-[var(--surface)] px-3 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]"
                  >
                    <Edit3 className="h-4 w-4" />
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => openCancelDialog(order)}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] px-3 text-sm font-semibold text-[var(--danger)] hover:opacity-90"
                  >
                    <XCircle className="h-4 w-4" />
                    Cancel
                  </button>
                </div>

                <DownloadReceiptButton
                  orderId={order.id}
                  orderNumber={order.orderNumber}
                  fullWidth
                />
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Cancel Order Confirmation (No reason collected) */}


      {/* Edit Pending Order Modal */}
      {editingOrder ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 backdrop-blur-xs sm:p-5"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-pending-order-title"
        >
          <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border bg-[var(--surface)] shadow-2xl">
            <div className="flex items-center justify-between border-b px-5 py-4">
              <div>
                <h2 id="edit-pending-order-title" className="text-lg font-bold text-[var(--text)]">
                  Edit Pending Order {editingOrder.orderNumber}
                </h2>
                <p className="text-xs text-[var(--text-muted)]">
                  Add/remove items, adjust quantities, or switch dine-in / parcel. Stock adjusts
                  atomically on save.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingOrder(null)}
                disabled={editBusy}
                aria-label="Close edit order modal"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid flex-1 gap-4 overflow-y-auto p-4 lg:grid-cols-2 lg:p-5">
              {/* Left: Current Order Lines */}
              <div className="space-y-3">
                <h3 className="text-sm font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  Order Items ({editBill.totalItemCount})
                </h3>

                {editLines.length === 0 ? (
                  <div className="rounded-xl border border-dashed bg-[var(--bg)] p-6 text-center text-sm text-[var(--text-muted)]">
                    All items removed. Add an item from the right or cancel the order instead.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {editLines.map((line) => {
                      const lineParcel =
                        line.category === "chaat_center" && line.orderType === "parcel"
                          ? (/dahi\s*puri/i.test(line.name) ? 1000 : PARCEL_CHARGE_PER_CHAAT_PAISE) * line.quantity
                          : 0;
                      const drinkMaxReached =
                        line.category === "cool_drinks" &&
                        (editDrinkQtyInDraft.get(line.menuItemId) ?? 0) >=
                          getMaxAllowedDrinkQty(line.menuItemId);

                      return (
                        <div key={line.lineKey} className="rounded-xl border bg-[var(--bg)] p-3">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-bold text-[var(--text)]">
                                {line.name}
                              </p>
                              <p className="text-xs text-[var(--text-muted)]">
                                {formatPaiseToInr(line.unitPricePaise)} •{" "}
                                {CATEGORY_LABEL_MAP[line.category]}
                              </p>
                            </div>
                            <span className="shrink-0 text-sm font-extrabold tabular-nums">
                              {formatPaiseToInr(line.unitPricePaise * line.quantity)}
                            </span>
                          </div>

                          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                            <div className="grid grid-cols-2 gap-1 rounded-lg border bg-[var(--surface)] p-0.5">
                              <button
                                type="button"
                                onClick={() => handleEditSwitchOrderType(line.lineKey, "dine_in")}
                                className={`inline-flex min-h-[34px] items-center gap-1 rounded-md px-2.5 text-xs font-semibold ${
                                  line.orderType === "dine_in"
                                    ? "bg-[var(--accent)] text-[var(--accent-text)]"
                                    : "text-[var(--text-muted)]"
                                }`}
                              >
                                <Store className="h-3 w-3" />
                                Dine-in
                              </button>
                              <button
                                type="button"
                                onClick={() => handleEditSwitchOrderType(line.lineKey, "parcel")}
                                className={`inline-flex min-h-[34px] items-center gap-1 rounded-md px-2.5 text-xs font-semibold ${
                                  line.orderType === "parcel"
                                    ? "bg-[var(--accent)] text-[var(--accent-text)]"
                                    : "text-[var(--text-muted)]"
                                }`}
                              >
                                <PackageCheck className="h-3 w-3" />
                                Parcel
                              </button>
                            </div>

                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleEditDecrement(line.lineKey)}
                                aria-label={`Decrease ${line.name}`}
                                className="flex h-10 w-10 items-center justify-center rounded-xl border bg-[var(--surface)] hover:bg-[var(--surface-muted)]"
                              >
                                <Minus className="h-4 w-4" />
                              </button>
                              <span className="min-w-[26px] text-center text-sm font-extrabold tabular-nums">
                                {line.quantity}
                              </span>
                              <button
                                type="button"
                                disabled={drinkMaxReached}
                                onClick={() => handleEditIncrement(line.lineKey)}
                                aria-label={`Increase ${line.name}`}
                                className="flex h-10 w-10 items-center justify-center rounded-xl border bg-[var(--surface)] hover:bg-[var(--surface-muted)] disabled:opacity-40"
                              >
                                <Plus className="h-4 w-4" />
                              </button>
                            </div>
                          </div>

                          {lineParcel > 0 ? (
                            <p className="mt-1.5 text-[11px] font-medium text-[var(--accent)]">
                              Parcel charge: +{formatPaiseToInr(lineParcel)}
                            </p>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}

                <dl className="rounded-xl border bg-[var(--bg)] p-3.5 text-sm">
                  <div className="flex justify-between">
                    <dt className="text-[var(--text-muted)]">Item Subtotal</dt>
                    <dd className="font-semibold tabular-nums">
                      {formatPaiseToInr(editBill.itemSubtotalPaise)}
                    </dd>
                  </div>
                  <div className="mt-1 flex justify-between">
                    <dt className="text-[var(--text-muted)]">Parcel Charges</dt>
                    <dd className="font-semibold tabular-nums">
                      {formatPaiseToInr(editBill.parcelChargePaise)}
                    </dd>
                  </div>
                  <div className="mt-2 flex justify-between border-t pt-2 text-base font-extrabold">
                    <dt>Updated Total</dt>
                    <dd className="tabular-nums text-[var(--accent)]">
                      {formatPaiseToInr(editBill.finalTotalPaise)}
                    </dd>
                  </div>
                </dl>
              </div>

              {/* Right: Add Active Items */}
              <div className="space-y-3">
                <h3 className="text-sm font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  Add Active Menu Items
                </h3>

                <div className="grid grid-cols-2 gap-2">
                  {MENU_CATEGORIES.map((cat) => (
                    <button
                      key={cat.slug}
                      type="button"
                      onClick={() => setAddCategory(cat.slug)}
                      className={`min-h-[42px] rounded-xl border px-3 text-xs font-bold ${
                        addCategory === cat.slug
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                          : "bg-[var(--bg)] text-[var(--text)]"
                      }`}
                    >
                      {cat.name}
                    </button>
                  ))}
                </div>

                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    type="search"
                    value={addSearch}
                    onChange={(e) => setAddSearch(e.target.value)}
                    placeholder={`Search ${CATEGORY_LABEL_MAP[addCategory]}...`}
                    className="min-h-[44px] w-full rounded-xl border bg-[var(--bg)] pr-3 pl-9 text-sm focus:outline-2 focus:outline-[var(--accent)]"
                  />
                </div>

                <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                  {visibleAddCatalog.map((item) => {
                    const isDrink = item.category === "cool_drinks";
                    const maxAllowed = isDrink ? getMaxAllowedDrinkQty(item.id) : Infinity;
                    const inDraft = editDrinkQtyInDraft.get(item.id) ?? 0;
                    const outOfStock = isDrink && maxAllowed <= 0;
                    const maxReached = isDrink && !outOfStock && inDraft >= maxAllowed;

                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 rounded-xl border bg-[var(--bg)] px-3 py-2.5"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-[var(--text)]">
                            {item.name}
                          </p>
                          <p className="text-xs text-[var(--text-muted)]">
                            {formatPaiseToInr(item.pricePaise)}
                            {isDrink
                              ? ` • ${Math.max(0, maxAllowed - inDraft)} left`
                              : ""}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={outOfStock || maxReached}
                          onClick={() => handleEditAddMenuItem(item)}
                          className="inline-flex min-h-[38px] shrink-0 items-center gap-1 rounded-xl bg-[var(--accent)] px-3 text-xs font-bold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:bg-[var(--surface-muted)] disabled:text-[var(--text-muted)]"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {outOfStock ? "Out" : maxReached ? "Max" : "Add"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {editError ? (
              <div
                role="alert"
                className="mx-5 mb-2 rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] px-4 py-2.5 text-sm font-medium text-[var(--danger)]"
              >
                {editError}
              </div>
            ) : null}

            <div className="flex flex-col-reverse gap-2.5 border-t bg-[var(--bg)] px-5 py-3.5 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => setEditingOrder(null)}
                disabled={editBusy}
                className="min-h-[46px] rounded-xl border bg-[var(--surface)] px-5 text-sm font-semibold text-[var(--text)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSaveEdit()}
                disabled={editBusy || editLines.length === 0}
                className="min-h-[46px] rounded-xl bg-[var(--accent)] px-6 text-sm font-bold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {editBusy ? "Saving..." : "Save Order Changes"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
