// R37-B — audit gaps (R36-D F-D5) + composite tenant FKs (F-D4).
// Fake delegates only: NO real database. Real-DB proof for the FK
// migration was a PGlite PG17.5 run recorded in
// research_notes/agency-os/run37-b-audit-fk/00-REPORT.md (12/12);
// PG18/live apply remains NOT-RUN.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PrismaCraftRepository } from "../src/craft/craft-repository";
import { prisma } from "../src/tenancy/tenant.prisma";
import {
  tenantContextStorage, type TenantContext,
} from "../src/tenancy/tenant-context";
import { PrismaWiringData } from "../src/wiring/wiring-data";

type Row = Record<string, unknown>;
const saCtx: TenantContext = {
  userId: "sa-1", keycloakId: "k-sa", role: "SUPER_ADMIN", tenantId: null,
  accessibleTenantIds: null, isActive: true, grants: [],
};
const asSa = <T>(fn: () => Promise<T>): Promise<T> =>
  tenantContextStorage.run(saCtx, fn);

function installFakePrisma() {
  const auditRows: Row[] = [];
  const claims = new Map<string, Row>();
  const tx = {
    $executeRawUnsafe: async () => 0,
    auditLog: {
      findMany: async () => auditRows.map((r) => ({ ...r })),
      findFirst: async ({ where }: { where: Row }) =>
        auditRows.find((r) =>
          Object.entries(where).every(([k, v]) => r[k] === v)) ?? null,
      create: async ({ data }: { data: Row }) => {
        const row = { id: `audit-${auditRows.length + 1}`, ...data };
        auditRows.push(row);
        return { ...row };
      },
    },
    claim: {
      findMany: async () => [...claims.values()],
      findFirst: async ({ where }: { where: Row }) => {
        const r = claims.get(String(where.id));
        return r && r.tenantId === where.tenantId ? { ...r } : null;
      },
      create: async ({ data }: { data: Row }) => {
        claims.set(String(data.id), { ...data });
        return { ...data };
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const r = claims.get(String(where.id));
        if (!r || r.tenantId !== where.tenantId || r.version !== where.version)
          return { count: 0 };
        claims.set(String(where.id), { ...r, ...data });
        return { count: 1 };
      },
      deleteMany: async ({ where }: { where: Row }) => {
        const r = claims.get(String(where.id));
        if (!r || r.tenantId !== where.tenantId) return { count: 0 };
        claims.delete(String(where.id));
        return { count: 1 };
      },
    },
  };
  const p = prisma as unknown as Record<string, unknown>;
  for (const key of Object.keys(p)) delete p[key];
  p.$transaction = async (fn: (t: unknown) => unknown) => fn(tx);
  return { auditRows, claims };
}

afterAll(() => {
  const p = prisma as unknown as Record<string, unknown>;
  for (const key of Object.keys(p)) delete p[key];
});

describe("R37-B craft audit (F-D5)", () => {
  it("claim create/submit/approve/delete each append same-tx audit; no claim text in detail", async () => {
    const { auditRows } = installFakePrisma();
    const repo = new PrismaCraftRepository();
    await asSa(async () => {
      await repo.create("claims", {
        id: "claim-1", tenantId: "tenant-a", claimType: "GENERAL",
        claimText: "SECRET-CLAIM-TEXT", status: "DRAFT", makerId: "sa-1",
        version: 1, createdAt: new Date(), updatedAt: new Date(),
      });
      await repo.update("claims", "tenant-a", "claim-1",
        { status: "PENDING_REVIEW" }, 1);
      await repo.update("claims", "tenant-a", "claim-1",
        { status: "APPROVED", secondReviewerId: "sa-2" }, 2);
      await repo.remove("claims", "tenant-a", "claim-1");
    });
    expect(auditRows.map((r) => r.action)).toEqual([
      "craft.claims.create", "claim.submit", "claim.approve",
      "craft.claims.delete",
    ]);
    expect(auditRows.every((r) => r.actorId === "sa-1"
      && r.tenantId === "tenant-a" && r.targetId === "claim-1")).toBe(true);
    expect(JSON.stringify(auditRows)).not.toContain("SECRET-CLAIM-TEXT");
    // Hash chain linked across the four appends.
    for (let i = 1; i < auditRows.length; i++)
      expect(auditRows[i].prevHash).toBe(auditRows[i - 1].entryHash);
  });

  it("audit append failure propagates (mutation tx aborts on a real DB)", async () => {
    installFakePrisma();
    const repo = new PrismaCraftRepository({
      logInTx: async () => { throw new Error("audit down"); },
    });
    await expect(asSa(() => repo.create("claims", {
      id: "claim-2", tenantId: "tenant-a", status: "DRAFT", version: 1,
    }))).rejects.toThrow("audit down");
  });

  it("wiring-data claim create appends audit in the same tx", async () => {
    const { auditRows } = installFakePrisma();
    const data = new PrismaWiringData();
    const out = await asSa(() => data.createClaim({
      tenantId: "tenant-a", claimType: "GENERAL", claimText: "x",
      expiresAt: new Date(Date.now() + 86_400_000), makerId: "sa-1",
    } as never));
    expect(out.status).toBe("DRAFT");
    expect(auditRows.map((r) => r.action)).toEqual(["craft.claims.create"]);
  });
});

describe("R37-B composite tenant FK static gate (F-D4)", () => {
  const root = join(__dirname, "../../..");
  const schema = readFileSync(
    join(root, "packages/db/prisma/schema.prisma"), "utf8");
  const migration = readFileSync(join(root,
    "packages/db/prisma/migrations",
    "20261209080000_r37b_composite_tenant_fks/migration.sql"), "utf8");

  it.each([
    "CompetitorObservation_tenant_competitor_fkey",
    "ContentCalendarItem_tenant_claim_fkey",
    "EncryptedToken_tenant_connection_fkey",
    "Proposal_tenant_lead_fkey",
    "Project_tenant_proposal_fkey",
    "ClientContact_tenant_user_fkey",
    "Payment_tenant_webhookEvent_fkey",
    "EncryptedToken_tenantId_fkey",
    "AuditLog_tenantId_fkey",
  ])("%s encoded in schema AND migration", (name) => {
    expect(schema).toContain(name);
    expect(migration).toContain(`"${name}"`);
  });

  it("SET NULL names the parent-id column only, never tenantId", () => {
    expect(migration).toContain('SET NULL ("leadId")');
    expect(migration).toContain('SET NULL ("proposalId")');
    expect(migration).toContain('SET NULL ("userId")');
    expect(migration).not.toContain('SET NULL ("tenantId")');
  });

  it("deferred semantics-breaking FKs stay absent (trigger plan instead)", () => {
    expect(schema).not.toContain("AssignmentEvent_tenant_task_fkey");
    expect(schema).not.toContain("Notification_tenant_user_fkey");
  });
});
