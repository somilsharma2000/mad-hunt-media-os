// R26-D money safety net (synthesis Rank 4/11, cluster 7, suggestion 4):
// scheduled reconciliation flagging provider-settled-but-unrecorded money.
// PURE + injected provider. This module NEVER settles, credits or marks an
// invoice paid: it only produces flags (dedupe-keyed intents for a human /
// outbox row) so a lost webhook can never again be silent money loss, and
// a reconciliation bug can never invent money either. Settlement stays in
// razorpay-settlement.ts behind verified webhook / human action.
export interface ProviderSettlement {
  providerPaymentId: string;
  amountPaise: number;
  currency: string;
  status: string; // provider vocabulary, e.g. captured/settled/refunded/failed
  settledAt?: string;
  invoiceRef?: string | null; // provider order/notes ref if present
}
export interface RecordedPayment {
  providerPaymentId: string | null;
  invoiceId: string;
  tenantId: string;
  amountPaise: number;
  currency: string;
  status: string; // PaymentStatus
  refundedPaise?: number;
}
export type ReconciliationFlagKind =
  | "SETTLED_UNRECORDED"      // provider has captured money, we have no row
  | "AMOUNT_MISMATCH"
  | "CURRENCY_MISMATCH"
  | "STATUS_MISMATCH"         // e.g. provider refunded, we still CAPTURED
  | "RECORDED_NOT_AT_PROVIDER"// we captured, provider window has no such id
  | "DUPLICATE_PROVIDER_ROW"
  | "INVALID_PROVIDER_ROW";
export interface ReconciliationFlag {
  kind: ReconciliationFlagKind;
  providerPaymentId: string;
  dedupeKey: string; // stable across runs: re-flagging is a no-op upsert
  severity: "CRITICAL" | "HIGH" | "MEDIUM";
  detail: string;
  providerAmountPaise?: number;
  recordedAmountPaise?: number;
  invoiceId?: string;
  tenantId?: string;
  action: "HUMAN_REVIEW_NEVER_AUTO_SETTLE";
}
export interface ReconciliationResult {
  status: "COMPLETE" | "INCOMPLETE_PROVIDER_TRUNCATED" | "PROVIDER_UNAVAILABLE";
  flags: ReconciliationFlag[];
  matched: number;
  providerRows: number;
  recordedRows: number;
  windowFrom: string;
  windowTo: string;
  error?: string;
  /** Honesty: flags are findings, not fixes. Nothing was settled. */
  settledByThisRun: 0;
}
const CAPTURED_PROVIDER = new Set(["captured", "settled", "paid", "success"]);
const REFUNDED_PROVIDER = new Set(["refunded", "partially_refunded"]);
const flag = (f: Omit<ReconciliationFlag, "dedupeKey" | "action">): ReconciliationFlag => ({
  ...f,
  dedupeKey: `recon:${f.kind}:${f.providerPaymentId}`,
  action: "HUMAN_REVIEW_NEVER_AUTO_SETTLE",
});

