// F2 (audit D-01/D-03/D-05) — fake delegates only: NO real DB, NO live
// Keycloak. Proves: member inactive-until-linked + atomic link + reactivate
// cannot bypass; role/contact change guards; onboarding checklist +
// prerequisite CRUD satisfy the ACTIVE gate; DB-identity actor mapping.
import { prisma } from "../src/tenancy/tenant.prisma";
import { tenantContextStorage } from "../src/tenancy/tenant-context";
import type { TenantContext } from "../src/tenancy/tenant-context";
import { SpecialistsService } from "../src/specialists/specialists.service";
import { DomainService } from "../src/domain/domain.service";
import { seedRosterRepository } from "../src/domain/repository";
import { DbLifecycleFinanceService } from "../src/domain/db-lifecycle-finance.service";
import { WorkflowRepository, type TxRunner, type WorkflowActor } from "../src/domain/db-workflow-repository";

const audit = { log: async () => undefined, logInTx: async () => undefined } as never;
function install(fakes: Record<string, unknown>): void {
  const p = prisma as unknown as Record<string, unknown>;
  for (const key of Object.keys(p)) delete p[key];
  p.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  p.$executeRawUnsafe = async () => undefined;
  Object.assign(p, fakes);
}
const saCtx: TenantContext = {
  userId: "sa-db-uuid", keycloakId: "k-sa", role: "SUPER_ADMIN", tenantId: null,
  accessibleTenantIds: null, isActive: true, grants: [],
};
const asSa = <T>(fn: () => Promise<T>): Promise<T> => tenantContextStorage.run(saCtx, fn);

describe("D-03 member inactive-until-linked", () => {
  it("create is inactive+pending, reactivate cannot bypass, link activates atomically, re-link/clash refused", async () => {
    type Row = Record<string, unknown>;
    const users: Row[] = [{ id: "other", keycloakId: "kc-other", role: "TEAM", isActive: true }];
    install({
      user: {
        create: async ({ data }: { data: Row }) => {
          const row = { id: "m-1", version: 1, ...data }; users.push(row); return row;
        },
        findUnique: async ({ where }: { where: Row }) =>
          users.find((u) => (where.id ? u.id === where.id : u.keycloakId === where.keycloakId)) ?? null,
        updateMany: async ({ where, data }: { where: Row; data: Row }) => {
          const row = users.find((u) => u.id === where.id && u.keycloakId === where.keycloakId);
          if (!row) return { count: 0 };
          Object.assign(row, data, { version: (row.version as number) + 1 });
          return { count: 1 };
        },
        update: async ({ where, data }: { where: Row; data: Row }) => {
          const row = users.find((u) => u.id === where.id) as Row;
          Object.assign(row, data); return row;
        },
      },
    });
    const svc = new SpecialistsService(audit);
    const created = await asSa(() => svc.createMember({
      email: "new@agency.co", displayName: "New", role: "TEAM", reason: "hire",
    })) as Row;
    expect(created).toMatchObject({ keycloakId: "pending:new@agency.co", isActive: false });
    await expect(asSa(() => svc.reactivateMember("m-1", "x"))).rejects.toThrow(/not linked/);
    await expect(asSa(() => svc.linkMemberIdentity("m-1", "pending:new@agency.co", "x")))
      .rejects.toThrow(/real Keycloak subject/);
    await expect(asSa(() => svc.linkMemberIdentity("m-1", "kc-other", "x")))
      .rejects.toThrow(/already linked to another/);
    const linked = await asSa(() => svc.linkMemberIdentity("m-1", "kc-subject-1", "provisioned")) as Row;
    expect(linked).toMatchObject({ keycloakId: "kc-subject-1", isActive: true });
    await expect(asSa(() => svc.linkMemberIdentity("m-1", "kc-subject-2", "x")))
      .rejects.toThrow(/already linked/);
  });

  it("role change: contact type only for CLIENT, pending stays inactive, SA target refused", async () => {
    type Row = Record<string, unknown>;
    const users: Row[] = [
      { id: "m-2", keycloakId: "pending:c@x.co", role: "TEAM", tenantId: null, specialistType: "SEO", contactType: null, isActive: false, version: 1 },
      { id: "sa-2", keycloakId: "kc-sa2", role: "SUPER_ADMIN", tenantId: null, isActive: true, version: 1 },
    ];
    install({
      user: {
        findUnique: async ({ where }: { where: Row }) => users.find((u) => u.id === where.id) ?? null,
        update: async ({ where, data }: { where: Row; data: Row }) => {
          const row = users.find((u) => u.id === where.id) as Row;
          const { version, ...rest } = data;
          Object.assign(row, rest, { version: (row.version as number) + ((version as Row).increment as number) });
          return row;
        },
      },
    });
    const svc = new SpecialistsService(audit);
    await expect(asSa(() => svc.changeMemberRole("m-2", { role: "TEAM", contactType: "OWNER", reason: "x" })))
      .rejects.toThrow(/only be set on a CLIENT/);
    await expect(asSa(() => svc.changeMemberRole("sa-2", { role: "ADMIN", reason: "x" })))
      .rejects.toThrow(/Super Admin role cannot be changed/);
    const changed = await asSa(() => svc.changeMemberRole("m-2", {
      role: "CLIENT", tenantId: "tenant-a", contactType: "APPROVER", reason: "client login",
    })) as Row;
    expect(changed).toMatchObject({
      role: "CLIENT", tenantId: "tenant-a", contactType: "APPROVER",
      specialistType: null, isActive: false,
    });
  });
});

