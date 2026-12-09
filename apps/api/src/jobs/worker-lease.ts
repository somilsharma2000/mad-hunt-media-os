// R26-D worker lease/heartbeat/reclaim (cluster 9): in-process logic only.
// HONEST LIMIT: one process's memory is not a distributed lock. This proves
// the claim/heartbeat/reclaim/fencing semantics a DB/Valkey-backed lease
// must implement (schema needs in report); it does not make multi-instance
// workers safe by itself, and callers must not claim otherwise.
export interface Lease {
  jobId: string; workerId: string;
  fencingToken: number; // monotonic per job: stale holders are fenced out
  claimedAt: number; heartbeatAt: number; expiresAt: number;
}
export class WorkerLeaseManager {
  private leases = new Map<string, Lease>();
  private fencing = new Map<string, number>();
  constructor(private readonly now: () => number = () => Date.now(),
              private readonly leaseMs = 30_000) {
    if (!Number.isSafeInteger(leaseMs) || leaseMs <= 0) throw new Error("leaseMs must be positive");
  }
  /** Claim if free or expired (reclaim). Returns null if a live worker
   *  holds it — the caller must not run the job anyway. */
  claim(jobId: string, workerId: string): Lease | null {
    const now = this.now();
    const cur = this.leases.get(jobId);
    if (cur && cur.expiresAt > now && cur.workerId !== workerId) return null;
    if (cur && cur.expiresAt > now && cur.workerId === workerId) return { ...cur }; // idempotent re-claim
    const token = (this.fencing.get(jobId) ?? 0) + 1;
    this.fencing.set(jobId, token);
    const lease: Lease = { jobId, workerId, fencingToken: token,
      claimedAt: now, heartbeatAt: now, expiresAt: now + this.leaseMs };
    this.leases.set(jobId, lease);
    return { ...lease };
  }
  heartbeat(jobId: string, workerId: string, fencingToken: number): boolean {
    const cur = this.leases.get(jobId);
    if (!cur || cur.workerId !== workerId || cur.fencingToken !== fencingToken) return false;
    if (cur.expiresAt <= this.now()) return false; // already reclaimable; do not resurrect
    cur.heartbeatAt = this.now(); cur.expiresAt = this.now() + this.leaseMs;
    return true;
  }
  /** Complete/release only by the current fenced holder. A worker whose
   *  lease expired and was reclaimed CANNOT complete (double-delivery
   *  guard): returns false and the new holder's lease is untouched. */
  release(jobId: string, workerId: string, fencingToken: number): boolean {
    const cur = this.leases.get(jobId);
    if (!cur || cur.workerId !== workerId || cur.fencingToken !== fencingToken) return false;
    this.leases.delete(jobId);
    return true;
  }
  isCurrent(jobId: string, workerId: string, fencingToken: number): boolean {
    const cur = this.leases.get(jobId);
    return !!cur && cur.workerId === workerId && cur.fencingToken === fencingToken && cur.expiresAt > this.now();
  }
  /** Expired leases available for reclaim (dead-worker detection). */
  reclaimable(): Lease[] {
    const now = this.now();
    return [...this.leases.values()].filter((l) => l.expiresAt <= now).map((l) => ({ ...l }));
  }
  health(): { activeLeases: number; expiredLeases: number; oldestHeartbeatAgeMs: number | null } {
    const now = this.now();
    const all = [...this.leases.values()];
    return {
      activeLeases: all.filter((l) => l.expiresAt > now).length,
      expiredLeases: all.filter((l) => l.expiresAt <= now).length,
      oldestHeartbeatAgeMs: all.length ? now - Math.min(...all.map((l) => l.heartbeatAt)) : null,
    };
  }
}
