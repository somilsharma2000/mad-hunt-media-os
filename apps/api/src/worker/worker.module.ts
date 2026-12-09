// R27-E worker module: providers for the separate worker process.
// Deliberately NO ScheduleModule and NO controllers — scheduling is the
// WorkerRunner's lease+fencing loop, and the worker serves no HTTP.
// Coordinator wiring (not done here, app.module.ts untouched): once this
// process is deployed, remove NotificationJobs cron from the API module so
// jobs run in exactly one place; until then API cron + worker must not both
// run (DB outbox claim + dedupeKeys make overlap safe, not intended).
import { Module } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { createDeliveryProviderRegistry } from "../notifications/delivery-providers";
import { DELIVERY_REGISTRY, TOKEN_ENCRYPTION } from "../notifications/delivery.module";
import { NotificationsService } from "../notifications/notifications.service";
import { TokenEncryption } from "../security/token-encryption";
import { AlertEmitter } from "../common/observability/alert-emitter";
import { collectDbAlertSignals, evaluateDbAlerts } from "../common/observability/alert-signals";
import {
  collectRemainingAlertSignals, collectSaSensitiveReadBurst, dbPoolWaitingValue,
  evaluateRemainingAlerts, probeJwksFetchFailures, reportedTimestampAgeSeconds,
  type RemainingAlertSources,
} from "../common/observability/remaining-alert-signals";
import { createQueueAgeProbe } from "../jobs/queues";
import { JsonLogger } from "../common/observability/structured-logger";
import { dbPoolWaitingCount, withSystemScope } from "../tenancy/tenant.prisma";
import { WorkerHeartbeatTracker, WorkerRunner, type WorkerJob } from "./worker-runner";

export const WORKER_RUNNER = "WORKER_RUNNER";
export { DELIVERY_REGISTRY, TOKEN_ENCRYPTION } from "../notifications/delivery.module";

/** R40-C sources for the seven rules R39-B left hook-only, completed
 *  R43-B: DbPoolSaturation reads waitingCount from the explicit pg
 *  pool Prisma queries through (tenancy/tenant.prisma.ts; null until
 *  a pool exists in this process => NOT_CONNECTED, never a fabricated
 *  0) and QueueOldestJobAgeHigh probes the BullMQ queues via
 *  jobs/queues.ts createQueueAgeProbe (null when Valkey is
 *  unconfigured, bounded-timeout collection error when configured
 *  but unreachable, dead-letter excluded). Other real sources:
 *  worker heartbeat (self-reported tick completion), SA
 *  sensitive-read burst (audit rows), JWKS endpoint probe
 *  (env-configured), backup/restore-drill reported timestamps (env
 *  slots AGENCY_OS_BACKUP_LAST_SUCCESS_AT /
 *  AGENCY_OS_RESTORE_DRILL_LAST_SUCCESS_AT — unset = NOT_CONNECTED,
 *  stale = fires, invalid/future = collection error; a set value is
 *  operator-reported, NOT verified backup proof). */
export interface RemainingAlertSourceDeps {
  dbPoolWaiting?: () => number | null;
  queueOldestJobAgeSeconds?: () => Promise<number | null>;
}

// One probe (hence one set of BullMQ queue connections) per worker
// process for the real process.env; explicit env (tests) gets a
// fresh probe so fixtures cannot leak queue connections.
let defaultQueueAgeProbe: (() => Promise<number | null>) | null = null;

export function buildRemainingAlertSources(
  heartbeat: WorkerHeartbeatTracker,
  env: Record<string, string | undefined> = process.env,
  now: () => Date = () => new Date(),
  deps: RemainingAlertSourceDeps = {},
): RemainingAlertSources {
  const queueAge = deps.queueOldestJobAgeSeconds
    ?? (env === process.env
      ? (defaultQueueAgeProbe ??= createQueueAgeProbe(env, undefined, undefined, now))
      : createQueueAgeProbe(env, undefined, undefined, now));
  return {
    workerHeartbeatAgeSeconds: () => heartbeat.ageSeconds(now().getTime()),
    dbPoolWaiting: () => dbPoolWaitingValue(
      deps.dbPoolWaiting ? deps.dbPoolWaiting() : dbPoolWaitingCount()),
    queueOldestJobAgeSeconds: queueAge,
    saSensitiveReadBurst: () =>
      withSystemScope((tx) => collectSaSensitiveReadBurst(tx as never, now())),
    jwksFetchFailures: () => probeJwksFetchFailures(env),
    backupAgeSeconds: () => reportedTimestampAgeSeconds(
      env.AGENCY_OS_BACKUP_LAST_SUCCESS_AT, now(), "BackupAgeHigh"),
    restoreDrillAgeSeconds: () => reportedTimestampAgeSeconds(
      env.AGENCY_OS_RESTORE_DRILL_LAST_SUCCESS_AT, now(), "RestoreDrillOverdue"),
  };
}

