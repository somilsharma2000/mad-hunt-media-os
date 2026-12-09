// R25-B identity/onboarding gaps (audit D-03/D-05/D-06/D-09/D-10).
// Fake delegates ONLY: no real DB, no live Keycloak, no hardware MFA —
// those remain external blockers. Proves local enforcement logic.
import { prisma } from "../src/tenancy/tenant.prisma";
import { tenantContextStorage, type TenantContext } from "../src/tenancy/tenant-context";
import { SpecialistsService } from "../src/specialists/specialists.service";
import { BreakGlassService } from "../src/auth/break-glass.service";
import { OffboardingService } from "../src/auth/offboarding.service";
import { resolveAccessibleScope } from "../src/auth/identity";
import { assertBreakGlassAllows } from "../src/auth/policy";
import { DbLifecycleFinanceService } from "../src/domain/db-lifecycle-finance.service";
import { WorkflowRepository, type TxRunner, type WorkflowActor } from "../src/domain/db-workflow-repository";

type Row = Record<string, unknown>;
const audit = { log: async () => undefined, logInTx: async () => undefined } as never;
function install(fakes: Record<string, unknown>): void {
  const p = prisma as unknown as Record<string, unknown>;
  for (const key of Object.keys(p)) delete p[key];
  p.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  p.$executeRawUnsafe = async () => undefined;
  Object.assign(p, fakes);
}
const ctx = (over: Partial<TenantContext> = {}): TenantContext => ({
  userId: "sa-1", keycloakId: "k-sa", role: "SUPER_ADMIN", tenantId: null,
  accessibleTenantIds: null, isActive: true, grants: [],
  authMethods: ["hwk"], authTimeSec: Math.floor(Date.now() / 1000), ...over,
});
const as = <T>(c: TenantContext, fn: () => Promise<T>): Promise<T> => tenantContextStorage.run(c, fn);

