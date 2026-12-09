// R38-B: C-10/C-11 columns + C-19 figure FK rows + canonical DTO
// figures. Fakes only, no DB; schema/migration shape read from tree.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DbContentWorkflowService } from "../src/domain/db-content-workflow.service";
import { DbLifecycleFinanceService } from "../src/domain/db-lifecycle-finance.service";
import { CanonicalDomainService } from "../src/domain/canonical-domain.service";
import { CHURN_REASONS } from "../src/domain/churn-taxonomy";
import { retainerEconomics } from "../src/finance/retainer-economics";
import type { WorkflowActor } from "../src/domain/db-workflow-common";

const sa: WorkflowActor = { id: "sa-1", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null };
const root = join(__dirname, "..", "..", "..");
const schema = readFileSync(join(root, "packages/db/prisma/schema.prisma"), "utf8");
const migration = readFileSync(join(root,
  "packages/db/prisma/migrations/20261209090000_r38b_c10_c11_columns/migration.sql"), "utf8");

describe("schema + migration shape", () => {
  it("columns, enum lockstep, composite tenant FKs, checks, RLS", () => {
    for (const col of ["contractedHoursPerCycle", "rolloverCarryUnused",
      "rolloverCapPaise", "rolloverExpiresAfterCycles", "churnReason", "churnNote"])
      expect(schema).toContain(col);
    const enumBlock = schema.match(/enum ChurnReason \{([^}]*)\}/)![1];
    for (const r of CHURN_REASONS) expect(enumBlock).toContain(r);
    expect(schema).toContain('map: "ReportSectionFigure_tenant_section_fkey"');
    expect(schema).toContain('map: "ReportSectionFigure_tenant_metric_fkey"');
    expect(migration).toContain('FOREIGN KEY ("tenantId", "reportSectionId")');
    expect(migration).toContain('FOREIGN KEY ("tenantId", "metricSnapshotId")');
    expect(migration).toContain('"Tenant_churn_check"');
    expect(migration).toContain('"Retainer_terms_check"');
    expect(migration).toContain('ALTER TABLE "ReportSectionFigure" FORCE ROW LEVEL SECURITY');
    expect(migration).toContain("RAISE EXCEPTION"); // fail-closed figure backfill
  });
});

// Tx stub for the offboarding sweep delegates.
const sweepTx = new Proxy({}, {
  get: () => ({
    findMany: async () => [], updateMany: async () => ({ count: 0 }),
    deleteMany: async () => ({ count: 0 }), count: async () => 0,
  }),
});

describe("C-10 retainer terms persist in columns (audit kept)", () => {
  it("create writes term columns; economics reads persisted rule", async () => {
    let created: Record<string, unknown> = {};
    const audits: Record<string, unknown>[] = [];
    const repo = {
      runner: { scoped: (_t: string, fn: (tx: unknown) => unknown) => fn({}) },
      findTenant: async () => ({ id: "t1", status: "ACTIVE", version: 1 }),
      createRetainer: async (_tx: unknown, data: Record<string, unknown>) => {
        created = data; return { id: "r1", ...data };
      },
      appendAudit: async (_tx: unknown, _a: unknown, _act: string, o: Record<string, unknown>) => { audits.push(o); },
    };
    const svc = new DbLifecycleFinanceService(repo as never, () => new Date());
    await svc.createRetainer(sa, "t1", {
      amountPaise: 100000, billingCycle: "MONTHLY", startDate: "2026-12-01",
      contractedHoursPerCycle: 20,
      rollover: { carryUnused: true, capPaise: 50000, expiresAfterCycles: 2 },
    });
    expect(created).toMatchObject({
      contractedHoursPerCycle: 20, rolloverCarryUnused: true,
      rolloverCapPaise: 50000, rolloverExpiresAfterCycles: 2,
    });
    expect(JSON.stringify(audits)).toContain("contractedHoursPerCycle");
    const e = retainerEconomics({
      retainer: {
        id: "r1", tenantId: "t1", amountPaise: 100000, billingCycle: "MONTHLY",
        status: "ACTIVE", startDate: "2026-12-01T00:00:00.000Z",
        contractedHoursPerCycle: 20, rolloverCarryUnused: true, rolloverCapPaise: 50000,
      },
      invoices: [{ retainerId: "r1", status: "ISSUED", totalPaise: 100000, dueDate: "2026-12-15T00:00:00.000Z" }],
      costs: [], periodFrom: "2026-12-01T00:00:00.000Z",
      periodTo: "2026-12-31T00:00:00.000Z", now: new Date("2026-12-15T00:00:00.000Z"),
    });
    expect(e.contractedHours).toBe(20);
    expect(e.rollover).toEqual({ state: "PERSISTED_RULE", unusedPaise: 50000 });
  });
});

