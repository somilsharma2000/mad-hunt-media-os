// apps/api/src/jobs/queues.ts
// BullMQ 6.x on Valkey. Valkey MUST run maxmemory-policy noeviction — a
// cache-style policy silently deletes queued jobs. At-least-once delivery:
// EVERY job must be idempotent, so every payload carries an idempotencyKey.
// One renewal job per surface (Gmail/Drive/Calendar/Forms), not one shared
// job (F-INT-09). One job per platform family for sync.
//
// HONESTY: defining queue names/policies is not a live queue. Without a
// reachable Redis/Valkey, queueAvailability() says NOT_CONNECTED and callers
// must not claim jobs are queued or running.
import { Queue } from "bullmq";
import { resolveValkeyConnection, type ValkeyConnection } from "./valkey-config";
import {
  collectQueueOldestJobAgeSeconds, type QueueAgeSource,
} from "../common/observability/remaining-alert-signals";

export const QUEUE_NAMES = {
  metaSync: "sync:meta",
  googleAdsSync: "sync:google-ads",
  ga4Sync: "sync:ga4",
  youtubeSync: "sync:youtube",
  linkedinSync: "sync:linkedin",
  whatsappInbound: "inbound:whatsapp",
  razorpayReconcile: "reconcile:razorpay",
  tokenRefresh: "tokens:refresh",
  tokenRenewalGmail: "renewal:gmail",
  tokenRenewalDrive: "renewal:drive",
  tokenRenewalCalendar: "renewal:calendar",
  tokenRenewalForms: "renewal:forms",
  dunning: "billing:dunning",
  reportSend: "reports:send",
  notificationDeliver: "notifications:deliver",
  breakGlassExpiry: "auth:break-glass-expiry",
  deadLetter: "dead-letter",
} as const;

export type QueueKey = keyof typeof QUEUE_NAMES;
export type QueueName = (typeof QUEUE_NAMES)[QueueKey];

/** Payload contract shared by every job. tenantId is required for
 *  client-scoped work; agency-scoped work must say so explicitly with
 *  tenantId: null + scope: "AGENCY" (never an omitted tenant). */
export interface JobPayload {
  idempotencyKey: string;
  tenantId: string | null;
  scope: "TENANT" | "AGENCY";
  subjectId: string;
  /** ISO timestamp the job was enqueued for; handlers re-check freshness. */
  enqueuedAt: string;
}

export type SyncJobPayload = JobPayload & { connectionId: string };
export type DunningJobPayload = JobPayload & { invoiceId: string; day: 0 | 3 | 7 | 14 | 30 };
export type NotificationJobPayload = JobPayload & { notificationId: string };
export type ReportSendJobPayload = JobPayload & { reportId: string };

export function validateJobPayload(payload: Partial<JobPayload>): JobPayload {
  if (!payload.idempotencyKey) throw new Error("Invalid job payload: idempotencyKey is required (at-least-once delivery).");
  if (!payload.subjectId) throw new Error("Invalid job payload: subjectId is required.");
  if (payload.scope === "TENANT" && !payload.tenantId) {
    throw new Error("Invalid job payload: TENANT scope requires tenantId; an omitted tenant is never guessed.");
  }
  if (payload.scope === "AGENCY" && payload.tenantId !== null) {
    throw new Error("Invalid job payload: AGENCY scope must carry tenantId: null explicitly.");
  }
  if (payload.scope !== "TENANT" && payload.scope !== "AGENCY") {
    throw new Error("Invalid job payload: scope must be TENANT or AGENCY.");
  }
  if (!payload.enqueuedAt || Number.isNaN(Date.parse(payload.enqueuedAt))) {
    throw new Error("Invalid job payload: enqueuedAt must be an ISO timestamp.");
  }
  return payload as JobPayload;
}

export interface JobPolicy {
  attempts: number;
  backoffMs: number; // exponential base
  maxBackoffMs: number;
  deadLetterQueue: typeof QUEUE_NAMES.deadLetter;
}

const DEFAULT_POLICY: JobPolicy = {
  attempts: 5, backoffMs: 60_000, maxBackoffMs: 60 * 60_000, deadLetterQueue: QUEUE_NAMES.deadLetter,
};

/** Per-queue retry policy. Money/report jobs retry the same bounded way;
 *  nothing retries forever and exhausted jobs land in dead-letter, visible. */
export const JOB_POLICIES: Record<QueueKey, JobPolicy> = Object.fromEntries(
  (Object.keys(QUEUE_NAMES) as QueueKey[]).map((k) => [k, { ...DEFAULT_POLICY }]),
) as Record<QueueKey, JobPolicy>;