describe("D-09 break-glass enforcement", () => {
  it("scope conferral: AM/TEAM only, never CLIENT/VENDOR", () => {
    const team = { id: "t1", role: "TEAM", tenantId: null };
    expect(resolveAccessibleScope(team, [{ tenantId: "a" }], [], ["bg-tenant"]).accessibleTenantIds)
      .toEqual(expect.arrayContaining(["a", "bg-tenant"]));
    expect(resolveAccessibleScope({ id: "c1", role: "CLIENT", tenantId: "a" }, [], [], ["bg-tenant"]).accessibleTenantIds)
      .toEqual(["a"]);
    expect(resolveAccessibleScope({ id: "v1", role: "VENDOR", tenantId: "a" }, [], [], ["bg-tenant"]).accessibleTenantIds)
      .toEqual([]);
  });

  it("policy lifetime measured from approval, not request", () => {
    const created = new Date("2026-12-09T00:00:00Z");
    const approved = new Date("2026-12-09T20:00:00Z");
    const g = {
      status: "ACTIVE", holderId: "h", approverId: "ap", scopeType: "CLIENT" as const, scopeId: "t",
      reason: "r", incidentId: "I", createdAt: created, approvedAt: approved,
      expiresAt: new Date(approved.getTime() + 4 * 3600e3), revokedAt: null,
    };
    const use = { userId: "h", action: "VIEW_CLIENT", scopeType: "CLIENT" as const, scopeId: "t" };
    expect(() => assertBreakGlassAllows(g, use, new Date(approved.getTime() + 3600e3))).not.toThrow();
    expect(() => assertBreakGlassAllows(g, use, new Date(approved.getTime() + 5 * 3600e3))).toThrow(/expired/);
  });

  it("approve re-pins expiry to approval+duration; self/never-approved review refused; pending list excludes rejected", async () => {
    const createdAt = new Date(Date.now() - 2 * 3600e3);
    const store = new Map<string, Row>([
      ["bg-1", {
        id: "bg-1", holderId: "team-1", approverId: "admin-1", scopeType: "CLIENT", scopeId: "tenant-a",
        reason: "incident", incidentId: "INC-1", status: "REQUESTED", approvedAt: null, revokedAt: null,
        createdAt, expiresAt: new Date(createdAt.getTime() + 4 * 3600e3), reviewedAt: null,
      }],
      ["bg-rej", {
        id: "bg-rej", holderId: "team-1", approverId: "admin-1", scopeType: "CLIENT", scopeId: "tenant-a",
        reason: "x", incidentId: "INC-2", status: "REVOKED", approvedAt: null,
        revokedAt: new Date(), createdAt, expiresAt: new Date(Date.now() - 3600e3), reviewedAt: null,
      }],
    ]);
    const users: Record<string, Row> = {
      "sa-1": { id: "sa-1", role: "SUPER_ADMIN", isActive: true },
      "admin-1": { id: "admin-1", role: "ADMIN", isActive: true },
      "team-1": { id: "team-1", role: "TEAM", isActive: true },
    };
    install({
      user: {
        findUnique: async ({ where }: { where: Row }) => users[where.id as string] ?? null,
        findMany: async () => [{ id: "sa-1" }],
      },
      tenant: { findUnique: async () => ({ id: "tenant-a" }) },
      breakGlassGrant: {
        findUnique: async ({ where }: { where: Row }) => store.get(where.id as string) ?? null,
        update: async ({ where, data }: { where: Row; data: Row }) => {
          const g = store.get(where.id as string)!; Object.assign(g, data); return g;
        },
        updateMany: async ({ where, data }: { where: Row; data: Row }) => {
          const g = store.get(where.id as string);
          if (!g || g.status !== where.status || g.revokedAt) return { count: 0 };
          Object.assign(g, data); return { count: 1 };
        },
        findMany: async ({ where }: { where: Row }) => [...store.values()].filter((g) =>
          !g.reviewedAt && (where.approvedAt ? Boolean(g.approvedAt) : true)),
      },
      auditLog: { create: async ({ data }: { data: Row }) => data, findMany: async () => [], findFirst: async () => null },
      notification: { create: async ({ data }: { data: Row }) => data },
    });
    const svc = new BreakGlassService();
    const before = Date.now();
    const approved = await as(ctx({ userId: "admin-1", role: "ADMIN" }), () => svc.approveGrant("bg-1"));
    // 4h requested, requested 2h ago: expiry must be ~approval+4h, not request+4h.
    expect((approved.expiresAt as Date).getTime()).toBeGreaterThanOrEqual(before + 4 * 3600e3 - 5000);
    await as(ctx(), () => svc.revokeGrant("bg-1", "closed"));
    // Approver cannot review own grant (even presenting as SA context id=admin-1 is not SA; use holder id)
    await expect(as(ctx({ userId: "team-1" }), () => svc.reviewGrant("bg-1", "self")))
      .rejects.toThrow(/cannot review their own/);
    await expect(as(ctx(), () => svc.reviewGrant("bg-rej", "rejected")))
      .rejects.toThrow(/never approved/);
    const pending = await as(ctx(), () => svc.listPendingReviews());
    expect(pending.map((g) => g.id)).toEqual(["bg-1"]);
    const reviewed = await as(ctx(), () => svc.reviewGrant("bg-1", "legitimate"));
    expect(reviewed.status).toBe("REVIEWED");
  });
});

