// Run17 Track B — authenticated API end-to-end over real HTTP.
// Boots a real Nest (Fastify) app with the production KeycloakGuard,
// DomainController, AuthController and SpecialistsController, global
// prefix "api" as in main.ts. Tokens come from a LOCAL test OIDC issuer
// (jose keypair + localhost JWKS endpoint the guard fetches remotely —
// same shape as Keycloak's certs endpoint). Identity/assignment/preview/
// break-glass rows are fake Prisma delegates (NODE_ENV=test override in
// tenant.prisma); domain data is the in-memory DUMMY seed
// (seedDummyRepository: client-a/client-b with dummy retainers).
// NOT proven here: live Keycloak, real Postgres/RLS, DB-backed domain
// repository. Those stay BLOCK; see run17/auth-api report.
import { createServer, type Server } from "node:http";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { TenantContextInterceptor } from "../src/auth/tenant-context.interceptor";
import { Test } from "@nestjs/testing";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
// supertest ships no types and @types/supertest is not installed;
// adding a dependency mid-run would churn the shared lockfile.
import { createRequire } from "node:module";
import type { Supertest } from "./supertest-types";
const request = createRequire(__filename)("supertest") as Supertest;
import { prisma } from "../src/tenancy/tenant.prisma";
import { KeycloakGuard } from "../src/auth/keycloak.guard";
import { AuthController } from "../src/auth/auth.controller";
import { PowerGrantsService } from "../src/auth/grants.service";
import { BreakGlassService } from "../src/auth/break-glass.service";
import { OffboardingService } from "../src/auth/offboarding.service";
import { RevocationService } from "../src/auth/revocation.service";
import { AuditService } from "../src/audit/audit.service";
import { DomainController } from "../src/domain/domain.controller";
import { CanonicalDomainService } from "../src/domain/canonical-domain.service";
import { WorkflowRepository, type TxRunner } from "../src/domain/db-workflow-repository";
import { SpecialistsController } from "../src/specialists/specialists.controller";
import { SpecialistsService } from "../src/specialists/specialists.service";


// OS user rows the guard loads by keycloakId. Ids deliberately match the
// dummy domain seed so actor lookup succeeds; tenantId = domain clientId.
const USERS = [
  { id: "sa-1", keycloakId: "kc-sa-1", role: "SUPER_ADMIN", tenantId: null },
  { id: "admin-1", keycloakId: "kc-admin-1", role: "ADMIN", tenantId: null },
  { id: "am-1", keycloakId: "kc-am-1", role: "ACCOUNT_MANAGER", tenantId: null },
  { id: "team-1", keycloakId: "kc-team-1", role: "TEAM", tenantId: null, specialistType: "DESIGNER" },
  { id: "client-a-user", keycloakId: "kc-client-a-user", role: "CLIENT", tenantId: "client-a" },
].map((u) => ({ isActive: true, sessionsRevokedBefore: null, specialistType: null, contactType: null, ...u }));

const ASSIGNMENTS: Record<string, string[]> = {
  "am-1": ["client-a"],
  "team-1": ["client-a"],
};

const audits: Record<string, unknown>[] = [];
const previewSessions = new Map<string, Record<string, unknown>>();
const breakGlass = new Map<string, Record<string, unknown>>();
let seq = 0;

function installFakeDb(): void {
  const p = prisma as unknown as Record<string, unknown>;
  for (const key of Object.keys(p)) delete p[key];
  p.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  p.$executeRawUnsafe = async () => undefined;
  Object.assign(p, {
    user: {
      findUnique: async ({ where }: { where: { id?: string; keycloakId?: string } }) =>
        USERS.find((u) => (where.keycloakId ? u.keycloakId === where.keycloakId : u.id === where.id)) ?? null,
      findMany: async () => USERS.filter((u) => u.role === "SUPER_ADMIN").map((u) => ({ id: u.id })),
    },
    tenant: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        ["client-a", "client-b"].includes(where.id) ? { id: where.id } : null,
    },
    revokedSession: { findFirst: async () => null },
    clientAssignment: {
      findMany: async ({ where }: { where: { userId: string } }) =>
        (ASSIGNMENTS[where.userId] ?? []).map((tenantId) => ({ tenantId })),
    },
    powerGrant: { findMany: async () => [] },
    previewSession: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `preview-${++seq}`, endedAt: null, ...data };
        previewSessions.set(row.id, row);
        return row;
      },
      findUnique: async ({ where }: { where: { id: string } }) => previewSessions.get(where.id) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = previewSessions.get(where.id)!;
        Object.assign(row, data);
        return row;
      },
    },
    breakGlassGrant: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `bg-${++seq}`, createdAt: new Date(), revokedAt: null, ...data };
        breakGlass.set(row.id, row);
        return row;
      },
      findUnique: async ({ where }: { where: { id: string } }) => breakGlass.get(where.id) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = breakGlass.get(where.id)!;
        Object.assign(row, data);
        return row;
      },
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const row = breakGlass.get(where.id as string);
        if (!row || row.status !== where.status || row.revokedAt) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      findMany: async () => [...breakGlass.values()],
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => { audits.push(data); return data; },
      // Run20 E: appendAuditChain tip + eventId pre-check over captured rows.
      findMany: async () => audits,
      findFirst: async ({ where }: { where: { eventId?: string } }) =>
        audits.find((a) => a.eventId === where.eventId) ?? null,
    },
    notification: { create: async ({ data }: { data: unknown }) => data },
  });
}


