// apps/api/src/integrations/integration-health.ts
// Pure integration logic: connection/sync state, token-expiry warnings,
// freshness labelling, sync retry/backoff, pacing alert, health score.
// Adapters stay honest NOT_CONNECTED stubs (adapters/index.ts) until Super
// Admin connects real credentials; nothing here calls a platform API.
import { HEALTH_SCORE, THRESHOLDS } from "@agency-os/shared";
import type { ConnectionState } from "@agency-os/shared";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Integrations are Super Admin-only: connect, disconnect, re-auth, view
 *  token state. No other role, including Admin. */
export function canManageIntegrations(role: string): boolean {
  return role === "SUPER_ADMIN";
}
export function assertCanManageIntegrations(role: string): void {
  if (!canManageIntegrations(role)) {
    throw new Error(`DENIED — integrations are Super Admin-only; role ${role} cannot manage connections.`);
  }
}

export interface ConnectionSnapshot {
  /** Credentials present in vault AND connection approved/configured. */
  configured: boolean;
  pendingApproval?: boolean;
  tokenExpiresAt?: Date | null;
  lastSyncAt?: Date | null;
  lastSyncStatus?: "OK" | "PARTIAL" | "FAILED" | null;
  freshnessMinutes: number;
  now: Date;
}

export function deriveConnectionState(s: ConnectionSnapshot): ConnectionState {
  if (!s.configured) return "NOT_CONNECTED";
  if (s.pendingApproval) return "PENDING_APPROVAL";
  if (s.tokenExpiresAt && s.tokenExpiresAt.getTime() <= s.now.getTime()) return "DISCONNECTED";
  if (s.lastSyncStatus === "FAILED" || s.lastSyncStatus === "PARTIAL") return "DEGRADED";
  if (!s.lastSyncAt || s.now.getTime() - s.lastSyncAt.getTime() > s.freshnessMinutes * 60_000) return "STALE";
  if (tokenWarningLevel(s.now, s.tokenExpiresAt) !== null) return "EXPIRING_SOON";
  return "CONNECTED";
}

/** Most urgent crossed warning threshold: 14 / 7 / 3 days, or "EXPIRED". */
export function tokenWarningLevel(now: Date, tokenExpiresAt: Date | null | undefined): 14 | 7 | 3 | "EXPIRED" | null {
  if (!tokenExpiresAt) return null;
  const msLeft = tokenExpiresAt.getTime() - now.getTime();
  if (msLeft <= 0) return "EXPIRED";
  const daysLeft = Math.ceil(msLeft / DAY_MS);
  const crossed = THRESHOLDS.tokenWarningDays.filter((d) => daysLeft <= d);
  return crossed.length ? (Math.min(...crossed) as 14 | 7 | 3) : null;
}

export interface Freshness {
  state: "FRESH" | "STALE" | "NEVER_SYNCED";
  ageMinutes: number | null;
  /** Honest label; stale data is never presented as current. */
  label: string;
}

export function freshnessLabel(lastSyncAt: Date | null | undefined, freshnessMinutes: number, now: Date): Freshness {
  if (!lastSyncAt) return { state: "NEVER_SYNCED", ageMinutes: null, label: "Never synced — no data to trust yet" };
  const ageMinutes = Math.max(0, Math.floor((now.getTime() - lastSyncAt.getTime()) / 60_000));
  if (ageMinutes > freshnessMinutes) {
    return { state: "STALE", ageMinutes, label: `Stale — last synced ${ageMinutes} min ago; do not trust as current` };
  }
  return { state: "FRESH", ageMinutes, label: `Synced ${ageMinutes} min ago` };
}

// --- Sync retry / backoff ---------------------------------------------------
export const SYNC_MAX_ATTEMPTS = 5;

export function syncRetryPolicy(
  attempt: number,
  opts: { retryAfterSeconds?: number } = {},
): { retry: boolean; delayMs: number; deadLetter: boolean } {
  if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error(`attempt must be a positive integer, got ${attempt}.`);
  if (attempt >= SYNC_MAX_ATTEMPTS) return { retry: false, delayMs: 0, deadLetter: true };
  // Exponential from 60s, capped at 1h; a platform Retry-After always wins
  // when it asks for longer (never hard-code a platform limit, D-10).
  const backoffMs = Math.min(60_000 * 2 ** (attempt - 1), 60 * 60_000);
  const retryAfterMs = opts.retryAfterSeconds ? Math.max(0, opts.retryAfterSeconds) * 1000 : 0;
  return { retry: true, delayMs: Math.max(backoffMs, retryAfterMs), deadLetter: false };
}