describe("D-01 domain actor mapping from DB identity", () => {
  it("DB SA/Admin UUID reads roster + creates client; ghost/vendor/inactive still forbidden; AM scope honestly empty", () => {
    const svc = new DomainService(seedRosterRepository());
    const dbSa = { userId: "11111111-1111-4111-8111-111111111111", dbRole: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null, isActive: true };
    expect(svc.listClients(dbSa)).toHaveLength(9);
    expect(svc.getHomeSummary(dbSa)).toMatchObject({ rosterTotal: 9, setupPending: 9, retainerTotal: null });
    const created = svc.createClient(dbSa, { name: "New Co" } as never);
    expect(created.status).toBe("SETUP_PENDING");
    expect(svc.listClients({ userId: "am-uuid", dbRole: "ACCOUNT_MANAGER", tenantId: null, accessibleTenantIds: ["tenant-uuid"], isActive: true })).toEqual([]);
    expect(() => svc.listClients({ userId: "ghost" })).toThrow();
    expect(() => svc.listClients({ userId: "v-uuid", dbRole: "VENDOR", tenantId: "t", isActive: true })).toThrow();
    expect(() => svc.listClients({ ...dbSa, isActive: false })).toThrow();
    // Seed actor path unchanged.
    expect(svc.listClients({ userId: "sa-1" })).toHaveLength(10);
  });
});

// --- D-05 fake workflow DB (subset of run17 harness surface) ---
type Row = Record<string, unknown>;
function match(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, cond]) => {
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Row;
      if ("in" in c) return (c.in as unknown[]).includes(row[k]);
      return false;
    }
    return row[k] === cond;
  });
}
class Fake {
  tables = new Map<string, Row[]>(); private n = 0;
  rows(t: string): Row[] { if (!this.tables.has(t)) this.tables.set(t, []); return this.tables.get(t)!; }
  seed(t: string, row: Row): void { this.rows(t).push({ version: 1, ...row }); }
  delegate(t: string) {
    return {
      create: async ({ data }: { data: Row }) => {
        const row = { id: `${t}-${++this.n}`, version: 1, createdAt: new Date(), ...data };
        this.rows(t).push(row); return { ...row };
      },
      findFirst: async ({ where }: { where?: Row } = {}) =>
        this.rows(t).find((r) => match(r, where)) ?? null,
      findMany: async ({ where, take }: { where?: Row; take?: number } = {}) =>
        this.rows(t).filter((r) => match(r, where)).slice(0, take ?? 999),
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        let count = 0;
        for (const row of this.rows(t)) if (match(row, where)) {
          for (const [k, v] of Object.entries(data)) {
            row[k] = v !== null && typeof v === "object" && "increment" in (v as Row)
              ? (row[k] as number) + ((v as Row).increment as number) : v;
          }
          count += 1;
        }
        return { count };
      },
      count: async ({ where }: { where?: Row } = {}) =>
        this.rows(t).filter((r) => match(r, where)).length,
    };
  }
  tx(): never {
    const names = ["tenant", "clientContact", "businessUnit", "taxProfile", "contract",
      "clientAssignment", "user", "auditLog", "outboxEvent"];
    return Object.fromEntries(names.map((t) => [t, this.delegate(t)])) as never;
  }
}
const sa: WorkflowActor = { id: "sa-1", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null };
const admin: WorkflowActor = { id: "admin-1", role: "ADMIN", tenantId: null, accessibleTenantIds: null };
const clientA: WorkflowActor = { id: "c-1", role: "CLIENT", tenantId: "tenant-a", accessibleTenantIds: ["tenant-a"] };

