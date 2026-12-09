// R26-D retainer economics (suggestion 1, cluster 7, D-20):
// Retainer(amountPaise,billingCycle,status,start/end,nextInvoiceAt,
// + R38-B contractedHoursPerCycle/rollover columns) +
// Invoice(retainerId) + CostEntry(tenantId,amountPaise,incurredAt).
// No rate card/scope fields — unknown/not-configured, never invented.
// Money is integer paise; burn-down here is COST burn vs retainer
// value (margin), explicitly not hours burn-down (CostEntry has no
// hours, so hours burn stays unknown even when hours are contracted).
import { advanceBillingDate, type BillingCycle } from "./operable-finance";

export interface RetainerLike {
  id: string; tenantId: string; amountPaise: number; billingCycle: BillingCycle;
  status: string; startDate: string; endDate?: string | null; nextInvoiceAt?: string | null;
  /** R38-B persisted terms; null/absent = not contracted/configured. */
  contractedHoursPerCycle?: number | null;
  rolloverCarryUnused?: boolean | null;
  rolloverCapPaise?: number | null;
  rolloverExpiresAfterCycles?: number | null;
}
export interface RetainerInvoiceLike {
  retainerId?: string | null; periodKey?: string | null; status: string;
  totalPaise: number; dueDate: string;
}
export interface CostLike { tenantId: string | null; amountPaise: number; incurredAt: string }

export const periodKeyFor = (retainerId: string, periodStartIso: string): string =>
  `${retainerId}:${periodStartIso.slice(0, 10)}`;

/** Catch-up plan: every missed period from nextInvoiceAt (or startDate) up
 *  to now, bounded. Idempotent: a period already invoiced (non-VOID) or
 *  already planned is skipped, so a re-run / double scheduler fire plans
 *  zero new invoices. Cap is explicit with `truncated` — never a silent
 *  cap (Rank 11). This PLANS; creation stays with the finance service in
 *  one transaction per invoice using idempotencyKey below. */
export function planRetainerCatchUp(input: {
  retainer: RetainerLike;
  existingInvoices: readonly RetainerInvoiceLike[];
  now: Date;
  maxPeriods?: number;
}): {
  plans: { periodKey: string; periodStart: string; idempotencyKey: string; amountPaise: number }[];
  skippedExisting: string[];
  truncated: boolean;
  reason?: string;
} {
  const r = input.retainer;
  const empty = { plans: [], skippedExisting: [] as string[], truncated: false };
  if (r.status !== "ACTIVE") return { ...empty, reason: `Retainer is ${r.status}; only ACTIVE generates.` };
  if (!Number.isSafeInteger(r.amountPaise) || r.amountPaise <= 0)
    return { ...empty, reason: "Retainer amount invalid; refusing to plan billing." };
  const max = input.maxPeriods ?? 24;
  const existing = new Set(input.existingInvoices
    .filter((i) => i.retainerId === r.id && i.status !== "VOID" && i.periodKey)
    .map((i) => i.periodKey as string));
  // Existing invoices without periodKey (schema: Invoice has no periodKey
  // column today — see report schema needs) cannot prove a period is
  // billed; caller must pass periodKey derived from idempotencyKey.
  let cursor = r.nextInvoiceAt ?? r.startDate;
  const plans: ReturnType<typeof planRetainerCatchUp>["plans"] = [];
  const skippedExisting: string[] = [];
  let truncated = false;
  for (let guard = 0; guard < 1000; guard++) {
    const t = Date.parse(cursor);
    if (Number.isNaN(t)) return { plans, skippedExisting, truncated, reason: "Invalid nextInvoiceAt/startDate." };
    if (t > input.now.getTime()) break;
    if (r.endDate && t > Date.parse(r.endDate)) break;
    const key = periodKeyFor(r.id, cursor);
    if (existing.has(key)) skippedExisting.push(key);
    else if (plans.length >= max) { truncated = true; break; }
    else plans.push({ periodKey: key, periodStart: new Date(t).toISOString(),
      idempotencyKey: `retainer-invoice:${key}`, amountPaise: r.amountPaise });
    if (r.billingCycle === "ONE_TIME") break;
    const next = advanceBillingDate(cursor, r.billingCycle);
    if (Date.parse(next) <= t) break; // defensive: never loop on a stuck date
    cursor = next;
  }
  return { plans, skippedExisting, truncated };
}

