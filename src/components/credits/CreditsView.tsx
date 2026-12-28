"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Eye,
  IndianRupee,
  Phone,
  Plus,
  Search,
  UserPlus,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { formatPaiseToInr } from "@/config/initial-menu";
import { SHOP_BRANDING } from "@/config/shop";
import { mutateJson } from "@/lib/client/network";
import type {
  CreditCustomerDetail,
  CreditCustomerRecord,
  CreditOverviewSummary,
} from "@/lib/db/types";
import { useShop } from "@/components/ShopProvider";
import { useToast } from "@/components/ToastProvider";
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

export function CreditsView() {
  const { lockNow, subscribeSync } = useShop();
  const { showToast } = useToast();

  const [customers, setCustomers] = useState<CreditCustomerRecord[]>([]);
  const [summary, setSummary] = useState<CreditOverviewSummary>({
    totalOutstandingPaise: 0,
    customersWithBalanceCount: 0,
    totalCustomersCount: 0,
    collectedTodayPaise: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filterMode, setFilterMode] = useState<"due" | "all">("due");

  // Add person modal
  const [showAddPerson, setShowAddPerson] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [addBusy, setAddBusy] = useState(false);

  // Payment modal
  const [payingCustomer, setPayingCustomer] = useState<CreditCustomerRecord | null>(null);
  const [payAmountRupees, setPayAmountRupees] = useState("");
  const [payMethod, setPayMethod] = useState<"cash" | "phonepe">("cash");
  const [payNote, setPayNote] = useState("");
  const [payBusy, setPayBusy] = useState(false);

  // Ledger detail modal
  const [detail, setDetail] = useState<CreditCustomerDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const fetchCustomers = useCallback(async (passive = false) => {
    try {
      const res = await fetch(`/api/credits${passive ? "?passive=1" : ""}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load credit customers.");
      setCustomers(data.customers ?? []);
      setSummary(
        data.summary ?? {
          totalOutstandingPaise: 0,
          customersWithBalanceCount: 0,
          totalCustomersCount: 0,
          collectedTodayPaise: 0,
        }
      );
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load credits.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchCustomers(false);
    return subscribeSync((event) => {
      if (event.type.startsWith("order:")) {
        void fetchCustomers(true);
      }
    });
  }, [fetchCustomers, subscribeSync]);

  const visibleCustomers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return customers.filter((c) => {
      if (filterMode === "due" && c.balancePaise <= 0) return false;
      if (q) {
        const hitName = c.name.toLowerCase().includes(q);
        const hitPhone = c.phone ? c.phone.toLowerCase().includes(q) : false;
        if (!hitName && !hitPhone) return false;
      }
      return true;
    });
  }, [customers, filterMode, search]);

  const openPaymentModal = (customer: CreditCustomerRecord) => {
    setPayingCustomer(customer);
    setPayAmountRupees((customer.balancePaise / 100).toFixed(2).replace(/\.00$/, ""));
    setPayMethod("cash");
    setPayNote("");
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payingCustomer || payBusy) return;

    const rupees = Number(payAmountRupees);
    if (!Number.isFinite(rupees) || rupees <= 0) {
      showToast("error", "Invalid amount", "Enter a payment amount greater than ₹0.");
      return;
    }
    const amountPaise = Math.round(rupees * 100);
    if (amountPaise > payingCustomer.balancePaise) {
      showToast(
        "error",
        "Amount too high",
        `Maximum due amount is ${formatPaiseToInr(payingCustomer.balancePaise)}.`
      );
      return;
    }

    setPayBusy(true);
    try {
      const data = await mutateJson<{ message: string }>(
        `/api/credits/${payingCustomer.id}/payments`,
        {
          method: "POST",
          body: {
            amountPaise,
            paymentMethod: payMethod,
            note: payNote.trim() || undefined,
            idempotencyKey: `credit_pay:${payingCustomer.id}:${crypto.randomUUID()}`,
          },
          actionDescription: "record credit payment",
          onUnauthorized: () => lockNow("Session expired. Unlock counter to record payments."),
        }
      );
      setPayingCustomer(null);
      await fetchCustomers(false);
      if (detail && detail.customer.id === payingCustomer.id) {
        void openDetailModal(payingCustomer.id);
      }
      showToast("success", "Payment recorded", data.message);
    } catch (err) {
      showToast(
        "error",
        "Payment failed",
        err instanceof Error ? err.message : "Could not record payment."
      );
    } finally {
      setPayBusy(false);
    }
  };

  const handleAddPerson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addBusy) return;
    const trimmedName = newName.trim();
    if (!trimmedName) {
      showToast("error", "Name required", "Enter the person's name.");
      return;
    }

    setAddBusy(true);
    try {
      const data = await mutateJson<{ message: string }>("/api/credits", {
        method: "POST",
        body: {
          name: trimmedName,
          phone: newPhone.trim() || undefined,
        },
        actionDescription: "add credit person",
        onUnauthorized: () => lockNow("Session expired. Unlock counter to add people."),
      });
      setShowAddPerson(false);
      setNewName("");
      setNewPhone("");
      setFilterMode("all");
      await fetchCustomers(false);
      showToast("success", "Person added", data.message);
    } catch (err) {
      showToast(
        "error",
        "Could not add person",
        err instanceof Error ? err.message : "Unable to add person."
      );
    } finally {
      setAddBusy(false);
    }
  };

  const openDetailModal = async (customerId: string) => {
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/credits/${customerId}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not load person ledger.");
      setDetail(data as CreditCustomerDetail);
    } catch (err) {
      showToast(
        "error",
        "Failed to load ledger",
        err instanceof Error ? err.message : "Could not load details."
      );
    } finally {
      setDetailLoading(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      {/* Header */}
      <section className="flex flex-col justify-between gap-3 rounded-2xl border bg-[var(--surface)] p-4 shadow-xs sm:flex-row sm:items-center sm:p-5">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-[var(--text)] sm:text-2xl">
            <Wallet className="h-6 w-6 text-amber-600" />
            Credits (Pay Later)
          </h1>
          <p className="mt-1 text-xs text-[var(--text-muted)] sm:text-sm">
            Credit orders are excluded from sales until paid. Recording a partial or full payment
            adds it to today&apos;s sales as Cash or PhonePe.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowAddPerson(true)}
          className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-sm font-bold text-[var(--accent-text)] hover:bg-[var(--accent-hover)]"
        >
          <UserPlus className="h-4 w-4" />
          Add Person
        </button>
      </section>

      {/* Summary Cards */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs">
          <p className="flex items-center gap-1.5 text-xs font-bold uppercase text-[var(--text-muted)]">
            <Wallet className="h-4 w-4 text-amber-600" />
            Total Pending Credit
          </p>
          <p className="mt-2 text-2xl font-black tabular-nums text-amber-600">
            {formatPaiseToInr(summary.totalOutstandingPaise)}
          </p>
        </div>
        <div className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs">
          <p className="flex items-center gap-1.5 text-xs font-bold uppercase text-[var(--text-muted)]">
            <Users className="h-4 w-4 text-[var(--accent)]" />
            People with Balance
          </p>
          <p className="mt-2 text-2xl font-black tabular-nums text-[var(--text)]">
            {summary.customersWithBalanceCount}{" "}
            <span className="text-sm font-semibold text-[var(--text-muted)]">
              / {summary.totalCustomersCount}
            </span>
          </p>
        </div>
        <div className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs">
          <p className="flex items-center gap-1.5 text-xs font-bold uppercase text-[var(--text-muted)]">
            <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
            Collected Today
          </p>
          <p className="mt-2 text-2xl font-black tabular-nums text-[var(--success)]">
            {formatPaiseToInr(summary.collectedTodayPaise)}
          </p>
        </div>
      </section>

      {/* Search & Filter */}
      <section className="flex flex-col gap-3 rounded-2xl border bg-[var(--surface)] p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 sm:max-w-md">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search person by name or phone..."
            className="min-h-[42px] w-full rounded-xl border bg-[var(--bg)] pr-3 pl-9 text-sm text-[var(--text)]"
          />
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setFilterMode("due")}
            className={`min-h-[40px] rounded-xl border px-3.5 text-xs font-bold ${
              filterMode === "due"
                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-text)]"
                : "bg-[var(--bg)] text-[var(--text)]"
            }`}
          >
            With Balance ({customers.filter((c) => c.balancePaise > 0).length})
          </button>
          <button
            type="button"
            onClick={() => setFilterMode("all")}
            className={`min-h-[40px] rounded-xl border px-3.5 text-xs font-bold ${
              filterMode === "all"
                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-text)]"
                : "bg-[var(--bg)] text-[var(--text)]"
            }`}
          >
            All People ({customers.length})
          </button>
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

      {/* People List */}
      {loading ? (
        <div className="grid gap-3 md:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-36 animate-pulse rounded-2xl border bg-[var(--surface)]" />
          ))}
        </div>
      ) : visibleCustomers.length === 0 ? (
        <div className="rounded-2xl border border-dashed bg-[var(--surface)] px-6 py-12 text-center">
          <p className="text-base font-semibold text-[var(--text)]">
            {customers.length === 0
              ? "No credit customers yet"
              : filterMode === "due"
                ? "All balances are cleared!"
                : "No matching people found"}
          </p>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Select &quot;Credit (Pay Later)&quot; on an Active Order or click &quot;Add Person&quot;
            above.
          </p>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {visibleCustomers.map((c) => (
            <article
              key={c.id}
              className="flex flex-col justify-between rounded-2xl border bg-[var(--surface)] p-4 shadow-xs"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="truncate text-lg font-extrabold text-[var(--text)]">{c.name}</h2>
                    {c.phone ? (
                      <p className="mt-0.5 flex items-center gap-1 text-xs text-[var(--text-muted)]">
                        <Phone className="h-3.5 w-3.5" />
                        {c.phone}
                      </p>
                    ) : null}
                  </div>
                  <div className="text-right">
                    <p className="text-[11px] font-bold uppercase text-[var(--text-muted)]">
                      {c.balancePaise > 0 ? "Pending Due" : "Cleared"}
                    </p>
                    <p
                      className={`text-xl font-black tabular-nums ${
                        c.balancePaise > 0 ? "text-amber-600" : "text-[var(--success)]"
                      }`}
                    >
                      {formatPaiseToInr(c.balancePaise)}
                    </p>
                  </div>
                </div>

                <dl className="mt-3 grid grid-cols-3 gap-2 rounded-xl bg-[var(--bg)] p-3 text-center text-xs">
                  <div>
                    <dt className="text-[var(--text-muted)]">Total Credit</dt>
                    <dd className="mt-0.5 font-bold tabular-nums text-[var(--text)]">
                      {formatPaiseToInr(c.totalCreditPaise)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--text-muted)]">Total Paid</dt>
                    <dd className="mt-0.5 font-bold tabular-nums text-[var(--success)]">
                      {formatPaiseToInr(c.totalPaidPaise)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--text-muted)]">Orders</dt>
                    <dd className="mt-0.5 font-bold tabular-nums text-[var(--text)]">
                      {c.creditOrderCount}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-2 border-t pt-3">
                <button
                  type="button"
                  disabled={c.balancePaise <= 0}
                  onClick={() => openPaymentModal(c)}
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl bg-[var(--success)] px-3 text-xs font-bold text-white hover:opacity-90 disabled:bg-[var(--surface-muted)] disabled:text-[var(--text-muted)]"
                >
                  <IndianRupee className="h-4 w-4" />
                  Record Payment
                </button>
                <button
                  type="button"
                  onClick={() => void openDetailModal(c.id)}
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border bg-[var(--bg)] px-3 text-xs font-bold text-[var(--text)] hover:bg-[var(--surface-muted)]"
                >
                  <Eye className="h-4 w-4" />
                  View Ledger
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Add Person Modal */}
      {showAddPerson ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={(e) => void handleAddPerson(e)}
            className="w-full max-w-md rounded-2xl border bg-[var(--surface)] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b pb-3">
              <h2 className="flex items-center gap-2 text-lg font-bold text-[var(--text)]">
                <Plus className="h-5 w-5 text-[var(--accent)]" />
                Add Credit Person
              </h2>
              <button
                type="button"
                onClick={() => setShowAddPerson(false)}
                className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-[var(--surface-muted)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <label className="block text-xs font-semibold text-[var(--text-muted)]">
                Name *
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Enter person name"
                  className="mt-1 min-h-[44px] w-full rounded-xl border bg-[var(--bg)] px-3 text-sm text-[var(--text)]"
                />
              </label>
              <label className="block text-xs font-semibold text-[var(--text-muted)]">
                Phone Number (optional)
                <input
                  type="tel"
                  value={newPhone}
                  onChange={(e) => setNewPhone(e.target.value)}
                  placeholder="Optional mobile number"
                  className="mt-1 min-h-[44px] w-full rounded-xl border bg-[var(--bg)] px-3 text-sm text-[var(--text)]"
                />
              </label>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddPerson(false)}
                className="min-h-[42px] rounded-xl border px-4 text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={addBusy}
                className="min-h-[42px] rounded-xl bg-[var(--accent)] px-5 text-sm font-bold text-[var(--accent-text)] disabled:opacity-50"
              >
                {addBusy ? "Adding..." : "Add Person"}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Record Payment Modal */}
      {payingCustomer ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={(e) => void handleRecordPayment(e)}
            className="w-full max-w-md rounded-2xl border bg-[var(--surface)] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <h2 className="text-lg font-bold text-[var(--text)]">Record Payment</h2>
                <p className="text-xs text-[var(--text-muted)]">
                  {payingCustomer.name} • Pending Due:{" "}
                  <strong className="text-amber-600">
                    {formatPaiseToInr(payingCustomer.balancePaise)}
                  </strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPayingCustomer(null)}
                className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-[var(--surface-muted)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <label className="block text-xs font-semibold text-[var(--text-muted)]">
                Amount Received (₹)
                <input
                  type="number"
                  step="0.01"
                  min="1"
                  max={(payingCustomer.balancePaise / 100).toFixed(2)}
                  required
                  value={payAmountRupees}
                  onChange={(e) => setPayAmountRupees(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border bg-[var(--bg)] px-3 text-base font-bold tabular-nums text-[var(--text)]"
                />
              </label>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setPayAmountRupees(
                      (payingCustomer.balancePaise / 100).toFixed(2).replace(/\.00$/, "")
                    )
                  }
                  className="rounded-lg border bg-[var(--bg)] px-2.5 py-1 text-xs font-semibold hover:bg-[var(--surface-muted)]"
                >
                  Full Amount ({formatPaiseToInr(payingCustomer.balancePaise)})
                </button>
              </div>

              <label className="block text-xs font-semibold text-[var(--text-muted)]">
                Received via
                <select
                  value={payMethod}
                  onChange={(e) => setPayMethod(e.target.value as "cash" | "phonepe")}
                  className="mt-1 min-h-[44px] w-full rounded-xl border bg-[var(--bg)] px-3 text-sm font-semibold text-[var(--text)]"
                >
                  <option value="cash">Cash</option>
                  <option value="phonepe">PhonePe</option>
                </select>
              </label>

              <label className="block text-xs font-semibold text-[var(--text-muted)]">
                Note (optional)
                <input
                  type="text"
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  placeholder="e.g. Partial payment"
                  className="mt-1 min-h-[42px] w-full rounded-xl border bg-[var(--bg)] px-3 text-sm text-[var(--text)]"
                />
              </label>

              <p className="rounded-xl bg-[var(--success-soft)] px-3 py-2 text-xs font-medium text-[var(--success)]">
                This amount will be added to today&apos;s Sales Report under{" "}
                {payMethod === "phonepe" ? "PhonePe" : "Cash"}.
              </p>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPayingCustomer(null)}
                className="min-h-[42px] rounded-xl border px-4 text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={payBusy}
                className="min-h-[42px] rounded-xl bg-[var(--success)] px-5 text-sm font-bold text-white disabled:opacity-50"
              >
                {payBusy ? "Saving..." : "Confirm Payment"}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Ledger Detail Modal */}
      {detailLoading || detail ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border bg-[var(--surface)] shadow-2xl">
            <div className="flex items-center justify-between border-b px-5 py-4">
              <div>
                <h2 className="text-lg font-extrabold text-[var(--text)]">
                  {detail ? detail.customer.name : "Loading..."}
                </h2>
                {detail ? (
                  <p className="text-xs text-[var(--text-muted)]">
                    Pending Due:{" "}
                    <strong className="text-amber-600">
                      {formatPaiseToInr(detail.customer.balancePaise)}
                    </strong>{" "}
                    • Total Credit: {formatPaiseToInr(detail.customer.totalCreditPaise)} • Paid:{" "}
                    {formatPaiseToInr(detail.customer.totalPaidPaise)}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => setDetail(null)}
                className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-[var(--surface-muted)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {detailLoading || !detail ? (
              <div className="p-8 text-center text-sm text-[var(--text-muted)]">
                Loading ledger...
              </div>
            ) : (
              <div className="flex-1 space-y-5 overflow-y-auto p-5">
                {/* Payment History */}
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
                    Payments Received ({detail.payments.length})
                  </h3>
                  {detail.payments.length === 0 ? (
                    <p className="mt-2 rounded-xl border border-dashed p-3 text-xs text-[var(--text-muted)]">
                      No payments recorded yet.
                    </p>
                  ) : (
                    <ul className="mt-2 space-y-2">
                      {detail.payments.map((p) => (
                        <li
                          key={p.id}
                          className="flex items-center justify-between gap-2 rounded-xl border bg-[var(--bg)] px-3.5 py-2.5 text-sm"
                        >
                          <div>
                            <p className="font-semibold text-[var(--text)]">
                              {p.paymentMethod === "phonepe" ? "PhonePe" : "Cash"}
                              {p.note ? (
                                <span className="ml-2 text-xs font-normal text-[var(--text-muted)]">
                                  ({p.note})
                                </span>
                              ) : null}
                            </p>
                            <p className="text-xs text-[var(--text-muted)]">
                              {formatDateTime(p.paidAt)}
                            </p>
                          </div>
                          <span className="font-extrabold tabular-nums text-[var(--success)]">
                            +{formatPaiseToInr(p.amountPaise)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Credit Orders */}
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
                    Credit Orders ({detail.orders.length})
                  </h3>
                  {detail.orders.length === 0 ? (
                    <p className="mt-2 rounded-xl border border-dashed p-3 text-xs text-[var(--text-muted)]">
                      No credit orders yet.
                    </p>
                  ) : (
                    <ul className="mt-2 space-y-2.5">
                      {detail.orders.map((order) => (
                        <li
                          key={order.id}
                          className="rounded-xl border bg-[var(--bg)] p-3.5 text-sm"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="font-mono text-xs font-extrabold text-[var(--text)]">
                                {order.orderNumber}
                              </p>
                              <p className="text-xs text-[var(--text-muted)]">
                                {formatDateTime(order.completedAt ?? order.createdAt)}
                              </p>
                            </div>
                            <span className="font-extrabold tabular-nums text-amber-600">
                              {formatPaiseToInr(order.totalPaise)}
                            </span>
                          </div>
                          <p className="mt-1.5 text-xs text-[var(--text)]">
                            {order.items
                              .map(
                                (i) =>
                                  `${i.quantity}× ${i.itemNameSnapshot} (${i.orderType === "parcel" ? "Parcel" : "Dine-in"})`
                              )
                              .join(", ")}
                          </p>
                          <div className="mt-2.5">
                            <DownloadReceiptButton
                              orderId={order.id}
                              orderNumber={order.orderNumber}
                              className="!min-h-[36px] !px-3 !text-xs"
                            />
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 border-t px-5 py-3.5">
              {detail && detail.customer.balancePaise > 0 ? (
                <button
                  type="button"
                  onClick={() => openPaymentModal(detail.customer)}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[var(--success)] px-4 text-sm font-bold text-white"
                >
                  <IndianRupee className="h-4 w-4" />
                  Record Payment
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setDetail(null)}
                className="min-h-[42px] rounded-xl border px-4 text-sm font-semibold"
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