// --- Pacing (D-03c): alert only, never auto-pause ---------------------------
export interface PacingResult {
  alert: boolean;
  reasons: ("PROJECTED_OVER_110_PCT_OF_CAP" | "LAST_3_DAYS_2X_DAILY_AVERAGE")[];
  action: "ALERT_ONLY_NEVER_AUTO_PAUSE" | "NONE";
}

export function pacingAlert(input: {
  projectedMonthEndPaise: number;
  monthlyCapPaise: number;
  /** Total spend over the last 3 days (paise). */
  last3DaysSpendPaise: number;
  dailyAveragePaise: number;
}): PacingResult {
  for (const [k, v] of Object.entries(input)) {
    if (!Number.isSafeInteger(v) || v < 0) throw new Error(`Invalid pacing input ${k}: must be non-negative integer paise.`);
  }
  const reasons: PacingResult["reasons"] = [];
  // Integer comparison: projected > 110% of cap  <=>  projected*100 > cap*110.
  if (input.monthlyCapPaise > 0 &&
      BigInt(input.projectedMonthEndPaise) * 100n > BigInt(input.monthlyCapPaise) * BigInt(THRESHOLDS.pacingAlertPct)) {
    reasons.push("PROJECTED_OVER_110_PCT_OF_CAP");
  }
  // Spike: the last-3-days DAILY AVERAGE is >= 2x the normal daily average,
  // i.e. 3-day total >= 2 * 3 * dailyAverage. (Comparing the 3-day total to
  // 2x one day would fire on ordinary spend.)
  if (input.dailyAveragePaise > 0 &&
      BigInt(input.last3DaysSpendPaise) >= BigInt(THRESHOLDS.pacingSpikeMultiplier * 3) * BigInt(input.dailyAveragePaise)) {
    reasons.push("LAST_3_DAYS_2X_DAILY_AVERAGE");
  }
  return { alert: reasons.length > 0, reasons, action: reasons.length ? "ALERT_ONLY_NEVER_AUTO_PAUSE" : "NONE" };
}

// --- Health score (D-03a): advisory, experimental, never client-visible ----
export interface HealthInputs {
  approvalTurnaround: number; // 0..100, higher = healthier
  paymentLateness: number;
  ticketCountAndSlaBreach: number;
  reportOpenRate: number;
  meetingAttendance: number;
}

export interface HealthScore {
  score: number; // 0..100
  band: "Healthy" | "Watch" | "At risk" | "Critical";
  advisory: true;
  clientVisible: false;
  label: string;
}

export function computeHealthScore(inputs: HealthInputs): HealthScore {
  const w = HEALTH_SCORE.weights; // 30/25/20/15/10
  let weighted = 0;
  for (const key of Object.keys(w) as (keyof HealthInputs)[]) {
    const v = inputs[key];
    if (typeof v !== "number" || Number.isNaN(v) || v < 0 || v > 100) {
      throw new Error(`Invalid health input ${key}: must be 0..100, got ${v}.`);
    }
    weighted += v * w[key];
  }
  const score = Math.round(weighted / 100);
  const band = score >= 80 ? "Healthy" : score >= 60 ? "Watch" : score >= 40 ? "At risk" : "Critical";
  return { score, band, advisory: true, clientVisible: false, label: HEALTH_SCORE.label };
}

/** Health/lifecycle is SA/Admin/AM only — never Client, Team, or Vendor. */
export function canViewHealthScore(role: string): boolean {
  return role === "SUPER_ADMIN" || role === "ADMIN" || role === "ACCOUNT_MANAGER";
}

// --- Run25-D: analytics freshness + sync-stub honesty (B-15/B-16, D-21/D-27)
// Freshness is COMPUTED from the last sync run + connection state, never
// caller-typed (D-21). A stub sync NEVER reports records or success.

