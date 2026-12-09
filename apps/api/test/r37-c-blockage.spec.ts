// R37-C: C-16 remainder (report/ticket/thread free text), C-19 figure
// tying, C-09 catch-up executor + key alignment, C-10 retainer terms,
// C-11 churn taxonomy. Fakes only, no DB.
import { DbContentWorkflowService } from "../src/domain/db-content-workflow.service";
import { CanonicalDomainService } from "../src/domain/canonical-domain.service";
import { ThreadsService } from "../src/comms/threads.service";
import { identifiableDataProblems } from "../src/craft/identifiable-data";
import { requireChurnRecord, rejectChurnPayload } from "../src/domain/churn-taxonomy";
import { validateRetainerTerms, planRetainerCatchUp } from "../src/finance/retainer-economics";
import { PureLogicService } from "../src/wiring/pure-logic.service";
import type { WorkflowActor } from "../src/domain/db-workflow-common";
import { tenantContextStorage } from "../src/tenancy/tenant-context";

const sa: WorkflowActor = { id: "sa-1", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null };
const PHONE = "call 9876543210 for details";

describe("C-16 remainder", () => {
  it("hex ids are not phones; real phones still caught", () => {
    expect(identifiableDataProblems({ note: `sha256 ${"a".repeat(10)}9876543210${"b".repeat(44)}` })).toEqual([]);
    expect(identifiableDataProblems({ note: PHONE }).join()).toMatch(/phone/);
  });
  it("report section/verdict free text rejected before persistence", async () => {
    const svc = new DbContentWorkflowService({ runner: { scoped: (_t: string, fn: (tx: unknown) => unknown) => fn({}) } } as never);
    await expect(svc.upsertReportSection(sa, "t1", "r1", {
      kind: "NARRATIVE", title: "Notes", body: PHONE, sortOrder: 1,
    })).rejects.toMatchObject({ reason: "IDENTIFIABLE_DATA" });
    await expect(svc.setReportVerdict(sa, "t1", "r1", {
      verdict: `Reach grew, ${PHONE} overall this month.`,
      badNews: "One ad set underperformed and was paused early.",
    })).rejects.toMatchObject({ reason: "IDENTIFIABLE_DATA" });
    await expect(svc.createReport(sa, "t1", {
      title: PHONE, periodStart: "2026-12-01T00:00:00.000Z",
      periodEnd: "2026-12-31T00:00:00.000Z", source: "Meta",
      lastSyncAt: "2026-12-09T00:00:00.000Z",
    })).rejects.toMatchObject({ reason: "IDENTIFIABLE_DATA" });
  });
  it("ticket create free text rejected", async () => {
    const svc = new CanonicalDomainService({} as never);
    const actor = { id: "sa-1", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null } as never;
    await expect(svc.createTicket(actor, {
      clientId: "t1", title: PHONE, priority: "P3",
    })).rejects.toMatchObject({ reason: "IDENTIFIABLE_DATA" });
  });
  it("thread title/message rejected before any DB work", async () => {
    const svc = new ThreadsService({} as never);
    await tenantContextStorage.run(
      { userId: "sa-1", keycloakId: "k1", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null },
      async () => {
        await expect(svc.createThread({
          tenantId: "t1", scopeType: "CLIENT", scopeId: "t1", title: PHONE,
        })).rejects.toThrow(/phone/);
        await expect(svc.postMessage("th1", PHONE)).rejects.toThrow(/phone/);
      });
  });
});

