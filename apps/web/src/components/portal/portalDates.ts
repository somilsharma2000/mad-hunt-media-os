// apps/web/src/components/portal/portalDates.ts
// Shared date helpers for the client portal + Reports section.
// Labels derive from a YYYY-MM-DD string or the current IST date — no
// seed month is assumed (roster contract: no monthly report exists yet,
// analytics setup is pending).

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

const MONTHS_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

function parseIsoDay(iso: string): { y: number; m: number; d: number } | null {
  const parts = iso.split("-").map((p) => Number(p));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n) || n <= 0)) return null;
  const [y, m, d] = parts as [number, number, number];
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { y, m, d };
}

/** "2026-12-04" -> "4 Dec 2026". Unparseable input renders as-is, never blank. */
export function formatLongDate(iso: string): string {
  const p = parseIsoDay(iso);
  if (!p) return iso;
  return `${p.d} ${MONTHS_SHORT[p.m - 1]} ${p.y}`;
}

/** "2026-12-08" -> "8 Dec". */
export function formatShortDate(iso: string): string {
  const p = parseIsoDay(iso);
  if (!p) return iso;
  return `${p.d} ${MONTHS_SHORT[p.m - 1]}`;
}

function currentIstYearMonth(): { y: number; m: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  return { y: get("year"), m: get("month") };
}

/** 5th of the month after the current IST month, e.g. "5 January 2027". */
export function nextReportLabel(): string {
  const { y, m } = currentIstYearMonth();
  if (!y || m < 1 || m > 12) return "5th of next month";
  const next = new Date(Date.UTC(y, m, 1));
  return `5 ${MONTHS[next.getUTCMonth()]} ${next.getUTCFullYear()}`;
}

/** The current IST month, e.g. "December 2026". */
export function nextReportMonth(): string {
  const { y, m } = currentIstYearMonth();
  if (!y || m < 1 || m > 12) return "next month";
  return `${MONTHS[m - 1]} ${y}`;
}