// R26 coordinator rewire: canonical DB surface over fake delegates
// (same pattern as r26-a-one-truth.spec.ts). No seed/in-memory truth.
type Row = Record<string, unknown>;
function matchRow(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, cond]) => {
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Row;
      if ("in" in c) return (c.in as unknown[]).includes(row[k]);
      if ("not" in c) return row[k] !== c.not;
      return false;
    }
    return row[k] === cond;
  });
}
class FakeDb {
  tables = new Map<string, Row[]>(); private n = 100; // avoid seeded id collision
  rows(t: string): Row[] { if (!this.tables.has(t)) this.tables.set(t, []); return this.tables.get(t)!; }
  seed(t: string, row: Row): void { this.rows(t).push({ version: 1, createdAt: new Date(), updatedAt: new Date(), ...row }); }
  delegate(t: string) {
    return {
      create: async ({ data }: { data: Row }) => { const row = { id: `${t}-${++this.n}`, version: 1, createdAt: new Date(), updatedAt: new Date(), ...data }; this.rows(t).push(row); return { ...row }; },
      createMany: async ({ data }: { data: Row[] }) => { for (const d of data) this.rows(t).push({ version: 1, createdAt: new Date(), ...d }); return { count: data.length }; },
      findFirst: async ({ where }: { where?: Row } = {}) => this.rows(t).find((r) => matchRow(r, where)) ?? null,
      findUnique: async ({ where }: { where: Row }) => this.rows(t).find((r) => matchRow(r, where)) ?? null,
      findMany: async ({ where, take }: { where?: Row; take?: number } = {}) => this.rows(t).filter((r) => matchRow(r, where)).slice(0, take ?? 999),
      updateMany: async ({ where, data }: { where: Row; data: Row }) => { let count = 0; for (const row of this.rows(t)) if (matchRow(row, where)) { for (const [k, v] of Object.entries(data)) row[k] = v !== null && typeof v === "object" && "increment" in (v as Row) ? (row[k] as number) + ((v as Row).increment as number) : v; count += 1; } return { count }; },
      update: async ({ where, data }: { where: Row; data: Row }) => { const row = this.rows(t).find((r) => matchRow(r, where))!; Object.assign(row, data); return row; },
      deleteMany: async ({ where }: { where?: Row } = {}) => { const b = this.rows(t).length; this.tables.set(t, this.rows(t).filter((r) => !matchRow(r, where))); return { count: b - this.rows(t).length }; },
      count: async ({ where }: { where?: Row } = {}) => this.rows(t).filter((r) => matchRow(r, where)).length,
    };
  }
  tx(): never {
    const names = ["tenant","retainer","ticket","ticketMessage","auditLog","outboxEvent","clientContact","businessUnit","taxProfile","contract","clientAssignment","assignmentEvent","user","capacityProfile","powerGrant","project","task","taskAssignee","lead","approval","approvalVersion","report","reportSection", "reportSectionFigure","file","setting","invoice","payment"];
    return Object.fromEntries(names.map((t) => [t, this.delegate(t)])) as never;
  }
  runner(): TxRunner { return { scoped: async (_t, fn) => fn(this.tx()), agency: async (fn) => fn(this.tx()), system: async (fn) => fn(this.tx()) }; }
}
function canonicalService(): CanonicalDomainService {
  const db = new FakeDb();
  for (const id of ["client-a", "client-b"])
    db.seed("tenant", { id, brandName: id, legalName: id, status: "ACTIVE", currency: "INR", relationshipKind: "CONFIRMED_CLIENT", evidenceKind: "NONE" });
  db.seed("retainer", { id: "ret-a", tenantId: "client-a", status: "ACTIVE", amountPaise: 10000000 });
  db.seed("project", { id: "project-a", tenantId: "client-a", title: "Project A (dummy)", status: "ACTIVE" });
  db.seed("task", { id: "task-a1", tenantId: "client-a", projectId: "project-a", title: "Task A1 (dummy)", status: "TODO", module: "DESIGN" });
  db.seed("lead", { id: "lead-1", contactName: "Lead One", stage: "LEAD", ownerId: "am-1", source: "REFERRAL", niche: "ECOMMERCE", tenantId: null });
  for (const u of USERS) db.seed("user", { ...u, displayName: u.id, email: `${u.id}@x.test` });
  db.seed("clientAssignment", { id: "asg-am-a", userId: "am-1", tenantId: "client-a", kind: "ACCOUNT_MANAGER", unassignedAt: null });
  db.seed("clientAssignment", { id: "asg-team-a", userId: "team-1", tenantId: "client-a", kind: "TEAM", unassignedAt: null });
  return new CanonicalDomainService(new WorkflowRepository(db.runner()));
}

