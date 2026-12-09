// R26-D dunning job runner logic (Rank 11 "dunning pure-only", cluster 7):
// plans/executes Day 0/3/7/14/30 steps with quiet-hours deferral, freeze
// states, human gates and dedupe. No sender connected => intents are
// SETUP_PENDING, never "sent". Day 14/30 automation only creates an
// approval-task intent; it never pauses work / holds reports itself.
import { dueDunningStep, evaluateDunningStep } from "../finance/invoice";
import { nextDeliveryWindowStart, withinDeliveryWindow } from "../notifications/routing";

export interface DunningInvoice {
  id: string; tenantId: string; status: string; dueDate: string;
  balancePaise: number; sentDunningDays: readonly number[];
}
export type DunningOutcome =
  | { invoiceId: string; action: "SEND_REMINDER"; day: number; dedupeKey: string; deliverAt: string }
  | { invoiceId: string; action: "DEFER_QUIET_HOURS"; day: number; dedupeKey: string; deliverAt: string }
  | { invoiceId: string; action: "CREATE_HUMAN_APPROVAL_TASK"; day: number; dedupeKey: string; reason: string }
  | { invoiceId: string; action: "SETUP_PENDING"; day: number; dedupeKey: string; reason: string }
  | { invoiceId: string; action: "SKIP"; reason: string };

const FROZEN = new Set(["PAID", "VOID", "DRAFT", "DISPUTED"]);
export function planDunning(input: {
  invoices: readonly DunningInvoice[];
  now: Date;
  clientTimeZone?: string;
  /** True only when a real outbound provider is connected by Super Admin. */
  senderConnected: boolean;
  humanApprovals?: Readonly<Record<string, string>>; // invoiceId -> approverId
}): DunningOutcome[] {
  return input.invoices.map((inv) => {
    if (FROZEN.has(inv.status)) return { invoiceId: inv.id, action: "SKIP" as const,
      reason: `Invoice is ${inv.status}; dunning frozen (disputed/paid/void/draft never chased).` };
    if (!Number.isSafeInteger(inv.balancePaise) || inv.balancePaise <= 0)
      return { invoiceId: inv.id, action: "SKIP" as const, reason: "No positive balance; nothing to chase." };
    const daysOverdue = Math.floor((input.now.getTime() - Date.parse(inv.dueDate)) / 86_400_000);
    if (Number.isNaN(daysOverdue) || daysOverdue < 0)
      return { invoiceId: inv.id, action: "SKIP" as const, reason: "Not yet due (or invalid due date)." };
    const step = dueDunningStep(daysOverdue, inv.sentDunningDays);
    if (!step) return { invoiceId: inv.id, action: "SKIP" as const,
      reason: "No unsent dunning step due (already sent steps are never repeated)." };
    const dedupeKey = `dunning:${inv.id}:${step.day}`;
    const verdict = evaluateDunningStep(step, {
      humanApproverId: input.humanApprovals?.[inv.id] ?? null,
      invoiceState: inv.status as never,
    });
    if (!verdict.canExecute) return { invoiceId: inv.id, action: "CREATE_HUMAN_APPROVAL_TASK" as const,
      day: step.day, dedupeKey, reason: verdict.reason };
    if (!input.senderConnected) return { invoiceId: inv.id, action: "SETUP_PENDING" as const,
      day: step.day, dedupeKey,
      reason: "No email/WhatsApp sender connected; reminder NOT sent and not recorded as sent." };
    if (!withinDeliveryWindow("CLIENT", input.now, input.clientTimeZone))
      return { invoiceId: inv.id, action: "DEFER_QUIET_HOURS" as const, day: step.day, dedupeKey,
        deliverAt: nextDeliveryWindowStart("CLIENT", input.now, input.clientTimeZone).toISOString() };
    return { invoiceId: inv.id, action: "SEND_REMINDER" as const, day: step.day, dedupeKey,
      deliverAt: input.now.toISOString() };
  });
}

/** Execute SEND_REMINDER outcomes via an injected sender (fake in tests).
 *  A sender throw is a retryable failure, never recorded as sent; the
 *  caller persists DunningEvent only for `sent` (unique invoiceId+day in
 *  schema makes a replay a no-op). */
export async function executeDunningPlan(
  plan: readonly DunningOutcome[],
  sender: ((o: Extract<DunningOutcome, { action: "SEND_REMINDER" }>) => Promise<void>) | null,
): Promise<{ sent: string[]; failed: { dedupeKey: string; error: string }[]; notSent: string[] }> {
  const sent: string[] = [], failed: { dedupeKey: string; error: string }[] = [], notSent: string[] = [];
  for (const o of plan) {
    if (o.action !== "SEND_REMINDER") { notSent.push(o.invoiceId); continue; }
    if (!sender) { notSent.push(o.invoiceId); continue; }
    try { await sender(o); sent.push(o.dedupeKey); }
    catch (err) { failed.push({ dedupeKey: o.dedupeKey, error: err instanceof Error ? err.message : String(err) }); }
  }
  return { sent, failed, notSent };
}
