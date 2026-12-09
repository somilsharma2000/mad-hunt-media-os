// R36-C: C-13d KPI provenance persisted on metric ingest + C-16
// identifiable-data guard on dimensions/labels. Fake repo, no DB.
import { DbContentWorkflowService } from "../src/domain/db-content-workflow.service";
import type { WorkflowActor } from "../src/domain/db-workflow-common";

const sa: WorkflowActor = { id: "sa-1", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null };

function harness() {
  const rows: Record<string, unknown>[] = [];
  const repo = {
    runner: { scoped: (_t: string, fn: (tx: unknown) => unknown) => fn({}) },
    findMetricNatural: async (_tx: unknown, tenantId: string, platform: string, metric: string) =>
      rows.find((r) => r.tenantId === tenantId && r.platform === platform && r.metric === metric) ?? null,
    createMetric: async (_tx: unknown, data: Record<string, unknown>) => {
      const row = { id: `m-${rows.length + 1}`, ...data };
      rows.push(row);
      return row;
    },
  };
  return { svc: new DbContentWorkflowService(repo as never), rows };
}
const base = { platform: "meta", metric: "reach", date: "2026-12-08T00:00:00.000Z", value: 10 };

describe("R36-C metric provenance (C-13d/C-16)", () => {
  it("persists kpiSlot/sourceLabel/cohortLabel and dedupes identical replay", async () => {
    const { svc, rows } = harness();
    const dto = { ...base, kpiSlot: "GYM_FITNESS:memberships_sold",
      sourceLabel: "CLIENT_REPORTED_AGGREGATE Dec register", cohortLabel: "Nov trial cohort" };
    expect((await svc.ingestMetric(sa, "tenant-a", dto)).duplicate).toBe(false);
    expect(rows[0]).toMatchObject({ kpiSlot: dto.kpiSlot, sourceLabel: dto.sourceLabel, cohortLabel: dto.cohortLabel });
    expect((await svc.ingestMetric(sa, "tenant-a", dto)).duplicate).toBe(true);
  });
  it("rejects lagged slot without cohort, derived without window, unknown slot, orphan label", async () => {
    const { svc } = harness();
    await expect(svc.ingestMetric(sa, "t", { ...base, kpiSlot: "GYM_FITNESS:memberships_sold", sourceLabel: "x" }))
      .rejects.toMatchObject({ reason: "KPI_PROVENANCE" });
    await expect(svc.ingestMetric(sa, "t", { ...base, kpiSlot: "ECOMMERCE:roas", sourceLabel: "x" }))
      .rejects.toMatchObject({ reason: "KPI_PROVENANCE" });
    await expect(svc.ingestMetric(sa, "t", { ...base, kpiSlot: "calls", sourceLabel: "x" }))
      .rejects.toMatchObject({ reason: "KPI_PROVENANCE" });
    await expect(svc.ingestMetric(sa, "t", { ...base, sourceLabel: "x" }))
      .rejects.toMatchObject({ reason: "KPI_PROVENANCE" });
  });
  it("provenance relabel of same point conflicts, never silent", async () => {
    const { svc } = harness();
    await svc.ingestMetric(sa, "tenant-a", base);
    await expect(svc.ingestMetric(sa, "tenant-a",
      { ...base, kpiSlot: "ECOMMERCE:orders", sourceLabel: "STORE export" }))
      .rejects.toMatchObject({ reason: "METRIC_PROVENANCE_CONFLICT" });
  });
  it("identifiable data in dimensions is refused before persistence", async () => {
    const { svc, rows } = harness();
    await expect(svc.ingestMetric(sa, "t", { ...base, dimensions: { phone: "9876543210" } }))
      .rejects.toMatchObject({ reason: "IDENTIFIABLE_DATA" });
    expect(rows).toHaveLength(0);
  });
});
