// Run16 Worker E — notification outbox + delivery simulation, LOCAL DUMMY
// in-memory only. OA6-13: drafts never delivered, routing safeguards bypassed.
// Here enqueue -> claim -> simulated deliver -> retry/backoff -> DEAD_LETTER
// -> SA replay, with dedupe, tenant-scope guard, quiet-hours deferral via
// routing.ts, and send-time re-check. The sender is INJECTED and simulated:
// no email/WhatsApp provider is connected, nothing here sends for real.
// Schema gap noted: canonical OutboxStatus has no CANCELLED/SETUP_PENDING,
// so suppression and provider-not-connected are local-only statuses until
// the schema gains them (DB path keeps those rows PENDING + failureReason).
// R27-E: async sender + outcome kinds. SETUP_PENDING/SUPPRESSED/DEFERRED
// never burn a delivery attempt and never dead-letter — a missing provider
// is a setup state, not a delivery failure, and must stay visible as such.
import type { NotificationChannel, OutboxStatus, Role } from "@agency-os/shared";
import { conflict, forbidden, notFoundOpaque, validation } from "../domain/errors";
import { recordDeliveryFailure, routeNotification, type Audience, type NotificationType, type Urgency } from "./routing";

export type LocalOutboxStatus = OutboxStatus | "CANCELLED" | "SETUP_PENDING";
export interface OutboxEventRecord {
  id: string; tenantId: string | null; aggregateType: string; aggregateId: string;
  eventType: string; dedupeKey: string;
  recipientId: string; recipientTenantId: string | null;
  audience: Audience; channel: NotificationChannel; urgency: Urgency;
  payload: Record<string, unknown>;
  status: LocalOutboxStatus; attempts: number;
  availableAt: string; processedAt?: string; lastError?: string; cancelReason?: string;
  revision: number;
}
export type SenderOutcome =
  | { ok: true; providerRef: string }
  | { ok: false; error: string; kind?: "RETRYABLE" | "NON_RETRYABLE" | "SETUP_PENDING" | "SUPPRESSED" | "DEFERRED"; deliverAt?: Date };
export type SimulatedSender = (event: Readonly<OutboxEventRecord>) => SenderOutcome;
export type AsyncSender = (event: Readonly<OutboxEventRecord>) => Promise<SenderOutcome>;
export interface ProcessDueResult {
  delivered: string[]; retried: string[]; deadLettered: string[]; cancelled: string[];
  deferred: string[]; setupPending: string[];
}
export interface OutboxActor { id: string; role: Role }

const clone = <T>(v: T): T => structuredClone(v);
const fingerprint = (v: unknown): string => JSON.stringify(v, Object.keys(v as object).sort());

export class NotificationOutbox {
  readonly kind = "LOCAL_DUMMY_IN_MEMORY" as const;
  private events = new Map<string, OutboxEventRecord>();
  private counter = 0;
  constructor(private readonly now: () => Date = () => new Date()) {}

