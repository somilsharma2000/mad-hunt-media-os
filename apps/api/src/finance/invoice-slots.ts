// R27-D (C-03) — invoice PDF / delivery / payment-link SLOTS.
//
// Honest state, verified 2026-12-09: no PDF library in any workspace
// package.json, no email/WhatsApp provider connected, no Razorpay
// account/keys. So every slot here is NOT_CONNECTED / SETUP_PENDING:
// it validates money law + invoice state + inputs, then returns an
// explicit not-executed result. It NEVER returns fake PDF bytes, a
// fake sentAt, a SENT status flip, or a fake payment URL. The
// interfaces are the contract a real provider must implement; when
// one is connected (founder setup + CA template sign-off, C-02), it
// plugs in behind the same request functions.
//
// Money law on every slot: SUPER_ADMIN + assigned ACCOUNT_MANAGER +
// client OWNER/BILLING only (domain/authz money:read via
// requireMoneyVisible). Client never sees a DRAFT. Production /
// real-money remains BLOCK.
import type { Invoice } from "@agency-os/db";
import { conflict, notFoundOpaque, validation } from "../domain/errors";
import {
  readTaxSnapshot, requireMoneyVisible, type MoneyActor,
} from "./db-invoice.service";
import { assertPaise, type InvoiceTaxSnapshot } from "./gst";

export type SlotInvoice = Pick<Invoice,
  "id" | "tenantId" | "number" | "status" | "baseAmountPaise" | "cgstPaise"
  | "sgstPaise" | "igstPaise" | "totalPaise" | "dueDate" | "lineItems"
  | "placeOfSupply" | "sacCode">;

const DELIVERABLE = ["ISSUED", "SENT", "UNPAID", "PARTIALLY_PAID", "OVERDUE"] as const;
const PAYABLE = DELIVERABLE;

function visibleInvoice(actor: MoneyActor, invoice: SlotInvoice): InvoiceTaxSnapshot {
  requireMoneyVisible(actor, invoice.tenantId);
  if (actor.role === "CLIENT" && invoice.status === "DRAFT") throw notFoundOpaque();
  const snapshot = readTaxSnapshot(invoice);
  if (!snapshot)
    throw conflict(
      "Invoice has no frozen GST tax snapshot; issue it through DbInvoiceService before PDF/delivery/payment-link",
      "TAX_SNAPSHOT_MISSING");
  return snapshot;
}

// --- PDF generation slot ---------------------------------------------------
export interface InvoicePdfRenderer {
  readonly kind: string;
  render(input: { invoice: SlotInvoice; snapshot: InvoiceTaxSnapshot }):
    Promise<{ bytes: Uint8Array; contentType: "application/pdf"; sha256: string }>;
}
export type InvoicePdfResult =
  | { status: "RENDERED"; executed: true; invoiceId: string; contentType: "application/pdf"; bytes: Uint8Array; sha256: string }
  | { status: "NOT_CONNECTED"; executed: false; invoiceId: string; bytes: null; setupNeeded: readonly string[] };

/** Default renderer: no PDF lib is installed and the CA-approved
 *  invoice template does not exist yet (C-02), so rendering refuses
 *  honestly instead of emitting an unapproved document. */
export const notConnectedPdfRenderer: InvoicePdfRenderer = {
  kind: "NOT_CONNECTED",
  async render(): Promise<never> {
    throw conflict("Invoice PDF renderer is NOT_CONNECTED (no PDF library, no CA-approved template)", "PDF_NOT_CONNECTED");
  },
};

export async function requestInvoicePdf(
  actor: MoneyActor, invoice: SlotInvoice,
  renderer: InvoicePdfRenderer = notConnectedPdfRenderer,
): Promise<InvoicePdfResult> {
  const snapshot = visibleInvoice(actor, invoice);
  if (invoice.status === "DRAFT" || invoice.status === "VOID")
    throw conflict(`No PDF for a ${invoice.status} invoice; issue it first`, "INVALID_TRANSITION");
  if (renderer.kind === "NOT_CONNECTED") {
    return {
      status: "NOT_CONNECTED", executed: false, invoiceId: invoice.id, bytes: null,
      setupNeeded: [
        "PDF renderer library/service chosen + installed",
        "CA-approved GST invoice template (C-02: SAC/rate/format/IRN)",
        "Object storage for rendered PDFs (presigned download)",
      ],
    };
  }
  const rendered = await renderer.render({ invoice, snapshot });
  return { status: "RENDERED", executed: true, invoiceId: invoice.id, ...rendered };
}

// --- Delivery slot (email / WhatsApp) --------------------------------------
export type DeliveryChannel = "EMAIL" | "WHATSAPP";
export interface InvoiceDeliveryProvider {
  readonly kind: string;
  send(input: { invoice: SlotInvoice; snapshot: InvoiceTaxSnapshot; channel: DeliveryChannel; recipient: string }):
    Promise<{ providerRef: string; sentAt: string }>;
}
export type InvoiceDeliveryResult =
  | { status: "SENT"; executed: true; invoiceId: string; channel: DeliveryChannel; recipient: string; providerRef: string; sentAt: string }
  | { status: "SETUP_PENDING_NOT_SENT"; executed: false; invoiceId: string; channel: DeliveryChannel; recipient: string; sentAt: null; setupNeeded: readonly string[] };

