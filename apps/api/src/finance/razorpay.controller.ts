// Razorpay webhook HTTP receiver. @Public() ONLY because Razorpay cannot
// present a Keycloak token — authentication here is the HMAC signature over
// the RAW body (req.rawBody, enabled in main.ts), verified BEFORE any DB
// read or write. Fail-closed rules:
//  - No RAZORPAY_WEBHOOK_SECRET configured => 503, nothing processed.
//  - No raw body / bad signature => 401, invoice untouched, DB unread.
//  - Payment must name its invoice (notes.invoiceId) and match that
//    invoice's exact OUTSTANDING BALANCE (integer paise; total minus net
//    captured payments, so a PARTIALLY_PAID invoice settles on its
//    remainder) + INR + a payable status (ISSUED/SENT/PARTIALLY_PAID/
//    UNPAID/OVERDUE, D-04), otherwise outcome "mismatch" and NO mutation.
//    Partial/overpayment never settles.
//  - Settlement writes Invoice(PAID) + WebhookEvent + Payment +
//    OutboxEvent in the one webhook-scoped tx (razorpay-settlement.ts).
//    AuditLog row only via a provisioned SYSTEM_AUDIT_ACTOR_ID (governed
//    system user); unset = setup-pending, never a borrowed human actor.
//  - "mismatch" (captured money that does not settle: wrong amount /
//    non-payable status / unknown invoice) answers 422, NOT 200 — a 200
//    ack would stop provider retries and silently drop captured money
//    (D-04). It stays retryable/manual-reconcilable until recorded.
//  - Replay of the same payment id => "duplicate", no second mutation
//    (Payment.providerPaymentId unique + status/version-guarded update).
// This route is code-complete but NOT live-proven: no Razorpay account,
// secret, or database exists yet. It must not be described as connected.
import { createHash } from "node:crypto";
import {
  Controller,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Req,
} from "@nestjs/common";
import { Public } from "../auth/roles.decorator";
import { withWebhookScope } from "../tenancy/tenant.prisma";
import { handleRazorpayWebhook, verifyRazorpaySignature } from "./razorpay.webhook";
import {
  RAZORPAY_PAYABLE_STATUSES,
  outstandingBalancePaise,
  settleRazorpayPayment,
} from "./razorpay-settlement";

interface RawBodyRequest {
  rawBody?: Buffer;
}

@Controller("webhooks")
export class RazorpayWebhookController {
  @Public()
  @Post("razorpay")
  @HttpCode(200)
  async receive(
    @Req() req: RawBodyRequest,
    @Headers("x-razorpay-signature") signature: string | undefined,
  ): Promise<{ outcome: string }> {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret) {
      throw new HttpException(
        { outcome: "not_configured" },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    if (!req.rawBody || !Buffer.isBuffer(req.rawBody) || req.rawBody.length === 0) {
      throw new HttpException({ outcome: "raw_body_missing" }, HttpStatus.BAD_REQUEST);
    }
    const rawBody = req.rawBody;
    // HMAC first: no invoice/payment read (and no balance oracle) for an
    // unsigned caller. handleRazorpayWebhook re-verifies before markPaid.
    if (!verifyRazorpaySignature(rawBody, signature ?? "", secret)) {
      throw new HttpException({ outcome: "signature_invalid" }, HttpStatus.UNAUTHORIZED);
    }
    let invoiceId: string | undefined;
    let paymentId: string | undefined;
    try {
      const parsed = JSON.parse(rawBody.toString("utf8")) as {
        payload?: { payment?: { entity?: { id?: unknown; notes?: Record<string, unknown> } } };
      };
      const entity = parsed.payload?.payment?.entity;
      const notes = entity?.notes;
      const claimed = notes?.invoiceId ?? notes?.invoice_id;
      if (typeof claimed === "string" && claimed.trim()) invoiceId = claimed.trim();
      if (typeof entity?.id === "string" && entity.id.trim()) paymentId = entity.id.trim();
    } catch {
      throw new HttpException({ outcome: "invalid_json" }, HttpStatus.BAD_REQUEST);
    }
    const payloadHash = createHash("sha256").update(rawBody).digest("hex");

    try {
      const outcome = await withWebhookScope(invoiceId ?? "", async (tx) => {
        const invoice = invoiceId
          ? await tx.invoice.findUnique({ where: { id: invoiceId } })
          : null;
        const payable = invoice !== null
          && (RAZORPAY_PAYABLE_STATUSES as readonly string[]).includes(invoice.status);
        const balancePaise = payable
          ? outstandingBalancePaise(
            invoice,
            await tx.payment.findMany({ where: { invoiceId: invoice.id } }),
          )
          : -1;
        // Replay of an already-recorded payment: expected amount is that
        // payment's amount (balance is now 0/reduced), so the handler
        // reaches markPaid and settlement answers "duplicate", not a
        // false "mismatch". Legacy PAID rows without a Payment row use
        // the invoice's recorded razorpayPaymentId the same way.
        const recorded = invoice && paymentId
          ? await tx.payment.findFirst({ where: { providerPaymentId: paymentId } })
          : null;
        const replayAmountPaise = recorded && invoice && recorded.invoiceId === invoice.id
          ? recorded.amountPaise
          : invoice?.status === "PAID" && paymentId && invoice.razorpayPaymentId === paymentId
            ? invoice.totalPaise
            : null;
        return handleRazorpayWebhook(rawBody, signature ?? "", {
          secret,
          // No named/payable invoice (or no balance left) => expected
          // amount can never match, handler returns "mismatch".
          expected: {
            amountPaise: replayAmountPaise ?? (balancePaise > 0 ? balancePaise : -1),
            currency: "INR",
          },
          markPaid: async (paymentId, idempotencyKey, amountPaise) => {
            if (!invoice) return "mismatch";
            return settleRazorpayPayment(tx, {
              invoice, paymentId, idempotencyKey, amountPaise, balancePaise, payloadHash,
              auditActorId: process.env.SYSTEM_AUDIT_ACTOR_ID?.trim() || undefined,
            });
          },
        });
      });
      if (outcome === "mismatch") {
        throw new HttpException({ outcome }, HttpStatus.UNPROCESSABLE_ENTITY);
      }
      return { outcome };
    } catch (err) {
      if (err instanceof HttpException) throw err; // mismatch 422, un-acked
      if (String((err as Error).message).includes("signature invalid")) {
        throw new HttpException({ outcome: "signature_invalid" }, HttpStatus.UNAUTHORIZED);
      }
      // DB unreachable / concurrent settle / unknown balance: honest 503
      // so Razorpay retries, never a fake 200-processed/duplicate.
      throw new HttpException({ outcome: "unavailable" }, HttpStatus.SERVICE_UNAVAILABLE);
    }
  }
}
