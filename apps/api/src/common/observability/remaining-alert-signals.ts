// R40-C: collectors/evaluators for the seven alert rules R39-B left
// hook-only (WorkerHeartbeatStale, DbPoolSaturation,
// QueueOldestJobAgeHigh, BackupAgeHigh, RestoreDrillOverdue,
// SaSensitiveReadBurst, AuthJwksFetchFailing). Together with
// alert-signals.ts (R39-B DB rules) every non-HTTP/readiness rule now
// has a worker-side evaluator.
//
// Honesty rules (unchanged): paging is NOT_CONNECTED, emission is a
// local structured log line only (alert-emitter.ts). A signal with no
// source, an unconfigured source, or a source that cannot prove the
// value reports null => NOT_CONNECTED, never a healthy zero. A
// measured zero (audit window queried, no sensitive reads; queue
// counts read, nothing waiting; JWKS endpoint fetched, keys present)
// is a real measurement and reports 0. A source that throws or
// returns invalid data is isolated per rule: that rule evaluates
// NOT_CONNECTED and the error is surfaced to the caller — one broken
// source never nulls or fakes the others.
import { SA_READ_ACTIONS, SA_READ_BURST_WINDOW_MS } from "../../audit/sa-read-audit";
import type { AlertEmitter, AlertEvaluation } from "./alert-emitter";

export const REMAINING_ALERT_RULES = [
  "WorkerHeartbeatStale",
  "DbPoolSaturation",
  "QueueOldestJobAgeHigh",
  "BackupAgeHigh",
  "RestoreDrillOverdue",
  "SaSensitiveReadBurst",
  "AuthJwksFetchFailing",
] as const;
export type RemainingAlertRule = (typeof REMAINING_ALERT_RULES)[number];

export type RemainingAlertSignals = Record<RemainingAlertRule, number | null>;

/** One optional source per rule. A missing source means "not wired"
 *  (null => NOT_CONNECTED, no error); a present source that throws or
 *  returns invalid data is a collection error for that rule only. */
export interface RemainingAlertSources {
  /** Seconds since the worker last completed a tick; null = never. */
  workerHeartbeatAgeSeconds?: () => number | null;
  /** DB pool clients waiting for a connection (pg Pool.waitingCount
   *  shape); null = pool stats not exposed to this process. */
  dbPoolWaiting?: () => number | null;
  /** Age in seconds of the oldest waiting queue job; null = no live
   *  queue source in this process. */
  queueOldestJobAgeSeconds?: () => Promise<number | null>;
  /** Age in seconds of the last verified backup; null = no backup
   *  system has reported one. */
  backupAgeSeconds?: () => number | null;
  /** Age in seconds of the last timed restore drill; null = none
   *  reported. */
  restoreDrillAgeSeconds?: () => number | null;
  /** Max sensitive SA connection reads by one actor in the burst
   *  window; null = audit source unavailable. */
  saSensitiveReadBurst?: () => Promise<number | null>;
  /** JWKS fetch failures in the probe (0/1); null = auth not
   *  configured, so there is no JWKS endpoint to probe. */
  jwksFetchFailures?: () => Promise<number | null>;
}

const SOURCE_BY_RULE: Record<RemainingAlertRule, keyof RemainingAlertSources> = {
  WorkerHeartbeatStale: "workerHeartbeatAgeSeconds",
  DbPoolSaturation: "dbPoolWaiting",
  QueueOldestJobAgeHigh: "queueOldestJobAgeSeconds",
  BackupAgeHigh: "backupAgeSeconds",
  RestoreDrillOverdue: "restoreDrillAgeSeconds",
  SaSensitiveReadBurst: "saSensitiveReadBurst",
  AuthJwksFetchFailing: "jwksFetchFailures",
};

