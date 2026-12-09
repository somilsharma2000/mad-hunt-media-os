// apps/api/src/ops/ops-status.ts — R44-F.
// SA-only ops surface payload: alert rule states + backup/restore
// reported-timestamp honesty, PROCESS-SCOPED to the API process.
// The API emitter cannot speak for the worker process (its DB/queue/
// backup/JWKS evaluations happen there), so worker heartbeat,
// external liveness, and paging are reported NOT_CONNECTED /
// EXTERNAL_PROBE from here — never inferred OK. Backup/restore slots
// are operator-reported env timestamps: a set slot is labelled
// OPERATOR_REPORTED_NOT_VERIFIED, never verified backup proof, and
// no writer here fabricates success.
import { ALERT_RULES, alertRule } from "../common/observability/alert-rules";
import type { AlertEmitter, AlertState } from "../common/observability/alert-emitter";
import { reportedTimestampAgeSeconds } from "../common/observability/remaining-alert-signals";

export type ReportedSlotState =
  | "NOT_CONNECTED"
  | "INVALID"
  | "STALE_OPERATOR_REPORTED_NOT_VERIFIED"
  | "OPERATOR_REPORTED_NOT_VERIFIED";

export interface ReportedSlot {
  state: ReportedSlotState;
  /** Seconds since the reported timestamp; null when unset/invalid. */
  ageSeconds: number | null;
  thresholdSeconds: number;
  /** Always false: an env slot is a claim, not verified proof. */
  verified: false;
}

function reportedSlot(
  value: string | undefined,
  ruleName: string,
  now: Date,
): ReportedSlot {
  const thresholdSeconds = alertRule(ruleName).threshold;
  let ageSeconds: number | null;
  try {
    ageSeconds = reportedTimestampAgeSeconds(value, now, ruleName);
  } catch {
    // Invalid/future timestamp: surface as INVALID, never fresh.
    return { state: "INVALID", ageSeconds: null, thresholdSeconds, verified: false };
  }
  if (ageSeconds === null) {
    return { state: "NOT_CONNECTED", ageSeconds: null, thresholdSeconds, verified: false };
  }
  return {
    state:
      ageSeconds > thresholdSeconds
        ? "STALE_OPERATOR_REPORTED_NOT_VERIFIED"
        : "OPERATOR_REPORTED_NOT_VERIFIED",
    ageSeconds,
    thresholdSeconds,
    verified: false,
  };
}

export interface OpsAlertStatus {
  /** Explicit scope label: these are the API process's states only. */
  scope: "process";
  process: "api";
  /** False when observability was never installed in this process;
   *  every rule then reads NOT_CONNECTED/EXTERNAL_PROBE. */
  emitterRegistered: boolean;
  delivery: "LOCAL_LOG_ONLY";
  paging: "NOT_CONNECTED";
  rules: { rule: string; metric: string; severity: string; state: AlertState }[];
  backup: ReportedSlot;
  restoreDrill: ReportedSlot;
  workerHeartbeat: { state: "NOT_CONNECTED"; reason: string };
  externalLiveness: { state: "EXTERNAL_PROBE"; reason: string };
}

export function buildOpsAlertStatus(
  emitter: AlertEmitter | null,
  env: Record<string, string | undefined> = process.env,
  now: Date = new Date(),
): OpsAlertStatus {
  return {
    scope: "process",
    process: "api",
    emitterRegistered: emitter !== null,
    delivery: "LOCAL_LOG_ONLY",
    paging: "NOT_CONNECTED",
    rules: emitter
      ? emitter.allRuleStates()
      : ALERT_RULES.map((rule) => ({
          rule: rule.name,
          metric: rule.metric,
          severity: rule.severity,
          state: (rule.signal === "external"
            ? "EXTERNAL_PROBE"
            : "NOT_CONNECTED") as AlertState,
        })),
    backup: reportedSlot(env.AGENCY_OS_BACKUP_LAST_SUCCESS_AT, "BackupAgeHigh", now),
    restoreDrill: reportedSlot(
      env.AGENCY_OS_RESTORE_DRILL_LAST_SUCCESS_AT,
      "RestoreDrillOverdue",
      now,
    ),
    workerHeartbeat: {
      state: "NOT_CONNECTED",
      reason:
        "Worker heartbeat is evaluated in the worker process; no external heartbeat evaluator exists, so the API process cannot report it.",
    },
    externalLiveness: {
      state: "EXTERNAL_PROBE",
      reason:
        "Only an outside blackbox probe of GET /health can know this process is down; it cannot page itself.",
    },
  };
}