/** R37-C (C-10) terms law; R38-B persists terms in Retainer columns
 *  (audit detail kept). Economics reports contracted hours from the
 *  column and never invents hours burn (CostEntry carries paise). */
export interface RetainerTerms {
  contractedHoursPerCycle: number | null;
  rollover: { carryUnused: boolean; capPaise: number | null; expiresAfterCycles: number | null } | null;
  /** Derived only when hours are contracted: amount / hours, paise. */
  impliedRatePaisePerHour: number | null;
}
export function validateRetainerTerms(input: {
  amountPaise: number; billingCycle: BillingCycle;
  contractedHoursPerCycle?: number;
  rollover?: { carryUnused: boolean; capPaise?: number; expiresAfterCycles?: number };
}): RetainerTerms {
  const hours = input.contractedHoursPerCycle ?? null;
  if (hours !== null) {
    const cap = input.billingCycle === "ANNUAL" ? 8784
      : input.billingCycle === "QUARTERLY" ? 2208 : 744;
    if (!Number.isFinite(hours) || hours <= 0 || hours > cap)
      throw new Error(`contractedHoursPerCycle must be >0 and <=${cap} for ${input.billingCycle}`);
  }
  let rollover: RetainerTerms["rollover"] = null;
  if (input.rollover !== undefined) {
    const r = input.rollover;
    if (typeof r.carryUnused !== "boolean")
      throw new Error("rollover.carryUnused must be a boolean");
    if (!r.carryUnused && (r.capPaise !== undefined || r.expiresAfterCycles !== undefined))
      throw new Error("rollover cap/expiry without carryUnused is contradictory terms");
    if (r.carryUnused) {
      if (r.capPaise === undefined || !Number.isSafeInteger(r.capPaise)
        || r.capPaise <= 0 || r.capPaise > input.amountPaise)
        throw new Error("rollover.capPaise is required when carryUnused and must be 1..amountPaise (uncapped rollover is refused)");
      if (r.expiresAfterCycles === undefined || !Number.isSafeInteger(r.expiresAfterCycles)
        || r.expiresAfterCycles < 1 || r.expiresAfterCycles > 12)
        throw new Error("rollover.expiresAfterCycles is required when carryUnused, 1..12 (perpetual rollover is refused)");
    }
    rollover = {
      carryUnused: r.carryUnused,
      capPaise: r.carryUnused ? (r.capPaise as number) : null,
      expiresAfterCycles: r.carryUnused ? (r.expiresAfterCycles as number) : null,
    };
  }
  return {
    contractedHoursPerCycle: hours, rollover,
    impliedRatePaisePerHour: hours ? Math.round(input.amountPaise / hours) : null,
  };
}