function assertValidValue(rule: RemainingAlertRule, value: number | null): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${rule} source returned invalid value ${String(value)}`);
  }
  return value;
}

/** Collect all seven signals with per-rule isolation. */
export async function collectRemainingAlertSignals(
  sources: RemainingAlertSources,
): Promise<{ signals: RemainingAlertSignals; errors: Partial<Record<RemainingAlertRule, string>> }> {
  const signals = {} as RemainingAlertSignals;
  const errors: Partial<Record<RemainingAlertRule, string>> = {};
  await Promise.all(REMAINING_ALERT_RULES.map(async (rule) => {
    const source = sources[SOURCE_BY_RULE[rule]];
    if (!source) {
      signals[rule] = null;
      return;
    }
    try {
      signals[rule] = assertValidValue(rule, await source());
    } catch (err) {
      signals[rule] = null;
      errors[rule] = err instanceof Error ? err.message : String(err);
    }
  }));
  return { signals, errors };
}

/** Evaluate all seven rules; collection errors evaluate NOT_CONNECTED
 *  and are returned so the caller can fail the job visibly. */
export async function evaluateRemainingAlerts(
  emitter: AlertEmitter,
  collect: () => Promise<{
    signals: RemainingAlertSignals;
    errors: Partial<Record<RemainingAlertRule, string>>;
  }>,
): Promise<{
  evaluations: AlertEvaluation[];
  collectionErrors: Partial<Record<RemainingAlertRule, string>>;
}> {
  let signals: RemainingAlertSignals;
  let collectionErrors: Partial<Record<RemainingAlertRule, string>>;
  try {
    ({ signals, errors: collectionErrors } = await collect());
  } catch (err) {
    // A collector-level failure (not per-source) nulls everything —
    // never a healthy zero.
    const message = err instanceof Error ? err.message : String(err);
    signals = Object.fromEntries(REMAINING_ALERT_RULES.map((r) => [r, null])) as RemainingAlertSignals;
    collectionErrors = Object.fromEntries(REMAINING_ALERT_RULES.map((r) => [r, message]));
  }
  return {
    evaluations: REMAINING_ALERT_RULES.map((rule) => emitter.evaluate(rule, signals[rule])),
    collectionErrors,
  };
}

// --- SaSensitiveReadBurst: durable audit rows are the signal ---------

/** Structural subset of the Prisma tx delegate used here. */
export interface SaBurstDb {
  auditLog: {
    groupBy: (args: never) => Promise<{ actorId: string; _count: { _all: number } }[]>;
  };
}

/** Max sensitive SA reads by ONE actor in the trailing burst window
 *  (threshold/window law: audit/sa-read-audit.ts). The audit table is
 *  queried, so an empty window is a measured 0. Invalid counts throw
 *  (=> NOT_CONNECTED), they are never coerced to 0. */
export async function collectSaSensitiveReadBurst(
  db: SaBurstDb,
  now: Date = new Date(),
): Promise<number> {
  const from = new Date(now.getTime() - SA_READ_BURST_WINDOW_MS);
  const groups = await db.auditLog.groupBy({
    by: ["actorId"],
    where: {
      action: { in: [...SA_READ_ACTIONS] },
      createdAt: { gte: from, lte: now },
    },
    _count: { _all: true },
  } as never);
  let max = 0;
  for (const group of groups) {
    const count = group?._count?._all;
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new Error(`SaSensitiveReadBurst: invalid audit group count ${String(count)}`);
    }
    if (count > max) max = count;
  }
  return max;
}

// --- AuthJwksFetchFailing: worker-side JWKS endpoint probe -----------

/** JWKS URL from env: JWKS_URL override, else the same Keycloak certs
 *  URL auth/oidc.ts derives (KEYCLOAK_URL + KEYCLOAK_REALM). Returns
 *  null when auth is unconfigured (nothing to probe => NOT_CONNECTED)
 *  and throws on a configured-but-malformed value (collection error,
 *  never silently treated as unconfigured). Credentials in the URL
 *  are refused: a JWKS endpoint needs none and they must not leak
 *  into fetch errors/logs. */
export function jwksUrlFromEnv(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const explicit = env.JWKS_URL?.trim();
  let raw: string;
  if (explicit) {
    raw = explicit;
  } else {
    const url = env.KEYCLOAK_URL?.trim();
    const realm = env.KEYCLOAK_REALM?.trim();
    if (!url && !realm) return null;
    if (!url || !realm) {
      throw new Error("JWKS probe: KEYCLOAK_URL and KEYCLOAK_REALM must both be set");
    }
    if (!/^[A-Za-z0-9._-]+$/.test(realm)) {
      throw new Error("JWKS probe: KEYCLOAK_REALM is invalid");
    }
    raw = `${url.replace(/\/$/, "")}/realms/${realm}/protocol/openid-connect/certs`;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("JWKS probe: configured JWKS URL is not a URL (value withheld)");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("JWKS probe: configured JWKS URL must be http/https (value withheld)");
  }
  if (parsed.username || parsed.password) {
    throw new Error("JWKS probe: configured JWKS URL must not carry credentials");
  }
  // auth/oidc.ts refuses http Keycloak in production (guard 503s);
  // the probe must not report a healthy JWKS the guard cannot use.
  if (env.NODE_ENV === "production" && parsed.protocol !== "https:") {
    throw new Error("JWKS probe: JWKS URL must be https in production (value withheld)");
  }
  return parsed.toString();
}

export type JwksFetch = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

/** Probe the JWKS endpoint once: 0 = fetched with at least one key,
 *  1 = fetch/status/body failure (FIRING), null = not configured.
 *  This proves the endpoint is reachable from the worker; it does not
 *  prove the API guard's cached key set is fresh — that remains the
 *  guard's own fail-closed path. The URL is never logged. */
export async function probeJwksFetchFailures(
  env: Record<string, string | undefined> = process.env,
  fetchFn: JwksFetch = (url, init) => fetch(url, init),
  timeoutMs = 5_000,
): Promise<number | null> {
  const url = jwksUrlFromEnv(env);
  if (url === null) return null;
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return 1;
    const body = (await res.json()) as { keys?: unknown };
    if (!Array.isArray(body?.keys) || body.keys.length === 0) return 1;
    const hasUsableKey = body.keys.some(
      (k) => k !== null && typeof k === "object" && typeof (k as { kty?: unknown }).kty === "string",
    );
    return hasUsableKey ? 0 : 1;
  } catch {
    return 1;
  }
}

// --- QueueOldestJobAgeHigh: BullMQ waiting/prioritized scan ----------

/** Structural subset of a BullMQ Queue used here. Delayed jobs are
 *  excluded: a delayed job is scheduled/backing off, not waiting for
 *  a worker. */
export interface QueueAgeSource {
  getWaitingCount: () => Promise<number>;
  getPrioritizedCount: () => Promise<number>;
  getWaiting: (start: number, end: number) => Promise<{ timestamp: number }[]>;
  getPrioritized: (start: number, end: number) => Promise<{ timestamp: number }[]>;
}

/** Oldest waiting-job age across queues, or null when it cannot be
 *  proven: no queues supplied (no live queue source), or the waiting
 *  backlog exceeds the scan cap and no scanned job already proves
 *  firing, or a scanned job carries an invalid/future timestamp and
 *  nothing scanned proves firing. All queues read empty is a
 *  measured 0. List order is never assumed to be age order. */
export async function collectQueueOldestJobAgeSeconds(
  queues: readonly QueueAgeSource[] | null,
  now: Date = new Date(),
  scanCapPerQueue = 1_000,
): Promise<number | null> {
  if (!queues || queues.length === 0) return null;
  if (!Number.isSafeInteger(scanCapPerQueue) || scanCapPerQueue < 1) {
    throw new Error("QueueOldestJobAgeHigh: scan cap must be a positive integer");
  }
  let oldestAgeSeconds = 0;
  let unproven = false;
  for (const queue of queues) {
    const [waitingCount, prioritizedCount] = await Promise.all([
      queue.getWaitingCount(),
      queue.getPrioritizedCount(),
    ]);
    for (const count of [waitingCount, prioritizedCount]) {
      if (!Number.isSafeInteger(count) || count < 0) {
        throw new Error(`QueueOldestJobAgeHigh: invalid queue count ${String(count)}`);
      }
    }
    const total = waitingCount + prioritizedCount;
    if (total === 0) continue;
    const [waiting, prioritized] = await Promise.all([
      waitingCount > 0 ? queue.getWaiting(0, scanCapPerQueue - 1) : Promise.resolve([]),
      prioritizedCount > 0 ? queue.getPrioritized(0, scanCapPerQueue - 1) : Promise.resolve([]),
    ]);
    const scanned = [...waiting, ...prioritized];
    if (scanned.length < total) unproven = true;
    for (const job of scanned) {
      const ts = job?.timestamp;
      if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0 || ts > now.getTime()) {
        unproven = true;
        continue;
      }
      const age = Math.floor((now.getTime() - ts) / 1000);
      if (age > oldestAgeSeconds) oldestAgeSeconds = age;
    }
  }
  // Firing is proven by any scanned job past the rule threshold
  // (900s, alert-rules.ts) even if the full backlog was not scanned;
  // below that, an unscanned/invalid remainder means OK is unproven.
  if (unproven && oldestAgeSeconds <= 900) return null;
  return oldestAgeSeconds;
}

// --- BackupAgeHigh / RestoreDrillOverdue: reported timestamps --------

/** Age in seconds of an operator/backup-system reported timestamp
 *  (ISO string or Date). Unset/empty => null (nothing reported =>
 *  NOT_CONNECTED). Invalid or future timestamps throw: a bogus
 *  "fresh" claim must surface as a collection error, never read as
 *  a healthy recent backup. A stale-but-valid timestamp ages and
 *  fires on its own — the slot cannot fake freshness by standing
 *  still. */
export function reportedTimestampAgeSeconds(
  value: string | Date | null | undefined,
  now: Date = new Date(),
  label = "timestamp",
): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(time)) {
    throw new Error(`${label}: reported timestamp is invalid (value withheld)`);
  }
  if (time > now.getTime()) {
    throw new Error(`${label}: reported timestamp is in the future (value withheld)`);
  }
  return Math.floor((now.getTime() - time) / 1000);
}

// --- DbPoolSaturation: injected pool stats ---------------------------

/** Validate a pool-waiting reading from an injected source (pg
 *  Pool.waitingCount shape). Null stays null (stats not exposed);
 *  invalid readings throw instead of reading as an unsaturated 0. */
export function dbPoolWaitingValue(value: number | null): number | null {
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`DbPoolSaturation: invalid pool waiting count ${String(value)}`);
  }
  return value;
}