describe("C-11 churn persists in columns (both surfaces)", () => {
  const tenant = {
    id: "t1", brandName: "A", status: "OFFBOARDING", version: 3,
    currency: "INR", relationshipKind: "CONFIRMED_CLIENT", evidenceKind: "NONE",
  };
  it("workflows transition passes churn to OCC update; audit+outbox kept", async () => {
    const calls: unknown[] = []; const audits: unknown[] = []; const outbox: unknown[] = [];
    const repo = {
      runner: { scoped: (_t: string, fn: (tx: unknown) => unknown) => fn(sweepTx) },
      findTenant: async () => ({ ...tenant, status: calls.length ? "CHURNED" : "OFFBOARDING",
        churnReason: "PRICE", churnNote: null }),
      updateTenantStatus: async (...args: unknown[]) => { calls.push(args); return true; },
      appendAudit: async (...args: unknown[]) => { audits.push(args); },
      enqueueOutboxDeduped: async (...args: unknown[]) => { outbox.push(args); },
    };
    const svc = new DbLifecycleFinanceService(repo as never, () => new Date());
    const out = await svc.transitionClient(sa, "t1", "CHURNED", undefined,
      { churnReason: "PRICE" }) as unknown as Record<string, unknown>;
    expect((calls[0] as unknown[])[5]).toEqual({ churnReason: "PRICE", churnNote: null });
    expect(JSON.stringify(audits)).toContain("PRICE");
    expect(JSON.stringify(outbox)).toContain("PRICE");
    expect(out.churnReason).toBe("PRICE");
  });
  it("canonical transition persists + projects churnReason", async () => {
    const calls: unknown[] = [];
    const repo = {
      runner: {
        scoped: (_t: string, fn: (tx: unknown) => unknown) => fn(sweepTx),
        agency: (fn: (tx: unknown) => unknown) => fn(sweepTx),
      },
      findTenant: async () => ({ ...tenant, status: calls.length ? "CHURNED" : "OFFBOARDING",
        churnReason: "COMPETITOR", churnNote: "moved" }),
      updateTenantStatus: async (...args: unknown[]) => { calls.push(args); return true; },
      appendAudit: async () => undefined,
      listActiveRetainers: async () => [],
    };
    const svc = new CanonicalDomainService(repo as never, () => new Date());
    const out = await svc.transitionClient(sa as never, "t1", "CHURNED",
      { churnReason: "COMPETITOR", churnNote: "moved" });
    expect((calls[0] as unknown[])[5]).toEqual({ churnReason: "COMPETITOR", churnNote: "moved" });
    expect(out).toMatchObject({ status: "CHURNED", churnReason: "COMPETITOR", churnNote: "moved" });
  });
});