let app: NestFastifyApplication;
let jwksServer: Server;
let issuer: string;
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
const tokens: Record<string, string> = {};

const nowSec = () => Math.floor(Date.now() / 1000);

async function sign(sub: string, claims: Record<string, unknown> = {}): Promise<string> {
  return new SignJWT({ typ: "Bearer", sid: `sid-${sub}`, auth_time: nowSec(), ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "run17-key-1" })
    .setIssuer(issuer).setAudience("agency-os-api").setSubject(sub)
    .setIssuedAt(nowSec()).setExpirationTime(nowSec() + 300)
    .sign(privateKey);
}

const http = () => request(app.getHttpServer());
const as = (persona: string) => ({ Authorization: `Bearer ${tokens[persona]}` });

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  const publicJwk = { ...(await exportJWK(pair.publicKey)), kid: "run17-key-1", alg: "RS256", use: "sig" };
  jwksServer = createServer((req, res) => {
    if (req.url?.endsWith("/protocol/openid-connect/certs")) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ keys: [publicJwk] }));
    } else { res.statusCode = 404; res.end(); }
  });
  await new Promise<void>((r) => jwksServer.listen(0, "127.0.0.1", r));
  const { port } = jwksServer.address() as { port: number };
  issuer = `http://127.0.0.1:${port}/realms/agency-os`;
  process.env.KEYCLOAK_URL = `http://127.0.0.1:${port}`;
  process.env.KEYCLOAK_REALM = "agency-os";
  process.env.KEYCLOAK_AUDIENCE = "agency-os-api";

  installFakeDb();
  const moduleRef = await Test.createTestingModule({
    controllers: [DomainController, AuthController, SpecialistsController],
    providers: [
      { provide: APP_GUARD, useClass: KeycloakGuard },
      { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
      { provide: CanonicalDomainService, useValue: canonicalService() },
      AuditService, PowerGrantsService, BreakGlassService,
      OffboardingService, RevocationService, SpecialistsService,
    ],
  }).compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  app.setGlobalPrefix("api");
  await app.listen(0, "127.0.0.1");

  tokens.sa = await sign("kc-sa-1", { amr: ["pwd", "hwk"] });
  tokens.saNoHwk = await sign("kc-sa-1", { amr: ["pwd"] });
  tokens.admin = await sign("kc-admin-1", { amr: ["pwd", "hwk"] });
  tokens.adminNoHwk = await sign("kc-admin-1", { amr: ["pwd"] });
  tokens.am = await sign("kc-am-1", { amr: ["pwd"] });
  tokens.team = await sign("kc-team-1", { amr: ["pwd"] });
  tokens.client = await sign("kc-client-a-user", { amr: ["pwd"] });
  tokens.unknown = await sign("kc-nobody", { amr: ["pwd"] });
});

afterAll(async () => {
  await app?.close();
  await new Promise<void>((r) => jwksServer.close(() => r()));
});

