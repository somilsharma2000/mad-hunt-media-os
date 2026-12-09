// R27-E outbox delivery processor: the one path from a due outbox event to
// a provider slot. Order per event (taxonomy law, R26-D):
//   1. send-time permission recheck + cross-tenant guard (fail closed)
//   2. preference (non-critical only)  3. quiet-hours / digest batching
//   4. provider slot call — the ONLY source of a SENT outcome
// Taxonomy is evaluated as-if-connected so quiet-hours/suppression ordering
// is respected even while providers are NOT_CONNECTED; the slot itself then
// returns NOT_CONNECTED and the event lands in SETUP_PENDING (visible, no
// attempt burned, never DELIVERED, never dead-lettered for missing setup).
import type { NotificationCategory, NotificationChannel } from "@agency-os/shared";
import {
  createDeliveryProviderRegistry,
  type DeliveryChannel, type DeliveryProviderRegistry, type DeliveryRequest,
} from "./delivery-providers";
import type { NotificationOutbox, OutboxEventRecord, ProcessDueResult, SenderOutcome } from "./outbox";
import type { NotificationType } from "./routing";
import { decideDelivery } from "./taxonomy";

/** Outbox event type -> taxonomy category. Internal failures map to
 *  SECURITY_ALERT (CRITICAL, SA-only by routing) so they are never batched
 *  or preference-disabled. */
export const EVENT_CATEGORY: Record<NotificationType, NotificationCategory> = {
  REPORT_READY: "APPROVAL_WAITING",
  TOKEN_EXPIRY: "TOKEN_EXPIRY",
  SYNC_FAILURE: "SECURITY_ALERT",
  INTEGRATION_FAILURE: "SECURITY_ALERT",
  INVOICE_DUE: "INVOICE_DUE",
  PAYMENT_RECEIVED: "INVOICE_DUE",
  APPROVAL_WAITING: "APPROVAL_WAITING",
  TASK_OVERDUE: "OVERDUE",
  CLIENT_WAITING: "CLIENT_WAITING",
  PACING_ALERT: "OVERDUE",
  RENEWAL_DUE: "RENEWAL_DUE",
  DEAD_LETTER: "SECURITY_ALERT",
};

export interface DeliveryProcessorDeps {
  registry?: DeliveryProviderRegistry;
  /** REQUIRED send-time permission recheck (revoked/inactive/unassigned ->
   *  false). No default: silently assuming permission is a leak. */
  permissionRecheck: (event: Readonly<OutboxEventRecord>) => boolean;
  preferenceEnabled?: (event: Readonly<OutboxEventRecord>, channel: NotificationChannel) => boolean;
  /** Resolve destination (email/phone/device token) + content. Returning a
   *  null destination for an outbound channel is NON_RETRYABLE dead-letter
   *  (visible), never a guessed address. */
  resolveRequest?: (event: Readonly<OutboxEventRecord>, category: NotificationCategory) => DeliveryRequest;
  now?: () => Date;
  clientTimeZone?: (event: Readonly<OutboxEventRecord>) => string | undefined;
}

const defaultResolve = (event: Readonly<OutboxEventRecord>, category: NotificationCategory): DeliveryRequest => ({
  dedupeKey: event.dedupeKey,
  tenantId: event.tenantId,
  recipientId: event.recipientId,
  destination: typeof event.payload.destination === "string" ? event.payload.destination : null,
  category,
  title: typeof event.payload.title === "string" ? event.payload.title : event.eventType,
  body: typeof event.payload.body === "string" ? event.payload.body : "",
});

export class OutboxDeliveryProcessor {
  private readonly registry: DeliveryProviderRegistry;
  private readonly now: () => Date;
  constructor(private readonly deps: DeliveryProcessorDeps) {
    if (!deps.permissionRecheck) throw new Error("OutboxDeliveryProcessor requires a send-time permissionRecheck (fail closed).");
    this.registry = deps.registry ?? createDeliveryProviderRegistry();
    this.now = deps.now ?? (() => new Date());
  }

  providerStatus() { return this.registry.statusList(); }

  async process(outbox: NotificationOutbox, opts: { limit?: number } = {}): Promise<ProcessDueResult> {
    return outbox.processDueAsync((event) => this.deliverOne(event), { limit: opts.limit });
  }

  private async deliverOne(event: Readonly<OutboxEventRecord>): Promise<SenderOutcome> {
    const category = EVENT_CATEGORY[event.eventType as NotificationType];
    if (!category) return { ok: false, kind: "NON_RETRYABLE", error: `No taxonomy category for event type ${event.eventType}` };
    const [decision] = decideDelivery({
      category,
      subjectId: event.aggregateId,
      recipientId: event.recipientId,
      recipientTenantId: event.recipientTenantId,
      eventTenantId: event.tenantId,
      audience: event.audience,
      channels: [event.channel],
      now: this.now(),
      clientTimeZone: this.deps.clientTimeZone?.(event),
      permissionRecheck: () => this.deps.permissionRecheck(event),
      preferenceEnabled: this.deps.preferenceEnabled
        ? (channel) => this.deps.preferenceEnabled!(event, channel) : undefined,
      // As-if-connected for ordering only; the slot decides actual delivery.
      connectedProviders: { EMAIL: true, WHATSAPP: true },
    });
    switch (decision.action) {
      case "SUPPRESS_PERMISSION":
      case "SUPPRESS_PREFERENCE":
      case "SUPPRESS_DUPLICATE":
        return { ok: false, kind: "SUPPRESSED", error: decision.reason };
      case "DEFER_QUIET_HOURS":
      case "BATCH_DIGEST":
        if (decision.deliverAt && decision.deliverAt.getTime() > this.now().getTime())
          return { ok: false, kind: "DEFERRED", error: decision.reason, deliverAt: decision.deliverAt };
        break; // digest window is now — fall through to the slot
      case "RECORD_IN_APP":
        // In-app is the record, not an outbound send; labelled as such.
        return { ok: true, providerRef: `IN_APP_RECORD_ONLY:${event.id}` };
      case "SETUP_PENDING":
        return { ok: false, kind: "SETUP_PENDING", error: decision.reason };
      case "SEND_NOW":
        break;
    }
    if (event.channel === "IN_APP") return { ok: true, providerRef: `IN_APP_RECORD_ONLY:${event.id}` };
    const slot = this.registry.slotFor(event.channel as DeliveryChannel);
    const request = (this.deps.resolveRequest ?? defaultResolve)(event, category);
    if (!request.destination?.trim() && slot.status().connected)
      return { ok: false, kind: "NON_RETRYABLE", error: `No ${event.channel} destination resolved for recipient ${event.recipientId}` };
    const result = await slot.deliver(request);
    switch (result.state) {
      case "SENT": return { ok: true, providerRef: result.providerRef };
      case "NOT_CONNECTED": return { ok: false, kind: "SETUP_PENDING", error: result.reason };
      case "FAILED":
        return { ok: false, kind: result.retryable ? "RETRYABLE" : "NON_RETRYABLE", error: result.error };
    }
  }
}
