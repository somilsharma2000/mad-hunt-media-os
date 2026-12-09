// R32-C — F-368 retirement + composite tenant FK schema encoding gate.
// Static schema/migration inventory (no DB) + delegate tenant-pin
// behaviour on a minimal fake tx. Real migrate-diff proof (PGlite
// shadow, empty diff) is in run32-c-f368-fk/00-REPORT.md; this spec
// is the regression gate that keeps the encoding from being deleted.
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { WorkflowRepository } from "../src/domain/db-workflow-repository";
import { delegatePresent } from "../src/domain/stale-client-adapter";

const repoRoot = resolve(__dirname, "..", "..", "..");
const schema = readFileSync(
  join(repoRoot, "packages/db/prisma/schema.prisma"), "utf8");
const migrationsDir = join(repoRoot, "packages/db/prisma/migrations");
const migrationSql = readdirSync(migrationsDir)
  .filter((d) => !d.endsWith(".toml"))
  .map((d) => readFileSync(join(migrationsDir, d, "migration.sql"), "utf8"))
  .join("\n");

describe("composite tenant FK schema encoding (R31-D HIGH)", () => {
  const composite = [...migrationSql.matchAll(
    /ADD CONSTRAINT "(\w+_tenant_\w+_fkey)"\s+FOREIGN KEY \("tenantId", "(\w+)"\)\s+REFERENCES "(\w+)"\("tenantId", id\)\s+ON DELETE (SET NULL \("\w+"\)|CASCADE|RESTRICT)/g,
  )].map((m) => ({ name: m[1], col: m[2], parent: m[3], action: m[4] }));

  it("migrations define exactly 24 composite tenant FKs", () => {
    expect(composite).toHaveLength(24);
    expect(new Set(composite.map((c) => c.name)).size).toBe(24);
  });

  it("every composite FK is encoded in schema.prisma with matching action", () => {
    const actionMap: Record<string, string> = {
      CASCADE: "Cascade", RESTRICT: "Restrict",
    };
    for (const c of composite) {
      const expected = c.action.startsWith("SET NULL")
        ? "SetNull" : actionMap[c.action];
      const re = new RegExp(
        `fields: \\[tenantId, ${c.col}\\], references: \\[tenantId, id\\], `
        + `onDelete: ${expected}, map: "${c.name}"`);
      expect(schema).toMatch(re);
    }
  });

  it("12 optional relations encode DB RESTRICT (not implied SET NULL)", () => {
    for (const col of [
      "ownerId", "secondReviewerId", "observedById", "claimId",
    ]) {
      expect(schema).toContain(
        `fields: [${col}], references: [id], onDelete: Restrict)`);
    }
    expect(schema.match(/onDelete: Restrict\)/g)).toHaveLength(12);
  });

  it("AuditLog prevHash index encoded (was diff-drop candidate)", () => {
    expect(migrationSql).toContain('"AuditLog_prevHash_idx"');
    expect(schema).toContain("@@index([prevHash])");
  });
});

