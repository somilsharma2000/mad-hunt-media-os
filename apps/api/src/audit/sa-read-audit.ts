// R34-E (R32-E S2): Super Admin sensitive-read audit + burst alert law.
// SA connection reads expose the client roster + platform footprint, so
// list/get are audited like mutations. Detail is counts/types/state
// ONLY — never externalAccountId, label, scopes, or secret material
// (same floor as connections mutation audit). The audit append runs in
// the read's own tx: if the audit write fails the read fails closed
// (no unaudited sensitive read), at the cost of read availability
// during an audit-chain outage — deliberate, documented tradeoff.
//
// Alerting: audit rows are the durable signal. The worker alert job
// evaluates SaSensitiveReadBurst over recent CONNECTION_LIST_READ /
// CONNECTION_READ rows per actor (R40-C remaining-alert-signals.ts
// collectSaSensitiveReadBurst, wired in worker/worker.module.ts) —
// paging remains NOT_CONNECTED (local log only).
export const SA_READ_ACTIONS = ["CONNECTION_LIST_READ", "CONNECTION_READ"] as const;
export type SaReadAction = (typeof SA_READ_ACTIONS)[number];

/** Burst threshold: >20 sensitive SA reads by one actor in 10 minutes.
 *  Normal SA use is a handful of list/get calls per session; a stolen
 *  SA bearer scraping the roster crosses this quickly. */
export const SA_READ_BURST_THRESHOLD = 20;
export const SA_READ_BURST_WINDOW_MS = 10 * 60 * 1000;

export function saListReadDetail(input: {
  tenantFilter: string | null | undefined;
  slotCount: number;
  types: readonly string[];
}): Record<string, unknown> {
  return {
    scope: input.tenantFilter === undefined ? "all"
      : input.tenantFilter === null ? "agency" : "client",
    slotCount: input.slotCount,
    types: [...new Set(input.types)].sort(),
    sensitiveRead: true,
  };
}

export function saGetReadDetail(input: {
  type: string; state: string; credentialStored: boolean;
}): Record<string, unknown> {
  return {
    type: input.type, state: input.state,
    credentialStored: input.credentialStored, sensitiveRead: true,
  };
}

export interface SaReadEvent {
  actorId: string;
  action: string;
  createdAt: Date | string;
}

/** Count one actor's sensitive reads inside the trailing window and
 *  decide firing. Unknown actions / other actors never count; invalid
 *  timestamps are ignored (never crash the evaluator, never count). */
export function evaluateSaReadBurst(
  events: readonly SaReadEvent[], actorId: string, now: Date = new Date(),
): { actorId: string; count: number; threshold: number; windowMs: number; firing: boolean } {
  const from = now.getTime() - SA_READ_BURST_WINDOW_MS;
  let count = 0;
  for (const e of events) {
    if (e.actorId !== actorId) continue;
    if (!(SA_READ_ACTIONS as readonly string[]).includes(e.action)) continue;
    const t = e.createdAt instanceof Date ? e.createdAt.getTime() : Date.parse(e.createdAt);
    if (!Number.isFinite(t) || t < from || t > now.getTime()) continue;
    count += 1;
  }
  return {
    actorId, count, threshold: SA_READ_BURST_THRESHOLD,
    windowMs: SA_READ_BURST_WINDOW_MS, firing: count > SA_READ_BURST_THRESHOLD,
  };
}
