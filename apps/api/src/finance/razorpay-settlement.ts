// Razorpay captured-payment settlement (D-04). Called ONLY after HMAC
// verification (razorpay.webhook.ts) inside the webhook-scoped tx, so the
// invoice update + WebhookEvent + Payment + OutboxEvent rows commit or
// roll back together. Exact outstanding-balance settlement only: a partial
// or overpayment amount is a mismatch and settles nothing (existing law);
// a PARTIALLY_PAID invoice settles on its remaining balance, not its total.
//
// AuditLog row: written in the same tx ONLY when a governed system actor
// id is supplied (SYSTEM_AUDIT_ACTOR_ID — a real User row created for
// system/webhook actions, detail.source="razorpay_webhook" so it never
// reads as a human action). Without one, AuditLog.actorId's required FK
// + insert RLS (actorId = app_user_id) make an honest row impossible:
// WebhookEvent (payload hash) + Payment + OutboxEvent are written and
// the audit gap stays setup-pending, never faked with a borrowed user.
import { randomUUID } from "node:crypto";
import type { Invoice, Payment, Prisma } from "@agency-os/db";

export const RAZORPAY_PAYABLE_STATUSES = [
  "ISSUED", "SENT", "PARTIALLY_PAID", "UNPAID", "OVERDUE",
] as const;

type PaymentLike = Pick<Payment, "amountPaise" | "status"> & {
  refundedPaise?: number | null;
};

/** Net collected paise, mirroring netPaymentPaise in
 *  db-lifecycle-finance.service.ts. A PARTIALLY_REFUNDED row whose
 *  refunded amount is unknown (absent on a stale client, or the legacy
 *  0) makes the balance unknowable — throw (webhook 503/retry) rather
 *  than guess an expected amount. */
export function outstandingBalancePaise(
  invoice: Pick<Invoice, "totalPaise">,
  payments: readonly PaymentLike[],
): number {
  let paid = 0;
  for (const p of payments) {
    if (p.status === "REFUNDED") continue;
    if (p.status !== "CAPTURED" && p.status !== "PARTIALLY_REFUNDED") continue;
    if (p.status === "PARTIALLY_REFUNDED" && !p.refundedPaise) {
      throw new Error(
        "PARTIALLY_REFUNDED payment with unknown refunded amount; balance cannot be derived, refusing to settle",
      );
    }
    paid += Math.max(0, p.amountPaise - (p.refundedPaise ?? 0));
  }
  return invoice.totalPaise - paid;
}

export async function settleRazorpayPayment(
  tx: Prisma.TransactionClient,
  args: {
    invoice: Invoice;
    paymentId: string;
    idempotencyKey: string;
    amountPaise: number;
    balancePaise: number;
    payloadHash?: string;
    /** Governed system-actor User id for the AuditLog row, if provisioned. */
    auditActorId?: string;
    now?: Date;
  },
): Promise<"processed" | "duplicate" | "mismatch"> {
  const { invoice, paymentId, idempotencyKey, amountPaise, balancePaise } = args;
  const now = args.now ?? new Date();

  const existing = await tx.payment.findFirst({
    where: { providerPaymentId: paymentId },
  });
  if (existing) {
    return existing.invoiceId === invoice.id
      && existing.tenantId === invoice.tenantId
      && existing.amountPaise === amountPaise
      ? "duplicate"
      : "mismatch";
  }
  // Legacy settle (pre-D-04) wrote only the invoice row: replaying that
  // same payment is a duplicate, never a second credit.
  if (invoice.status === "PAID" && invoice.webhookIdempotencyKey === idempotencyKey) {
    return "duplicate";
  }
  if (!(RAZORPAY_PAYABLE_STATUSES as readonly string[]).includes(invoice.status)) {
    return "mismatch";
  }
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0 || amountPaise !== balancePaise) {
    return "mismatch";
  }

  // Status+version-guarded settle. No webhookIdempotencyKey:null guard:
  // an earlier Razorpay payment on this invoice must not block settling
  // the remaining balance; Payment.providerPaymentId unique is the
  // per-payment dedupe. count 0 = a concurrent writer won — throw so
  // the receiver answers non-2xx and Razorpay retries, instead of the
  // old false "duplicate" 200 that dropped captured money.
  const updated = await tx.invoice.updateMany({
    where: {
      id: invoice.id,
      status: { in: [...RAZORPAY_PAYABLE_STATUSES] },
      version: invoice.version,
    },
    data: {
      status: "PAID",
      paidAt: now,
      razorpayPaymentId: paymentId,
      webhookIdempotencyKey: idempotencyKey,
      version: { increment: 1 },
    },
  });
  if (updated.count !== 1) {
    throw new Error("Invoice changed concurrently during webhook settlement; retry");
  }

  // createMany (no RETURNING): WebhookEvent/OutboxEvent SELECT is
  // SA-only under RLS, so create() would die 42501 in webhook scope.
  const webhookEventId = randomUUID();
  const paymentRowId = randomUUID();
  const webhook = await tx.webhookEvent.createMany({
    data: [{
      id: webhookEventId,
      tenantId: invoice.tenantId,
      provider: "razorpay",
      externalEventId: paymentId,
      payloadHash: args.payloadHash ?? null,
      status: "PROCESSED",
      processedAt: now,
    }],
  });
  if (webhook.count !== 1) throw new Error("WebhookEvent insert failed during settlement");
  const payment = await tx.payment.createMany({
    data: [{
      id: paymentRowId,
      tenantId: invoice.tenantId,
      invoiceId: invoice.id,
      provider: "razorpay",
      providerPaymentId: paymentId,
      amountPaise,
      currency: "INR",
      status: "CAPTURED",
      webhookEventId,
      capturedAt: now,
    }],
  });
  if (payment.count !== 1) throw new Error("Payment insert failed during settlement");
  const outbox = await tx.outboxEvent.createMany({
    data: [{
      id: randomUUID(),
      tenantId: invoice.tenantId,
      aggregateType: "Invoice",
      aggregateId: invoice.id,
      eventType: "PAYMENT_CAPTURED",
      payload: {
        invoiceId: invoice.id, amountPaise,
        providerPaymentId: paymentId, source: "razorpay_webhook",
      },
      status: "PENDING",
      availableAt: now,
      dedupeKey: `payment:${paymentRowId}:captured`,
    }],
  });
  if (outbox.count !== 1) throw new Error("OutboxEvent insert failed during settlement");
  if (args.auditActorId) {
    const audit = await tx.auditLog.createMany({
      data: [{
        id: randomUUID(),
        actorId: args.auditActorId,
        tenantId: invoice.tenantId,
        action: "payment.captured",
        targetType: "Invoice",
        targetId: invoice.id,
        eventId: `rzp:${paymentId}:audit`,
        detail: {
          source: "razorpay_webhook", actorKind: "system",
          providerPaymentId: paymentId, amountPaise, paymentRowId, webhookEventId,
        },
      }],
    });
    if (audit.count !== 1) throw new Error("AuditLog insert failed during settlement");
  }
  return "processed";
}