export function reconcileSettlements(input: {
  provider: readonly ProviderSettlement[];
  recorded: readonly RecordedPayment[];
  windowFrom: string;
  windowTo: string;
  /** Provider said the list was capped/paginated short. Then absence from
   *  the list proves nothing: RECORDED_NOT_AT_PROVIDER is suppressed. */
  providerTruncated?: boolean;
}): ReconciliationResult {
  const flags: ReconciliationFlag[] = [];
  const recordedById = new Map<string, RecordedPayment>();
  for (const r of input.recorded) if (r.providerPaymentId) recordedById.set(r.providerPaymentId, r);
  const seenProvider = new Set<string>();
  let matched = 0;

  for (const p of input.provider) {
    const id = (p.providerPaymentId ?? "").trim();
    if (!id || !Number.isSafeInteger(p.amountPaise) || p.amountPaise < 0 || !p.currency) {
      flags.push(flag({ kind: "INVALID_PROVIDER_ROW", providerPaymentId: id || "(missing)",
        severity: "HIGH", detail: "Provider row missing id/valid amount/currency; not matched, not settled." }));
      continue;
    }
    if (seenProvider.has(id)) {
      flags.push(flag({ kind: "DUPLICATE_PROVIDER_ROW", providerPaymentId: id, severity: "MEDIUM",
        detail: "Provider returned the same payment id twice in one window; counted once.",
        providerAmountPaise: p.amountPaise }));
      continue;
    }
    seenProvider.add(id);
    const status = p.status.toLowerCase();
    const rec = recordedById.get(id);
    if (!rec) {
      // Only captured/settled money missing locally is the Rank-4 shape.
      // A provider-side failed/authorized row needs no local Payment row.
      if (CAPTURED_PROVIDER.has(status) || REFUNDED_PROVIDER.has(status)) {
        flags.push(flag({ kind: "SETTLED_UNRECORDED", providerPaymentId: id, severity: "CRITICAL",
          detail: `Provider reports ${status} money with no local Payment row (lost/dropped webhook shape). Flagged for human review; NOT auto-settled.`,
          providerAmountPaise: p.amountPaise }));
      }
      continue;
    }
    let ok = true;
    if (rec.amountPaise !== p.amountPaise) {
      ok = false;
      flags.push(flag({ kind: "AMOUNT_MISMATCH", providerPaymentId: id, severity: "CRITICAL",
        detail: "Provider amount differs from recorded Payment amount; neither side overwritten.",
        providerAmountPaise: p.amountPaise, recordedAmountPaise: rec.amountPaise,
        invoiceId: rec.invoiceId, tenantId: rec.tenantId }));
    }
    if (rec.currency !== p.currency) {
      ok = false;
      flags.push(flag({ kind: "CURRENCY_MISMATCH", providerPaymentId: id, severity: "CRITICAL",
        detail: `Provider currency ${p.currency} != recorded ${rec.currency}.`,
        invoiceId: rec.invoiceId, tenantId: rec.tenantId }));
    }
    const recCaptured = rec.status === "CAPTURED" || rec.status === "PARTIALLY_REFUNDED";
    if ((REFUNDED_PROVIDER.has(status) && rec.status === "CAPTURED" && !(rec.refundedPaise ?? 0)) ||
        (CAPTURED_PROVIDER.has(status) && !recCaptured && rec.status !== "REFUNDED")) {
      ok = false;
      flags.push(flag({ kind: "STATUS_MISMATCH", providerPaymentId: id, severity: "HIGH",
        detail: `Provider status ${status} vs recorded ${rec.status}; human review, no auto-transition.`,
        invoiceId: rec.invoiceId, tenantId: rec.tenantId }));
    }
    if (ok) matched += 1;
  }

  if (!input.providerTruncated) {
    for (const r of input.recorded) {
      if (!r.providerPaymentId) continue; // manual/offline payment: not provider's to confirm
      if ((r.status === "CAPTURED" || r.status === "PARTIALLY_REFUNDED") && !seenProvider.has(r.providerPaymentId)) {
        flags.push(flag({ kind: "RECORDED_NOT_AT_PROVIDER", providerPaymentId: r.providerPaymentId,
          severity: "HIGH", detail: "Locally captured payment absent from provider window; verify window/provider before doubting either side.",
          recordedAmountPaise: r.amountPaise, invoiceId: r.invoiceId, tenantId: r.tenantId }));
      }
    }
  }
  return {
    status: input.providerTruncated ? "INCOMPLETE_PROVIDER_TRUNCATED" : "COMPLETE",
    flags, matched, providerRows: input.provider.length, recordedRows: input.recorded.length,
    windowFrom: input.windowFrom, windowTo: input.windowTo, settledByThisRun: 0,
  };
}

/** Injected provider port. Real Razorpay list/settlements adapter is
 *  setup-pending (credentials external); tests use a fake. A provider
 *  failure yields PROVIDER_UNAVAILABLE with zero flags — never a clean
 *  "all matched" lie. */
export interface SettlementProvider {
  listSettlements(window: { from: string; to: string }):
    Promise<{ rows: ProviderSettlement[]; truncated?: boolean }>;
}
export async function runReconciliationJob(input: {
  provider: SettlementProvider | null;
  recorded: readonly RecordedPayment[];
  windowFrom: string;
  windowTo: string;
}): Promise<ReconciliationResult> {
  const base = { flags: [], matched: 0, providerRows: 0, recordedRows: input.recorded.length,
    windowFrom: input.windowFrom, windowTo: input.windowTo, settledByThisRun: 0 as const };
  if (!input.provider) {
    return { ...base, status: "PROVIDER_UNAVAILABLE",
      error: "SETUP_PENDING: no settlement provider connected; reconciliation did not run and proves nothing." };
  }
  try {
    const { rows, truncated } = await input.provider.listSettlements({ from: input.windowFrom, to: input.windowTo });
    return reconcileSettlements({ provider: rows, recorded: input.recorded,
      windowFrom: input.windowFrom, windowTo: input.windowTo, providerTruncated: truncated });
  } catch (err) {
    return { ...base, status: "PROVIDER_UNAVAILABLE",
      error: `Provider fetch failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}