describe("F-368 raw SQL inventory gate", () => {
  it("domain raw SQL is only the 3 RLS-shape calls", () => {
    const domainDir = join(repoRoot, "apps/api/src/domain");
    const hits: string[] = [];
    for (const f of readdirSync(domainDir).filter((x) => x.endsWith(".ts"))) {
      const text = readFileSync(join(domainDir, f), "utf8");
      for (const m of text.matchAll(/raw\.\$queryRawUnsafe\(|raw\.\$executeRawUnsafe\(/g))
        hits.push(`${f}:${m[0]}`);
    }
    // lockAuditChain + auditChainTipRaw + taxProfilePresent, all in
    // stale-client-adapter.ts; zero $executeRawUnsafe call sites.
    expect(hits).toEqual([
      "stale-client-adapter.ts:raw.$queryRawUnsafe(",
      "stale-client-adapter.ts:raw.$queryRawUnsafe(",
      "stale-client-adapter.ts:raw.$queryRawUnsafe(",
    ]);
  });

  it("deleted staleness helpers stay deleted", () => {
    const adapter = readFileSync(
      join(repoRoot, "apps/api/src/domain/stale-client-adapter.ts"), "utf8");
    for (const gone of [
      "refundedPaiseByPaymentId", "updatePaymentRefundedOcc",
      "allocateInvoiceSequenceRaw", "findPaymentRefundRaw",
      "insertPaymentRefundRaw", "updateReportPublishedOcc",
      "isStaleClient", "missingDelegates",
    ]) expect(adapter).not.toContain(`function ${gone}`);
  });
});

describe("delegate tenant pinning (F-368 replacements)", () => {
  type Row = Record<string, unknown>;
  function fakeTx() {
    const payments: Row[] = [{
      id: "pay-1", tenantId: "tenant-a", version: 3,
      status: "CAPTURED", refundedPaise: 0,
    }];
    const reports: Row[] = [{
      id: "rep-1", tenantId: "tenant-a", version: 2, status: "DRAFT",
    }];
    const refunds: Row[] = [{
      id: "rf-1", tenantId: "tenant-b", paymentId: "pay-9",
      invoiceId: "inv-9", amountPaise: 500,
      idempotencyKey: "shared-key", providerRefundId: null,
    }];
    const updateMany = (rows: Row[]) => async (
      { where, data }: { where: Row; data: Row }) => {
      let count = 0;
      for (const r of rows) {
        if (!Object.entries(where).every(([k, v]) => r[k] === v)) continue;
        for (const [k, v] of Object.entries(data))
          r[k] = v !== null && typeof v === "object" && "increment" in (v as Row)
            ? (r[k] as number) + ((v as Row).increment as number) : v;
        count += 1;
      }
      return { count };
    };
    return {
      payments, reports, refunds,
      tx: {
        payment: { updateMany: updateMany(payments) },
        report: { updateMany: updateMany(reports) },
        paymentRefund: {
          findFirst: async ({ where }: { where: Row }) =>
            refunds.find((r) =>
              Object.entries(where).every(([k, v]) => r[k] === v)) ?? null,
          create: async ({ data }: { data: Row }) => {
            const row = { id: "rf-new", ...data };
            refunds.push(row);
            return row;
          },
        },
      } as never,
    };
  }
  const repo = new WorkflowRepository();

  it("updatePayment refundedPaise OCC is tenant-pinned (cross-tenant = no write)", async () => {
    const { tx, payments } = fakeTx();
    await expect(repo.updatePayment(tx, "tenant-b", "pay-1", 3,
      { status: "PARTIALLY_REFUNDED", refundedPaise: 999 } as never))
      .resolves.toBe(false);
    expect(payments[0]).toMatchObject({ refundedPaise: 0, version: 3 });
    await expect(repo.updatePayment(tx, "tenant-a", "pay-1", 3,
      { status: "PARTIALLY_REFUNDED", refundedPaise: 999 } as never))
      .resolves.toBe(true);
    expect(payments[0]).toMatchObject({ refundedPaise: 999, version: 4 });
  });

  it("updateReport publish-freeze OCC is tenant-pinned", async () => {
    const { tx, reports } = fakeTx();
    await expect(repo.updateReport(tx, "tenant-b", "rep-1", 2,
      { status: "PUBLISHED", publishedSnapshot: { x: 1 } } as never))
      .resolves.toBe(false);
    expect(reports[0]).toMatchObject({ status: "DRAFT", version: 2 });
    await expect(repo.updateReport(tx, "tenant-a", "rep-1", 2,
      { status: "PUBLISHED", publishedSnapshot: { x: 1 } } as never))
      .resolves.toBe(true);
    expect(reports[0]).toMatchObject({ status: "PUBLISHED", version: 3 });
  });

  it("refund prior lookup sees cross-tenant key reuse (conflict detection)", async () => {
    const { tx } = fakeTx();
    const prior = await repo.findRefundByIdempotencyKey(tx, "shared-key");
    expect(prior?.tenantId).toBe("tenant-b"); // caller refuses reuse
    expect(repo.refundHistoryAvailable(tx)).toBe(true);
    expect(repo.refundHistoryAvailable({} as never)).toBe(false);
    expect(delegatePresent(tx, "paymentRefund")).toBe(true);
    expect(delegatePresent({}, "paymentRefund")).toBe(false);
  });

  it("delegate-absent tx fails closed, never raw-emulates", async () => {
    await expect(repo.allocateInvoiceSequence(
      {} as never, "agency", "INV", "2026-27"))
      .rejects.toMatchObject({ reason: "STALE_CLIENT_UNAVAILABLE" });
    await expect(repo.findRefundByProviderId({} as never, "rfnd_1"))
      .rejects.toMatchObject({ reason: "STALE_CLIENT_UNAVAILABLE" });
  });
});