function reportHarness() {
  const metrics = [{
    id: "m1", tenantId: "t1", platform: "meta", metric: "reach",
    date: new Date("2026-12-08T00:00:00.000Z"), value: 1234,
    attributionWindow: "7d click", sourceUpdatedAt: new Date("2026-12-09T00:00:00.000Z"),
    kpiSlot: null, sourceLabel: null, cohortLabel: null,
  }];
  const report = {
    id: "r1", tenantId: "t1", title: "Dec", status: "DRAFT", version: 1,
    periodStart: new Date("2026-12-01T00:00:00.000Z"),
    periodEnd: new Date("2026-12-31T00:00:00.000Z"),
    verdict: "Reach grew steadily through the month overall.",
    badNews: "One ad set underperformed and was paused early.",
    createdById: "sa-1", approvedById: null,
  };
  const sections: Record<string, unknown>[] = [];
  const figureRows: Record<string, unknown>[] = [];
  const repo = {
    runner: { scoped: (_t: string, fn: (tx: unknown) => unknown) => fn({}) },
    findReport: async () => report,
    findMetric: async (_tx: unknown, tenantId: string, id: string) =>
      metrics.find((m) => m.tenantId === tenantId && m.id === id) ?? null,
    upsertReportSection: async (_tx: unknown, data: Record<string, unknown>) => {
      const row = { id: `sec-${sections.length + 1}`, ...data };
      sections.push(row); return row;
    },
    replaceReportSectionFigures: async (_tx: unknown, _t: string, sectionId: string,
      figures: { metricSnapshotId: string; displayedValue: number }[]) => {
      figureRows.splice(0, figureRows.length,
        ...figureRows.filter((f) => f.reportSectionId !== sectionId),
        ...figures.map((f, i) => ({ id: `fig-${i}`, tenantId: "t1",
          reportSectionId: sectionId, ...f })));
    },
    listReportSectionFigures: async () => figureRows,
    listReportSections: async () => sections,
    updateReport: async (_tx: unknown, _t: string, _id: string, _v: number, patch: Record<string, unknown>) => {
      Object.assign(report, patch); report.version += 1; return true;
    },
    appendAudit: async () => undefined,
    enqueueOutboxDeduped: async () => undefined,
  };
  return { svc: new DbContentWorkflowService(repo as never), sections, report };
}
const kpiSection = {
  kind: "KPI" as const, title: "Reach", sortOrder: 1, source: "Meta Graph API",
  attributionWindow: "7d click", lastSyncAt: "2026-12-09T00:00:00.000Z",
};

describe("C-19 figure tying", () => {
  it("typed value != metric value, cross-tenant and duplicate refs refused", async () => {
    const { svc } = reportHarness();
    await expect(svc.upsertReportSection(sa, "t1", "r1", {
      ...kpiSection, figures: [{ metricSnapshotId: "m1", displayedValue: 9999 }],
    })).rejects.toMatchObject({ reason: "FIGURE_TYING" });
    await expect(svc.upsertReportSection(sa, "t2", "r1", {
      ...kpiSection, figures: [{ metricSnapshotId: "m1", displayedValue: 1234 }],
    })).rejects.toMatchObject({ reason: "FIGURE_TYING" });
    await expect(svc.upsertReportSection(sa, "t1", "r1", {
      ...kpiSection, figures: [
        { metricSnapshotId: "m1", displayedValue: 1234 },
        { metricSnapshotId: "m1", displayedValue: 1234 }],
    })).rejects.toMatchObject({ reason: "FIGURE_TYING" });
  });
  it("untied KPI section cannot enter review; tied section can", async () => {
    const a = reportHarness();
    await a.svc.upsertReportSection(sa, "t1", "r1", { ...kpiSection, body: "1234" });
    await expect(a.svc.transitionReport(sa, "t1", "r1", "IN_REVIEW"))
      .rejects.toMatchObject({ reason: "FIGURE_TYING" });
    const b = reportHarness();
    await b.svc.upsertReportSection(sa, "t1", "r1", {
      ...kpiSection, body: "Reach 1234",
      figures: [{ metricSnapshotId: "m1", displayedValue: 1234 }],
    });
    expect(b.sections[0].body).toMatchObject({
      text: "Reach 1234",
      figures: [{ metricSnapshotId: "m1", displayedValue: 1234, metric: "reach" }],
    });
    expect((await b.svc.transitionReport(sa, "t1", "r1", "IN_REVIEW")).status).toBe("IN_REVIEW");
  });
});

