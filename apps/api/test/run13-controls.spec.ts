// Run 13 Worker E — negative tests for the old-service leak fixes, the
// revocation writer, break-glass alerting, webhook receiver and GUC scopes.
// Fake Prisma delegates only: NO database, NO Keycloak, NO live claim.
import { createHmac } from "node:crypto";
import { prisma, withActorScope, withAuthBootstrap } from "../src/tenancy/tenant.prisma";
import { tenantContextStorage } from "../src/tenancy/tenant-context";
import type { TenantContext } from "../src/tenancy/tenant-context";
import { AssignmentsService } from "../src/assignments/assignments.service";
import { ThreadsService } from "../src/comms/threads.service";
import { NotificationsService } from "../src/notifications/notifications.service";
import { ProjectsService } from "../src/projects/projects.service";
import { VaultService } from "../src/vault/vault.service";
import { SpecialistsService } from "../src/specialists/specialists.service";
import { RevocationService } from "../src/auth/revocation.service";
import { BreakGlassService } from "../src/auth/break-glass.service";
import { RazorpayWebhookController } from "../src/finance/razorpay.controller";
import { DomainController } from "../src/domain/domain.controller";
import { DomainService } from "../src/domain/domain.service";

const audit = { log: async () => undefined, logInTx: async () => undefined } as never; // Run21: callers audit via logInTx in mutation tx
const gucs: Record<string, string> = {};

function install(fakes: Record<string, unknown>): void {
  const p = prisma as unknown as Record<string, unknown>;
  for (const key of Object.keys(p)) delete p[key];
  p.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  p.$executeRawUnsafe = async (_sql: string, key: string, value: string) => { gucs[key] = value; };
  Object.assign(p, fakes);
}

const ctx = (over: Partial<TenantContext>): TenantContext => ({
  userId: "sa-1", keycloakId: "k-sa", role: "SUPER_ADMIN", tenantId: null,
  accessibleTenantIds: null, isActive: true, grants: [], ...over,
});
const as = <T>(c: TenantContext, fn: () => Promise<T>): Promise<T> =>
  tenantContextStorage.run(c, fn);

describe("GUC scopes (auth bootstrap / actor)", () => {
  it("bootstrap sets only the auth subject, never agency-wide", async () => {
    install({});
    await withAuthBootstrap("kc-subject-1", async () => undefined);
    expect(gucs["app.auth_keycloak_id"]).toBe("kc-subject-1");
    expect(gucs["app.agency_wide"]).toBe("false");
    expect(gucs["app.tenant_id"]).toBe("");
    await withActorScope({ userId: "u-1", role: "TEAM" }, async () => undefined);
    expect(gucs["app.user_id"]).toBe("u-1");
    expect(gucs["app.agency_wide"]).toBe("false");
    expect(gucs["app.auth_keycloak_id"]).toBe("");
  });
});

describe("assignments leak fixes", () => {
  it("history: unscoped refused for SA; AM cannot read other client's history", async () => {
    install({
      task: { findUnique: async () => ({ tenantId: "tenant-b" }) },
      assignmentEvent: { findMany: async () => [] },
    });
    const svc = new AssignmentsService(audit);
    await expect(as(ctx({}), () => svc.listHistory({}))).rejects.toThrow(/must name a client or a task/);
    const amCtx = ctx({ userId: "am-1", role: "ACCOUNT_MANAGER", accessibleTenantIds: ["tenant-a"] });
    await expect(as(amCtx, () => svc.listHistory({ tenantId: "tenant-b" }))).rejects.toThrow(/outside/);
    await expect(as(amCtx, () => svc.listHistory({ taskId: "task-b" }))).rejects.toThrow(/outside/);
    await expect(as(amCtx, () => svc.listHistory({ tenantId: "tenant-a" }))).resolves.toEqual([]);
  });
  it("client assignment to a CLIENT/inactive user is refused before any write", async () => {
    let created = false;
    install({
      user: { findUnique: async () => ({ id: "c-1", role: "CLIENT", tenantId: "tenant-a", isActive: true }) },
      clientAssignment: { findFirst: async () => null, create: async () => { created = true; } },
    });
    const svc = new AssignmentsService(audit);
    await expect(as(ctx({}), () => svc.assignMemberToClient({ userId: "c-1", tenantId: "tenant-a", reason: "x" })))
      .rejects.toThrow(/Account Manager or Team/);
    expect(created).toBe(false);
  });
});

