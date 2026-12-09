// R27-E worker runner: scheduled jobs run in a SEPARATE process from the
// API (worker-main.ts), not in API cron. Each job tick claims a lease with
// fencing (jobs/worker-lease.ts) before running and only the current fenced
// holder may record completion — a stale holder whose lease was reclaimed
// cannot complete/release over the new holder.
//
// HONEST LIMITS (unchanged from worker-lease.ts): the lease manager is
// in-process memory, so this is single-replica safe only. Multi-replica
// needs the DB/Valkey-backed lease (schema/hosting setup). Valkey queue
// state is reported via the shared valkey-config resolver: unconfigured =
// NOT_CONNECTED, never claimed as a live queue. DB outbox claiming
// (updateMany PROCESSING claim in notifications.service) remains the real
// cross-process guard for that path.
import { resolveValkeyConnection } from "../jobs/valkey-config";
import { WorkerLeaseManager } from "../jobs/worker-lease";

export interface WorkerJob {
  name: string;
  intervalMs: number;
  run: () => Promise<unknown>;
}
export interface WorkerTickResult {
  ran: string[]; skippedLeaseHeld: string[]; failed: { name: string; error: string }[];
  staleCompletionRefused: string[];
}

/** R40-C worker heartbeat: timestamp of the last COMPLETED tick pass.
 *  The alert evaluator reads ageSeconds() (null before the first
 *  completed pass => NOT_CONNECTED, never a healthy zero). Honest
 *  limit: this is self-reported — a dead worker evaluates nothing, so
 *  dead-worker detection still needs an external evaluator/paging
 *  (NOT_CONNECTED). What it does catch in-process is a wedged or
 *  over-long previous pass: completion stops advancing while polls
 *  keep joining the in-flight tick. */
export class WorkerHeartbeatTracker {
  private lastCompletedAtMs: number | null = null;
  recordCompletion(atMs: number): void {
    if (!Number.isFinite(atMs)) return;
    if (this.lastCompletedAtMs === null || atMs > this.lastCompletedAtMs) {
      this.lastCompletedAtMs = atMs;
    }
  }
  lastTickCompletedAtMs(): number | null { return this.lastCompletedAtMs; }
  ageSeconds(nowMs: number): number | null {
    if (this.lastCompletedAtMs === null) return null;
    return Math.max(0, Math.floor((nowMs - this.lastCompletedAtMs) / 1000));
  }
}

export function workerQueueStatus(env: Record<string, string | undefined> = process.env):
  { state: "CONFIGURED" | "NOT_CONNECTED" | "INVALID_CONFIG"; reason: string } {
  try {
    const conn = resolveValkeyConnection(env);
    if (!conn) return { state: "NOT_CONNECTED", reason: "No Valkey configured (VALKEY_URL/VALKEY_HOST unset): no live BullMQ queue; worker polls DB outbox only, single-replica." };
    return { state: "CONFIGURED", reason: "Valkey configured via shared resolver (host/credentials withheld); liveness still requires a successful ping/enqueue." };
  } catch (err) {
    return { state: "INVALID_CONFIG", reason: err instanceof Error ? err.message : "Invalid Valkey configuration." };
  }
}

export class WorkerRunner {
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<WorkerTickResult> | null = null;
  private lastRunAt = new Map<string, number>();
  constructor(
    private readonly jobs: readonly WorkerJob[],
    private readonly opts: {
      workerId: string;
      leases?: WorkerLeaseManager;
      now?: () => number;
      log?: (message: string) => void;
      heartbeat?: WorkerHeartbeatTracker;
    },
  ) {
    if (!opts.workerId?.trim()) throw new Error("WorkerRunner requires a workerId.");
    const names = new Set<string>();
    for (const job of jobs) {
      if (!job.name?.trim() || names.has(job.name)) throw new Error(`Worker job names must be unique and non-empty: ${job.name}`);
      if (!Number.isSafeInteger(job.intervalMs) || job.intervalMs <= 0) throw new Error(`Worker job ${job.name} intervalMs must be positive.`);
      names.add(job.name);
    }
  }
  private get leases(): WorkerLeaseManager { return this.opts.leases ?? (this.opts.leases = new WorkerLeaseManager(this.opts.now)); }
  private now(): number { return (this.opts.now ?? Date.now)(); }

  /** One pass over due jobs. Overlapping ticks join the in-flight pass
   *  instead of double-running (same-process guard; lease is the other). */
  tick(force = false): Promise<WorkerTickResult> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.tickOnce(force).finally(() => { this.inFlight = null; });
    return this.inFlight;
  }
  private async tickOnce(force: boolean): Promise<WorkerTickResult> {
    const result: WorkerTickResult = { ran: [], skippedLeaseHeld: [], failed: [], staleCompletionRefused: [] };
    try {
    for (const job of this.jobs) {
      const last = this.lastRunAt.get(job.name);
      if (!force && last !== undefined && this.now() - last < job.intervalMs) continue;
      const lease = this.leases.claim(job.name, this.opts.workerId);
      if (!lease) { result.skippedLeaseHeld.push(job.name); continue; }
      this.lastRunAt.set(job.name, this.now());
      try {
        await job.run();
        if (this.leases.isCurrent(job.name, this.opts.workerId, lease.fencingToken)) result.ran.push(job.name);
        else result.staleCompletionRefused.push(job.name);
      } catch (err) {
        result.failed.push({ name: job.name, error: err instanceof Error ? err.message : String(err) });
        this.opts.log?.(`worker job ${job.name} failed: ${result.failed[result.failed.length - 1].error}`);
      } finally {
        // Fenced release: false for a stale holder, new holder untouched.
        this.leases.release(job.name, this.opts.workerId, lease.fencingToken);
      }
    }
    return result;
    } finally {
      // Heartbeat advances only when a pass completes (job failures
      // inside the pass still count as a completed pass; a wedged
      // pass never reaches here, which is the signal).
      this.opts.heartbeat?.recordCompletion(this.now());
    }
  }

  start(pollMs = 15_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, pollMs);
    this.timer.unref?.();
  }
  /** Graceful stop: no new ticks; waits for the in-flight pass. */
  async stop(): Promise<void> {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    await this.inFlight?.catch(() => undefined);
  }
  health(): {
    workerId: string; jobs: string[]; leases: ReturnType<WorkerLeaseManager["health"]>;
    lastTickCompletedAtMs: number | null; heartbeatAgeSeconds: number | null;
  } {
    return {
      workerId: this.opts.workerId, jobs: this.jobs.map((j) => j.name), leases: this.leases.health(),
      lastTickCompletedAtMs: this.opts.heartbeat?.lastTickCompletedAtMs() ?? null,
      heartbeatAgeSeconds: this.opts.heartbeat?.ageSeconds(this.now()) ?? null,
    };
  }
}
