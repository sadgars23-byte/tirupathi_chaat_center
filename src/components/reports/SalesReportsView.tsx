"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  Loader2,
  Minus,
} from "lucide-react";
import { CATEGORY_LABEL_MAP, formatPaiseToInr } from "@/config/initial-menu";
import { readCache, writeCache } from "@/lib/client/cache";
import { downloadAuthenticatedFile } from "@/lib/client/download";
import { formatIstShortDate, getIstDateString } from "@/lib/date/ist";
import type {
  SalesCalendarData,
  SalesReportData,
  SalesReportPeriod,
} from "@/lib/db/types";
import { useShop } from "@/components/ShopProvider";
import { useToast } from "@/components/ToastProvider";

const PERIOD_TABS: Array<{ id: SalesReportPeriod; label: string }> = [
  { id: "daily", label: "Daily" },
  { id: "weekly", label: "Weekly" },
  { id: "monthly", label: "Monthly" },
  { id: "custom", label: "Custom Range" },
];

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function shiftMonthYm(ym: string, delta: number): string {
  const [y, m] = ym.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
}

function getMondayLeadingOffset(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
  return day === 0 ? 6 : day - 1;
}

export function SalesReportsView() {
  const { lockNow, subscribeSync } = useShop();
  const { showToast } = useToast();

  const initialTodayIst = useMemo(() => getIstDateString(new Date()), []);
  const [period, setPeriod] = useState<SalesReportPeriod>("daily");
  const [dailyDate, setDailyDate] = useState(initialTodayIst);
  const [weeklyDate, setWeeklyDate] = useState(initialTodayIst);
  const [monthlyYm, setMonthlyYm] = useState(initialTodayIst.slice(0, 7));
  const [customFrom, setCustomFrom] = useState(initialTodayIst);
  const [customTo, setCustomTo] = useState(initialTodayIst);

  const [calendarYm, setCalendarYm] = useState(initialTodayIst.slice(0, 7));

  const [report, setReport] = useState<SalesReportData | null>(null);
  const [reportLoading, setReportLoading] = useState(true);
  const [reportError, setReportError] = useState<string | null>(null);

  const [calendar, setCalendar] = useState<SalesCalendarData | null>(null);
  const [calendarLoading, setCalendarLoading] = useState(true);
  const [calendarError, setCalendarError] = useState<string | null>(null);

  const [exportBusy, setExportBusy] = useState<"pdf" | "xlsx" | null>(null);

  const reportQueryString = useMemo(() => {
    const params = new URLSearchParams({ period });
    if (period === "daily") {
      params.set("date", dailyDate);
    } else if (period === "weekly") {
      params.set("date", weeklyDate);
    } else if (period === "monthly") {
      params.set("month", monthlyYm);
    } else {
      params.set("fromDate", customFrom);
      params.set("toDate", customTo);
    }
    return params.toString();
  }, [period, dailyDate, weeklyDate, monthlyYm, customFrom, customTo]);

  const fetchReport = useCallback(
    async (passive = false) => {
      if (period === "custom" && customFrom > customTo) {
        setReportError("Start date (From) cannot be later than End date (To).");
        setReportLoading(false);
        return;
      }

      const cacheKey = `reports:summary:${reportQueryString}`;
      const cached = passive ? null : readCache<SalesReportData>(cacheKey);
      if (cached) {
        setReport(cached);
        setReportLoading(false);
      } else if (!passive) {
        setReportLoading(true);
      }
      try {
        const res = await fetch(
          `/api/reports?${reportQueryString}${passive ? "&passive=1" : ""}`,
          { cache: "no-store" }
        );
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Failed to load sales report.");
        }
        writeCache(cacheKey, data.report);
        setReport(data.report);
        setReportError(null);
      } catch (err) {
        setReportError(err instanceof Error ? err.message : "Could not load sales report.");
      } finally {
        setReportLoading(false);
      }
    },
    [period, customFrom, customTo, reportQueryString]
  );

  const fetchCalendar = useCallback(
    async (passive = false) => {
      const cacheKey = `reports:calendar:${calendarYm}`;
      const cached = passive ? null : readCache<SalesCalendarData>(cacheKey);
      if (cached) {
        setCalendar(cached);
        setCalendarLoading(false);
      } else if (!passive) {
        setCalendarLoading(true);
      }
      try {
        const res = await fetch(
          `/api/reports/calendar?month=${encodeURIComponent(calendarYm)}${passive ? "&passive=1" : ""}`,
          { cache: "no-store" }
        );
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Failed to load sales calendar.");
        }
        writeCache(cacheKey, data.calendar);
        setCalendar(data.calendar);
        setCalendarError(null);
      } catch (err) {
        setCalendarError(err instanceof Error ? err.message : "Could not load sales calendar.");
      } finally {
        setCalendarLoading(false);
      }
    },
    [calendarYm]
  );

  useEffect(() => {
    void fetchReport(false);
  }, [fetchReport]);

  useEffect(() => {
    void fetchCalendar(false);
  }, [fetchCalendar]);

  useEffect(() => {
    return subscribeSync((event) => {
      if (event.type.startsWith("order:")) {
        void fetchReport(true);
        void fetchCalendar(true);
      }
    });
  }, [fetchReport, fetchCalendar, subscribeSync]);

  const handleSelectCalendarDate = (dateIst: string) => {
    setPeriod("daily");
    setDailyDate(dateIst);
  };

  const handleExport = async (format: "pdf" | "xlsx") => {
    if (exportBusy) return;
    if (period === "custom" && customFrom > customTo) {
      showToast("error", "Invalid range", "From date cannot be later than To date.");
      return;
    }

    setExportBusy(format);
    try {
      const mime =
        format === "pdf"
          ? "application/pdf"
          : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
      const fallback = `Sales-Report-${period}.${format}`;
      const res = await downloadAuthenticatedFile({
        url: `/api/reports/export?format=${format}&${reportQueryString}`,
        fallbackFilename: fallback,
        expectedMimeSubstring: mime,
        onUnauthorized: () => lockNow("Session locked. Please unlock to export reports."),
      });
      if (res) {
        showToast("success", `${format.toUpperCase()} Report Downloaded`, res.filename);
      }
    } catch (err) {
      showToast(
        "error",
        "Export failed",
        err instanceof Error ? err.message : "Could not download sales report."
      );
    } finally {
      setExportBusy(null);
    }
  };

  const calendarCells = useMemo(() => {
    if (!calendar || calendar.days.length === 0) return [];
    const leadingBlanks = getMondayLeadingOffset(calendar.days[0].dateIst);
    return [
      ...Array.from({ length: leadingBlanks }, (_, i) => ({ blank: true as const, key: `b-${i}` })),
      ...calendar.days.map((d) => ({ blank: false as const, key: d.dateIst, day: d })),
    ];
  }, [calendar]);

  const summary = report?.summary;
  const comparison = report?.comparison;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      {/* Header & Report Period Controls */}
      <section className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs sm:p-6">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-bold text-[var(--text)] sm:text-2xl">
              <BarChart3 className="h-6 w-6 text-[var(--accent)]" />
              Sales Reports (Completed Orders Only)
            </h1>
            <p className="mt-1 text-xs text-[var(--text-muted)] sm:text-sm">
              Calculated strictly from completed cash orders using completion dates in Asia/Kolkata.
              Pending, cancelled, expenses, profits, and taxes are excluded.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exportBusy !== null || reportLoading || Boolean(reportError)}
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
              disabled={exportBusy !== null || reportLoading || Boolean(reportError)}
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

        {/* Period Selector + Date Pickers */}
        <div className="mt-5 flex flex-col gap-3 border-t pt-4 md:flex-row md:items-end md:justify-between">
          <div className="grid grid-cols-2 gap-1.5 rounded-xl border bg-[var(--bg)] p-1 sm:inline-flex">
            {PERIOD_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setPeriod(tab.id)}
                className={`min-h-[40px] rounded-lg px-4 text-sm font-bold transition ${
                  period === tab.id
                    ? "bg-[var(--accent)] text-[var(--accent-text)] shadow-xs"
                    : "text-[var(--text-muted)] hover:text-[var(--text)]"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-end gap-3">
            {period === "daily" ? (
              <label className="text-xs font-semibold text-[var(--text-muted)]">
                Report Date (IST)
                <input
                  type="date"
                  value={dailyDate}
                  onChange={(e) => e.target.value && setDailyDate(e.target.value)}
                  className="mt-1 block min-h-[42px] rounded-xl border bg-[var(--bg)] px-3 text-sm font-semibold text-[var(--text)]"
                />
              </label>
            ) : null}

            {period === "weekly" ? (
              <label className="text-xs font-semibold text-[var(--text-muted)]">
                Week Containing Date (Mon–Sun IST)
                <input
                  type="date"
                  value={weeklyDate}
                  onChange={(e) => e.target.value && setWeeklyDate(e.target.value)}
                  className="mt-1 block min-h-[42px] rounded-xl border bg-[var(--bg)] px-3 text-sm font-semibold text-[var(--text)]"
                />
              </label>
            ) : null}

            {period === "monthly" ? (
              <label className="text-xs font-semibold text-[var(--text-muted)]">
                Report Month (IST)
                <input
                  type="month"
                  value={monthlyYm}
                  onChange={(e) => e.target.value && setMonthlyYm(e.target.value)}
                  className="mt-1 block min-h-[42px] rounded-xl border bg-[var(--bg)] px-3 text-sm font-semibold text-[var(--text)]"
                />
              </label>
            ) : null}

            {period === "custom" ? (
              <>
                <label className="text-xs font-semibold text-[var(--text-muted)]">
                  From Date (IST)
                  <input
                    type="date"
                    value={customFrom}
                    onChange={(e) => e.target.value && setCustomFrom(e.target.value)}
                    className="mt-1 block min-h-[42px] rounded-xl border bg-[var(--bg)] px-3 text-sm font-semibold text-[var(--text)]"
                  />
                </label>
                <label className="text-xs font-semibold text-[var(--text-muted)]">
                  To Date (IST)
                  <input
                    type="date"
                    value={customTo}
                    onChange={(e) => e.target.value && setCustomTo(e.target.value)}
                    className="mt-1 block min-h-[42px] rounded-xl border bg-[var(--bg)] px-3 text-sm font-semibold text-[var(--text)]"
                  />
                </label>
              </>
            ) : null}
          </div>
        </div>

        {report ? (
          <p className="mt-3 text-xs font-semibold text-[var(--accent)]">
            Showing: {report.label} ({formatIstShortDate(report.fromDate)} –{" "}
            {formatIstShortDate(report.toDate)} IST)
          </p>
        ) : null}
      </section>

      {reportError ? (
        <div
          role="alert"
          className="rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] p-4 text-sm font-medium text-[var(--danger)]"
        >
          {reportError}
        </div>
      ) : null}

      {/* Summary KPI Grid */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
        {[
          {
            label: "Total Sales",
            val: formatPaiseToInr(summary?.totalSalesPaise ?? 0),
            accent: true,
          },
          {
            label: "Completed Orders",
            val: String(summary?.completedOrdersCount ?? 0),
          },
          {
            label: "Total Items Sold",
            val: String(summary?.totalItemsSold ?? 0),
          },
          {
            label: "Avg Order Value",
            val: formatPaiseToInr(summary?.averageCompletedOrderPaise ?? 0),
          },
          {
            label: "Chaat Center Sales",
            val: formatPaiseToInr(
              (summary?.totalSalesPaise ?? 0) - (summary?.coolDrinksSalesPaise ?? 0)
            ),
          },
          {
            label: "Cool Drinks Sales",
            val: formatPaiseToInr(summary?.coolDrinksSalesPaise ?? 0),
          },
          { label: "Cash Sales", val: formatPaiseToInr(summary?.cashSalesPaise ?? 0) },
          { label: "PhonePe Sales", val: formatPaiseToInr(summary?.phonePeSalesPaise ?? 0) },
        ].map((card) => (
          <div key={card.label} className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              {card.label}
            </p>
            <p
              className={`mt-2 text-xl font-extrabold tabular-nums sm:text-2xl ${
                card.accent ? "text-[var(--accent)]" : "text-[var(--text)]"
              }`}
            >
              {reportLoading ? "..." : card.val}
            </p>
          </div>
        ))}
      </section>

      {/* Category Sales Breakdown by Payment Method (Cash vs PhonePe) */}
      <section className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs sm:p-5">
        <div className="border-b pb-3">
          <h2 className="text-base font-bold text-[var(--text)]">
            Cash &amp; PhonePe Sales by Category
          </h2>
          <p className="text-xs text-[var(--text-muted)]">
            Chaat Sales includes parcel charges from completed orders, split by payment method.
          </p>
        </div>

        <div className="mt-4 overflow-x-auto rounded-xl border">
          <table className="w-full text-left text-sm">
            <thead className="border-b bg-[var(--bg)] text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
              <tr>
                <th className="px-4 py-3">Payment Method</th>
                <th className="px-4 py-3 text-right">Chaat Sales</th>
                <th className="px-4 py-3 text-right">Cool Drinks</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              <tr>
                <td className="px-4 py-3 font-semibold text-[var(--text)]">Cash Sales</td>
                <td className="px-4 py-3 text-right font-semibold tabular-nums text-[var(--text)]">
                  {reportLoading ? "..." : formatPaiseToInr(summary?.cashChaatSalesPaise ?? 0)}
                </td>
                <td className="px-4 py-3 text-right font-semibold tabular-nums text-[var(--text)]">
                  {reportLoading ? "..." : formatPaiseToInr(summary?.cashCoolDrinksSalesPaise ?? 0)}
                </td>
              </tr>
              <tr>
                <td className="px-4 py-3 font-semibold text-[var(--text)]">PhonePe Sales</td>
                <td className="px-4 py-3 text-right font-semibold tabular-nums text-[var(--text)]">
                  {reportLoading ? "..." : formatPaiseToInr(summary?.phonePeChaatSalesPaise ?? 0)}
                </td>
                <td className="px-4 py-3 text-right font-semibold tabular-nums text-[var(--text)]">
                  {reportLoading ? "..." : formatPaiseToInr(summary?.phonePeCoolDrinksSalesPaise ?? 0)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Separate Totals Block Below Table */}
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border bg-[var(--bg)] p-3.5">
            <p className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
              Total Cash
            </p>
            <p className="mt-1 text-lg font-extrabold tabular-nums text-[var(--text)]">
              {reportLoading ? "..." : formatPaiseToInr(summary?.cashSalesPaise ?? 0)}
            </p>
          </div>
          <div className="rounded-xl border bg-[var(--bg)] p-3.5">
            <p className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
              Total PhonePe
            </p>
            <p className="mt-1 text-lg font-extrabold tabular-nums text-[var(--text)]">
              {reportLoading ? "..." : formatPaiseToInr(summary?.phonePeSalesPaise ?? 0)}
            </p>
          </div>
          <div className="rounded-xl border border-[var(--accent)] bg-[var(--accent-soft)] p-3.5">
            <p className="text-xs font-bold uppercase tracking-wider text-[var(--accent)]">
              Total Sales
            </p>
            <p className="mt-1 text-lg font-extrabold tabular-nums text-[var(--accent)]">
              {reportLoading ? "..." : formatPaiseToInr(summary?.totalSalesPaise ?? 0)}
            </p>
          </div>
        </div>
      </section>

      {/* Sales Comparison Section (Daily, Weekly, Monthly) */}
      {comparison ? (
        <section className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
            <div>
              <h2 className="text-base font-bold text-[var(--text)]">
                Period Comparison
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Current period compared against {comparison.previousLabel}
              </p>
            </div>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-bold ${
                comparison.direction === "up"
                  ? "bg-[var(--success-soft)] text-[var(--success)]"
                  : comparison.direction === "down"
                    ? "bg-[var(--danger-soft)] text-[var(--danger)]"
                    : "bg-[var(--bg)] text-[var(--text-muted)]"
              }`}
            >
              {comparison.direction === "up" ? (
                <ArrowUpRight className="h-3.5 w-3.5" />
              ) : comparison.direction === "down" ? (
                <ArrowDownRight className="h-3.5 w-3.5" />
              ) : (
                <Minus className="h-3.5 w-3.5" />
              )}
              {comparison.percentageLabel}
            </span>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl bg-[var(--bg)] p-3.5">
              <p className="text-xs text-[var(--text-muted)]">Current Period Sales</p>
              <p className="mt-1 text-lg font-extrabold tabular-nums text-[var(--text)]">
                {formatPaiseToInr(comparison.currentSalesPaise)}
              </p>
            </div>
            <div className="rounded-xl bg-[var(--bg)] p-3.5">
              <p className="text-xs text-[var(--text-muted)]">{comparison.previousLabel}</p>
              <p className="mt-1 text-lg font-extrabold tabular-nums text-[var(--text)]">
                {formatPaiseToInr(comparison.previousSalesPaise)}
              </p>
            </div>
            <div className="rounded-xl bg-[var(--bg)] p-3.5">
              <p className="text-xs text-[var(--text-muted)]">Difference in Rupees</p>
              <p
                className={`mt-1 text-lg font-extrabold tabular-nums ${
                  comparison.differencePaise > 0
                    ? "text-[var(--success)]"
                    : comparison.differencePaise < 0
                      ? "text-[var(--danger)]"
                      : "text-[var(--text)]"
                }`}
              >
                {comparison.differencePaise > 0 ? "+" : comparison.differencePaise < 0 ? "-" : ""}
                {formatPaiseToInr(Math.abs(comparison.differencePaise))}
              </p>
            </div>
          </div>
        </section>
      ) : null}

      {/* Item-wise Sales & Daily Breakdown */}
      <section className="grid gap-5 lg:grid-cols-2">
        {/* Item-wise Sales */}
        <div className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs sm:p-5">
          <div className="flex items-center justify-between border-b pb-3">
            <h2 className="text-base font-bold text-[var(--text)]">
              Item-wise Sales (Highest Qty First)
            </h2>
            <span className="text-xs text-[var(--text-muted)]">
              {report?.itemBreakdown.length ?? 0} item(s)
            </span>
          </div>

          {reportLoading ? (
            <div className="mt-4 h-48 animate-pulse rounded-xl bg-[var(--bg)]" />
          ) : !report || report.itemBreakdown.length === 0 ? (
            <p className="mt-4 rounded-xl border border-dashed bg-[var(--bg)] px-4 py-10 text-center text-sm text-[var(--text-muted)]">
              No completed item sales recorded for this period.
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b text-xs uppercase text-[var(--text-muted)]">
                    <th className="py-2 pr-2">Item</th>
                    <th className="py-2 px-2">Category</th>
                    <th className="py-2 px-2 text-right">Qty</th>
                    <th className="py-2 pl-2 text-right">Item Sales</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {report.itemBreakdown.map((item) => (
                    <tr key={`${item.menuItemId}:${item.category}`}>
                      <td className="py-2.5 pr-2 font-semibold text-[var(--text)]">
                        {item.itemName}
                      </td>
                      <td className="py-2.5 px-2 text-xs text-[var(--text-muted)]">
                        {CATEGORY_LABEL_MAP[item.category]}
                      </td>
                      <td className="py-2.5 px-2 text-right font-bold tabular-nums">
                        {item.quantitySold}
                      </td>
                      <td className="py-2.5 pl-2 text-right font-extrabold tabular-nums text-[var(--accent)]">
                        {formatPaiseToInr(item.totalSalesPaise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 font-extrabold">
                    <td className="py-2.5 pr-2" colSpan={2}>
                      Total Item Revenue (excl. Parcel Fees)
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums">
                      {report.summary.totalItemsSold}
                    </td>
                    <td className="py-2.5 pl-2 text-right tabular-nums">
                      {formatPaiseToInr(
                        report.summary.totalSalesPaise - report.summary.totalParcelChargePaise
                      )}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>

        {/* Daily Breakdown */}
        <div className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs sm:p-5">
          <div className="flex items-center justify-between border-b pb-3">
            <h2 className="text-base font-bold text-[var(--text)]">Daily Sales Breakdown</h2>
            <span className="text-xs text-[var(--text-muted)]">Asia/Kolkata dates</span>
          </div>

          {reportLoading ? (
            <div className="mt-4 h-48 animate-pulse rounded-xl bg-[var(--bg)]" />
          ) : !report || report.dailyBreakdown.length === 0 ? (
            <p className="mt-4 rounded-xl border border-dashed bg-[var(--bg)] px-4 py-10 text-center text-sm text-[var(--text-muted)]">
              No daily entries in selected range.
            </p>
          ) : (
            <div className="mt-3 max-h-[380px] overflow-y-auto overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 bg-[var(--surface)]">
                  <tr className="border-b text-xs uppercase text-[var(--text-muted)]">
                    <th className="py-2 pr-2">Date (IST)</th>
                    <th className="py-2 px-2 text-right">Completed Orders</th>
                    <th className="py-2 pl-2 text-right">Total Sales</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {report.dailyBreakdown.map((day) => (
                    <tr key={day.dateIst} className="hover:bg-[var(--bg)]">
                      <td className="py-2.5 pr-2">
                        <button
                          type="button"
                          onClick={() => handleSelectCalendarDate(day.dateIst)}
                          className="text-left font-semibold text-[var(--text)] hover:text-[var(--accent)] hover:underline"
                        >
                          {formatIstShortDate(day.dateIst)}
                        </button>
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums">
                        {day.completedOrdersCount}
                      </td>
                      <td className="py-2.5 pl-2 text-right font-bold tabular-nums text-[var(--text)]">
                        {formatPaiseToInr(day.totalSalesPaise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 font-extrabold">
                    <td className="py-2.5 pr-2">Period Total</td>
                    <td className="py-2.5 px-2 text-right tabular-nums">
                      {report.summary.completedOrdersCount}
                    </td>
                    <td className="py-2.5 pl-2 text-right tabular-nums text-[var(--accent)]">
                      {formatPaiseToInr(report.summary.totalSalesPaise)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* Monthly Sales Calendar */}
      <section className="rounded-2xl border bg-[var(--surface)] p-4 shadow-xs sm:p-6">
        <div className="flex flex-col justify-between gap-3 border-b pb-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-bold text-[var(--text)]">
              <CalendarDays className="h-5 w-5 text-[var(--accent)]" />
              Monthly Sales Calendar {calendar ? `• ${calendar.monthLabel}` : ""}
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              Click any date to load its exact daily report above. Month Total:{" "}
              <strong>{formatPaiseToInr(calendar?.totalSalesPaise ?? 0)}</strong> across{" "}
              <strong>{calendar?.totalCompletedOrders ?? 0}</strong> completed orders.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCalendarYm((ym) => shiftMonthYm(ym, -1))}
              aria-label="Previous calendar month"
              className="flex h-10 w-10 items-center justify-center rounded-xl border bg-[var(--bg)] hover:bg-[var(--surface-muted)]"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <input
              type="month"
              value={calendarYm}
              onChange={(e) => e.target.value && setCalendarYm(e.target.value)}
              aria-label="Select calendar month"
              className="min-h-[40px] rounded-xl border bg-[var(--bg)] px-3 text-sm font-semibold text-[var(--text)]"
            />
            <button
              type="button"
              onClick={() => setCalendarYm((ym) => shiftMonthYm(ym, 1))}
              aria-label="Next calendar month"
              className="flex h-10 w-10 items-center justify-center rounded-xl border bg-[var(--bg)] hover:bg-[var(--surface-muted)]"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>

        {calendarError ? (
          <p role="alert" className="mt-4 text-sm text-[var(--danger)]">
            {calendarError}
          </p>
        ) : calendarLoading ? (
          <div className="mt-4 h-72 animate-pulse rounded-xl bg-[var(--bg)]" />
        ) : (
          <div className="mt-4">
            <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-bold uppercase text-[var(--text-muted)] sm:gap-2">
              {WEEKDAYS.map((wd) => (
                <div key={wd} className="py-1">
                  {wd}
                </div>
              ))}
            </div>
            <div className="mt-1 grid grid-cols-7 gap-1.5 sm:gap-2">
              {calendarCells.map((cell) =>
                cell.blank ? (
                  <div
                    key={cell.key}
                    className="min-h-[68px] rounded-xl border border-dashed border-transparent sm:min-h-[82px]"
                  />
                ) : (
                  <button
                    key={cell.key}
                    type="button"
                    onClick={() => handleSelectCalendarDate(cell.day.dateIst)}
                    className={`flex min-h-[68px] flex-col justify-between rounded-xl border p-1.5 text-left transition sm:min-h-[82px] sm:p-2.5 ${
                      period === "daily" && dailyDate === cell.day.dateIst
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]"
                        : cell.day.completedOrdersCount > 0
                          ? "bg-[var(--bg)] hover:border-[var(--accent)]"
                          : "bg-[var(--bg)]/60 opacity-80 hover:opacity-100"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-extrabold tabular-nums text-[var(--text)]">
                        {Number(cell.day.dateIst.slice(-2))}
                      </span>
                      {cell.day.dateIst === initialTodayIst ? (
                        <span className="hidden rounded bg-[var(--accent)] px-1 py-0.5 text-[9px] font-bold text-[var(--accent-text)] sm:inline">
                          Today
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1">
                      <p className="truncate text-[11px] font-extrabold tabular-nums text-[var(--text)] sm:text-xs">
                        {formatPaiseToInr(cell.day.totalSalesPaise)}
                      </p>
                      <p className="truncate text-[10px] text-[var(--text-muted)]">
                        {cell.day.completedOrdersCount} ord
                      </p>
                    </div>
                  </button>
                )
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
