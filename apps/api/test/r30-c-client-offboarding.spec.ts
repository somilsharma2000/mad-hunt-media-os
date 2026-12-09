// R30-C — client offboarding transition (ACTIVE->OFFBOARDING->ARCHIVED).
// Fake Prisma delegates only: NO real DB. Proves the revocation sweep,
// freeze, preservation, idempotent replay, SA-only authz and
// cross-tenant isolation at service level. RLS/real-DB proof remains
// NOT-RUN (Prisma engine unavailable, R29) — production BLOCK.
import { CanonicalDomainService, type CanonicalActor } from "../src/domain/canonical-domain.service";
import { DbContentWorkflowService } from "../src/domain/db-content-workflow.service";
import { DbLifecycleFinanceService } from "../src/domain/db-lifecycle-finance.service";
import {
  WorkflowRepository, type TxRunner, type WorkflowActor,
} from "../src/domain/db-workflow-repository";
import {
  clientDataExportSlot, isClientFrozen,
} from "../src/domain/client-offboarding";

type Row = Record<string, unknown>;
const clone = <T>(v: T): T => {
  if (v instanceof Date) return new Date(v.getTime()) as T;
  if (Array.isArray(v)) return v.map((x) => clone(x)) as T;
  if (v !== null && typeof v === "object")
    return Object.fromEntries(Object.entries(v as Row).map(([k, x]) => [k, clone(x)])) as T;
  return v;
};
function matchWhere(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const val = row[key];
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Row;
      if ("in" in c) return (c.in as unknown[]).includes(val);
      if ("notIn" in c) return !(c.notIn as unknown[]).includes(val);
      if ("lte" in c) return (val as Date) <= (c.lte as Date);
      if ("gte" in c) return (val as Date) >= (c.gte as Date);
      return false;
    }
    if (val instanceof Date && cond instanceof Date) return val.getTime() === cond.getTime();
    return val === cond;
  });
}

class FakePrisma {
  tables = new Map<string, Row[]>();
  private counter = 0;
  rows(table: string): Row[] {
    if (!this.tables.has(table)) this.tables.set(table, []);
    return this.tables.get(table)!;
  }
  seed(table: string, row: Row): Row {
    const r = { version: 1, createdAt: new Date("2026-12-01T00:00:00Z"), ...row };
    this.rows(table).push(r);
    return r;
  }
  delegate(table: string) {
    return {
      create: async ({ data }: { data: Row }) => {
        this.counter += 1;
        const row: Row = {
          id: `${table}-${this.counter}`, version: 1,
          createdAt: new Date(), updatedAt: new Date(), ...clone(data),
        };
        this.rows(table).push(row);
        return clone(row);
      },
      createMany: async ({ data }: { data: Row[] }) => {
        for (const d of data) this.rows(table).push({ version: 1, createdAt: new Date(), ...clone(d) });
        return { count: data.length };
      },
      findFirst: async (args: { where?: Row } = {}) => {
        const found = this.rows(table).filter((r) => matchWhere(r, args.where));
        return found.length ? clone(found[0]) : null;
      },
      findMany: async (args: { where?: Row; take?: number } = {}) => {
        const found = this.rows(table).filter((r) => matchWhere(r, args.where));
        return clone(args.take ? found.slice(0, args.take) : found);
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        let count = 0;
        for (const row of this.rows(table)) {
          if (!matchWhere(row, where)) continue;
          for (const [k, v] of Object.entries(data)) {
            row[k] = v !== null && typeof v === "object" && !(v instanceof Date) &&
              "increment" in (v as Row)
              ? (row[k] as number) + ((v as Row).increment as number)
              : clone(v);
          }
          count += 1;
        }
        return { count };
      },
      deleteMany: async ({ where }: { where: Row }) => {
        const before = this.rows(table).length;
        this.tables.set(table, this.rows(table).filter((r) => !matchWhere(r, where)));
        return { count: before - this.rows(table).length };
      },
      count: async ({ where }: { where?: Row } = {}) =>
        this.rows(table).filter((r) => matchWhere(r, where)).length,
    };
  }
  tx(): never {
    const names = [
      "tenant", "user", "clientContact", "powerGrant", "breakGlassGrant",
      "previewSession", "connection", "retainer", "project", "approval",
      "approvalVersion", "notification", "vaultDocument", "vaultAccess",
      "clientAssignment", "thread", "threadParticipant", "encryptedToken",
      "invoice", "report", "reportSection", "reportSectionFigure", "auditLog", "ticket",
      "ticketMessage", "task", "outboxEvent", "businessUnit", "taxProfile",
      "contract", "lead", "proposal", "file",
    ];
    return Object.fromEntries(names.map((n) => [n, this.delegate(n)])) as never;
  }
}

