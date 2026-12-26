import {
  addIstDays,
  countIstDaysInclusive,
  formatIstMonthLabel,
  formatIstShortDate,
  getIstDateString,
  getIstMonthBounds,
  getIstWeekBounds,
  isValidIstDateString,
  isValidIstMonthString,
  istRangeToUtcBounds,
} from "@/lib/date/ist";
import type { SalesComparisonMetrics, SalesReportPeriod } from "@/lib/db/types";
import { AppError } from "@/lib/errors";

export const MAX_CUSTOM_REPORT_DAYS = 366;

export interface ResolvedReportPeriod {
  period: SalesReportPeriod;
  label: string;
  fromDate: string;
  toDate: string;
  startIso: string;
  endExclusiveIso: string;
  previousRange: {
    label: string;
    fromDate: string;
    toDate: string;
    startIso: string;
    endExclusiveIso: string;
  } | null;
}

export function resolveSalesReportPeriod(input: {
  period?: string | null;
  date?: string | null;
  month?: string | null;
  fromDate?: string | null;
  toDate?: string | null;
  nowDate?: Date;
}): ResolvedReportPeriod {
  const rawPeriod = (input.period ?? "daily").trim().toLowerCase();
  if (
    rawPeriod !== "daily" &&
    rawPeriod !== "weekly" &&
    rawPeriod !== "monthly" &&
    rawPeriod !== "custom"
  ) {
    throw new AppError(
      "Report period must be 'daily', 'weekly', 'monthly', or 'custom'.",
      400,
      "INVALID_REPORT_PERIOD"
    );
  }

  const period = rawPeriod as SalesReportPeriod;
  const todayIst = getIstDateString(input.nowDate ?? new Date());

  if (period === "daily") {
    const targetDate = input.date?.trim() || todayIst;
    if (!isValidIstDateString(targetDate)) {
      throw new AppError("Valid daily report date (YYYY-MM-DD) is required.", 400, "INVALID_DATE");
    }
    const prevDate = addIstDays(targetDate, -1);
    const bounds = istRangeToUtcBounds(targetDate, targetDate);
    const prevBounds = istRangeToUtcBounds(prevDate, prevDate);

    return {
      period,
      label: `Daily Sales • ${formatIstShortDate(targetDate)}`,
      fromDate: targetDate,
      toDate: targetDate,
      ...bounds,
      previousRange: {
        label: `Previous Day (${formatIstShortDate(prevDate)})`,
        fromDate: prevDate,
        toDate: prevDate,
        ...prevBounds,
      },
    };
  }

  if (period === "weekly") {
    const anchor = input.date?.trim() || todayIst;
    if (!isValidIstDateString(anchor)) {
      throw new AppError("Valid weekly anchor date (YYYY-MM-DD) is required.", 400, "INVALID_DATE");
    }
    const week = getIstWeekBounds(anchor);
    const bounds = istRangeToUtcBounds(week.fromDate, week.toDate);
    const prevBounds = istRangeToUtcBounds(week.prevFromDate, week.prevToDate);

    return {
      period,
      label: `Weekly Sales • ${formatIstShortDate(week.fromDate)} – ${formatIstShortDate(week.toDate)}`,
      fromDate: week.fromDate,
      toDate: week.toDate,
      ...bounds,
      previousRange: {
        label: `Previous Week (${formatIstShortDate(week.prevFromDate)} – ${formatIstShortDate(week.prevToDate)})`,
        fromDate: week.prevFromDate,
        toDate: week.prevToDate,
        ...prevBounds,
      },
    };
  }

  if (period === "monthly") {
    const ym =
      input.month?.trim() ||
      (input.date?.trim() && isValidIstDateString(input.date.trim())
        ? input.date.trim().slice(0, 7)
        : todayIst.slice(0, 7));

    if (!isValidIstMonthString(ym)) {
      throw new AppError("Valid report month (YYYY-MM) is required.", 400, "INVALID_MONTH");
    }

    const monthBounds = getIstMonthBounds(ym);
    const bounds = istRangeToUtcBounds(monthBounds.fromDate, monthBounds.toDate);
    const prevBounds = istRangeToUtcBounds(monthBounds.prevFromDate, monthBounds.prevToDate);

    return {
      period,
      label: `Monthly Sales • ${formatIstMonthLabel(ym)}`,
      fromDate: monthBounds.fromDate,
      toDate: monthBounds.toDate,
      ...bounds,
      previousRange: {
        label: `Previous Month (${formatIstMonthLabel(monthBounds.prevMonth)})`,
        fromDate: monthBounds.prevFromDate,
        toDate: monthBounds.prevToDate,
        ...prevBounds,
      },
    };
  }

  // Custom range
  const fromDate = input.fromDate?.trim() || "";
  const toDate = input.toDate?.trim() || "";
  if (!isValidIstDateString(fromDate) || !isValidIstDateString(toDate)) {
    throw new AppError(
      "Custom date range requires valid From and To dates (YYYY-MM-DD).",
      400,
      "INVALID_DATE_RANGE"
    );
  }
  if (fromDate > toDate) {
    throw new AppError(
      "Start date (From) cannot be later than end date (To).",
      400,
      "INVALID_DATE_RANGE"
    );
  }

  const totalDays = countIstDaysInclusive(fromDate, toDate);
  if (totalDays > MAX_CUSTOM_REPORT_DAYS) {
    throw new AppError(
      `Custom report range cannot exceed ${MAX_CUSTOM_REPORT_DAYS} days.`,
      400,
      "DATE_RANGE_TOO_LARGE"
    );
  }

  const bounds = istRangeToUtcBounds(fromDate, toDate);
  return {
    period: "custom",
    label: `Custom Range • ${formatIstShortDate(fromDate)} – ${formatIstShortDate(toDate)}`,
    fromDate,
    toDate,
    ...bounds,
    previousRange: null,
  };
}

export function computeSalesComparison(
  currentSalesPaise: number,
  previousSalesPaise: number,
  previousLabel: string,
  previousFromDate: string,
  previousToDate: string
): SalesComparisonMetrics {
  const differencePaise = currentSalesPaise - previousSalesPaise;

  if (previousSalesPaise <= 0) {
    const zeroBaselineLabel =
      currentSalesPaise > 0
        ? "New sales (₹0 in previous period)"
        : "No sales in either period";
    return {
      previousLabel,
      previousFromDate,
      previousToDate,
      currentSalesPaise,
      previousSalesPaise: 0,
      differencePaise,
      percentageChange: null,
      percentageLabel: zeroBaselineLabel,
      direction: currentSalesPaise > 0 ? "new" : "flat",
    };
  }

  const rawPct = (differencePaise / previousSalesPaise) * 100;
  const roundedPct = Math.round(rawPct * 10) / 10;
  const prefix = roundedPct > 0 ? "+" : "";

  return {
    previousLabel,
    previousFromDate,
    previousToDate,
    currentSalesPaise,
    previousSalesPaise,
    differencePaise,
    percentageChange: roundedPct,
    percentageLabel: `${prefix}${roundedPct.toFixed(1)}% vs previous period`,
    direction: differencePaise > 0 ? "up" : differencePaise < 0 ? "down" : "flat",
  };
}