/** R39-B + R40-C alert evaluation: DB-backed rules plus the seven
 *  remaining rules, every 15 minutes. Local structured log only —
 *  paging stays NOT_CONNECTED until a destination + test page exist.
 *  Collection failure evaluates NOT_CONNECTED (per rule where the
 *  source is isolated) and throws — never a healthy zero. */
export function buildAlertEvaluationJob(
  emitter: AlertEmitter = new AlertEmitter({ logger: new JsonLogger() }),
  collect: () => ReturnType<typeof collectDbAlertSignals> = () =>
    withSystemScope((tx) => collectDbAlertSignals(tx as never)),
  collectRemaining: () => ReturnType<typeof collectRemainingAlertSignals> = () =>
    collectRemainingAlertSignals(buildRemainingAlertSources(new WorkerHeartbeatTracker())),
): WorkerJob {
  return {
    name: "ops:alert-evaluation",
    intervalMs: 15 * 60_000,
    run: async () => {
      const [{ collectionError }, { collectionErrors }] = await Promise.all([
        evaluateDbAlerts(emitter, collect),
        evaluateRemainingAlerts(emitter, collectRemaining),
      ]);
      const failures = [
        ...(collectionError ? [`db signals: ${collectionError}`] : []),
        ...Object.entries(collectionErrors).map(([rule, err]) => `${rule}: ${err}`),
      ];
      if (failures.length > 0) {
        throw new Error(`alert signal collection failed (rules NOT_CONNECTED): ${failures.join("; ")}`);
      }
    },
  };
}

export function buildWorkerJobs(
  notifications: NotificationsService,
  heartbeat: WorkerHeartbeatTracker = new WorkerHeartbeatTracker(),
): WorkerJob[] {
  return [
    buildAlertEvaluationJob(
      undefined,
      undefined,
      () => collectRemainingAlertSignals(buildRemainingAlertSources(heartbeat)),
    ),
    {
      name: "notifications:due-checks",
      intervalMs: 15 * 60_000,
      run: async () => {
        await notifications.runEngine(new Date());
        await notifications.deliverInApp(new Date());
        // EMAIL/WHATSAPP rows stay PENDING setup-pending inside this pass —
        // no provider slot is connected, nothing is marked provider-sent.
        await notifications.processOutboxDue(new Date());
      },
    },
    {
      name: "notifications:daily-checks",
      intervalMs: 24 * 3_600_000,
      run: async () => { await notifications.runEngine(new Date()); },
    },
  ];
}

@Module({
  providers: [
    NotificationsService,
    { provide: DELIVERY_REGISTRY, useFactory: () => createDeliveryProviderRegistry() },
    // Fail-closed: constructing the worker without TOKEN_ENCRYPTION_KEY
    // throws NOT_CONFIGURED instead of ever touching tokens in plaintext.
    // (Only constructed when injected; status checks use TokenEncryption.status.)
    { provide: TOKEN_ENCRYPTION, useFactory: () => TokenEncryption.fromEnv() },
    {
      provide: WORKER_RUNNER,
      inject: [NotificationsService],
      useFactory: (notifications: NotificationsService) => {
        // One tracker shared by the runner (records tick completion)
        // and the alert job (reads heartbeat age) — separate trackers
        // would report NOT_CONNECTED forever.
        const heartbeat = new WorkerHeartbeatTracker();
        return new WorkerRunner(
          buildWorkerJobs(notifications, heartbeat),
          { workerId: `worker-${randomUUID()}`, log: (m) => console.error(m), heartbeat },
        );
      },
    },
  ],
  exports: [WORKER_RUNNER, DELIVERY_REGISTRY, TOKEN_ENCRYPTION],
})
export class WorkerModule {}