const NOW = new Date("2026-12-09T10:00:00.000Z");
const A = "tenant-a";
const B = "tenant-b";

/** Seed one fully-live client tenant (portal users, grants, work,
 *  money, docs) so the sweep has something real to revoke/preserve. */
function seedClient(fake: FakePrisma, t: string, status = "ACTIVE"): void {
  fake.seed("tenant", {
    id: t, brandName: `Client ${t}`, legalName: `Client ${t}`, status,
    currency: "INR", timezone: "Asia/Kolkata", archivedAt: null,
  });
  fake.seed("user", { id: `${t}-owner`, tenantId: t, role: "CLIENT", isActive: true, keycloakId: `kc-${t}-owner`, contactType: "OWNER" });
  fake.seed("user", { id: `${t}-viewer`, tenantId: t, role: "CLIENT", isActive: true, keycloakId: `kc-${t}-viewer`, contactType: "VIEWER" });
  fake.seed("clientContact", { id: `${t}-contact`, tenantId: t, userId: `${t}-owner`, name: "Owner", isActive: true });
  fake.seed("powerGrant", { id: `${t}-grant`, userId: "team-1", tenantId: t, module: "CONTENT", action: "EDIT", revokedAt: null });
  fake.seed("breakGlassGrant", { id: `${t}-bg`, holderId: "team-1", approverId: "sa-1", scopeType: "CLIENT", scopeId: t, status: "ACTIVE", revokedAt: null });
  fake.seed("previewSession", { id: `${t}-preview`, adminId: "sa-1", targetUserId: `${t}-owner`, endedAt: null });
  fake.seed("connection", { id: `${t}-conn`, tenantId: t, type: "META", state: "CONNECTED", lastError: null });
  fake.seed("encryptedToken", { id: `${t}-token`, connectionId: `${t}-conn`, tenantId: t });
  fake.seed("retainer", { id: `${t}-retainer`, tenantId: t, status: "ACTIVE", amountPaise: 100000 });
  fake.seed("project", { id: `${t}-project`, tenantId: t, name: "Work", status: "ACTIVE", ownerId: "am-1" });
  fake.seed("approval", { id: `${t}-approval`, tenantId: t, fileId: `${t}-file`, fileVersion: 1, status: "PENDING", assignedApproverId: `${t}-owner` });
  fake.seed("notification", { id: `${t}-notif`, tenantId: t, userId: `${t}-owner`, status: "PENDING", failureReason: null });
  fake.seed("vaultDocument", { id: `${t}-doc`, tenantId: t, title: "Agreement" });
  fake.seed("vaultAccess", { id: `${t}-vault-client`, documentId: `${t}-doc`, userId: `${t}-owner`, revokedAt: null });
  fake.seed("vaultAccess", { id: `${t}-vault-staff`, documentId: `${t}-doc`, userId: "am-1", revokedAt: null });
  fake.seed("clientAssignment", { id: `${t}-assign-am`, userId: "am-1", tenantId: t, kind: "ACCOUNT_MANAGER", unassignedAt: null });
  fake.seed("clientAssignment", { id: `${t}-assign-team`, userId: "team-1", tenantId: t, kind: "TEAM", unassignedAt: null });
  fake.seed("thread", { id: `${t}-thread`, tenantId: t, scopeType: "CLIENT", scopeId: t, title: "Client thread" });
  fake.seed("threadParticipant", { threadId: `${t}-thread`, userId: `${t}-owner` });
  fake.seed("threadParticipant", { threadId: `${t}-thread`, userId: "am-1" });
  fake.seed("invoice", { id: `${t}-invoice`, tenantId: t, number: `INV-${t}`, status: "ISSUED", totalPaise: 118000 });
  fake.seed("report", { id: `${t}-report`, tenantId: t, title: "Monthly", status: "PUBLISHED" });
  fake.seed("ticket", { id: `${t}-ticket`, tenantId: t, title: "Help", status: "OPEN", priority: "P3" });
  fake.seed("task", { id: `${t}-task`, tenantId: t, projectId: `${t}-project`, title: "Post", status: "TODO" });
}

