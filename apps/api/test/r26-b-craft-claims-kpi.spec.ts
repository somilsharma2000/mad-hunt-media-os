// R26-B: claims gate, KPI mixing, competitor projection, multi-type,
// revenue-truth stubs/reconciliation, identifiable-data guardrail.
import { claimGateProblems, effectiveClaimStatus, type ClaimInput } from "../src/craft/claims";
import {
  competitorObservationProblems, projectCompetitorForClient,
} from "../src/craft/competitor";
import { identifiableDataProblems } from "../src/craft/identifiable-data";
import {
  NICHE_KPI_TEMPLATES, kpiEntryProblems, kpiReportSetProblems,
} from "../src/craft/niche-kpi";
import {
  REVENUE_TRUTH_ADAPTERS, evaluateReconciliation,
} from "../src/integrations/revenue-truth";
import {
  CRAFT_BY_SLUG, CRAFT_PERSISTENCE, canOpenCraftDashboard, craftEntitiesFor,
  memberCraftTypes,
} from "../src/work/craft-registry";
import { MISSING_CONNECTION_TYPES } from "../src/integrations/integration-health";

const NOW = new Date("2026-12-09T00:00:00.000Z");
const FUTURE = new Date("2027-01-09T00:00:00.000Z");
const claim = (over: Partial<ClaimInput> = {}): ClaimInput => ({
  tenantId: "t1", claimType: "TREATMENT", claimText: "Laser treatment for acne scars",
  evidenceUrl: "https://example.com/study", disclaimer: "Results vary by individual.",
  expiresAt: FUTURE, makerId: "maker-1", ownerId: "owner-1", secondReviewerId: "reviewer-1",
  ...over,
});

describe("claims gate (R25F-04)", () => {
  it("full gate passes for clinic/gym/education/ecom-price claim types", () => {
    for (const claimType of ["TREATMENT", "TRANSFORMATION", "RESULTS_PLACEMENT", "PRICE_OFFER", "STARTING_PRICE"] as const) {
      expect(claimGateProblems(claim({ claimType }), NOW)).toEqual([]);
    }
  });
  it("rejects missing evidence, disclaimer, expiry, second reviewer", () => {
    expect(claimGateProblems(claim({ evidenceUrl: null, evidenceNote: null }), NOW).join()).toMatch(/evidence/);
    expect(claimGateProblems(claim({ disclaimer: null }), NOW).join()).toMatch(/disclaimer/);
    expect(claimGateProblems(claim({ expiresAt: NOW }), NOW).join()).toMatch(/expired/);
    expect(claimGateProblems(claim({ secondReviewerId: null }), NOW).join()).toMatch(/second reviewer/);
  });
  it("second reviewer must differ from maker AND owner", () => {
    expect(claimGateProblems(claim({ secondReviewerId: "maker-1" }), NOW).join()).toMatch(/differ from the maker/);
    expect(claimGateProblems(claim({ secondReviewerId: "owner-1" }), NOW).join()).toMatch(/differ from the owner/);
  });
  it("approved claim past expiry reads EXPIRED", () => {
    expect(effectiveClaimStatus(claim({ status: "APPROVED", expiresAt: NOW }), NOW)).toBe("EXPIRED");
  });
  it("identifiable data in claim text/evidence is rejected", () => {
    expect(claimGateProblems(claim({ claimText: "Patient call 98765 43210 cured" }), NOW).join())
      .toMatch(/phone number/);
    expect(identifiableDataProblems({ patientName: "X", nested: { studentId: "1" } }).length).toBe(2);
    expect(identifiableDataProblems({ aggregateCount: 42, note: "42 admissions in cohort" })).toEqual([]);
  });
});

describe("competitor manual-only + projection (R25F-02)", () => {
  const obs = {
    tenantId: "t1", competitorId: "c1", source: "MANUAL_PUBLIC_PAGE",
    sourceLabel: "their public pricing page", observedAt: NOW, summary: "Plan at shelf price",
    pricePaise: 99900,
  };
  it("manual dated observation passes; scraping/estimates/future rejected", () => {
    expect(competitorObservationProblems(obs, NOW)).toEqual([]);
    expect(competitorObservationProblems({ ...obs, source: "SCRAPED" }, NOW).join()).toMatch(/manual/);
    expect(competitorObservationProblems({ ...obs, estimatedTraffic: 1000 }, NOW).join()).toMatch(/forbidden/);
    expect(competitorObservationProblems({ ...obs, observedAt: FUTURE }, NOW).join()).toMatch(/future/);
    expect(competitorObservationProblems({ ...obs, sourceLabel: "" }, NOW).join()).toMatch(/sourceLabel/);
  });
  it("client projection: opt-in both levels, unexpired, internal fields stripped", () => {
    const competitor = { id: "c1", name: "Rival", internalNotes: "secret strategy", clientVisible: true };
    const rows = [
      { id: "o1", source: "MANUAL_PUBLIC_PAGE", sourceLabel: "pricing page", observedAt: NOW,
        summary: "visible", pricePaise: 99900, clientVisible: true, observedById: "staff-1" },
      { id: "o2", source: "MANUAL_OTHER", sourceLabel: "x", observedAt: NOW,
        summary: "hidden", clientVisible: false },
      { id: "o3", source: "MANUAL_OTHER", sourceLabel: "x", observedAt: NOW,
        summary: "expired", clientVisible: true, expiresAt: NOW },
    ];
    const projected = projectCompetitorForClient(competitor, rows, NOW)!;
    expect(projected.observations).toHaveLength(1);
    expect(JSON.stringify(projected)).not.toMatch(/secret|staff-1|hidden|expired/);
    expect(projected.observations[0].label).toMatch(/Manual observation.*not measured or scraped/);
    expect(projectCompetitorForClient({ ...competitor, clientVisible: false }, rows, NOW)).toBeNull();
  });
});