describe("D-10 offboarding completeness", () => {
  it("clears open-work ownership/threads/notifications, reports handoff orphans", async () => {
    const upd = (count: number) => async () => ({ count });
    install({
      user: {
        findUnique: async () => ({ id: "team-1", role: "TEAM", isActive: true }),
        update: async () => ({}),
      },
      powerGrant: { updateMany: upd(1) },
      clientAssignment: { updateMany: upd(1) },
      vaultAccess: { updateMany: upd(1) },
      previewSession: { updateMany: upd(0) },
      breakGlassGrant: { updateMany: upd(0) },
      taskAssignee: { deleteMany: upd(3) },
      task: { updateMany: upd(2) },
      ticket: { updateMany: upd(1) },
      lead: { updateMany: upd(1) },
      approval: { updateMany: upd(1) },
      project: { updateMany: upd(1) },
      threadParticipant: { deleteMany: upd(4) },
      notification: { updateMany: upd(5) },
      notificationPreference: { deleteMany: upd(2) },
      handoff: { count: async () => 1 },
      auditLog: { create: async () => ({}), findMany: async () => [], findFirst: async () => null },
    });
    const out = await as(ctx(), () => new OffboardingService().offboardMember("team-1", "left"));
    expect(out).toMatchObject({
      taskAssignmentsRemoved: 3, tasksUnowned: 2, ticketsUnassigned: 1, leadsUnowned: 1,
      approvalsUnassigned: 1, projectsUnowned: 1, threadParticipationsRemoved: 4,
      pendingNotificationsFailed: 5, notificationPreferencesRemoved: 2,
      openHandoffsNeedingReassignment: 2,
    });
  });
});

describe("D-03 identity gaps", () => {
  it("duplicate email refused + normalized; link cannot resurrect deactivated; role change ends assignments/grants", async () => {
    const users: Row[] = [
      { id: "m-1", keycloakId: "pending:gone@x.co", email: "gone@x.co", role: "TEAM", isActive: false, deactivatedAt: new Date(), version: 1 },
    ];
    const calls: string[] = [];
    install({
      user: {
        create: async ({ data }: { data: Row }) => { const r = { id: "m-2", version: 1, ...data }; users.push(r); return r; },
        findUnique: async ({ where }: { where: Row }) =>
          users.find((u) => (where.id ? u.id === where.id : where.email ? u.email === where.email : u.keycloakId === where.keycloakId)) ?? null,
        updateMany: async ({ where, data }: { where: Row; data: Row }) => {
          const r = users.find((u) => u.id === where.id && u.keycloakId === where.keycloakId);
          if (!r) return { count: 0 };
          const { version, ...rest } = data;
          Object.assign(r, rest, { version: (r.version as number) + ((version as Row).increment as number) });
          return { count: 1 };
        },
        update: async ({ where, data }: { where: Row; data: Row }) => {
          const r = users.find((u) => u.id === where.id)!;
          const { version, ...rest } = data;
          Object.assign(r, rest, version ? { version: (r.version as number) + ((version as Row).increment as number) } : {});
          return r;
        },
      },
      clientAssignment: { updateMany: async () => { calls.push("assign-end"); return { count: 2 }; } },
      powerGrant: { updateMany: async () => { calls.push("grant-revoke"); return { count: 1 }; } },
    });
    const svc = new SpecialistsService(audit);
    await expect(as(ctx(), () => svc.createMember({ email: " GONE@x.co ", displayName: "Dup", role: "TEAM", reason: "hire" })))
      .rejects.toThrow(/already exists/);
    const linked = await as(ctx(), () => svc.linkMemberIdentity("m-1", "kc-gone", "provisioned")) as Row;
    expect(linked).toMatchObject({ keycloakId: "kc-gone", isActive: false });
    const reactivated = await as(ctx(), () => svc.reactivateMember("m-1", "returned")) as Row;
    expect(reactivated.isActive).toBe(true);
    await as(ctx(), () => svc.changeMemberRole("m-1", { role: "ADMIN", reason: "promoted" }));
    expect(calls).toEqual(["assign-end", "grant-revoke"]);
  });
});

// --- onboarding lead -> ACTIVE ---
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
      findFirst: async ({ where }: { where?: Row } = {}) => this.rows(t).find((r) => match(r, where)) ?? null,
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
      count: async ({ where }: { where?: Row } = {}) => this.rows(t).filter((r) => match(r, where)).length,
    };
  }
  tx(): never {
    const names = ["lead", "proposal", "tenant", "clientContact", "businessUnit", "taxProfile",
      "contract", "clientAssignment", "user", "auditLog", "outboxEvent"];
    return Object.fromEntries(names.map((t) => [t, this.delegate(t)])) as never;
  }
}
const sa: WorkflowActor = { id: "sa-1", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null };
const admin: WorkflowActor = { id: "admin-1", role: "ADMIN", tenantId: null, accessibleTenantIds: null };