function harness() {
  const fake = new FakePrisma();
  seedClient(fake, A);
  seedClient(fake, B);
  fake.seed("user", { id: "am-1", tenantId: null, role: "ACCOUNT_MANAGER", isActive: true, keycloakId: "kc-am-1" });
  fake.seed("user", { id: "team-1", tenantId: null, role: "TEAM", isActive: true, keycloakId: "kc-team-1" });
  // Agency-wide grant must survive a single client's offboarding.
  fake.seed("powerGrant", { id: "agency-grant", userId: "team-1", tenantId: null, module: "CONTENT", action: "VIEW", revokedAt: null });
  const runner: TxRunner = {
    scoped: async (_t, fn) => fn(fake.tx()),
    agency: async (fn) => fn(fake.tx()),
    system: async (fn) => fn(fake.tx()),
  };
  const repo = new WorkflowRepository(runner);
  const now = () => new Date(NOW);
  return {
    fake,
    lf: new DbLifecycleFinanceService(repo, now),
    content: new DbContentWorkflowService(repo, now),
    canonical: new CanonicalDomainService(repo, now),
  };
}
const sa: WorkflowActor = { id: "sa-1", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null, isActive: true };
const admin: WorkflowActor = { id: "admin-1", role: "ADMIN", tenantId: null, accessibleTenantIds: null, isActive: true };
const amA: WorkflowActor = { id: "am-1", role: "ACCOUNT_MANAGER", tenantId: null, accessibleTenantIds: [A], isActive: true };
const clientA: WorkflowActor = { id: `${A}-owner`, role: "CLIENT", tenantId: A, accessibleTenantIds: [A], contactType: "OWNER", isActive: true };
const saC: CanonicalActor = { id: "sa-1", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null, isActive: true };
const adminC: CanonicalActor = { id: "admin-1", role: "ADMIN", tenantId: null, accessibleTenantIds: null, isActive: true };
const row = (fake: FakePrisma, table: string, id: string): Row =>
  fake.rows(table).find((r) => r.id === id)!;

