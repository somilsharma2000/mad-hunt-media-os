// apps/api/src/common/observability/alert-emitter.ts — R29-E.
// Local alert emission hooks for the 15 rules in alert-rules.ts.
//
// What this IS: an in-process evaluator any subsystem can call with a
// measured value; state transitions (and a periodic reminder while
// FIRING) are emitted as one structured JSON log line
// (event="alert.evaluation") that a future log-based evaluator or a
// human can read. What this is NOT: paging, a metrics endpoint, a
// scraper, or provider delivery. Every emitted line and every return
// value says delivery="LOCAL_LOG_ONLY" and paging="NOT_CONNECTED" so
// no reader can mistake a log line for a page that reached a human.
//
// A rule evaluated with value=null reports NOT_CONNECTED (the signal
// source is not wired / not configured) — it never reports OK on no
// data. The `up` rule reports EXTERNAL_PROBE: only an outside blackbox
// probe can know the process is down; this process cannot page itself.
import { getCorrelationId } from "./correlation";
import { ALERT_RULES, alertRule, isFiring, type AlertRule } from "./alert-rules";
import type { JsonLogger, LogLevel } from "./structured-logger";

export type AlertState = "FIRING" | "OK" | "NOT_CONNECTED" | "EXTERNAL_PROBE";

export interface AlertEvaluation {
  rule: string;
  metric: string;
  severity: AlertRule["severity"];
  state: AlertState;
  /** Measured value, or null when no signal source supplied one. */
  value: number | null;
  threshold: number;
  op: AlertRule["op"];
  delivery: "LOCAL_LOG_ONLY";
  paging: "NOT_CONNECTED";
  /** True when this evaluation produced a log line (transition, first
   *  evaluation, or reminder after the cooldown). False = throttled;
   *  the state itself is still recorded in the snapshot. */
  emitted: boolean;
  correlationId?: string;
}

export interface AlertEmitterOptions {
  logger: Pick<JsonLogger, "logEvent">;
  /** Minimum gap between repeat emissions of the same rule+state.
   *  State transitions always emit immediately. Default 60s. */
  cooldownMs?: number;
  now?: () => number;
}

/** Labels a caller may attach. Allowlist, not free-form: tenant/user ids
 *  and raw URLs must never become metric/log label cardinality. */
const ALLOWED_LABELS = new Set(["check", "queue", "connection", "route"]);
const MAX_LABEL_VALUE = 80;

function sanitizeLabels(
  labels: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!labels) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(labels)) {
    if (ALLOWED_LABELS.has(k) && typeof v === "string" && v) {
      out[k] = v.slice(0, MAX_LABEL_VALUE);
    }
  }
  return Object.keys(out).length ? out : undefined;
}

interface RuleRecord {
  lastState: AlertState;
  lastEmittedAtMs: number;
  lastEvaluation: AlertEvaluation;
  evaluations: number;
  emissions: number;
}

export class AlertEmitter {
  private readonly logger: Pick<JsonLogger, "logEvent">;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly records = new Map<string, RuleRecord>();

  constructor(options: AlertEmitterOptions) {
    this.logger = options.logger;
    this.cooldownMs = options.cooldownMs ?? 60_000;
    this.now = options.now ?? Date.now;
  }

  /** Evaluate one rule against a measured value (null = no signal).
   *  Throws on an unknown rule name — see alertRule(). */
  evaluate(
    ruleName: string,
    value: number | null,
    options: {
      correlationId?: string;
      labels?: Record<string, string>;
    } = {},
  ): AlertEvaluation {
    const rule = alertRule(ruleName);
    if (value !== null && !Number.isFinite(value)) {
      throw new Error(
        `Alert rule ${ruleName}: value must be a finite number or null, got ${value}`,
      );
    }
    const state: AlertState =
      rule.signal === "external"
        ? "EXTERNAL_PROBE"
        : value === null
          ? "NOT_CONNECTED"
          : isFiring(rule, value)
            ? "FIRING"
            : "OK";
    const correlationId = options.correlationId ?? getCorrelationId();
    const nowMs = this.now();
    const previous = this.records.get(ruleName);
    const transition = !previous || previous.lastState !== state;
    const reminderDue =
      previous !== undefined && nowMs - previous.lastEmittedAtMs >= this.cooldownMs;
    const emitted = transition || reminderDue;

    const evaluation: AlertEvaluation = {
      rule: rule.name,
      metric: rule.metric,
      severity: rule.severity,
      state,
      value,
      threshold: rule.threshold,
      op: rule.op,
      delivery: "LOCAL_LOG_ONLY",
      paging: "NOT_CONNECTED",
      emitted,
      ...(correlationId ? { correlationId } : {}),
    };

    if (emitted) {
      const level: LogLevel =
        state === "FIRING" ? (rule.severity === "P1" ? "error" : "warn") : "info";
      this.logger.logEvent(
        "alert.evaluation",
        {
          rule: rule.name,
          metric: rule.metric,
          severity: rule.severity,
          state,
          value,
          threshold: rule.threshold,
          op: rule.op,
          valueMeaning: rule.valueMeaning,
          delivery: evaluation.delivery,
          paging: evaluation.paging,
          labels: sanitizeLabels(options.labels),
          correlationId,
        },
        level,
      );
    }

    this.records.set(ruleName, {
      lastState: state,
      lastEmittedAtMs: emitted ? nowMs : (previous?.lastEmittedAtMs ?? nowMs),
      lastEvaluation: evaluation,
      evaluations: (previous?.evaluations ?? 0) + 1,
      emissions: (previous?.emissions ?? 0) + (emitted ? 1 : 0),
    });
    return evaluation;
  }

  /** Last evaluation per rule that has been evaluated at least once.
   *  Rules absent here have never been evaluated in this process —
   *  callers must not read absence as OK. `allRuleStates()` below is
   *  the honest full picture. */
  snapshot(): Record<
    string,
    { state: AlertState; value: number | null; evaluations: number; emissions: number }
  > {
    const out: Record<
      string,
      { state: AlertState; value: number | null; evaluations: number; emissions: number }
    > = {};
    for (const [name, record] of this.records) {
      out[name] = {
        state: record.lastState,
        value: record.lastEvaluation.value,
        evaluations: record.evaluations,
        emissions: record.emissions,
      };
    }
    return out;
  }

  /** Every rule with its current state; never-evaluated rules report
   *  NOT_CONNECTED (external probe rule: EXTERNAL_PROBE). */
  allRuleStates(): { rule: string; metric: string; severity: string; state: AlertState }[] {
    return ALERT_RULES.map((rule) => ({
      rule: rule.name,
      metric: rule.metric,
      severity: rule.severity,
      state:
        this.records.get(rule.name)?.lastState ??
        (rule.signal === "external" ? "EXTERNAL_PROBE" : "NOT_CONNECTED"),
    }));
  }
}

// --- Process-scoped emitter registry (R44-F) -------------------------
// The API process creates its emitter inside applyObservability()
// (http-observability.ts), outside Nest DI. Registering it here lets
// the SA-only ops route report THIS process's rule states instead of
// a second, disconnected emitter that would fake NOT_CONNECTED for
// rules the HTTP layer actually evaluates. Worker-process states are
// never visible through this registry — callers must label the
// surface process-scoped. Last registration wins (tests re-apply
// observability); registering null clears it.
let processEmitter: AlertEmitter | null = null;

export function registerProcessAlertEmitter(emitter: AlertEmitter | null): void {
  processEmitter = emitter;
}

export function processAlertEmitter(): AlertEmitter | null {
  return processEmitter;
}
