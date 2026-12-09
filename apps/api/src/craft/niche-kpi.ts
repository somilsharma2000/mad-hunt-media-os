// R26-B (R25F-03, R25F-10; run25h cluster 8): typed niche KPI template
// registry for the 5 run25f client types. Slots + required source are
// copied from run25f fixtures/client-type-templates.json — no values.
// Law: a KPI entry must carry its source kind + label; client-reported
// stages stay labelled client-reported; lagged outcomes need a
// cohort/lag label; mixing sources without labels is rejected.

export type KpiSourceKind =
  | "STORE" | "ADS_PLATFORM" | "GA4" | "GBP" | "CALL_TRACKING"
  | "FORM_AGGREGATE" | "WHATSAPP_AGGREGATE" | "CLIENT_REPORTED_AGGREGATE"
  | "DERIVED";

export interface KpiSlot {
  slot: string;
  requiredSource: string;
  allowedSourceKinds: readonly KpiSourceKind[];
  /** Outcome lags the enquiry/order period — cohort label mandatory. */
  lagged: boolean;
  /** Derived ratio — attribution window label mandatory. */
  derived?: boolean;
}

export type KpiNiche =
  | "ECOMMERCE" | "CLINIC_HEALTHCARE" | "GYM_FITNESS"
  | "COACHING_EDUCATION" | "LOCAL_SERVICE";

const s = (slot: string, requiredSource: string,
  allowedSourceKinds: KpiSourceKind[], lagged = false, derived = false): KpiSlot =>
  ({ slot, requiredSource, allowedSourceKinds, lagged, derived });

export const NICHE_KPI_TEMPLATES: Record<KpiNiche, readonly KpiSlot[]> = {
  ECOMMERCE: [
    s("orders", "store", ["STORE"]),
    s("revenue", "store", ["STORE"]),
    s("conversion_rate", "GA4+store", ["DERIVED"], false, true),
    s("aov", "store", ["DERIVED"], false, true),
    s("roas", "store revenue / ad spend, attribution window labelled", ["DERIVED"], false, true),
    s("cac", "ad spend / new customers (store)", ["DERIVED"], false, true),
    s("return_rate", "store, client-reported until connected", ["STORE", "CLIENT_REPORTED_AGGREGATE"], true),
  ],
  CLINIC_HEALTHCARE: [
    s("calls", "GBP/call tracking", ["GBP", "CALL_TRACKING"]),
    s("direction_requests", "GBP", ["GBP"]),
    s("appointment_requests", "booking/WhatsApp aggregate", ["WHATSAPP_AGGREGATE", "FORM_AGGREGATE"]),
    s("cost_per_enquiry", "ad spend / enquiries", ["DERIVED"], false, true),
    s("enquiry_to_visit_rate", "client-reported aggregate only", ["CLIENT_REPORTED_AGGREGATE"], true),
  ],
  GYM_FITNESS: [
    s("trial_bookings", "form/WhatsApp aggregate", ["FORM_AGGREGATE", "WHATSAPP_AGGREGATE"]),
    s("trial_showups", "client-reported aggregate", ["CLIENT_REPORTED_AGGREGATE"], true),
    s("memberships_sold", "client-reported aggregate", ["CLIENT_REPORTED_AGGREGATE"], true),
    s("cost_per_trial", "ad spend / trial bookings", ["DERIVED"], false, true),
  ],
  COACHING_EDUCATION: [
    s("enquiries", "forms/ads aggregate", ["FORM_AGGREGATE", "ADS_PLATFORM"]),
    s("counselling_booked", "client-reported aggregate", ["CLIENT_REPORTED_AGGREGATE"], true),
    s("admissions", "client-reported aggregate, lag-labelled", ["CLIENT_REPORTED_AGGREGATE"], true),
    s("cost_per_enquiry", "ad spend / enquiries", ["DERIVED"], false, true),
    s("batch_fill_rate", "client-reported aggregate", ["CLIENT_REPORTED_AGGREGATE"], true),
  ],
  LOCAL_SERVICE: [
    s("calls", "GBP/call tracking", ["GBP", "CALL_TRACKING"]),
    s("quote_requests", "WhatsApp/form aggregate", ["WHATSAPP_AGGREGATE", "FORM_AGGREGATE"]),
    s("jobs_booked", "client-reported aggregate", ["CLIENT_REPORTED_AGGREGATE"], true),
    s("cost_per_lead", "ad spend / leads", ["DERIVED"], false, true),
    s("review_rating_and_count", "GBP, dated snapshot", ["GBP"]),
  ],
};

export interface KpiEntry {
  niche: KpiNiche;
  slot: string;
  sourceKind?: KpiSourceKind | null;
  sourceLabel?: string | null;
  cohortLabel?: string | null;
  attributionWindow?: string | null;
}

export function kpiEntryProblems(entry: KpiEntry): string[] {
  const template = NICHE_KPI_TEMPLATES[entry.niche];
  if (!template) return [`unknown niche "${entry.niche}" — no KPI template`];
  const slot = template.find((t) => t.slot === entry.slot);
  if (!slot) return [`"${entry.slot}" is not a ${entry.niche} KPI slot`];
  const problems: string[] = [];
  if (!entry.sourceKind) {
    problems.push(`${entry.slot}: sourceKind is required (required source: ${slot.requiredSource})`);
  } else if (!slot.allowedSourceKinds.includes(entry.sourceKind)) {
    problems.push(
      `${entry.slot}: source ${entry.sourceKind} is not the required source (${slot.requiredSource}); ` +
      `allowed: ${slot.allowedSourceKinds.join(", ")}`);
  }
  if (!entry.sourceLabel?.trim()) {
    problems.push(`${entry.slot}: sourceLabel is required — unlabelled figures must not enter a report`);
  }
  if (slot.lagged && !entry.cohortLabel?.trim()) {
    problems.push(`${entry.slot}: cohort/lag label is required (outcome lags the period; unlabelled = misattribution)`);
  }
  if (slot.derived && !entry.attributionWindow?.trim()) {
    problems.push(`${entry.slot}: attribution window label is required for a derived ratio`);
  }
  return problems;
}

/** A report set mixing source kinds is fine ONLY when every entry is
 *  labelled; any unlabelled entry in a mixed set rejects the set. */
export function kpiReportSetProblems(entries: KpiEntry[]): string[] {
  const problems = entries.flatMap(kpiEntryProblems);
  const kinds = new Set(entries.map((e) => e.sourceKind).filter(Boolean));
  if (kinds.size > 1 && entries.some((e) => !e.sourceKind || !e.sourceLabel?.trim())) {
    problems.push("mixed-source KPI set contains unlabelled entries — mixing unlabelled sources is rejected");
  }
  return problems;
}