describe("C-09 catch-up executor", () => {
  const retainer = {
    id: "r1", tenantId: "t1", amountPaise: 100000, billingCycle: "MONTHLY" as const,
    status: "ACTIVE", startDate: "2026-10-01T00:00:00.000Z",
    endDate: null, nextInvoiceAt: "2026-11-01T00:00:00.000Z",
  };
  const data = (invoices: unknown[] = []) => ({
    retainer: async () => ({ retainer, invoices }),
  }) as never;
  const now = () => new Date("2026-12-15T00:00:00.000Z");
  it("generates oldest-first with planner periodKeys; non-SA refused", async () => {
    const calls: string[] = [];
    const svc = new PureLogicService({ data: data(), now, invoiceGenerator: {
      generateRetainerInvoice: async (_a: never, _t: string, _r: string, dto: { periodKey: string }) => {
        calls.push(dto.periodKey); return { id: `inv-${calls.length}` } as never;
      },
    } as never });
    await expect(svc.retainerCatchUpExecute(
      { id: "am", role: "ACCOUNT_MANAGER" } as never, "r1")).rejects.toMatchObject({ code: "forbidden" });
    const r = await svc.retainerCatchUpExecute(sa as never, "r1");
    expect(calls).toEqual(["r1:2026-11-01", "r1:2026-12-01"]);
    expect(r).toMatchObject({ state: "RAN", invoicesCreated: 2 });
    // Planner recognises the generated periods (key alignment).
    const replan = planRetainerCatchUp({
      retainer, now: now(),
      existingInvoices: calls.map((periodKey) => ({
        retainerId: "r1", periodKey, status: "ISSUED", totalPaise: 100000,
        dueDate: "2026-12-22T00:00:00.000Z",
      })),
    });
    expect(replan.plans).toEqual([]);
  });
  it("stops at first failure, reports created/failed/remaining", async () => {
    let n = 0;
    const svc = new PureLogicService({ data: data(), now, invoiceGenerator: {
      generateRetainerInvoice: async () => {
        n += 1; if (n === 2) throw new Error("AGENCY_TAX_PROFILE_MISSING");
        return { id: "inv-1" } as never;
      },
    } as never });
    const r = await svc.retainerCatchUpExecute(sa as never, "r1");
    expect(r).toMatchObject({
      state: "PARTIAL", invoicesCreated: 1, failedPeriodKey: "r1:2026-12-01",
    });
  });
});

describe("C-10 retainer terms / C-11 churn taxonomy", () => {
  it("terms: implied rate, uncapped/perpetual rollover refused", () => {
    expect(validateRetainerTerms({
      amountPaise: 100000, billingCycle: "MONTHLY", contractedHoursPerCycle: 20,
      rollover: { carryUnused: true, capPaise: 50000, expiresAfterCycles: 2 },
    })).toMatchObject({ impliedRatePaisePerHour: 5000 });
    expect(() => validateRetainerTerms({
      amountPaise: 100000, billingCycle: "MONTHLY",
      rollover: { carryUnused: true },
    })).toThrow(/capPaise/);
    expect(() => validateRetainerTerms({
      amountPaise: 100000, billingCycle: "MONTHLY", contractedHoursPerCycle: 900,
    })).toThrow(/contractedHoursPerCycle/);
    expect(validateRetainerTerms({ amountPaise: 100000, billingCycle: "MONTHLY" }))
      .toMatchObject({ contractedHoursPerCycle: null, rollover: null });
  });
  it("churn: taxonomy required, OTHER needs note, payload rejected elsewhere", () => {
    expect(() => requireChurnRecord({})).toThrow(/churnReason/);
    expect(() => requireChurnRecord({ churnReason: "OTHER" })).toThrow(/churnNote/);
    expect(requireChurnRecord({ churnReason: "PRICE" }))
      .toEqual({ churnReason: "PRICE", churnNote: null });
    expect(() => rejectChurnPayload({ churnReason: "PRICE" })).toThrow(/CHURNED/);
  });
});