describe("niche KPI templates + mixing law (R25F-03/10)", () => {
  it("registry has the 5 run25f types with slots", () => {
    expect(Object.keys(NICHE_KPI_TEMPLATES).sort()).toEqual([
      "CLINIC_HEALTHCARE", "COACHING_EDUCATION", "ECOMMERCE", "GYM_FITNESS", "LOCAL_SERVICE",
    ]);
    expect(NICHE_KPI_TEMPLATES.ECOMMERCE.map((x) => x.slot)).toContain("roas");
    expect(NICHE_KPI_TEMPLATES.COACHING_EDUCATION.map((x) => x.slot)).toContain("admissions");
  });
  it("ads self-report cannot fill a store-truth slot", () => {
    expect(kpiEntryProblems({ niche: "ECOMMERCE", slot: "revenue",
      sourceKind: "ADS_PLATFORM", sourceLabel: "Meta reported" }).join()).toMatch(/required source/);
    expect(kpiEntryProblems({ niche: "ECOMMERCE", slot: "revenue",
      sourceKind: "STORE", sourceLabel: "Store orders" })).toEqual([]);
  });
  it("lagged + derived slots need cohort / attribution labels", () => {
    expect(kpiEntryProblems({ niche: "COACHING_EDUCATION", slot: "admissions",
      sourceKind: "CLIENT_REPORTED_AGGREGATE", sourceLabel: "Client-reported" }).join())
      .toMatch(/cohort/);
    expect(kpiEntryProblems({ niche: "ECOMMERCE", slot: "roas",
      sourceKind: "DERIVED", sourceLabel: "Store/ads" }).join()).toMatch(/attribution/);
  });
  it("mixing unlabelled sources in a report set is rejected", () => {
    const mixed = [
      { niche: "GYM_FITNESS" as const, slot: "trial_bookings",
        sourceKind: "FORM_AGGREGATE" as const, sourceLabel: "Lead forms" },
      { niche: "GYM_FITNESS" as const, slot: "memberships_sold",
        sourceKind: "CLIENT_REPORTED_AGGREGATE" as const, sourceLabel: null, cohortLabel: "Nov trials" },
    ];
    expect(kpiReportSetProblems(mixed).join()).toMatch(/unlabelled/);
    const labelled = mixed.map((e) => ({ ...e, sourceLabel: e.sourceLabel ?? "Client-reported aggregate" }));
    expect(kpiReportSetProblems(labelled)).toEqual([]);
  });
});

describe("multi-type member + FINANCE_OPS/Support routes (Rank 7)", () => {
  it("content+shoot member opens both dashboards, one login", () => {
    const member = { specialistTypes: ["CONTENT", "SHOOT"], specialistType: "CONTENT" };
    expect(memberCraftTypes(member)).toEqual(["CONTENT", "SHOOT"]);
    expect(canOpenCraftDashboard(member, "SHOOT")).toBe(true);
    expect(canOpenCraftDashboard(member, "ADS")).toBe(false);
  });
  it("FINANCE_OPS is DB-persistable now; support + finance-ops slugs exist", () => {
    expect(CRAFT_PERSISTENCE.FINANCE_OPS).toBe("DB_ENUM");
    expect(CRAFT_BY_SLUG.support).toBe("SUPPORT");
    expect(CRAFT_BY_SLUG["finance-ops"]).toBe("FINANCE_OPS");
    expect(craftEntitiesFor("SEO").find((e) => e.kind === "keyword")?.persistence).toBe("EXISTING_TABLE");
  });
});

describe("revenue/lead-truth connectors + reconciliation (R25F-01)", () => {
  it("6 new types are honest NOT_CONNECTED stubs", () => {
    expect(Object.keys(REVENUE_TRUTH_ADAPTERS).sort()).toEqual([
      "CRM_ADMISSIONS", "GOOGLE_BUSINESS_PROFILE", "INSTAGRAM",
      "SEARCH_CONSOLE", "STORE_ORDERS", "WEBSITE",
    ]);
    for (const a of Object.values(REVENUE_TRUTH_ADAPTERS)) {
      expect(a.state).toBe("NOT_CONNECTED");
      expect(a.sync()).toMatchObject({ status: "NOT_CONNECTED", synced: false, recordsSynced: 0 });
    }
    expect(MISSING_CONNECTION_TYPES.every((c) => c.persistence === "DB_ENUM_ADAPTER_STUB")).toBe(true);
  });
  it("reconciliation computes nothing until both sources connect", () => {
    expect(evaluateReconciliation({ kind: "STORE_VS_ADS", leftConnected: false,
      rightConnected: true, leftValuePaise: 100n, rightValuePaise: 100n }))
      .toMatchObject({ status: "NOT_CONNECTED", variancePct: null });
    expect(evaluateReconciliation({ kind: "STORE_VS_ADS", leftConnected: true,
      rightConnected: true })).toMatchObject({ status: "PENDING", variancePct: null });
    expect(evaluateReconciliation({ kind: "STORE_VS_ADS", leftConnected: true,
      rightConnected: true, leftValuePaise: 10000n, rightValuePaise: 8000n }).status)
      .toBe("VARIANCE_FLAGGED");
    expect(evaluateReconciliation({ kind: "STORE_VS_ADS", leftConnected: true,
      rightConnected: true, leftValuePaise: 10000n, rightValuePaise: 9500n }).status).toBe("OK");
  });
});