describe("authentication over HTTP (test issuer -> guard -> identity row)", () => {
  it("no token / garbage token / unknown subject => 401", async () => {
    await http().get("/api/domain/clients").expect(401);
    await http().get("/api/domain/clients").set("Authorization", "Bearer not-a-jwt").expect(401);
    await http().get("/api/domain/clients").set(as("unknown")).expect(401);
  });
  it("GET /api/auth/me returns server-derived role/scope per persona", async () => {
    const sa = await http().get("/api/auth/me").set(as("sa")).expect(200);
    expect(sa.body).toMatchObject({ userId: "sa-1", role: "SUPER_ADMIN", accessibleTenantIds: null, isPreview: false });
    const am = await http().get("/api/auth/me").set(as("am")).expect(200);
    expect(am.body).toMatchObject({ role: "ACCOUNT_MANAGER", accessibleTenantIds: ["client-a"] });
    const client = await http().get("/api/auth/me").set(as("client")).expect(200);
    expect(client.body).toMatchObject({ role: "CLIENT", tenantId: "client-a", accessibleTenantIds: ["client-a"] });
    const team = await http().get("/api/auth/me").set(as("team")).expect(200);
    expect(team.body).toMatchObject({ role: "TEAM", accessibleTenantIds: ["client-a"], specialistType: "DESIGNER" });
  });
});

describe("role-scoped reads", () => {
  it("SA sees both clients WITH dummy retainer; Admin sees both, zero money", async () => {
    const sa = await http().get("/api/domain/clients").set(as("sa")).expect(200);
    expect(sa.body.map((c) => c.id).sort()).toEqual(["client-a", "client-b"]);
    expect(sa.body.find((c) => c.id === "client-a")?.retainerAmount).toBe(100000);
    const admin = await http().get("/api/domain/clients").set(as("admin")).expect(200);
    expect(admin.body).toHaveLength(2);
    for (const c of admin.body) expect(c).not.toHaveProperty("retainerAmount");
    await http().get("/api/domain/clients/client-a/money").set(as("admin")).expect(403);
    const saMoney = await http().get("/api/domain/clients/client-a/money").set(as("sa")).expect(200);
    expect(saMoney.body.retainerAmount).toBe(100000);
  });
  it("AM assigned-only: list, detail, money; unassigned client-b is opaque 404", async () => {
    const list = await http().get("/api/domain/clients").set(as("am")).expect(200);
    expect(list.body.map((c) => c.id)).toEqual(["client-a"]);
    expect(list.body[0]).not.toHaveProperty("retainerAmount");
    const money = await http().get("/api/domain/clients/client-a/money").set(as("am")).expect(200);
    expect(money.body.retainerAmount).toBe(100000);
    await http().get("/api/domain/clients/client-b").set(as("am")).expect(404);
    await http().get("/api/domain/clients/client-b/money").set(as("am")).expect(404);
    const tasks = await http().get("/api/domain/tasks").set(as("am")).expect(200);
    expect(tasks.body.map((t) => t.id)).toEqual(["task-a1"]);
  });
  it("Team assigned-only, no money; Client own-only, cross-client 404", async () => {
    const team = await http().get("/api/domain/clients").set(as("team")).expect(200);
    expect(team.body.map((c) => c.id)).toEqual(["client-a"]);
    await http().get("/api/domain/clients/client-a/money").set(as("team")).expect(403);
    const client = await http().get("/api/domain/clients").set(as("client")).expect(200);
    expect(client.body.map((c) => c.id)).toEqual(["client-a"]);
    expect(client.body[0]).not.toHaveProperty("retainerAmount");
    await http().get("/api/domain/clients/client-b").set(as("client")).expect(404);
    await http().get("/api/domain/clients/client-b/money").set(as("client")).expect(404);
    const clientTasks = await http().get("/api/domain/tasks").set(as("client")).expect(200);
    expect(clientTasks.body).toEqual([]);
  });
});

describe("role-scoped writes", () => {
  it("SA creates a lead; Admin creates a client but cannot set money", async () => {
    // ownerId pinned so the AM lead transition below targets the seeded
    // lead-1. (nextId() collision that used to overwrite lead-1 here is
    // fixed in repository.ts, Run17 Loop-2, with its own regression test.)
    await http().post("/api/domain/leads").set(as("sa"))
      .send({ name: "Lead SA", company: "Dummy Co 2", ownerId: "am-1", source: "REFERRAL", niche: "ECOMMERCE" }).expect(201);
    const created = await http().post("/api/domain/clients").set(as("admin"))
      .send({ name: "Client C (dummy)" }).expect(201);
    expect(created.body).not.toHaveProperty("retainerAmount");
    // R26 law: retainerAmount at client creation is a validation error
    // for everyone (money truth lives in retainers), not Admin-only 403.
    await http().post("/api/domain/clients").set(as("admin"))
      .send({ name: "Client D (dummy)", retainerAmount: 50000 }).expect(400);
  });
  it("AM writes only inside assignment; Team own task; Client own ticket only", async () => {
    await http().post("/api/domain/projects").set(as("am"))
      .send({ clientId: "client-b", title: "Nope" }).expect(404);
    await http().post("/api/domain/projects").set(as("am"))
      .send({ clientId: "client-a", title: "Project A2 (dummy)" }).expect(201);
    await http().patch("/api/domain/leads/lead-1/transition").set(as("am"))
      .send({ to: "CONTACTED" }).expect(200);
    await http().post("/api/domain/tasks").set(as("team"))
      .send({ projectId: "project-a", title: "Team task (dummy)", brief: "Design the post and export final files", priority: "MEDIUM", module: "DESIGN", estimateHours: 2 }).expect(201);
    await http().post("/api/domain/tasks").set(as("client"))
      .send({ projectId: "project-a", title: "Client task" }).expect(403);
    await http().post("/api/domain/tickets").set(as("client"))
      .send({ clientId: "client-a", title: "Help (dummy)", priority: "P2", category: "GENERAL" }).expect(201);
    await http().post("/api/domain/tickets").set(as("client"))
      .send({ clientId: "client-b", title: "Cross-client", priority: "P2", category: "GENERAL" }).expect(404);
  });
});

