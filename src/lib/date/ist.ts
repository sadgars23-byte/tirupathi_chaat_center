/**
 * Shop Timezone Helpers (Asia/Kolkata, fixed UTC+05:30)
 */

export function getIstDateString(date: Date = new Date()): string {
  return date.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

export function getIstDayStartIso(date: Date = new Date()): string {
  const ymd = getIstDateString(date);
  return new Date(`${ymd}T00:00:00.000+05:30`).toISOString();
}

export function getNextIstMidnightIso(date: Date = new Date()): string {
  const startMs = Date.parse(getIstDayStartIso(date));
  return new Date(startMs + 24 * 60 * 60 * 1000).toISOString();
}

export function isValidIstDateString(ymd: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function isValidIstMonthString(ym: string): boolean {
  if (!/^\d{4}-\d{2}$/.test(ym)) return false;
  const [, m] = ym.split("-").map(Number);
  return m >= 1 && m <= 12;
}

export function addIstDays(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function countIstDaysInclusive(fromYmd: string, toYmd: string): number {
  const [fy, fm, fd] = fromYmd.split("-").map(Number);
  const [ty, tm, td] = toYmd.split("-").map(Number);
  const start = Date.UTC(fy, fm - 1, fd);
  const end = Date.UTC(ty, tm - 1, td);
  return Math.floor((end - start) / (24 * 60 * 60 * 1000)) + 1;
}

export function enumerateIstDates(fromYmd: string, toYmd: string): string[] {
  const count = countIstDaysInclusive(fromYmd, toYmd);
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(addIstDays(fromYmd, i));
  }
  return out;
}

export function getIstMonthBounds(ym: string): {
  month: string;
  fromDate: string;
  toDate: string;
  daysInMonth: number;
  prevMonth: string;
  prevFromDate: string;
  prevToDate: string;
} {
  const [y, m] = ym.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const fromDate = `${ym}-01`;
  const toDate = `${ym}-${String(daysInMonth).padStart(2, "0")}`;

  const prevDt = new Date(Date.UTC(y, m - 2, 1));
  const py = prevDt.getUTCFullYear();
  const pm = prevDt.getUTCMonth() + 1;
  const prevDays = new Date(Date.UTC(py, pm, 0)).getUTCDate();
  const prevMonth = `${py}-${String(pm).padStart(2, "0")}`;

  return {
    month: ym,
    fromDate,
    toDate,
    daysInMonth,
    prevMonth,
    prevFromDate: `${prevMonth}-01`,
    prevToDate: `${prevMonth}-${String(prevDays).padStart(2, "0")}`,
  };
}

/**
 * Monday–Sunday IST calendar week containing anchorYmd.
 */
export function getIstWeekBounds(anchorYmd: string): {
  fromDate: string;
  toDate: string;
  prevFromDate: string;
  prevToDate: string;
} {
  const [y, m, d] = anchorYmd.split("-").map(Number);
  const utcDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
  const offsetToMonday = utcDay === 0 ? -6 : 1 - utcDay;
  const fromDate = addIstDays(anchorYmd, offsetToMonday);
  const toDate = addIstDays(fromDate, 6);
  const prevFromDate = addIstDays(fromDate, -7);
  const prevToDate = addIstDays(fromDate, -1);
  return { fromDate, toDate, prevFromDate, prevToDate };
}

export function istRangeToUtcBounds(fromYmd: string, toYmd: string): {
  startIso: string;
  endExclusiveIso: string;
} {
  const startIso = new Date(`${fromYmd}T00:00:00.000+05:30`).toISOString();
  const nextDay = addIstDays(toYmd, 1);
  const endExclusiveIso = new Date(`${nextDay}T00:00:00.000+05:30`).toISOString();
  return { startIso, endExclusiveIso };
}

export function formatIstShortDate(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  })
    .format(new Date(Date.UTC(y, m - 1, d, 6, 0, 0)))
    .replace(/[\u00A0\u202F\u2009]/g, " ");
}

export function formatIstMonthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return new Intl.DateTimeFormat("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  })
    .format(new Date(Date.UTC(y, m - 1, 15, 6, 0, 0)))
    .replace(/[\u00A0\u202F\u2009]/g, " ");
}

export function formatWaitingTime(createdAtIso: string, nowMs: number = Date.now()): string {
  const createdMs = Date.parse(createdAtIso);
  if (!Number.isFinite(createdMs)) return "0m 00s";
  const elapsedSec = Math.max(0, Math.floor((nowMs - createdMs) / 1000));
  const hours = Math.floor(elapsedSec / 3600);
  const mins = Math.floor((elapsedSec % 3600) / 60);
  const secs = elapsedSec % 60;
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, "0")}m ${String(secs).padStart(2, "0")}s`;
  }
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}