/** Delay before the next attempt, or null when the job is exhausted and must
 *  go to dead-letter. attempt is 1-based (attempts already made). */
export function nextRetryDelayMs(queue: QueueKey, attempt: number): number | null {
  const policy = JOB_POLICIES[queue];
  if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error(`attempt must be a positive integer, got ${attempt}.`);
  if (attempt >= policy.attempts) return null;
  return Math.min(policy.backoffMs * 2 ** (attempt - 1), policy.maxBackoffMs);
}

export function shouldDeadLetter(queue: QueueKey, attemptsMade: number): boolean {
  return attemptsMade >= JOB_POLICIES[queue].attempts;
}

export type QueueAvailability =
  | { available: true; reason: string }
  | { available: false; state: "NOT_CONNECTED"; reason: string };

/** Honest availability from configuration only. A configured URL is not proof
 *  of a live queue — callers still need a successful enqueue/ping — but an
 *  unconfigured one is proof there is NO live queue to claim. */
export function queueAvailability(env: Record<string, string | undefined> = process.env): QueueAvailability {
  const url = env.VALKEY_URL ?? env.REDIS_URL;
  const host = env.VALKEY_HOST ?? env.REDIS_HOST;
  if (!url && !host) {
    return {
      available: false, state: "NOT_CONNECTED",
      reason: "No Valkey/Redis configured (VALKEY_URL/REDIS_URL unset): no live queue exists; jobs are contracts only, nothing is queued.",
    };
  }
  return { available: true, reason: "Queue backend configured; liveness still requires a successful enqueue/ping." };
}

export function createQueues(connection: ValkeyConnection): Record<string, Queue> {
  if (!connection?.host || !Number.isSafeInteger(connection.port) || connection.port <= 0 || connection.port > 65535) {
    throw new Error("NOT_CONNECTED — createQueues needs a real Valkey/Redis host+port; refusing to fake a live queue.");
  }
  const queues: Record<string, Queue> = {};
  for (const [key, name] of Object.entries(QUEUE_NAMES)) {
    const policy = JOB_POLICIES[key as QueueKey];
    queues[key] = new Queue(name, {
      connection,
      defaultJobOptions: {
        attempts: policy.attempts,
        backoff: { type: "exponential", delay: policy.backoffMs },
        removeOnComplete: { count: 100 },
        // Failed jobs are retained for dead-letter inspection, not evicted.
        removeOnFail: { count: 500 },
      },
    });
  }
  return queues;
}

/** Dunning cadence (D-03d): Day 0/3/7/14/30. Day 14 pause is human-approved
 *  only — the job CREATES the approval task, it never pauses by itself (F-176). */
export const DUNNING_SCHEDULE_DAYS = [0, 3, 7, 14, 30] as const;

/** R43-B QueueOldestJobAgeHigh probe: the worker-side source R40-C
 *  left unwired. Lazily instantiates the BullMQ queues ONCE (first
 *  probe) from the shared Valkey resolver and reuses them; the
 *  dead-letter queue is excluded — its jobs are parked for human
 *  inspection, not waiting for a worker, so their age must not fire
 *  this rule forever. Honesty: no Valkey configured => null
 *  (NOT_CONNECTED, no queues created); malformed config throws
 *  (collection error, credential-free); configured-but-unreachable
 *  Valkey => the scan is bounded by timeoutMs and throws instead of
 *  hanging the alert job or reporting a healthy 0. A measured 0
 *  means every queue was actually read empty. */
export function createQueueAgeProbe(
  env: Record<string, string | undefined> = process.env,
  factory: (connection: ValkeyConnection) => Record<string, QueueAgeSource> = createQueues,
  timeoutMs = 5_000,
  now: () => Date = () => new Date(),
): () => Promise<number | null> {
  let queues: readonly QueueAgeSource[] | null = null;
  return async () => {
    if (!queues) {
      const connection = resolveValkeyConnection(env);
      if (!connection) return null;
      const created = factory(connection);
      queues = (Object.keys(QUEUE_NAMES) as QueueKey[])
        .filter((key) => key !== "deadLetter")
        .map((key) => created[key])
        .filter((q): q is QueueAgeSource => !!q);
      if (queues.length === 0) {
        queues = null;
        throw new Error("QueueOldestJobAgeHigh: queue factory returned no queues");
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        collectQueueOldestJobAgeSeconds(queues, now()),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error(`QueueOldestJobAgeHigh: queue scan timed out after ${timeoutMs}ms (Valkey unreachable?)`)),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}
