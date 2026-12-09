// apps/api/src/finance/razorpay.webhook.ts
// Razorpay webhook receiver (F-57). Money truth is the WEBHOOK, never the
// browser callback. Signature = HMAC-SHA256 over the RAW body with the
// webhook secret — the route MUST use raw-body parsing, never pre-parsed JSON.
// A forged/unsigned webhook never marks an invoice paid. A replay with the
// same idempotency key is a no-op. When the caller states the expected
// amount/currency, a mismatch is refused BEFORE markPaid — a captured payment
// for the wrong amount never settles the invoice silently.
// NO LIVE KEYS exist here: without a secret from the vault, verification
// fails closed. Tests use dummy secrets only.
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyRazorpaySignature(rawBody: Buffer, signature: string, secret: string): boolean {
  if (!secret || !signature) return false; // No secret = no verification = refuse.
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface RazorpayPaymentEntity {
  id?: string;
  status?: string;
  /** Integer paise as sent by Razorpay. */
  amount?: number;
  currency?: string;
}

export interface RazorpayWebhookEvent {
  event: string; // e.g. "payment.captured", "subscription.charged"
  payload: {
    payment?: { entity?: RazorpayPaymentEntity };
    subscription?: { entity?: { id?: string; status?: string } };
  };
}

export type WebhookOutcome = "processed" | "duplicate" | "ignored" | "mismatch";

export interface RazorpayWebhookDeps {
  secret: string;
  markPaid: (
    paymentId: string, idempotencyKey: string, amountPaise: number, currency: string,
  ) => Promise<"processed" | "duplicate" | "mismatch">;
  /** Expected settlement for the invoice this webhook claims to pay. When
   *  present, amount (integer paise) and currency must match exactly. */
  expected?: { amountPaise: number; currency: string };
  /** Replay protection: keys already processed (DB unique column in prod).
   *  A hit returns "duplicate" without calling markPaid again. */
  seenIdempotencyKeys?: ReadonlySet<string> | readonly string[];
}

/** Handle a verified webhook event. The caller MUST pass the raw body +
 *  signature; this function never trusts a pre-parsed body for verification. */
export async function handleRazorpayWebhook(
  rawBody: Buffer,
  signature: string,
  deps: RazorpayWebhookDeps,
): Promise<WebhookOutcome> {
  if (!verifyRazorpaySignature(rawBody, signature, deps.secret)) {
    throw new Error("DENIED — Razorpay webhook signature invalid. Invoice NOT marked paid.");
  }
  let event: RazorpayWebhookEvent;
  try {
    event = JSON.parse(rawBody.toString("utf8")) as RazorpayWebhookEvent;
  } catch {
    throw new Error("DENIED — Razorpay webhook body is not valid JSON. Invoice NOT marked paid.");
  }
  const entity = event.payload?.payment?.entity;
  const paymentId = entity?.id;
  if (event.event !== "payment.captured" || !paymentId) return "ignored";
  if (entity?.status !== undefined && entity.status !== "captured") return "ignored";

  // Idempotency key = the Razorpay payment id (unique per payment).
  const idempotencyKey = `rzp:${paymentId}`;
  const seen = deps.seenIdempotencyKeys;
  if (seen && ((seen as ReadonlySet<string>).has ? (seen as ReadonlySet<string>).has(idempotencyKey) : (seen as readonly string[]).includes(idempotencyKey))) {
    return "duplicate";
  }

  if (deps.expected) {
    const amountOk =
      typeof entity?.amount === "number" &&
      Number.isSafeInteger(entity.amount) &&
      entity.amount === deps.expected.amountPaise;
    const currencyOk =
      typeof entity?.currency === "string" &&
      entity.currency.toUpperCase() === deps.expected.currency.toUpperCase();
    if (!amountOk || !currencyOk) return "mismatch"; // markPaid is NOT called.
  }
  return deps.markPaid(paymentId, idempotencyKey, entity?.amount ?? 0, entity?.currency ?? "");
}