describe("threads / notifications / projects leak fixes", () => {
  it("thread with foreign-client participant is refused, no thread created", async () => {
    let created = false;
    install({
      user: { findMany: async () => [{ id: "cb-1", role: "CLIENT", tenantId: "tenant-b", isActive: true }] },
      thread: { create: async () => { created = true; } },
    });
    const svc = new ThreadsService(audit);
    await expect(as(ctx({}), () => svc.createThread({
      tenantId: "tenant-a", scopeType: "CLIENT", scopeId: "tenant-a", title: "t", participantUserIds: ["cb-1"],
    }))).rejects.toThrow(/belong to the thread's client/);
    expect(created).toBe(false);
  });
  it("preference writes are bound to the caller and validated", async () => {
    install({ notificationPreference: { upsert: async (a: unknown) => a } });
    const svc = new NotificationsService();
    const team = ctx({ userId: "team-1", role: "TEAM", accessibleTenantIds: ["tenant-a"] });
    await expect(as(team, () => svc.setPreference("sa-1", "TOKEN_EXPIRY", "EMAIL", false)))
      .rejects.toThrow(/only be changed for yourself/);
    await expect(as(team, () => svc.setPreference("team-1", "NOPE", "EMAIL", false)))
      .rejects.toThrow(/Unknown notification category/);
    await expect(as(team, () => svc.setPreference("team-1", "OVERDUE", "EMAIL", false))).resolves.toBeDefined();
  });
  it("Admin unsent list excludes money/token categories and body material", async () => {
    let query: { where: { category: { notIn: string[] } }; select: Record<string, boolean> } | undefined;
    install({ notification: { findMany: async (q: never) => { query = q; return []; } } });
    const svc = new NotificationsService();
    const admin = ctx({ userId: "admin-1", role: "ADMIN" });
    await as(admin, () => svc.listUnsentOutbound());
    expect(query?.where.category.notIn).toEqual(expect.arrayContaining(["INVOICE_DUE", "TOKEN_EXPIRY", "RENEWAL_DUE"]));
    expect(query?.select.body).toBeUndefined();
    expect(query?.select.title).toBeUndefined();
  });
  it("listTasks: client denied; team query is own-assigned only", async () => {
    let query: { where: Record<string, unknown> } | undefined;
    install({ task: { findMany: async (q: never) => { query = q; return []; } } });
    const svc = new ProjectsService();
    const client = ctx({ userId: "c-1", role: "CLIENT", tenantId: "tenant-a", accessibleTenantIds: ["tenant-a"] });
    await expect(as(client, () => svc.listTasks("tenant-a"))).rejects.toThrow(/not available/);
    const team = ctx({ userId: "team-1", role: "TEAM", accessibleTenantIds: ["tenant-a"] });
    await as(team, () => svc.listTasks("tenant-a"));
    expect(query?.where.assignees).toEqual({ some: { userId: "team-1" } });
  });
});

describe("vault leak fixes", () => {
  it("create generates a tenant-prefixed key and never returns it", async () => {
    let data: { versions: { create: { s3Key: string } } } | undefined;
    install({
      vaultDocument: {
        create: async (a: { data: never }) => { data = a.data; return { id: "doc-1", tenantId: "tenant-a" }; },
      },
    });
    const svc = new VaultService(audit);
    const out = await as(ctx({}), () => svc.createDocument({ tenantId: "tenant-a", type: "AGREEMENT", title: "MSA" }));
    expect(data?.versions.create.s3Key).toMatch(/^vault\/tenant-a\/[0-9a-f-]{36}$/);
    expect(JSON.stringify(out)).not.toContain("s3Key");
  });
  it("Admin upload without a vault grant is refused (no bypass)", async () => {
    install({
      vaultDocument: { findUnique: async () => ({ id: "doc-1", tenantId: "tenant-a", currentVersion: 1 }) },
      vaultAccess: { findMany: async () => [] },
      vaultVersion: { create: async () => ({}) },
    });
    const svc = new VaultService(audit);
    const admin = ctx({ userId: "admin-1", role: "ADMIN" });
    await expect(as(admin, () => svc.uploadVersion("doc-1"))).rejects.toThrow(/do not have access/);
  });
});

describe("specialists / offboarding / handoff fixes", () => {
  it("suspend: SA target refused; team suspend sets watermark and revokes", async () => {
    const calls: string[] = [];
    install({
      user: {
        findUnique: async ({ where }: { where: { id: string } }) =>
          ({ id: where.id, role: where.id === "sa-2" ? "SUPER_ADMIN" : "TEAM", isActive: true }),
        update: async (a: { data: Record<string, unknown> }) => { calls.push("user.update"); return a.data; },
      },
      powerGrant: { updateMany: async () => { calls.push("powerGrant.updateMany"); return { count: 1 }; } },
      clientAssignment: { updateMany: async () => { calls.push("clientAssignment.updateMany"); return { count: 1 }; } },
      vaultAccess: { updateMany: async () => { calls.push("vaultAccess.updateMany"); return { count: 0 }; } },
      previewSession: { updateMany: async () => { calls.push("previewSession.updateMany"); return { count: 0 }; } },
      // Run16 Loop3 X2: suspendMember delegates to OffboardingService,
      // which revokes held + pending-approval break-glass grants via
      // updateMany (twice) and writes the audit row in the same tx.
      breakGlassGrant: {
        findMany: async () => [], update: async () => ({}),
        updateMany: async () => { calls.push("breakGlassGrant.updateMany"); return { count: 0 }; },
      },
      auditLog: { create: async () => { calls.push("auditLog.create"); return {}; }, findMany: async () => [], findFirst: async () => null },
    });
    const svc = new SpecialistsService(audit);
    await expect(as(ctx({}), () => svc.suspendMember("sa-2", "x"))).rejects.toThrow(/Super Admin cannot be suspended/);
    const out = await as(ctx({}), () => svc.suspendMember("team-9", "left")) as { sessionsRevokedBefore?: Date; isActive?: boolean };
    expect(out.isActive).toBe(false);
    expect(out.sessionsRevokedBefore).toBeInstanceOf(Date);
    expect(calls).toEqual(expect.arrayContaining(["powerGrant.updateMany", "clientAssignment.updateMany", "vaultAccess.updateMany", "breakGlassGrant.updateMany", "auditLog.create"]));
  });
  it("createMember shape + grantPower target validation", async () => {
    install({
      user: { findUnique: async () => ({ id: "c-1", role: "CLIENT", tenantId: "tenant-a", isActive: true }), create: async () => ({}) },
      powerGrant: { findMany: async () => [], create: async () => ({}) },
    });
    const svc = new SpecialistsService(audit);
    await expect(as(ctx({}), () => svc.createMember({ email: "a@b.co", displayName: "C", role: "CLIENT", reason: "x" })))
      .rejects.toThrow(/exactly one client/);
    await expect(as(ctx({}), () => svc.grantPower({ userId: "c-1", module: "SEO", action: "VIEW", reason: "x" })))
      .rejects.toThrow(/Team \/ Account Manager/);
    await expect(as(ctx({}), () => svc.grantPower({ userId: "c-1", module: "SEO", action: "VIEW", reason: "x", expiresAt: new Date(Date.now() - 1000) })))
      .rejects.toThrow(/expiry must be in the future/);
  });
  it("handoff: reviewer=self refused; stranger cannot deliver", async () => {
    install({
      task: { findUnique: async () => ({ id: "task-1", tenantId: "tenant-a" }) },
      taskAssignee: { findUnique: async () => ({ taskId: "task-1", userId: "team-1" }) },
      handoff: {
        create: async () => ({}),
        findUnique: async () => ({ id: "h-1", ownerId: "team-1", reviewerId: "team-2", stage: "APPROVED", task: { tenantId: "tenant-a" } }),
        update: async () => ({}),
      },
      user: { findUnique: async () => ({ id: "team-2", role: "TEAM", isActive: true }) },
    });
    const svc = new SpecialistsService(audit);
    const team = ctx({ userId: "team-1", role: "TEAM", accessibleTenantIds: ["tenant-a"] });
    await expect(as(team, () => svc.createHandoff({ taskId: "task-1", reviewerId: "team-1", deadline: new Date() })))
      .rejects.toThrow(/reviewer cannot be its owner/);
    const stranger = ctx({ userId: "team-3", role: "TEAM", accessibleTenantIds: ["tenant-a"] });
    await expect(as(stranger, () => svc.deliverHandoff("h-1"))).rejects.toThrow(/owner or reviewer/);
  });
});

describe("revocation writer + break-glass alert", () => {
  it("revokeSession is SA-only and upserts the row", async () => {
    let upserted: unknown;
    install({
      user: { findUnique: async () => ({ id: "team-1" }) },
      revokedSession: { upsert: async (a: unknown) => { upserted = a; return a; } },
      auditLog: { create: async () => ({}), findMany: async () => [], findFirst: async () => null }, // Run16: audit is transactional; Run20 E: chain tip/pre-check surface
    });
    const svc = new RevocationService(audit);
    const admin = ctx({ userId: "admin-1", role: "ADMIN" });
    await expect(as(admin, () => svc.revokeSession({ userId: "team-1", sessionId: "sid-1", reason: "x" })))
      .rejects.toThrow(/Super Admin only/);
    await as(ctx({}), () => svc.revokeSession({ userId: "team-1", sessionId: "sid-1", reason: "lost device" }));
    expect(JSON.stringify(upserted)).toContain("sid-1");
  });
  it("break-glass creation alerts every active Super Admin in-app", async () => {
    const alerts: { category: string; userId: string }[] = [];
    install({
      user: {
        findUnique: async ({ where }: { where: { id: string } }) => ({
          id: where.id, isActive: true,
          role: where.id === "admin-1" ? "ADMIN" : "TEAM",
        }),
        findMany: async () => [{ id: "sa-1" }, { id: "sa-2" }],
      },
      breakGlassGrant: { create: async () => ({ id: "bg-1" }) },
      auditLog: { create: async () => ({}), findMany: async () => [], findFirst: async () => null },
      notification: { create: async (a: { data: { category: string; userId: string } }) => { alerts.push(a.data); return a.data; } },
    });
    const svc = new BreakGlassService();
    const saCtx = ctx({ authMethods: ["hwk"] }) as TenantContext & { authTimeSec: number };
    saCtx.authTimeSec = Math.floor(Date.now() / 1000);
    await as(saCtx, () => svc.createGrant({
      holderId: "team-1", approverId: "admin-1", scopeType: "CLIENT", scopeId: "tenant-a",
      reason: "incident", incidentId: "INC-1",
    }));
    expect(alerts).toHaveLength(3); // 2 Super Admins + named approver (Run16)
    expect(alerts.every((a) => a.category === "SECURITY_ALERT")).toBe(true);
  });
});

describe("razorpay webhook receiver (fake DB)", () => {
  const secret = "test-webhook-secret";
  const body = (amount: number) => Buffer.from(JSON.stringify({
    event: "payment.captured",
    payload: { payment: { entity: { id: "pay_1", status: "captured", amount, currency: "INR", notes: { invoiceId: "inv-1" } } } },
  }));
  const sign = (b: Buffer) => createHmac("sha256", secret).update(b).digest("hex");

  it("no secret configured => 503, nothing processed", async () => {
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    install({});
    const ctl = new RazorpayWebhookController();
    await expect(ctl.receive({ rawBody: body(100) }, "x")).rejects.toMatchObject({ status: 503 });
  });
  it("forged signature => 401 and invoice untouched; mismatch never settles; match settles once", async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = secret;
    let updates = 0;
    const invoice = { id: "inv-1", tenantId: "tenant-a", totalPaise: 11875200, status: "UNPAID", version: 1, razorpayPaymentId: null as string | null, webhookIdempotencyKey: null as string | null };
    const payments: Record<string, unknown>[] = [];
    install({
      invoice: {
        findUnique: async () => invoice,
        updateMany: async (a: { data: { webhookIdempotencyKey: string; razorpayPaymentId: string } }) => {
          updates += 1; invoice.webhookIdempotencyKey = a.data.webhookIdempotencyKey;
          invoice.razorpayPaymentId = a.data.razorpayPaymentId; invoice.status = "PAID"; return { count: 1 };
        },
      },
      // D-04 settlement delegates: balance read + Payment/WebhookEvent/Outbox rows.
      payment: {
        findMany: async () => payments,
        findFirst: async (a: { where: { providerPaymentId: string } }) =>
          payments.find((x) => x.providerPaymentId === a.where.providerPaymentId) ?? null,
        createMany: async (a: { data: Record<string, unknown>[] }) => { payments.push(...a.data); return { count: a.data.length }; },
      },
      webhookEvent: { createMany: async (a: { data: unknown[] }) => ({ count: a.data.length }) },
      outboxEvent: { createMany: async (a: { data: unknown[] }) => ({ count: a.data.length }) },
    });
    const ctl = new RazorpayWebhookController();
    await expect(ctl.receive({ rawBody: body(11875200) }, "forged")).rejects.toMatchObject({ status: 401 });
    expect(updates).toBe(0);
    const wrong = body(100);
    // R25 D-04: mismatch is 422 un-acked (provider retries), never a 200 ack dropping captured money.
    await expect(ctl.receive({ rawBody: wrong }, sign(wrong))).rejects.toMatchObject({ status: 422 });
    expect(updates).toBe(0);
    const right = body(11875200);
    await expect(ctl.receive({ rawBody: right }, sign(right))).resolves.toEqual({ outcome: "processed" });
    await expect(ctl.receive({ rawBody: right }, sign(right))).resolves.toEqual({ outcome: "duplicate" });
    expect(updates).toBe(1);
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
  });
});

describe("domain controller preview guard", () => {
  it("mutating domain route refuses inside a preview session", async () => {
    const ctl = new DomainController(new DomainService());
    const preview = ctx({ isPreview: true, previewSessionId: "pv-1", previewExpiresAt: new Date(Date.now() + 60000) });
    expect(() => tenantContextStorage.run(preview, () => ctl.createClient({} as never)))
      .toThrow(/preview sessions are read-only/);
  });
});
