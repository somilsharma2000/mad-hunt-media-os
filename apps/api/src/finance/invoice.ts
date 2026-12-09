// apps/api/src/finance/invoice.ts
// Pure invoice logic: state machine, payment allocation, reconciliation,
// dunning, money-visibility policy, and the client Pay command contract.
// No DB, no provider call, no real payment can happen from this file.
import { THRESHOLDS } from "@agency-os/shared";
import { assertPaise } from "./gst";

/** draft / issued / partially_paid / paid / overdue / void (upper-case in code). */
export type InvoiceState = "DRAFT" | "ISSUED" | "PARTIALLY_PAID" | "PAID" | "OVERDUE" | "VOID";

const TRANSITIONS: Record<InvoiceState, readonly InvoiceState[]> = {
  DRAFT: ["ISSUED", "VOID"],
  ISSUED: ["PARTIALLY_PAID", "PAID", "OVERDUE", "VOID"],
  PARTIALLY_PAID: ["PAID", "OVERDUE"],
  OVERDUE: ["PARTIALLY_PAID", "PAID", "VOID"],
  PAID: [],
  VOID: [],
};

export function canTransitionInvoice(
  from: InvoiceState,
  to: InvoiceState,
  ctx: { paidPaise?: number } = {},
): boolean {
  if (!TRANSITIONS[from].includes(to)) return false;
  // Voiding an invoice that already took money would erase a real receipt;
  // that path is a refund/credit note, never a void.
  if (to === "VOID" && (ctx.paidPaise ?? 0) > 0) return false;
  return true;
}

export function assertInvoiceTransition(from: InvoiceState, to: InvoiceState, ctx: { paidPaise?: number } = {}): void {
  if (!canTransitionInvoice(from, to, ctx)) {
    throw new Error(`DENIED — invoice cannot move ${from} -> ${to}${to === "VOID" && (ctx.paidPaise ?? 0) > 0 ? " after payment was received" : ""}.`);
  }
}

export interface InvoiceBalance {
  state: InvoiceState;
  totalPaise: number;
  paidPaise: number;
  balancePaise: number;
  overpaidPaise: number;
}

/** Derive state from money + due date. DRAFT/VOID are explicit, never derived
 *  away. Past-due with any balance is OVERDUE (paidPaise keeps partial truth). */
export function deriveInvoiceState(input: {
  current: InvoiceState;
  totalPaise: number;
  paidPaise: number;
  dueDate: Date;
  now: Date;
}): InvoiceBalance {
  assertPaise(input.totalPaise, "totalPaise");
  assertPaise(input.paidPaise, "paidPaise");
  const balancePaise = Math.max(0, input.totalPaise - input.paidPaise);
  const overpaidPaise = Math.max(0, input.paidPaise - input.totalPaise);
  let state: InvoiceState;
  if (input.current === "DRAFT" || input.current === "VOID") state = input.current;
  else if (balancePaise === 0) state = "PAID";
  else if (input.now.getTime() > input.dueDate.getTime()) state = "OVERDUE";
  else if (input.paidPaise > 0) state = "PARTIALLY_PAID";
  else state = "ISSUED";
  return { state, totalPaise: input.totalPaise, paidPaise: input.paidPaise, balancePaise, overpaidPaise };
}

export interface AllocatableInvoice {
  id: string;
  state: InvoiceState;
  totalPaise: number;
  paidPaise: number;
  dueDate: Date;
}

export interface PaymentAllocation {
  allocations: { invoiceId: string; amountPaise: number; resultingState: InvoiceState }[];
  /** Remainder that fits no open invoice: client credit, never force-applied. */
  unallocatedPaise: number;
}

/** Allocate one payment oldest-due-first across open invoices of ONE tenant
 *  (caller scopes by tenant; ids here must already be that tenant's).
 *  Never allocates to draft/paid/void, never more than an invoice balance. */