export interface RetainerEconomics {
  tenantId: string;
  periodFrom: string; periodTo: string;
  retainerValuePaise: number;   // ACTIVE retainers' per-cycle value in window (see note)
  invoicedPaise: number;        // non-DRAFT/VOID retainer invoices due in window
  costPaise: number;            // CostEntry for tenant in window (overhead excluded)
  marginPaise: number;          // invoiced - cost (derived, not stored)
  costBurnPctOfInvoiced: number | null; // null when nothing invoiced — no fake 0%
  overBurn: boolean;
  contractedHours: number | null; // R38-B column; null = not contracted, not 0
  rollover: { state: "NOT_CONFIGURED" | "PERSISTED_RULE" | "CALLER_RULE_NOT_PERSISTED"; unusedPaise: number | null };
  renewal: { endDate: string | null; daysToEnd: number | null;
    risk: "UNKNOWN_NO_END_DATE" | "LOW" | "MEDIUM" | "HIGH"; reasons: string[] };
}
export function retainerEconomics(input: {
  retainer: RetainerLike;
  invoices: readonly RetainerInvoiceLike[];
  costs: readonly CostLike[];
  periodFrom: string; periodTo: string;
  now: Date;
  /** Caller-supplied rollover rule only; absent = not configured. */
  rolloverRule?: { carryUnused: boolean; capPaise?: number };
}): RetainerEconomics {
  const from = Date.parse(input.periodFrom), to = Date.parse(input.periodTo);
  const inWindow = (iso: string) => { const t = Date.parse(iso); return t >= from && t <= to; };
  const invoiced = input.invoices
    .filter((i) => i.retainerId === input.retainer.id && !["DRAFT", "VOID"].includes(i.status) && inWindow(i.dueDate))
    .reduce((s, i) => s + i.totalPaise, 0);
  const cost = input.costs
    .filter((c) => c.tenantId === input.retainer.tenantId && inWindow(c.incurredAt))
    .reduce((s, c) => s + c.amountPaise, 0);
  const unused = Math.max(0, invoiced - cost);
  const end = input.retainer.endDate ?? null;
  const daysToEnd = end ? Math.ceil((Date.parse(end) - input.now.getTime()) / 86_400_000) : null;
  const overdue = input.invoices.some((i) => i.retainerId === input.retainer.id &&
    ["OVERDUE", "UNPAID", "SENT", "PARTIALLY_PAID"].includes(i.status) &&
    Date.parse(i.dueDate) < input.now.getTime());
  const reasons: string[] = [];
  if (daysToEnd !== null && daysToEnd < 0) reasons.push("Retainer end date passed but status is not ENDED.");
  else if (daysToEnd !== null && daysToEnd <= 30) reasons.push(`Ends in ${daysToEnd} day(s).`);
  else if (daysToEnd !== null && daysToEnd <= 60) reasons.push(`Ends in ${daysToEnd} day(s).`);
  if (overdue) reasons.push("Overdue/unpaid retainer invoice outstanding.");
  if (invoiced > 0 && cost > invoiced) reasons.push("Cost burn exceeds invoiced retainer value in period (negative margin).");
  if (input.retainer.status === "PAUSED") reasons.push("Retainer is PAUSED.");
  const risk: RetainerEconomics["renewal"]["risk"] =
    daysToEnd === null && reasons.length === 0 ? "UNKNOWN_NO_END_DATE"
    : reasons.some((x) => x.includes("passed")) || (daysToEnd !== null && daysToEnd <= 30 && overdue) ? "HIGH"
    : reasons.length >= 2 || (daysToEnd !== null && daysToEnd <= 30) ? "MEDIUM"
    : reasons.length === 1 ? "MEDIUM" : "LOW";
  return {
    tenantId: input.retainer.tenantId, periodFrom: input.periodFrom, periodTo: input.periodTo,
    retainerValuePaise: input.retainer.status === "ACTIVE" ? input.retainer.amountPaise : 0,
    invoicedPaise: invoiced, costPaise: cost, marginPaise: invoiced - cost,
    costBurnPctOfInvoiced: invoiced > 0 ? Math.round((cost / invoiced) * 1000) / 10 : null,
    overBurn: invoiced > 0 && cost > invoiced,
    contractedHours: input.retainer.contractedHoursPerCycle ?? null,
    rollover: input.retainer.rolloverCarryUnused
      ? { state: "PERSISTED_RULE", unusedPaise: Math.min(unused, input.retainer.rolloverCapPaise ?? unused) }
      : input.rolloverRule?.carryUnused
        ? { state: "CALLER_RULE_NOT_PERSISTED", unusedPaise: Math.min(unused, input.rolloverRule.capPaise ?? unused) }
        : { state: "NOT_CONFIGURED", unusedPaise: null },
    renewal: { endDate: end, daysToEnd, risk, reasons },
  };
}