export interface AnalyticsFreshness {
  trust: "TRUSTED" | "STALE" | "UNTRUSTED_NEVER_SYNCED" | "UNTRUSTED_SYNC_FAILED" | "UNTRUSTED_NOT_CONNECTED";
  label: string;
  ageMinutes: number | null;
  /** Figures may be shown only with this label attached. */
  showFigures: boolean;
}

export function analyticsFreshness(input: {
  connectionState: string;
  lastSyncRun?: { status: "OK" | "PARTIAL" | "FAILED" | "RUNNING"; finishedAt?: Date | null } | null;
  freshnessMinutes: number;
  now: Date;
}): AnalyticsFreshness {
  if (input.connectionState === "NOT_CONNECTED" || input.connectionState === "DISCONNECTED") {
    return { trust: "UNTRUSTED_NOT_CONNECTED", ageMinutes: null, showFigures: false,
      label: "Not connected — no live figures; connect in Integrations (Super Admin)" };
  }
  const run = input.lastSyncRun;
  if (!run || !run.finishedAt) {
    return { trust: "UNTRUSTED_NEVER_SYNCED", ageMinutes: null, showFigures: false,
      label: "Never synced — no data to trust yet" };
  }
  const ageMinutes = Math.max(0, Math.floor((input.now.getTime() - run.finishedAt.getTime()) / 60_000));
  if (run.status === "FAILED") {
    return { trust: "UNTRUSTED_SYNC_FAILED", ageMinutes, showFigures: false,
      label: `Last sync failed ${ageMinutes} min ago — figures hidden until a sync succeeds` };
  }
  if (run.status === "PARTIAL" || ageMinutes > input.freshnessMinutes) {
    return { trust: "STALE", ageMinutes, showFigures: true,
      label: `Stale${run.status === "PARTIAL" ? " (partial sync)" : ""} — last synced ${ageMinutes} min ago; do not trust as current` };
  }
  return { trust: "TRUSTED", ageMinutes, showFigures: true, label: `Synced ${ageMinutes} min ago` };
}

export interface SyncStubResult {
  status: "NOT_CONNECTED";
  synced: false;
  recordsSynced: 0;
  reason: string;
  requires: string;
}

/** Structured honest refusal for a stub adapter (no OAuth credentials in
 *  this codebase): callers render setup-pending, never a fake success. */
export function syncStubResult(connectionType: string): SyncStubResult {
  return {
    status: "NOT_CONNECTED",
    synced: false,
    recordsSynced: 0,
    reason: `${connectionType} adapter is a stub: no OAuth credentials, no platform call made.`,
    requires: "Super Admin connects real credentials via OAuth (external) before any sync can run.",
  };
}

/** Connection types the agency needs that the DB ConnectionType enum does
 *  not yet carry (B-16). Model-only until schema lands — a GSC property
 *  must not be faked as GA4. */
// R26-B: these four (+ STORE_ORDERS, CRM_ADMISSIONS) are now in the DB
// ConnectionType enum with NOT_CONNECTED adapter stubs
// (integrations/revenue-truth.ts). Name kept for existing importers;
// persistence is DB_ENUM_ADAPTER_STUB, not schema-pending. Shared
// CONNECTION_TYPES still lacks them (coordinator extends shared).
export const MISSING_CONNECTION_TYPES = [
  { type: "SEARCH_CONSOLE", label: "Google Search Console", persistence: "DB_ENUM_ADAPTER_STUB" },
  { type: "INSTAGRAM", label: "Instagram", persistence: "DB_ENUM_ADAPTER_STUB" },
  { type: "WEBSITE", label: "Website / CMS", persistence: "DB_ENUM_ADAPTER_STUB" },
  { type: "GOOGLE_BUSINESS_PROFILE", label: "Google Business Profile", persistence: "DB_ENUM_ADAPTER_STUB" },
  { type: "STORE_ORDERS", label: "Store orders", persistence: "DB_ENUM_ADAPTER_STUB" },
  { type: "CRM_ADMISSIONS", label: "CRM admissions", persistence: "DB_ENUM_ADAPTER_STUB" },
] as const;