describe("D-05/D-06 lead -> ACTIVE via API service", () => {
  it("pending AM conversion refused; good AM converts + contact seeded; stale AM assignment does not satisfy gate; contact deactivate reopens gate", async () => {
    const fake = new Fake();
    fake.seed("lead", {
      id: "lead-1", stage: "SIGNED_CONTRACT", tenantId: null, ownerId: "am-1",
      contactName: "Owner One", contactEmail: "owner@client.co", contactPhone: null,
    });
    fake.seed("proposal", { id: "p-1", leadId: "lead-1", status: "ACCEPTED" });
    fake.seed("user", { id: "am-pending", role: "ACCOUNT_MANAGER", isActive: false, keycloakId: "pending:am@x.co" });
    fake.seed("user", { id: "am-1", role: "ACCOUNT_MANAGER", isActive: true, keycloakId: "kc-am" });
    const runner: TxRunner = {
      scoped: async (_t, fn) => fn(fake.tx()),
      agency: async (fn) => fn(fake.tx()),
      system: async (fn) => fn(fake.tx()),
    };
    const lf = new DbLifecycleFinanceService(new WorkflowRepository(runner), () => new Date("2026-12-09T00:00:00Z"));
    const proof = { provider: "esign-test", providerRef: "ref-1", verifiedAt: "2026-12-09T00:00:00.000Z" };
    await expect(lf.convertLeadToClient(admin, "lead-1", {
      clientName: "Client Co", accountManagerId: "am-pending", signatureProof: proof,
    })).rejects.toMatchObject({ reason: "AM_ASSIGNEE" });
    expect(fake.rows("tenant")).toHaveLength(0);
    const tenant = await lf.convertLeadToClient(admin, "lead-1", {
      clientName: "Client Co", accountManagerId: "am-1", signatureProof: proof,
    });
    expect(tenant.status).toBe("ONBOARDING");
    expect(fake.rows("clientContact")).toHaveLength(1);
    expect(fake.rows("clientAssignment")[0]).toMatchObject({ kind: "ACCOUNT_MANAGER", userId: "am-1" });
    let checklist = await lf.getOnboardingChecklist(admin, tenant.id);
    expect(checklist.missing).toEqual(["services/businessUnit", "taxProfile", "signedContract"]);

    await lf.createBusinessUnit(admin, tenant.id, { name: "Main", niche: "OTHER", headlineKpi: "leads" });
    await lf.createTaxProfile(sa, tenant.id, { gstin: "08ABCDE1234F1Z5" });
    await lf.createContract(admin, tenant.id, {
      startDate: "2026-12-01", endDate: "2027-12-01", signatureProof: proof,
    });
    checklist = await lf.getOnboardingChecklist(admin, tenant.id);
    expect(checklist.readyForActive).toBe(true);

    // Contact deactivation reopens the gate (CRUD update leg).
    const contactId = fake.rows("clientContact")[0].id as string;
    await lf.deactivateClientContact(admin, tenant.id, contactId);
    expect((await lf.getOnboardingChecklist(admin, tenant.id)).missing).toEqual(["contacts"]);
    await expect(lf.transitionClient(admin, tenant.id, "ACTIVE")).rejects.toMatchObject({ reason: "GATE_ONBOARDING" });
    await lf.createClientContact(admin, tenant.id, { name: "Owner One", contactType: "OWNER", isPrimary: true });

    // AM role changed away: stale kind=ACCOUNT_MANAGER row must not count.
    fake.rows("user").find((u) => u.id === "am-1")!.role = "TEAM";
    expect((await lf.getOnboardingChecklist(admin, tenant.id)).missing).toEqual(["accountManager"]);
    fake.rows("user").find((u) => u.id === "am-1")!.role = "ACCOUNT_MANAGER";
    const active = await lf.transitionClient(admin, tenant.id, "ACTIVE");
    expect(active.status).toBe("ACTIVE");
  });
});