export function allocatePayment(invoices: AllocatableInvoice[], paymentPaise: number, now: Date): PaymentAllocation {
  assertPaise(paymentPaise, "paymentPaise");
  if (paymentPaise === 0) throw new Error("Invalid payment: amount must be at least 1 paise.");
  const open = invoices
    .filter((i) => i.state === "ISSUED" || i.state === "PARTIALLY_PAID" || i.state === "OVERDUE")
    .sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime() || a.id.localeCompare(b.id));
  let remaining = paymentPaise;
  const allocations: PaymentAllocation["allocations"] = [];
  for (const inv of open) {
    if (remaining === 0) break;
    assertPaise(inv.totalPaise, "totalPaise");
    assertPaise(inv.paidPaise, "paidPaise");
    const balance = inv.totalPaise - inv.paidPaise;
    if (balance <= 0) continue;
    const amountPaise = Math.min(balance, remaining);
    const derived = deriveInvoiceState({
      current: inv.state, totalPaise: inv.totalPaise,
      paidPaise: inv.paidPaise + amountPaise, dueDate: inv.dueDate, now,
    });
    allocations.push({ invoiceId: inv.id, amountPaise, resultingState: derived.state });
    remaining -= amountPaise;
  }
  return { allocations, unallocatedPaise: remaining };
}

export interface Reconciliation {
  expectedPaise: number;
  receivedPaise: number;
  variancePaise: number; // received - expected (signed)
  varianceBps: number; // |variance| in basis points of expected, integer
  status: "MATCHED" | "WITHIN_TOLERANCE" | "MISMATCH";
  /** D-03b: mismatch creates a ticket and the report goes labelled, never
   *  silently blocked and never silently clean. */
  action: "NONE" | "CREATE_TICKET_AND_LABEL_REPORT";
}

export function reconcilePayment(expectedPaise: number, receivedPaise: number): Reconciliation {
  assertPaise(expectedPaise, "expectedPaise");
  assertPaise(receivedPaise, "receivedPaise");
  const variancePaise = receivedPaise - expectedPaise;
  const varianceBps = expectedPaise === 0
    ? (receivedPaise === 0 ? 0 : 10000)
    : Number((BigInt(Math.abs(variancePaise)) * 10000n) / BigInt(expectedPaise));
  const toleranceBps = THRESHOLDS.reconciliationVariancePct * 100;
  const status = variancePaise === 0 ? "MATCHED" : varianceBps <= toleranceBps ? "WITHIN_TOLERANCE" : "MISMATCH";
  return {
    expectedPaise, receivedPaise, variancePaise, varianceBps, status,
    action: status === "MISMATCH" ? "CREATE_TICKET_AND_LABEL_REPORT" : "NONE",
  };
}

// --- Dunning (D-03d): Day 0/3/7/14/30 -------------------------------------
export interface DunningStep {
  day: number;
  action: "REMINDER" | "REMINDER_ESCALATED" | "PAUSE_WORK" | "REPORT_HOLD";
  /** Pause (Day 14) and report-hold (Day 30) are human-gated: automation may
   *  create the approval task, it may never execute them (F-176). */
  requiresHumanApproval: boolean;
}

export const DUNNING_STEPS: readonly DunningStep[] = [
  { day: 0, action: "REMINDER", requiresHumanApproval: false },
  { day: 3, action: "REMINDER", requiresHumanApproval: false },
  { day: 7, action: "REMINDER_ESCALATED", requiresHumanApproval: false },
  { day: 14, action: "PAUSE_WORK", requiresHumanApproval: true },
  { day: 30, action: "REPORT_HOLD", requiresHumanApproval: true },
];

/** Earliest due, not-yet-sent step (steps are never skipped silently). */
export function dueDunningStep(daysOverdue: number, sentDays: readonly number[]): DunningStep | null {
  if (!Number.isSafeInteger(daysOverdue) || daysOverdue < 0) return null;
  return DUNNING_STEPS.find((s) => daysOverdue >= s.day && !sentDays.includes(s.day)) ?? null;
}