export const notConnectedDeliveryProvider: InvoiceDeliveryProvider = {
  kind: "NOT_CONNECTED",
  async send(): Promise<never> {
    throw conflict("Invoice delivery provider is NOT_CONNECTED (email/WhatsApp setup pending)", "DELIVERY_NOT_CONNECTED");
  },
};

function validateRecipient(channel: DeliveryChannel, recipient: string): string {
  const r = recipient?.trim() ?? "";
  if (channel === "EMAIL" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r))
    throw validation("Delivery email recipient is invalid", "RECIPIENT");
  if (channel === "WHATSAPP" && !/^\+?[0-9]{10,15}$/.test(r.replace(/[\s-]/g, "")))
    throw validation("Delivery WhatsApp recipient must be a phone number (10-15 digits, optional +)", "RECIPIENT");
  return r;
}

/** Request delivery. With no provider connected this returns
 *  SETUP_PENDING_NOT_SENT and mutates nothing — in particular the
 *  invoice status is NOT flipped to SENT and sentAt stays null. */
export async function requestInvoiceDelivery(
  actor: MoneyActor, invoice: SlotInvoice,
  dto: { channel: DeliveryChannel; recipient: string },
  provider: InvoiceDeliveryProvider = notConnectedDeliveryProvider,
): Promise<InvoiceDeliveryResult> {
  const snapshot = visibleInvoice(actor, invoice);
  if (!(DELIVERABLE as readonly string[]).includes(invoice.status))
    throw conflict(`Invoice in ${invoice.status} cannot be delivered`, "INVALID_TRANSITION");
  if (dto.channel !== "EMAIL" && dto.channel !== "WHATSAPP")
    throw validation("channel must be EMAIL or WHATSAPP", "CHANNEL");
  const recipient = validateRecipient(dto.channel, dto.recipient);
  if (provider.kind === "NOT_CONNECTED") {
    return {
      status: "SETUP_PENDING_NOT_SENT", executed: false, invoiceId: invoice.id,
      channel: dto.channel, recipient, sentAt: null,
      setupNeeded: dto.channel === "EMAIL"
        ? ["Email provider account + verified sending domain (SPF/DKIM)", "Invoice PDF renderer (PDF slot)", "Delivery-attempt persistence + outbox worker"]
        : ["WhatsApp Business/WABA setup + approved template (F-120)", "Invoice PDF renderer (PDF slot)", "Delivery-attempt persistence + outbox worker"],
    };
  }
  const sent = await provider.send({ invoice, snapshot, channel: dto.channel, recipient });
  return { status: "SENT", executed: true, invoiceId: invoice.id, channel: dto.channel, recipient, ...sent };
}

// --- Payment-link slot (Razorpay) ------------------------------------------
export interface PaymentLinkProvider {
  readonly kind: string;
  createLink(input: { invoice: SlotInvoice; snapshot: InvoiceTaxSnapshot; amountPaise: number; currency: "INR" }):
    Promise<{ url: string; providerRef: string }>;
}
export type PaymentLinkResult =
  | { status: "CREATED"; executed: true; invoiceId: string; provider: string; url: string; providerRef: string; amountPaise: number; currency: "INR" }
  | { status: "NOT_CONNECTED"; executed: false; invoiceId: string; provider: "RAZORPAY"; url: null; amountPaise: number; currency: "INR"; setupNeeded: readonly string[] };

export const notConnectedPaymentLinkProvider: PaymentLinkProvider = {
  kind: "NOT_CONNECTED",
  async createLink(): Promise<never> {
    throw conflict("Razorpay payment links are NOT_CONNECTED (no account/keys)", "PAYMENT_LINK_NOT_CONNECTED");
  },
};

/** Request a payment link for the exact outstanding balance. No
 *  Razorpay account exists, so this returns NOT_CONNECTED with
 *  url:null — never a fabricated checkout link. Settlement truth
 *  remains the verified webhook (razorpay.controller.ts, F-57). */
export async function requestPaymentLink(
  actor: MoneyActor, invoice: SlotInvoice,
  dto: { paidPaise?: number } = {},
  provider: PaymentLinkProvider = notConnectedPaymentLinkProvider,
): Promise<PaymentLinkResult> {
  const snapshot = visibleInvoice(actor, invoice);
  if (!(PAYABLE as readonly string[]).includes(invoice.status))
    throw conflict(`Invoice in ${invoice.status} has no payable balance`, "INVALID_TRANSITION");
  let paidPaise: number;
  try { paidPaise = assertPaise(dto.paidPaise ?? 0, "paidPaise"); }
  catch (e) { throw validation((e as Error).message, "MONEY"); }
  const amountPaise = invoice.totalPaise - paidPaise;
  if (amountPaise <= 0)
    throw conflict("Invoice balance is fully paid; no payment link needed", "NO_BALANCE");
  if (provider.kind === "NOT_CONNECTED") {
    return {
      status: "NOT_CONNECTED", executed: false, invoiceId: invoice.id,
      provider: "RAZORPAY", url: null, amountPaise, currency: "INR",
      setupNeeded: [
        "Razorpay account + API keys via secure flow (founder)",
        "RAZORPAY_WEBHOOK_SECRET + test-mode settlement proof (C-05)",
        "Payment-link persistence bound to invoice id + balance",
      ],
    };
  }
  const link = await provider.createLink({ invoice, snapshot, amountPaise, currency: "INR" });
  return {
    status: "CREATED", executed: true, invoiceId: invoice.id,
    provider: provider.kind, amountPaise, currency: "INR", ...link,
  };
}