  enqueue(dto: {
    tenantId: string | null; aggregateType: string; aggregateId: string;
    type: NotificationType; recipientId: string; recipientTenantId: string | null;
    audience: Audience; channel: NotificationChannel; urgency?: Urgency;
    payload?: Record<string, unknown>; clientTimeZone?: string;
  }): { event: OutboxEventRecord; duplicate: boolean; suppressed?: string } {
    // Isolation: a client-scoped event can never be addressed cross-tenant.
    if (dto.tenantId !== null && dto.audience === "CLIENT" && dto.recipientTenantId !== dto.tenantId)
      throw forbidden("Cross-tenant notification refused: recipient tenant != event tenant", "TENANT_SCOPE");
    const routed = routeNotification({
      type: dto.type, subjectId: dto.aggregateId, recipientId: dto.recipientId,
      audience: dto.audience, urgency: dto.urgency ?? "P3",
      channels: [dto.channel], now: this.now(), clientTimeZone: dto.clientTimeZone,
    });
    if (!routed.allowed) return { event: undefined as never, duplicate: false, suppressed: routed.reason };
    const decision = routed.decisions[0];
    const payload = dto.payload ?? {};
    const existing = [...this.events.values()].find((e) => e.dedupeKey === decision.dedupeKey);
    if (existing) {
      if (fingerprint(existing.payload) !== fingerprint(payload) || existing.recipientId !== dto.recipientId)
        throw conflict("dedupeKey already used with a different payload/recipient", "DEDUPE_CONFLICT");
      return { event: clone(existing), duplicate: true };
    }
    this.counter += 1;
    const event: OutboxEventRecord = {
      id: `outbox-local-${this.counter}`, tenantId: dto.tenantId,
      aggregateType: dto.aggregateType, aggregateId: dto.aggregateId, eventType: dto.type,
      dedupeKey: decision.dedupeKey, recipientId: dto.recipientId,
      recipientTenantId: dto.recipientTenantId, audience: dto.audience,
      channel: dto.channel, urgency: dto.urgency ?? "P3", payload: clone(payload),
      status: "PENDING", attempts: 0,
      availableAt: decision.deliverAt.toISOString(), revision: 1,
    };
    this.events.set(event.id, event);
    return { event: clone(event), duplicate: false };
  }

  list(actor: OutboxActor, status?: LocalOutboxStatus): OutboxEventRecord[] {
    if (actor.role !== "SUPER_ADMIN") throw forbidden("Outbox / dead-letter view is Super Admin only");
    return clone([...this.events.values()].filter((e) => !status || e.status === status));
  }

  /** DLQ + setup-pending visibility (SA only, same gate as list). */
  deadLetters(actor: OutboxActor): OutboxEventRecord[] { return this.list(actor, "DEAD_LETTER"); }
  setupPending(actor: OutboxActor): OutboxEventRecord[] { return this.list(actor, "SETUP_PENDING"); }

  private dueEvents(limit?: number): OutboxEventRecord[] {
    return [...this.events.values()]
      .filter((e) => e.status === "PENDING" || e.status === "FAILED")
      .sort((a, b) => a.availableAt.localeCompare(b.availableAt) || a.id.localeCompare(b.id))
      .slice(0, limit ?? 100);
  }
  private applyOutcome(event: OutboxEventRecord, outcome: SenderOutcome, now: Date, result: ProcessDueResult): void {
    if (outcome.ok) {
      // DELIVERED only with a provider reference — an ok without one is a
      // sender bug and must not become a fake sent.
      if (!outcome.providerRef?.trim()) outcome = { ok: false, error: "Sender claimed success without a providerRef; refusing to mark delivered", kind: "NON_RETRYABLE" };
      else {
        event.status = "DELIVERED"; event.processedAt = now.toISOString();
        event.lastError = undefined; result.delivered.push(event.id); event.revision += 1; return;
      }
    }
    event.lastError = outcome.error;
    switch (outcome.kind) {
      case "SETUP_PENDING":
        event.attempts -= 1; // not a delivery attempt; provider missing
        event.status = "SETUP_PENDING"; result.setupPending.push(event.id); break;
      case "SUPPRESSED":
        event.attempts -= 1;
        event.status = "CANCELLED"; event.cancelReason = outcome.error;
        event.processedAt = now.toISOString(); result.cancelled.push(event.id); break;
      case "DEFERRED":
        event.attempts -= 1;
        event.status = "PENDING";
        event.availableAt = (outcome.deliverAt ?? now).toISOString();
        result.deferred.push(event.id); break;
      case "NON_RETRYABLE":
        event.status = "DEAD_LETTER"; event.processedAt = now.toISOString();
        result.deadLettered.push(event.id); break;
      default: {
        const failure = recordDeliveryFailure(event.attempts, now);
        if (failure.status === "DEAD_LETTER") {
          event.status = "DEAD_LETTER"; event.processedAt = now.toISOString(); result.deadLettered.push(event.id);
        } else {
          event.status = "FAILED";
          event.availableAt = (failure.nextAttemptAt ?? now).toISOString();
          result.retried.push(event.id);
        }
      }
    }
    event.revision += 1;
  }
  private emptyResult(): ProcessDueResult {
    return { delivered: [], retried: [], deadLettered: [], cancelled: [], deferred: [], setupPending: [] };
  }
  private preCheck(event: OutboxEventRecord, now: Date, opts: { stillValid?: (e: Readonly<OutboxEventRecord>) => boolean }, result: ProcessDueResult): boolean {
    if (new Date(event.availableAt).getTime() > now.getTime()) { result.deferred.push(event.id); return false; }
    if (opts.stillValid && !opts.stillValid(clone(event))) {
      event.status = "CANCELLED"; event.cancelReason = "Send-time re-check: subject no longer needs this notification";
      event.processedAt = now.toISOString(); event.revision += 1; result.cancelled.push(event.id); return false;
    }
    event.status = "PROCESSING"; event.attempts += 1; event.revision += 1;
    return true;
  }

