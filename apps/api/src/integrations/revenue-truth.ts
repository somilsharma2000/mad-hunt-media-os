// R26-B (R25F-01; run25h cluster 10): revenue/lead-truth connector
// slots. The 6 types below are now in the DB ConnectionType enum, but
// every adapter is an honest NOT_CONNECTED stub: no OAuth credentials,
// no platform call, no fake sync. packages/shared CONNECTION_TYPES is
// outside Team B files — coordinator extends it; until then this is
// the extended registry (same pattern as work/craft-registry).
import { syncStubResult, type SyncStubResult } from "./integration-health";

export const REVENUE_TRUTH_CONNECTION_TYPES = [
  { type: "GOOGLE_BUSINESS_PROFILE", label: "Google Business Profile", truthFor: "local calls/directions/reviews (clinic, gym, local service)" },
  { type: "SEARCH_CONSOLE", label: "Google Search Console", truthFor: "SEO queries/pages" },
  { type: "INSTAGRAM", label: "Instagram", truthFor: "organic/shop surface (separate from Meta ads)" },
  { type: "WEBSITE", label: "Website / CMS", truthFor: "landing/CMS pages" },
  { type: "STORE_ORDERS", label: "Store orders (Shopify/WooCommerce)", truthFor: "e-commerce revenue truth — without it ROAS is ads self-report" },
  { type: "CRM_ADMISSIONS", label: "CRM admissions (counsellor CRM)", truthFor: "education enquiry→admission truth, aggregate only" },
] as const;
export type RevenueTruthConnectionType =
  (typeof REVENUE_TRUTH_CONNECTION_TYPES)[number]["type"];

export interface RevenueTruthAdapter {
  type: RevenueTruthConnectionType;
  state: "NOT_CONNECTED";
  sync(): SyncStubResult;
}

export const REVENUE_TRUTH_ADAPTERS: Record<RevenueTruthConnectionType, RevenueTruthAdapter> =
  Object.fromEntries(REVENUE_TRUTH_CONNECTION_TYPES.map(({ type }) => [type, {
    type, state: "NOT_CONNECTED" as const, sync: () => syncStubResult(type),
  }])) as Record<RevenueTruthConnectionType, RevenueTruthAdapter>;

// --- Reconciliation slot design ------------------------------------------
// A run compares a truth source against a self-report (store vs ads,
// CRM admissions vs ads, GBP vs call tracking). Variance is computed
// ONLY when both sides are connected with real values; otherwise the
// run stays NOT_CONNECTED/PENDING and carries no numbers.
export interface ReconciliationInput {
  kind: "STORE_VS_ADS" | "CRM_ADMISSIONS_VS_ADS" | "GBP_VS_CALLS" | "OTHER";
  leftConnected: boolean;
  rightConnected: boolean;
  leftValuePaise?: bigint | null;
  rightValuePaise?: bigint | null;
  thresholdPct?: number;
}
export interface ReconciliationResult {
  status: "NOT_CONNECTED" | "PENDING" | "OK" | "VARIANCE_FLAGGED";
  variancePct: number | null;
  note: string;
}

export function evaluateReconciliation(input: ReconciliationInput): ReconciliationResult {
  const threshold = input.thresholdPct ?? 10;
  if (!input.leftConnected || !input.rightConnected) {
    return { status: "NOT_CONNECTED", variancePct: null,
      note: "A truth source is not connected — no variance computed, no figure presented as reconciled." };
  }
  if (input.leftValuePaise == null || input.rightValuePaise == null) {
    return { status: "PENDING", variancePct: null,
      note: "Connected but values not yet synced for the period." };
  }
  const left = Number(input.leftValuePaise);
  const right = Number(input.rightValuePaise);
  if (left === 0 && right === 0) return { status: "OK", variancePct: 0, note: "Both sources report zero." };
  const base = Math.max(Math.abs(left), Math.abs(right));
  const variancePct = Math.round((Math.abs(left - right) / base) * 10000) / 100;
  return variancePct > threshold
    ? { status: "VARIANCE_FLAGGED", variancePct, note: `Variance ${variancePct}% exceeds ${threshold}% threshold — label the mismatch, do not blend.` }
    : { status: "OK", variancePct, note: `Variance ${variancePct}% within ${threshold}% threshold.` };
}