describe("preview-as-member over HTTP", () => {
  it("SA preview reads as target, mutation 403, non-SA header 403, ended 403", async () => {
    const started = await http().post("/api/admin/preview").set(as("sa"))
      .send({ targetUserId: "am-1", minutes: 15 }).expect(201);
    const previewId = started.body.id as string;
    expect(previewId).toBeTruthy();

    const asAm = await http().get("/api/domain/clients").set(as("sa"))
      .set("x-preview-session-id", previewId).expect(200);
    expect(asAm.body.map((c) => c.id)).toEqual(["client-a"]);
    const me = await http().get("/api/auth/me").set(as("sa"))
      .set("x-preview-session-id", previewId).expect(200);
    expect(me.body).toMatchObject({ userId: "am-1", role: "ACCOUNT_MANAGER", isPreview: true });
    expect(audits.some((a) => a.action === "PREVIEW_ACCESSED")).toBe(true);

    await http().post("/api/domain/leads").set(as("sa"))
      .set("x-preview-session-id", previewId)
      .send({ name: "Preview lead", company: "Nope", source: "REFERRAL", niche: "ECOMMERCE" }).expect(403);
    await http().get("/api/domain/clients").set(as("admin"))
      .set("x-preview-session-id", previewId).expect(403);
    await http().post("/api/admin/preview").set(as("admin"))
      .send({ targetUserId: "am-1" }).expect(403);

    await http().post(`/api/admin/preview/${previewId}/end`).set(as("sa")).send({}).expect(201);
    await http().get("/api/domain/clients").set(as("sa"))
      .set("x-preview-session-id", previewId).expect(403);
  });
});

describe("break-glass two-step over HTTP", () => {
  it("request (SA+hwk) -> wrong/no-hwk approvers denied -> named Admin+hwk activates", async () => {
    await http().post("/api/admin/break-glass").set(as("admin"))
      .send({ holderId: "team-1", approverId: "admin-1", scopeType: "CLIENT", scopeId: "client-a", reason: "incident", incidentId: "INC-17" })
      .expect(403);
    await http().post("/api/admin/break-glass").set(as("saNoHwk"))
      .send({ holderId: "team-1", approverId: "admin-1", scopeType: "CLIENT", scopeId: "client-a", reason: "incident", incidentId: "INC-17" })
      .expect(400);
    const requested = await http().post("/api/admin/break-glass").set(as("sa"))
      .send({ holderId: "team-1", approverId: "admin-1", scopeType: "CLIENT", scopeId: "client-a", reason: "incident", incidentId: "INC-17" })
      .expect(201);
    expect(requested.body.status).toBe("REQUESTED");
    const id = requested.body.id as string;

    await http().post(`/api/admin/break-glass/${id}/approve`).set(as("sa")).send({}).expect(403);
    await http().post(`/api/admin/break-glass/${id}/approve`).set(as("adminNoHwk")).send({}).expect(403);
    const approved = await http().post(`/api/admin/break-glass/${id}/approve`).set(as("admin")).send({}).expect(201);
    expect(approved.body.status).toBe("ACTIVE");
    await http().post(`/api/admin/break-glass/${id}/approve`).set(as("admin")).send({}).expect(403);
    expect(audits.some((a) => a.action === "BREAK_GLASS_REQUESTED")).toBe(true);
    expect(audits.some((a) => a.action === "BREAK_GLASS_APPROVED")).toBe(true);
  });
});