  /** One worker pass over due events. `stillValid` is the send-time re-check
   *  (paid/approved/resolved -> cancel, never remind after the fact, A11). */
  processDue(sender: SimulatedSender, opts: {
    stillValid?: (event: Readonly<OutboxEventRecord>) => boolean; limit?: number;
  } = {}): ProcessDueResult {
    const now = this.now(); const result = this.emptyResult();
    for (const event of this.dueEvents(opts.limit)) {
      if (!this.preCheck(event, now, opts, result)) continue;
      let outcome: SenderOutcome;
      try { outcome = sender(clone(event)); }
      catch (err) { outcome = { ok: false, error: err instanceof Error ? err.message : String(err) }; }
      this.applyOutcome(event, outcome, now, result);
    }
    return result;
  }

  /** Async twin for real provider slots (R27-E delivery-processor). */
  async processDueAsync(sender: AsyncSender, opts: {
    stillValid?: (event: Readonly<OutboxEventRecord>) => boolean; limit?: number;
  } = {}): Promise<ProcessDueResult> {
    const now = this.now(); const result = this.emptyResult();
    for (const event of this.dueEvents(opts.limit)) {
      if (!this.preCheck(event, now, opts, result)) continue;
      let outcome: SenderOutcome;
      try { outcome = await sender(clone(event)); }
      catch (err) { outcome = { ok: false, error: err instanceof Error ? err.message : String(err) }; }
      this.applyOutcome(event, outcome, now, result);
    }
    return result;
  }

  /** Human replay of a dead letter: SA only, reason required, attempts reset.
   *  Replaying a delivered/cancelled event is refused (no double-send). */
  replayDeadLetter(actor: OutboxActor, id: string, reason: string): OutboxEventRecord {
    if (actor.role !== "SUPER_ADMIN") throw forbidden("Dead-letter replay is Super Admin only");
    if (!reason?.trim()) throw validation("Replay needs a reason", "REQUIRED");
    const event = this.events.get(id);
    if (!event) throw notFoundOpaque();
    if (event.status !== "DEAD_LETTER") throw conflict(`Only DEAD_LETTER can be replayed, event is ${event.status}`, "INVALID_TRANSITION");
    event.status = "PENDING"; event.attempts = 0; event.availableAt = this.now().toISOString();
    event.lastError = undefined; event.revision += 1;
    return clone(event);
  }

  /** SA requeue after provider setup completes: SETUP_PENDING -> PENDING.
   *  Separate from dead-letter replay so setup debt and failures stay
   *  distinguishable in audit. */
  requeueSetupPending(actor: OutboxActor, id: string, reason: string): OutboxEventRecord {
    if (actor.role !== "SUPER_ADMIN") throw forbidden("Setup-pending requeue is Super Admin only");
    if (!reason?.trim()) throw validation("Requeue needs a reason", "REQUIRED");
    const event = this.events.get(id);
    if (!event) throw notFoundOpaque();
    if (event.status !== "SETUP_PENDING") throw conflict(`Only SETUP_PENDING can be requeued, event is ${event.status}`, "INVALID_TRANSITION");
    event.status = "PENDING"; event.availableAt = this.now().toISOString();
    event.lastError = undefined; event.revision += 1;
    return clone(event);
  }
}