export function evaluateDunningStep(
  step: DunningStep,
  opts: { humanApproverId?: string | null; invoiceState: InvoiceState },
): { canExecute: boolean; reason: string } {
  if (invoiceStatePaidOrVoid(opts.invoiceState)) {
    return { canExecute: false, reason: `Invoice is ${opts.invoiceState}; dunning stops.` };
  }
  if (step.requiresHumanApproval && !opts.humanApproverId) {
    return { canExecute: false, reason: `Day ${step.day} ${step.action} requires a named human approver; automation may only create the approval task.` };
  }
  return { canExecute: true, reason: step.requiresHumanApproval ? "Human-approved." : "Scheduled reminder." };
}
function invoiceStatePaidOrVoid(s: InvoiceState): boolean { return s === "PAID" || s === "VOID" || s === "DRAFT"; }

// --- Money visibility: Admin zero-money policy -----------------------------
export type MoneyRole = "SUPER_ADMIN" | "ADMIN" | "ACCOUNT_MANAGER" | "TEAM" | "CLIENT" | "VENDOR" | "AUDITOR";

/** Money lives with Super Admin + Account Manager (+ client, own invoices).
 *  ADMIN is team/workload: ZERO money in any form (F-312). TEAM/VENDOR: none. */
export function canViewMoney(
  role: MoneyRole,
  opts: { tenantId?: string; assignedTenantIds?: readonly string[]; ownTenantId?: string | null } = {},
): boolean {
  switch (role) {
    case "SUPER_ADMIN": return true;
    case "ACCOUNT_MANAGER":
      return opts.tenantId !== undefined && (opts.assignedTenantIds ?? []).includes(opts.tenantId);
    case "CLIENT":
      return opts.tenantId !== undefined && opts.ownTenantId != null && opts.tenantId === opts.ownTenantId;
    default: return false; // ADMIN, TEAM, VENDOR, AUDITOR
  }
}

/** Defence in depth for projections: strip every *Paise / money field for a
 *  role that may not see money, so a new field cannot leak by omission. */
export function stripMoneyFields<T extends Record<string, unknown>>(row: T, role: MoneyRole): Record<string, unknown> {
  if (role === "SUPER_ADMIN" || role === "ACCOUNT_MANAGER" || role === "CLIENT") return { ...row };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (/paise|amount|retainer|revenue|billed|collected|balance|price/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}

// --- Client own-invoice + Pay command contract (no real payment) ----------
export interface ClientInvoiceRef {
  id: string;
  tenantId: string;
  state: InvoiceState;
  totalPaise: number;
  paidPaise: number;
}

export function canClientViewInvoice(clientTenantId: string | null, invoice: ClientInvoiceRef): boolean {
  return clientTenantId != null && invoice.tenantId === clientTenantId && invoice.state !== "DRAFT";
}

export type PayCommand =
  | {
      ok: true;
      type: "PAY_INVOICE";
      invoiceId: string;
      amountPaise: number;
      currency: "INR";
      /** Honest state: no provider is connected, so this command cannot move
       *  money until Super Admin connects one. It is a contract, not a charge. */
      execution: "NOT_CONNECTED_NO_REAL_PAYMENT";
    }
  | { ok: false; reason: string };

export function buildClientPayCommand(clientTenantId: string | null, invoice: ClientInvoiceRef): PayCommand {
  if (!canClientViewInvoice(clientTenantId, invoice)) {
    return { ok: false, reason: "DENIED — invoice is not this client's issued invoice." };
  }
  assertPaise(invoice.totalPaise, "totalPaise");
  assertPaise(invoice.paidPaise, "paidPaise");
  const balancePaise = invoice.totalPaise - invoice.paidPaise;
  if (invoice.state === "PAID" || invoice.state === "VOID" || balancePaise <= 0) {
    return { ok: false, reason: `Invoice is ${invoice.state} with no balance due; nothing to pay.` };
  }
  return {
    ok: true, type: "PAY_INVOICE", invoiceId: invoice.id,
    amountPaise: balancePaise, currency: "INR",
    execution: "NOT_CONNECTED_NO_REAL_PAYMENT",
  };
}