describe("R30-C client offboarding", () => {
  it("ACTIVE->OFFBOARDING revokes portal/grants, freezes billing/work, preserves history, B untouched", async () => {
    const { fake, lf } = harness();
    const updated = await lf.transitionClient(sa, A, "OFFBOARDING");
    expect(updated.status).toBe("OFFBOARDING");
    expect(updated.archivedAt ?? null).toBeNull();

    // Portal access dead + watermark set; staff untouched.
    for (const id of [`${A}-owner`, `${A}-viewer`]) {
      expect(row(fake, "user", id)).toMatchObject({ isActive: false });
      expect((row(fake, "user", id).sessionsRevokedBefore as Date).getTime()).toBe(NOW.getTime());
    }
    expect(row(fake, "user", "am-1").isActive).toBe(true);
    expect(row(fake, "clientContact", `${A}-contact`).isActive).toBe(false);
    expect(row(fake, "powerGrant", `${A}-grant`).revokedAt).toBeTruthy();
    expect(row(fake, "powerGrant", "agency-grant").revokedAt).toBeNull();
    expect(row(fake, "breakGlassGrant", `${A}-bg`)).toMatchObject({ status: "REVOKED" });
    expect(row(fake, "previewSession", `${A}-preview`).endedAt).toBeTruthy();
    expect(row(fake, "connection", `${A}-conn`).state).toBe("DISCONNECTED");
    expect(row(fake, "retainer", `${A}-retainer`).status).toBe("ENDED");
    expect(row(fake, "project", `${A}-project`).status).toBe("PAUSED");
    expect(row(fake, "approval", `${A}-approval`).status).toBe("CANCELLED");
    expect(row(fake, "notification", `${A}-notif`).status).toBe("FAILED");
    expect(row(fake, "vaultAccess", `${A}-vault-client`).revokedAt).toBeTruthy();
    // Wrap-up access survives OFFBOARDING; dies only at ARCHIVED.
    expect(row(fake, "vaultAccess", `${A}-vault-staff`).revokedAt).toBeNull();
    expect(row(fake, "clientAssignment", `${A}-assign-am`).unassignedAt).toBeNull();
    expect(fake.rows("encryptedToken").some((r) => r.id === `${A}-token`)).toBe(true);

    // Preserved in place, never rewritten/deleted.
    expect(row(fake, "invoice", `${A}-invoice`)).toMatchObject({ status: "ISSUED", totalPaise: 118000 });
    expect(row(fake, "report", `${A}-report`).status).toBe("PUBLISHED");
    expect(row(fake, "ticket", `${A}-ticket`).status).toBe("OPEN");
    expect(row(fake, "task", `${A}-task`).status).toBe("TODO");

    // Audit detail carries sweep counts + honest export slot.
    const audit = fake.rows("auditLog").find((r) => r.action === "client.offboarding")!;
    const detail = audit.detail as Row;
    expect(detail.sweep).toMatchObject({
      portalUsersRevoked: 2, powerGrantsRevoked: 1, retainersEnded: 1,
      preservedInvoices: 1, preservedReports: 1, openTicketsRemaining: 1,
    });
    expect(detail.dataExport).toMatchObject({ status: "NOT_CONNECTED", available: false });
    const outbox = fake.rows("outboxEvent").find((r) => r.eventType === "CLIENT_STATUS_CHANGED")!;
    expect((outbox.payload as Row).sweep).toMatchObject({ portalUsersRevoked: 2 });

    // Cross-tenant: B fully live.
    expect(row(fake, "tenant", B).status).toBe("ACTIVE");
    expect(row(fake, "user", `${B}-owner`).isActive).toBe(true);
    expect(row(fake, "powerGrant", `${B}-grant`).revokedAt).toBeNull();
    expect(row(fake, "retainer", `${B}-retainer`).status).toBe("ACTIVE");
    expect(row(fake, "connection", `${B}-conn`).state).toBe("CONNECTED");
  });

  it("OFFBOARDING->ARCHIVED ends assignments/vault/threads/tokens and stamps archivedAt", async () => {
    const { fake, lf } = harness();
    await lf.transitionClient(sa, A, "OFFBOARDING");
    const archived = await lf.transitionClient(sa, A, "ARCHIVED");
    expect(archived.status).toBe("ARCHIVED");
    expect((archived.archivedAt as Date).getTime()).toBe(NOW.getTime());
    expect(row(fake, "clientAssignment", `${A}-assign-am`).unassignedAt).toBeTruthy();
    expect(row(fake, "clientAssignment", `${A}-assign-team`).unassignedAt).toBeTruthy();
    expect(row(fake, "vaultAccess", `${A}-vault-staff`).revokedAt).toBeTruthy();
    expect(fake.rows("threadParticipant").filter((r) => r.threadId === `${A}-thread`)).toEqual([]);
    expect(fake.rows("threadParticipant").filter((r) => r.threadId === `${B}-thread`)).toHaveLength(2);
    expect(fake.rows("encryptedToken").some((r) => r.id === `${A}-token`)).toBe(false);
    expect(fake.rows("encryptedToken").some((r) => r.id === `${B}-token`)).toBe(true);
    // History still preserved after archive.
    expect(fake.rows("invoice").filter((r) => r.tenantId === A)).toHaveLength(1);
    expect(fake.rows("report").filter((r) => r.tenantId === A)).toHaveLength(1);
    expect(fake.rows("auditLog").filter((r) => r.tenantId === A).length).toBeGreaterThanOrEqual(2);
  });

  it("replay is idempotent; a late grant is caught by the replay sweep", async () => {
    const { fake, lf } = harness();
    const first = await lf.transitionClient(sa, A, "OFFBOARDING");
    const auditCount = fake.rows("auditLog").length;
    const replay = await lf.transitionClient(sa, A, "OFFBOARDING");
    expect(replay.version).toBe(first.version);
    expect(fake.rows("auditLog")).toHaveLength(auditCount);

    fake.seed("powerGrant", { id: "late-grant", userId: "team-1", tenantId: A, module: "ADS", action: "EDIT", revokedAt: null });
    await lf.transitionClient(sa, A, "OFFBOARDING");
    expect(row(fake, "powerGrant", "late-grant").revokedAt).toBeTruthy();
    expect(fake.rows("auditLog").some((r) => r.action === "client.offboarding_sweep")).toBe(true);

    const archived = await lf.transitionClient(sa, A, "ARCHIVED");
    const archivedReplay = await lf.transitionClient(sa, A, "ARCHIVED");
    expect(archivedReplay.version).toBe(archived.version);
  });

  it("authz: SA only for offboarding/archive; Admin keeps PAUSED; AM/Client denied", async () => {
    const { fake, lf } = harness();
    await expect(lf.transitionClient(admin, A, "OFFBOARDING"))
      .rejects.toMatchObject({ code: "forbidden", reason: "OFFBOARDING_SA_ONLY" });
    await expect(lf.transitionClient(amA, A, "OFFBOARDING"))
      .rejects.toMatchObject({ code: "forbidden" });
    await expect(lf.transitionClient(clientA, A, "OFFBOARDING"))
      .rejects.toMatchObject({ code: "forbidden" });
    // Denied attempts changed nothing.
    expect(row(fake, "tenant", A).status).toBe("ACTIVE");
    expect(row(fake, "user", `${A}-owner`).isActive).toBe(true);

    const paused = await lf.transitionClient(admin, A, "PAUSED");
    expect(paused.status).toBe("PAUSED");
    await expect(lf.transitionClient(admin, A, "OFFBOARDING"))
      .rejects.toMatchObject({ reason: "OFFBOARDING_SA_ONLY" });
    const off = await lf.transitionClient(sa, A, "OFFBOARDING");
    expect(off.status).toBe("OFFBOARDING");
    await expect(lf.transitionClient(admin, A, "ARCHIVED"))
      .rejects.toMatchObject({ reason: "OFFBOARDING_SA_ONLY" });
    await expect(lf.transitionClient(admin, A, "CHURNED"))
      .rejects.toMatchObject({ reason: "OFFBOARDING_SA_ONLY" });
  });

  it("invalid transitions and stale OCC change nothing", async () => {
    const { fake, lf } = harness();
    await expect(lf.transitionClient(sa, A, "ARCHIVED"))
      .rejects.toMatchObject({ code: "conflict", reason: "INVALID_TRANSITION" });
    await expect(lf.transitionClient(sa, A, "OFFBOARDING", 99))
      .rejects.toMatchObject({ code: "conflict", reason: "STALE_VERSION" });
    expect(row(fake, "user", `${A}-owner`).isActive).toBe(true);
    await lf.transitionClient(sa, A, "OFFBOARDING");
    await expect(lf.transitionClient(sa, A, "ACTIVE"))
      .rejects.toMatchObject({ reason: "INVALID_TRANSITION" });
    await lf.transitionClient(sa, A, "CHURNED", undefined, { churnReason: "CONTRACT_END_NO_RENEW" });
    expect(row(fake, "tenant", A).status).toBe("CHURNED");
    await expect(lf.transitionClient(sa, A, "OFFBOARDING"))
      .rejects.toMatchObject({ reason: "INVALID_TRANSITION" });
    await expect(lf.transitionClient(sa, "tenant-missing", "OFFBOARDING"))
      .rejects.toMatchObject({ code: "not_found" });
  });

  it("SETUP_PENDING->ARCHIVED also sweeps (roster cleanup cannot leave live access)", async () => {
    const { fake, lf } = harness();
    seedClient(fake, "tenant-c", "SETUP_PENDING");
    const archived = await lf.transitionClient(sa, "tenant-c", "ARCHIVED");
    expect(archived.status).toBe("ARCHIVED");
    expect(row(fake, "user", "tenant-c-owner").isActive).toBe(false);
    expect(row(fake, "clientAssignment", "tenant-c-assign-am").unassignedAt).toBeTruthy();
  });

  it("freeze: no new work for offboarding client on any create surface; B unaffected", async () => {
    const { lf, content, canonical } = harness();
    await lf.transitionClient(sa, A, "OFFBOARDING");
    const frozen = { code: "conflict", reason: "CLIENT_FROZEN" };
    await expect(lf.createRetainer(sa, A, { amountPaise: 1000, billingCycle: "MONTHLY", startDate: "2026-12-10" })).rejects.toMatchObject(frozen);
    await expect(lf.createClientContact(sa, A, { name: "New" })).rejects.toMatchObject(frozen);
    await expect(lf.createBusinessUnit(sa, A, { name: "BU", niche: "OTHER", headlineKpi: "Leads" })).rejects.toMatchObject(frozen);
    await expect(lf.createTaxProfile(sa, A, { legalName: "X" })).rejects.toMatchObject(frozen);
    await expect(lf.createContract(sa, A, { startDate: "2026-12-10", endDate: "2027-12-10" })).rejects.toMatchObject(frozen);
    await expect(lf.assignAccountManager(sa, A, { userId: "am-1", reason: "x" })).rejects.toMatchObject(frozen);
    await expect(content.createApproval(sa, A, {
      fileId: "f1", fileVersion: 1, sha256: "a".repeat(64), assignedApproverId: "am-1",
    })).rejects.toMatchObject(frozen);
    await expect(content.createReport(sa, A, {
      title: "Final", periodStart: "2026-11-01", periodEnd: "2026-11-30",
      source: "Meta", lastSyncAt: "2026-12-01",
    })).rejects.toMatchObject(frozen);
    await expect(canonical.createProject(saC, { clientId: A, title: "New work" })).rejects.toMatchObject(frozen);
    await expect(canonical.createTicket(saC, { clientId: A, title: "Help", priority: "P3" })).rejects.toMatchObject(frozen);
    await expect(canonical.createTask(saC, {
      projectId: `${A}-project`, title: "Post", brief: "what done looks like",
      priority: "MEDIUM", module: "CONTENT", assigneeId: "team-1",
    })).rejects.toMatchObject(frozen);
    // Other tenant still creates normally.
    const project = await canonical.createProject(saC, { clientId: B, title: "B work" });
    expect(project.clientId).toBe(B);
    expect(isClientFrozen("OFFBOARDING")).toBe(true);
    expect(isClientFrozen("ACTIVE")).toBe(false);
  });

  it("export slot is honest NOT_CONNECTED, SA only, with preserved counts", async () => {
    const { lf } = harness();
    await lf.transitionClient(sa, A, "OFFBOARDING");
    const slot = await lf.getClientDataExportSlot(sa, A);
    expect(slot).toMatchObject({
      tenantId: A, clientStatus: "OFFBOARDING", status: "NOT_CONNECTED",
      available: false, preserved: { invoices: 1, reports: 1 },
    });
    expect(slot.reason).toMatch(/no export file has been generated/i);
    await expect(lf.getClientDataExportSlot(admin, A))
      .rejects.toMatchObject({ code: "forbidden" });
    await expect(lf.getClientDataExportSlot(sa, "tenant-missing"))
      .rejects.toMatchObject({ code: "not_found" });
    expect(clientDataExportSlot(A, "ACTIVE").available).toBe(false);
  });

  it("canonical surface runs the same sweep and SA-only gate", async () => {
    const { fake, canonical } = harness();
    await expect(canonical.transitionClient(adminC, A, "OFFBOARDING"))
      .rejects.toMatchObject({ code: "forbidden", reason: "OFFBOARDING_SA_ONLY" });
    const updated = await canonical.transitionClient(saC, A, "OFFBOARDING");
    expect(updated.status).toBe("OFFBOARDING");
    expect(row(fake, "user", `${A}-owner`).isActive).toBe(false);
    expect(row(fake, "powerGrant", `${A}-grant`).revokedAt).toBeTruthy();
    expect(row(fake, "retainer", `${A}-retainer`).status).toBe("ENDED");
    expect(row(fake, "user", `${B}-owner`).isActive).toBe(true);
    // Idempotent replay on canonical surface too.
    const replay = await canonical.transitionClient(saC, A, "OFFBOARDING");
    expect(replay.status).toBe("OFFBOARDING");
  });
});
