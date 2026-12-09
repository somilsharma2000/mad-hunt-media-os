// R39-B: DB-backed signal collection for the hook-only alert rules that
// can be measured from rows we already persist. Before this, DeadLetter /
// OutboxStale / TokenExpiring / SyncRunStale had an evaluator hook but no
// caller ever supplied a value, so they reported NOT_CONNECTED forever —
// honest, but useless once a DB exists.
//
// Honesty rules (unchanged): paging is NOT_CONNECTED, emission is a local
// structured log line only (alert-emitter.ts). A signal with no source
// rows where "no rows" proves nothing (no expiring token, no successful
// sync ever) reports null => NOT_CONNECTED, never OK. Where zero IS the
// measurement (dead-letter depth, no due pending outbox) it reports 0.
// A DB failure propagates to the caller, which must evaluate nulls —
// a failed read must never be reported as a healthy zero.
import { PROVIDER_REVOKE_OUTBOX_EVENT } from "../../connections/provider-revoke";
import type { AlertEmitter, AlertEvaluation } from "./alert-emitter";

export const DB_ALERT_RULES = [
  "DeadLetterNonEmpty",
  "NotificationOutboxStale",
  "IntegrationTokenExpiring",
  "SyncRunStale",
] as const;
export type DbAlertRule = (typeof DB_ALERT_RULES)[number];

/** Structural subset of the Prisma tx delegates used here. Kept loose so
 *  fake delegates in tests and the stale generated client both fit. */
export interface AlertSignalDb {
  outboxEvent: {
    count: (args: never) => Promise<number>;
    findFirst: (args: never) => Promise<{ createdAt: Date } | null>;
  };
  connection: {
    findFirst: (args: never) => Promise<{ tokenExpiresAt: Date | null } | null>;
  };
  syncRun: {
    findFirst: (args: never) => Promise<{ finishedAt: Date | null } | null>;
  };
}

export type DbAlertSignals = Record<DbAlertRule, number | null>;

const ageSeconds = (from: Date, now: Date): number =>
  Math.max(0, Math.floor((now.getTime() - from.getTime()) / 1000));

export async function collectDbAlertSignals(
  db: AlertSignalDb,
  now: Date = new Date(),
): Promise<DbAlertSignals> {
  const [deadLetters, oldestPending, soonestToken, lastSync] = await Promise.all([
    db.outboxEvent.count({ where: { status: "DEAD_LETTER" } } as never),
    // Due PENDING only: a future availableAt is backoff, not staleness.
    // Provider-revoke manual-action rows stay PENDING by design (R35-C)
    // and are not notification delivery failures.
    db.outboxEvent.findFirst({
      where: {
        status: "PENDING",
        availableAt: { lte: now },
        eventType: { not: PROVIDER_REVOKE_OUTBOX_EVENT },
      },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    } as never),
    db.connection.findFirst({
      where: {
        tokenExpiresAt: { not: null },
        state: { in: ["CONNECTED", "EXPIRING_SOON", "DEGRADED", "STALE"] },
      },
      orderBy: { tokenExpiresAt: "asc" },
      select: { tokenExpiresAt: true },
    } as never),
    db.syncRun.findFirst({
      where: { status: { in: ["OK", "PARTIAL"] }, finishedAt: { not: null } },
      orderBy: { finishedAt: "desc" },
      select: { finishedAt: true },
    } as never),
  ]);
  return {
    DeadLetterNonEmpty: deadLetters,
    NotificationOutboxStale: oldestPending ? ageSeconds(oldestPending.createdAt, now) : 0,
    // No live token => nothing to warn about, but also no proof of health.
    IntegrationTokenExpiring: soonestToken?.tokenExpiresAt
      ? (soonestToken.tokenExpiresAt.getTime() - now.getTime()) / 86_400_000
      : null,
    // Never synced successfully => NOT_CONNECTED, not "fresh".
    SyncRunStale: lastSync?.finishedAt ? ageSeconds(lastSync.finishedAt, now) : null,
  };
}

/** Evaluate all DB rules; on collection failure evaluate nulls so the
 *  log shows NOT_CONNECTED with the failure visible to the caller. */
export async function evaluateDbAlerts(
  emitter: AlertEmitter,
  collect: () => Promise<DbAlertSignals>,
): Promise<{ evaluations: AlertEvaluation[]; collectionError: string | null }> {
  let signals: DbAlertSignals;
  let collectionError: string | null = null;
  try {
    signals = await collect();
  } catch (err) {
    collectionError = err instanceof Error ? err.message : String(err);
    signals = {
      DeadLetterNonEmpty: null,
      NotificationOutboxStale: null,
      IntegrationTokenExpiring: null,
      SyncRunStale: null,
    };
  }
  return {
    evaluations: DB_ALERT_RULES.map((rule) => emitter.evaluate(rule, signals[rule])),
    collectionError,
  };
}