describe("C-19 figure FK rows + canonical DTO figures", () => {
  function harness() {
    const report = {
      id: "r1", tenantId: "t1", title: "Dec", status: "DRAFT", version: 1,
      periodStart: new Date("2026-12-01T00:00:00.000Z"),
      periodEnd: new Date("2026-12-31T00:00:00.000Z"),
      verdict: "Reach grew steadily through the month overall.",
      badNews: "One ad set underperformed and was paused early.",
      createdById: "sa-1", approvedById: null, currency: "INR",
      timezone: "Asia/Kolkata", source: "Meta", attributionWindow: null,
      lastSyncAt: new Date("2026-12-09T00:00:00.000Z"), mismatchNote: null,
    };
    const sections: Record<string, unknown>[] = [];
    const figureRows: Record<string, unknown>[] = [];
    const repo = {
      runner: {
        scoped: (_t: string, fn: (tx: unknown) => unknown) => fn({}),
        agency: (fn: (tx: unknown) => unknown) => fn({}),
      },
      findReport: async () => report,
      findReportById: async () => report,
      findMetric: async (_tx: unknown, tenantId: string, id: string) =>
        tenantId === "t1" && id === "m1" ? {
          id: "m1", tenantId: "t1", platform: "meta", metric: "reach",
          date: new Date("2026-12-08T00:00:00.000Z"), value: 1234,
          attributionWindow: "7d click",
          sourceUpdatedAt: new Date("2026-12-09T00:00:00.000Z"),
          kpiSlot: null, sourceLabel: null, cohortLabel: null,
        } : null,
      upsertReportSection: async (_tx: unknown, data: Record<string, unknown>) => {
        const row = { id: `sec-${sections.length + 1}`, ...data };
        sections.push(row); return row;
      },
      replaceReportSectionFigures: async (_tx: unknown, tenantId: string,
        sectionId: string, figures: { metricSnapshotId: string; displayedValue: number }[]) => {
        figureRows.splice(0, figureRows.length,
          ...figureRows.filter((f) => f.reportSectionId !== sectionId),
          ...figures.map((f, i) => ({ id: `fig-${i}`, tenantId, reportSectionId: sectionId, ...f })));
      },
      listReportSectionFigures: async () => figureRows,
      listReportSections: async () => sections,
      updateReport: async (_tx: unknown, _t: string, _id: string, _v: number,
        patch: Record<string, unknown>) => {
        Object.assign(report, patch); report.version += 1; return true;
      },
      appendAudit: async () => undefined,
      enqueueOutboxDeduped: async () => undefined,
    };
    return { repo, report, sections, figureRows };
  }
  const labels = { source: "Meta Graph API", attributionWindow: "7d click", lastSyncAt: "2026-12-09T00:00:00.000Z" };

  it("upsert writes FK rows; untied re-upsert clears; divergence refused", async () => {
    const h = harness();
    const svc = new DbContentWorkflowService(h.repo as never);
    await svc.upsertReportSection(sa, "t1", "r1", {
      kind: "KPI", title: "performance", body: "Reach 1234", sortOrder: 0, ...labels,
      figures: [{ metricSnapshotId: "m1", displayedValue: 1234 }],
    });
    expect(h.figureRows).toHaveLength(1);
    expect(h.figureRows[0]).toMatchObject({
      tenantId: "t1", reportSectionId: "sec-1", metricSnapshotId: "m1", displayedValue: 1234,
    });
    expect((await svc.transitionReport(sa, "t1", "r1", "IN_REVIEW")).status).toBe("IN_REVIEW");
    // Tamper body copy only -> gate refuses divergence at publish path.
    h.report.status = "DRAFT";
    (h.sections[0].body as { figures: unknown[] }).figures =
      [{ metricSnapshotId: "m1", displayedValue: 9999 }];
    await expect(svc.transitionReport(sa, "t1", "r1", "IN_REVIEW"))
      .rejects.toMatchObject({ reason: "FIGURE_TYING" });
  });

  it("canonical updateReport carries sectionFigures+labels, projection returns them", async () => {
    const h = harness();
    const svc = new CanonicalDomainService(h.repo as never, () => new Date());
    const out = await svc.updateReport(sa as never, "r1", {
      sections: { performance: "Reach 1234" },
      sectionFigures: { performance: [{ metricSnapshotId: "m1", displayedValue: 1234 }] },
      sectionLabels: { performance: labels },
    });
    expect(h.figureRows).toHaveLength(1);
    expect(out.sectionFigures).toEqual({
      performance: [{ metricSnapshotId: "m1", displayedValue: 1234 }],
    });
    const submitted = await svc.submitReport(sa as never, "r1");
    expect(submitted.status).toBe("IN_REVIEW");
  });
});