describe("D-05 onboarding checklist + prerequisite CRUD", () => {
  it("checklist missing shrinks as prerequisites are created; ACTIVE then passes; tax SA-only; unsigned contract does not satisfy", async () => {
    const fake = new Fake();
    fake.seed("tenant", { id: "tenant-a", brandName: "A", legalName: "A", status: "ONBOARDING" });
    fake.seed("user", { id: "am-1", role: "ACCOUNT_MANAGER", isActive: true, keycloakId: "kc-am" });
    fake.seed("user", { id: "am-pending", role: "ACCOUNT_MANAGER", isActive: false, keycloakId: "pending:am@x.co" });
    const runner: TxRunner = {
      scoped: async (_t, fn) => fn(fake.tx()),
      agency: async (fn) => fn(fake.tx()),
      system: async (fn) => fn(fake.tx()),
    };
    const lf = new DbLifecycleFinanceService(new WorkflowRepository(runner), () => new Date("2026-12-09T00:00:00Z"));

    const before = await lf.getOnboardingChecklist(admin, "tenant-a");
    expect(before.readyForActive).toBe(false);
    expect(before.missing).toEqual(["contacts", "services/businessUnit", "taxProfile", "signedContract", "accountManager"]);
    await expect(lf.getOnboardingChecklist(clientA, "tenant-a")).rejects.toMatchObject({ code: "not_found" });
    await expect(lf.createTaxProfile(admin, "tenant-a", { gstin: "08ABCDE1234F1Z5" }))
      .rejects.toMatchObject({ code: "forbidden" });

    await lf.createClientContact(admin, "tenant-a", { name: "Owner", contactType: "OWNER", isPrimary: true });
    await lf.createBusinessUnit(admin, "tenant-a", { name: "Main", niche: "GYM_FITNESS", headlineKpi: "leads" });
    await lf.createTaxProfile(sa, "tenant-a", { gstin: "08abcde1234f1z5", placeOfSupply: "08" });
    const draft = await lf.createContract(admin, "tenant-a", { startDate: "2026-12-01", endDate: "2027-12-01" });
    expect(draft).toMatchObject({ status: "DRAFT", signed: false });
    expect((await lf.getOnboardingChecklist(sa, "tenant-a")).missing).toEqual(["signedContract", "accountManager"]);

    await expect(lf.assignAccountManager(admin, "tenant-a", { userId: "am-pending", reason: "x" }))
      .rejects.toMatchObject({ reason: "AM_ASSIGNEE" });
    const assigned = await lf.assignAccountManager(admin, "tenant-a", { userId: "am-1", reason: "onboarding" });
    expect(assigned).toMatchObject({ kind: "ACCOUNT_MANAGER", alreadyAssigned: false });
    expect(fake.rows("clientAssignment")[0]).toMatchObject({ kind: "ACCOUNT_MANAGER", userId: "am-1" });
    expect(await lf.assignAccountManager(admin, "tenant-a", { userId: "am-1", reason: "again" }))
      .toMatchObject({ alreadyAssigned: true });

    await lf.createContract(sa, "tenant-a", {
      startDate: "2026-12-01", endDate: "2027-12-01",
      signatureProof: { provider: "esign-test", providerRef: "ref-9", verifiedAt: "2026-12-09T00:00:00.000Z" },
    });
    const ready = await lf.getOnboardingChecklist(admin, "tenant-a");
    expect(ready).toMatchObject({ readyForActive: true, missing: [] });
    expect(await lf.listClientContacts(admin, "tenant-a")).toHaveLength(1);
    expect(await lf.listContracts(admin, "tenant-a")).toHaveLength(2);
    const active = await lf.transitionClient(admin, "tenant-a", "ACTIVE");
    expect(active.status).toBe("ACTIVE");
  });
});
