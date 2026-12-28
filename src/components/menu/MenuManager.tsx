"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Coffee,
  Copy,
  Edit3,
  Plus,
  Power,
  PowerOff,
  Search,
  Sparkles,
  X,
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
import type { MenuItemRecord, MenuSummaryCounts } from "@/lib/db/types";
import { validateMenuItemName, validateMenuItemPriceInr } from "@/lib/validation/menu";
import { useShop } from "@/components/ShopProvider";
import { useToast } from "@/components/ToastProvider";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";

type StatusFilter = "active" | "inactive" | "all";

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

const MENU_CACHE_KEY = "menu:list";

export function MenuManager() {
  const { lockNow, subscribeSync } = useShop();
  const { showToast } = useToast();

  const [activeCategory, setActiveCategory] = useState<MenuCategorySlug>("chaat_center");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("active");
  const [searchQuery, setSearchQuery] = useState("");
  const [items, setItems] = useState<MenuItemRecord[]>([]);
  const [counts, setCounts] = useState<MenuSummaryCounts | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Add item modal state
  const [addOpen, setAddOpen] = useState(false);
  const [addName, setAddName] = useState("");
  const [addCategory, setAddCategory] = useState<MenuCategorySlug>("chaat_center");
  const [addPriceInr, setAddPriceInr] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  // Edit item modal state
  const [editingItem, setEditingItem] = useState<MenuItemRecord | null>(null);
  const [editName, setEditName] = useState("");
  const [editCategory, setEditCategory] = useState<MenuCategorySlug>("chaat_center");
  const [editPriceInr, setEditPriceInr] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Deactivate/reactivate confirmation state
  const [statusTarget, setStatusTarget] = useState<MenuItemRecord | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);

  const fetchMenu = useCallback(async (passive = false) => {
    try {
      const res = await fetch(`/api/menu${passive ? "?passive=1" : ""}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Unable to fetch menu items.");
      }
      const nextItems: MenuItemRecord[] = data.items ?? [];
      const nextCounts: MenuSummaryCounts | null = data.counts ?? null;
      writeCache(MENU_CACHE_KEY, { items: nextItems, counts: nextCounts });
      setItems(nextItems);
      setCounts(nextCounts);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load menu.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const cached = readCache<{ items: MenuItemRecord[]; counts: MenuSummaryCounts | null }>(
      MENU_CACHE_KEY
    );
    if (cached) {
      setItems(cached.items);
      setCounts(cached.counts);
      setLoading(false);
    }
    void fetchMenu(false);
    return subscribeSync((event) => {
      if (event.type.startsWith("menu:")) {
        void fetchMenu(true);
      }
    });
  }, [fetchMenu, subscribeSync]);

  const categoryItems = useMemo(
    () => items.filter((item) => item.category === activeCategory),
    [items, activeCategory]
  );

  const categoryCounts = useMemo(() => {
    const active = categoryItems.filter((i) => i.isActive).length;
    const inactive = categoryItems.length - active;
    return { active, inactive, total: categoryItems.length };
  }, [categoryItems]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return categoryItems.filter((item) => {
      if (statusFilter === "active" && !item.isActive) return false;
      if (statusFilter === "inactive" && item.isActive) return false;
      if (q.length > 0 && !item.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [categoryItems, statusFilter, searchQuery]);

  const openAddModal = () => {
    setAddName("");
    setAddCategory(activeCategory);
    setAddPriceInr("");
    setAddError(null);
    setAddOpen(true);
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateMenuItemName(addName);
    if (!check.ok) {
      setAddError(check.error);
      return;
    }

    const trimmedPrice = addPriceInr.trim();
    let pricePaise: number | undefined;
    if (trimmedPrice !== "") {
      const priceCheck = validateMenuItemPriceInr(trimmedPrice);
      if (!priceCheck.ok) {
        setAddError(priceCheck.error);
        return;
      }
      pricePaise = priceCheck.valuePaise;
    }

    setAddBusy(true);
    setAddError(null);
    try {
      const data = await mutateJson<{ item: MenuItemRecord }>("/api/menu", {
        method: "POST",
        body: {
          name: check.value,
          category: addCategory,
          ...(pricePaise !== undefined ? { pricePaise } : {}),
        },
        actionDescription: "add menu item",
        onUnauthorized: () => lockNow("Session expired. Unlock counter to modify menu."),
      });
      setAddOpen(false);
      setActiveCategory(addCategory);
      setStatusFilter("active");
      await fetchMenu(false);
      showToast(
        "success",
        "Menu item added",
        `"${data.item.name}" added at ${formatPaiseToInr(data.item.pricePaise)}.`
      );
    } catch (err) {
      setAddError(err instanceof Error ? err.message : "Could not add item.");
    } finally {
      setAddBusy(false);
    }
  };

  const openEditModal = (item: MenuItemRecord) => {
    setEditingItem(item);
    setEditName(item.name);
    setEditCategory(item.category);
    setEditPriceInr((item.pricePaise / 100).toString());
    setEditError(null);
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem) return;

    const check = validateMenuItemName(editName);
    if (!check.ok) {
      setEditError(check.error);
      return;
    }

    const priceCheck = validateMenuItemPriceInr(editPriceInr);
    if (!priceCheck.ok) {
      setEditError(priceCheck.error);
      return;
    }

    setEditBusy(true);
    setEditError(null);
    try {
      const data = await mutateJson<{ message: string }>(`/api/menu/${editingItem.id}`, {
        method: "PATCH",
        body: {
          name: check.value,
          category: editCategory,
          pricePaise: priceCheck.valuePaise,
        },
        actionDescription: "update menu item",
        onUnauthorized: () => lockNow("Session expired. Unlock counter to modify menu."),
      });
      setEditingItem(null);
      setActiveCategory(editCategory);
      await fetchMenu(false);
      showToast("success", "Menu item updated", data.message);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Could not update menu item.");
    } finally {
      setEditBusy(false);
    }
  };

  const handleConfirmStatusToggle = async () => {
    if (!statusTarget) return;
    const nextActive = !statusTarget.isActive;
    setStatusBusy(true);
    try {
      const data = await mutateJson<{ message: string }>(`/api/menu/${statusTarget.id}/status`, {
        method: "PATCH",
        body: { isActive: nextActive },
        actionDescription: nextActive ? "reactivate menu item" : "deactivate menu item",
        onUnauthorized: () => lockNow("Session expired. Unlock counter to modify menu."),
      });
      setStatusTarget(null);
      await fetchMenu(false);
      showToast(
        nextActive ? "success" : "warning",
        nextActive ? "Item reactivated" : "Item deactivated",
        data.message
      );
    } catch (err) {
      showToast(
        "error",
        "Status update failed",
        err instanceof Error ? err.message : "Failed to update item status."
      );
    } finally {
      setStatusBusy(false);
    }
  };

  const copyId = async (id: string) => {
    try {
      await navigator.clipboard.writeText(id);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Clipboard may be restricted on insecure HTTP LAN origins
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      {/* Header & Controlled Pricing Banner */}
      <div className="flex flex-col justify-between gap-4 rounded-2xl border bg-[var(--surface)] p-4 shadow-xs sm:flex-row sm:items-center sm:p-5">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[var(--text)] sm:text-2xl">
            Menu Management
          </h1>
          <p className="mt-1 text-xs text-[var(--text-muted)] sm:text-sm">
            Add new items, edit names and selling prices, or deactivate items. Past orders keep
            their original name and price snapshots.
          </p>
        </div>
        <button
          type="button"
          onClick={openAddModal}
          className="inline-flex min-h-[48px] shrink-0 items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-sm font-bold text-[var(--accent-text)] shadow-xs transition hover:bg-[var(--accent-hover)]"
        >
          <Plus className="h-5 w-5" />
          Add Menu Item
        </button>
      </div>

      {/* Category Tabs (Separate Chaat Center and Cool Drinks navigation) */}
      <div className="grid grid-cols-2 gap-3" role="tablist" aria-label="Menu Categories">
        {MENU_CATEGORIES.map((cat) => {
          const isSelected = activeCategory === cat.slug;
          const Icon = cat.slug === "chaat_center" ? Sparkles : Coffee;
          const totalCount =
            cat.slug === "chaat_center"
              ? (counts?.chaatTotal ?? 0)
              : (counts?.coolDrinksTotal ?? 0);
          const activeCount =
            cat.slug === "chaat_center"
              ? (counts?.chaatActive ?? 0)
              : (counts?.coolDrinksActive ?? 0);

          return (
            <button
              key={cat.slug}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => setActiveCategory(cat.slug)}
              className={`flex min-h-[68px] flex-col justify-between rounded-2xl border p-4 text-left transition sm:flex-row sm:items-center ${
                isSelected
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] shadow-xs"
                  : "bg-[var(--surface)] hover:bg-[var(--surface-hover)]"
              }`}
            >
              <div className="flex items-center gap-3">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                    isSelected
                      ? "bg-[var(--accent)] text-[var(--accent-text)]"
                      : "bg-[var(--surface-muted)] text-[var(--text-muted)]"
                  }`}
                >
                  <Icon className="h-5 w-5" />
                </div>
                <div>
                  <p className="text-sm font-bold text-[var(--text)] sm:text-base">{cat.name}</p>
                  <p className="hidden text-xs text-[var(--text-muted)] sm:block">
                    {cat.description}
                  </p>
                </div>
              </div>
              <span className="mt-2 inline-flex w-fit items-center rounded-lg bg-[var(--surface)] px-2.5 py-1 text-xs font-semibold tabular-nums text-[var(--text)] sm:mt-0">
                {activeCount}/{totalCount} active
              </span>
            </button>
          );
        })}
      </div>

      {/* Search & Status Filter Toolbar */}
      <div className="flex flex-col gap-3 rounded-2xl border bg-[var(--surface)] p-3.5 shadow-xs sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={`Search ${CATEGORY_LABEL_MAP[activeCategory]} items by name...`}
            aria-label="Search menu items by name"
            className="min-h-[46px] w-full rounded-xl border bg-[var(--bg)] pr-10 pl-10 text-base text-[var(--text)] placeholder:text-sm placeholder:text-[var(--text-muted)] focus:outline-2 focus:outline-[var(--accent)]"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              className="absolute top-1/2 right-2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>

        <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-[var(--bg)] p-1 sm:w-auto">
          {(
            [
              { key: "active", label: `Active (${categoryCounts.active})` },
              { key: "inactive", label: `Inactive (${categoryCounts.inactive})` },
              { key: "all", label: `All (${categoryCounts.total})` },
            ] as const
          ).map((pill) => (
            <button
              key={pill.key}
              type="button"
              onClick={() => setStatusFilter(pill.key)}
              className={`min-h-[40px] rounded-lg px-3 text-xs font-semibold whitespace-nowrap transition sm:text-sm ${
                statusFilter === pill.key
                  ? "bg-[var(--surface)] text-[var(--text)] shadow-xs"
                  : "text-[var(--text-muted)] hover:text-[var(--text)]"
              }`}
            >
              {pill.label}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] p-4 text-sm font-medium text-[var(--danger)]"
        >
          {error}
        </div>
      ) : null}

      {/* Menu Items List */}
      {loading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="h-44 animate-pulse rounded-2xl border bg-[var(--surface)] p-5"
            />
          ))}
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="rounded-2xl border border-dashed bg-[var(--surface)] px-6 py-12 text-center">
          <p className="text-base font-semibold text-[var(--text)]">
            No {statusFilter === "all" ? "" : statusFilter} items found in{" "}
            {CATEGORY_LABEL_MAP[activeCategory]}
            {searchQuery ? ` matching "${searchQuery}"` : ""}.
          </p>
          <p className="mt-1 text-sm text-[var(--text-muted)]">
            {searchQuery
              ? "Try clearing your search or switching the status filter."
              : statusFilter === "inactive"
                ? "Deactivated items will appear here and can be reactivated at any time."
                : "Tap Add Menu Item above to create one."}
          </p>
        </div>
      ) : (
        <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
          {filteredItems.map((item) => (
            <article
              key={item.id}
              className={`flex flex-col justify-between rounded-2xl border bg-[var(--surface)] p-4 shadow-xs transition ${
                item.isActive ? "" : "opacity-80"
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="truncate text-base font-bold text-[var(--text)]">{item.name}</h2>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <span className="rounded-md bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-muted)]">
                        {CATEGORY_LABEL_MAP[item.category]}
                      </span>
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                          item.isActive
                            ? "bg-[var(--success-soft)] text-[var(--success)]"
                            : "bg-[var(--warning-soft)] text-[var(--warning)]"
                        }`}
                      >
                        {item.isActive ? "Active" : "Inactive"}
                      </span>
                    </div>
                  </div>

                  {/* Selling price badge */}
                  <div
                    className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[var(--accent-soft)] px-3 py-1.5 text-base font-extrabold tabular-nums text-[var(--accent)]"
                  >
                    <span>{formatPaiseToInr(item.pricePaise)}</span>
                  </div>
                </div>

                {/* Identification & Timestamps */}
                <dl className="mt-3.5 space-y-1 rounded-xl bg-[var(--bg)] px-3 py-2.5 text-xs text-[var(--text-muted)]">
                  <div className="flex items-center justify-between gap-2">
                    <dt>Item ID</dt>
                    <dd className="flex items-center gap-1 font-mono text-[11px] text-[var(--text)]">
                      <span>{item.id.slice(0, 8)}</span>
                      <button
                        type="button"
                        onClick={() => void copyId(item.id)}
                        aria-label={`Copy full ID for ${item.name}`}
                        className="rounded p-1 hover:bg-[var(--surface-muted)]"
                      >
                        {copiedId === item.id ? (
                          <Check className="h-3 w-3 text-[var(--success)]" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt>Created</dt>
                    <dd>{formatDateTime(item.createdAt)}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt>Updated</dt>
                    <dd>{formatDateTime(item.updatedAt)}</dd>
                  </div>
                </dl>
              </div>

              <div className="mt-3.5 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => openEditModal(item)}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border bg-[var(--surface)] px-3 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]"
                >
                  <Edit3 className="h-4 w-4" />
                  Edit
                </button>

                {item.isActive ? (
                  <button
                    type="button"
                    onClick={() => setStatusTarget(item)}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--warning)] bg-[var(--warning-soft)] px-3 text-sm font-semibold text-[var(--warning)] hover:opacity-90"
                  >
                    <PowerOff className="h-4 w-4" />
                    Deactivate
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setStatusTarget(item)}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--success)] bg-[var(--success-soft)] px-3 text-sm font-semibold text-[var(--success)] hover:opacity-90"
                  >
                    <Power className="h-4 w-4" />
                    Reactivate
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Add Menu Item Modal */}
      {addOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-item-title"
        >
          <div className="w-full max-w-md rounded-2xl border bg-[var(--surface)] p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 id="add-item-title" className="text-lg font-bold text-[var(--text)]">
                Add New Menu Item
              </h2>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                disabled={addBusy}
                aria-label="Close add menu item dialog"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleAddSubmit} className="mt-4 space-y-4">
              <div>
                <label htmlFor="add-item-name" className="block text-sm font-semibold text-[var(--text)]">
                  Item Name
                </label>
                <input
                  id="add-item-name"
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  value={addName}
                  onChange={(e) => setAddName(e.target.value)}
                  placeholder="e.g., Cheese Sev Puri"
                  className="mt-1.5 min-h-[46px] w-full rounded-xl border bg-[var(--bg)] px-3.5 text-base text-[var(--text)] focus:outline-2 focus:outline-[var(--accent)]"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-[var(--text)]">Category</label>
                <div className="mt-1.5 grid grid-cols-2 gap-2.5">
                  {MENU_CATEGORIES.map((cat) => (
                    <button
                      key={cat.slug}
                      type="button"
                      onClick={() => setAddCategory(cat.slug)}
                      className={`min-h-[46px] rounded-xl border px-3 text-sm font-semibold transition ${
                        addCategory === cat.slug
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                          : "bg-[var(--bg)] text-[var(--text)] hover:bg-[var(--surface-muted)]"
                      }`}
                    >
                      {cat.name}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="add-item-price" className="block text-sm font-semibold text-[var(--text)]">
                  Selling Price (₹)
                </label>
                <input
                  id="add-item-price"
                  type="number"
                  inputMode="decimal"
                  min="0.01"
                  max="10000"
                  step="0.01"
                  value={addPriceInr}
                  onChange={(e) => setAddPriceInr(e.target.value)}
                  placeholder="e.g., 40 (leave blank for category default)"
                  className="mt-1.5 min-h-[46px] w-full rounded-xl border bg-[var(--bg)] px-3.5 text-base tabular-nums text-[var(--text)] focus:outline-2 focus:outline-[var(--accent)]"
                />
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  Leave blank to use the default price for this category.
                </p>
              </div>

              {addError ? (
                <div
                  role="alert"
                  className="rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] px-3.5 py-2.5 text-sm font-medium text-[var(--danger)]"
                >
                  {addError}
                </div>
              ) : null}

              <div className="flex flex-col-reverse gap-2.5 pt-2 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => setAddOpen(false)}
                  disabled={addBusy}
                  className="min-h-[46px] rounded-xl border px-5 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addBusy}
                  className="min-h-[46px] rounded-xl bg-[var(--accent)] px-5 text-sm font-bold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                >
                  {addBusy ? "Adding..." : "Save Menu Item"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* Edit Menu Item Modal */}
      {editingItem ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-item-title"
        >
          <div className="w-full max-w-md rounded-2xl border bg-[var(--surface)] p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 id="edit-item-title" className="text-lg font-bold text-[var(--text)]">
                Edit Menu Item
              </h2>
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                disabled={editBusy}
                aria-label="Close edit menu item dialog"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleEditSubmit} className="mt-4 space-y-4">
              <div>
                <label htmlFor="edit-item-name" className="block text-sm font-semibold text-[var(--text)]">
                  Item Name
                </label>
                <input
                  id="edit-item-name"
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="mt-1.5 min-h-[46px] w-full rounded-xl border bg-[var(--bg)] px-3.5 text-base text-[var(--text)] focus:outline-2 focus:outline-[var(--accent)]"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-[var(--text)]">Category</label>
                <div className="mt-1.5 grid grid-cols-2 gap-2.5">
                  {MENU_CATEGORIES.map((cat) => (
                    <button
                      key={cat.slug}
                      type="button"
                      onClick={() => setEditCategory(cat.slug)}
                      className={`min-h-[46px] rounded-xl border px-3 text-sm font-semibold transition ${
                        editCategory === cat.slug
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                          : "bg-[var(--bg)] text-[var(--text)] hover:bg-[var(--surface-muted)]"
                      }`}
                    >
                      {cat.name}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="edit-item-price" className="block text-sm font-semibold text-[var(--text)]">
                  Selling Price (₹)
                </label>
                <input
                  id="edit-item-price"
                  type="number"
                  inputMode="decimal"
                  required
                  min="0.01"
                  max="10000"
                  step="0.01"
                  value={editPriceInr}
                  onChange={(e) => setEditPriceInr(e.target.value)}
                  className="mt-1.5 min-h-[46px] w-full rounded-xl border bg-[var(--bg)] px-3.5 text-base tabular-nums text-[var(--text)] focus:outline-2 focus:outline-[var(--accent)]"
                />
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  Changes apply to new orders. Past orders keep their recorded price.
                </p>
              </div>

              {editError ? (
                <div
                  role="alert"
                  className="rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] px-3.5 py-2.5 text-sm font-medium text-[var(--danger)]"
                >
                  {editError}
                </div>
              ) : null}

              <div className="flex flex-col-reverse gap-2.5 pt-2 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => setEditingItem(null)}
                  disabled={editBusy}
                  className="min-h-[46px] rounded-xl border px-5 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editBusy}
                  className="min-h-[46px] rounded-xl bg-[var(--accent)] px-5 text-sm font-bold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                >
                  {editBusy ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* Deactivate / Reactivate Confirmation Modal */}
      <ConfirmDialog
        open={Boolean(statusTarget)}
        title={
          statusTarget?.isActive
            ? `Deactivate "${statusTarget.name}"?`
            : `Reactivate "${statusTarget?.name ?? ""}"?`
        }
        description={
          statusTarget?.isActive
            ? "Deactivated items are hidden from new orders and cannot be ordered, while past orders preserve their original name and price."
            : "Reactivated items immediately become visible and available for new counter orders."
        }
        confirmLabel={statusTarget?.isActive ? "Deactivate Item" : "Reactivate Item"}
        tone={statusTarget?.isActive ? "warning" : "primary"}
        busy={statusBusy}
        onConfirm={() => void handleConfirmStatusToggle()}
        onCancel={() => setStatusTarget(null)}
      />
    </div>
  );
}
