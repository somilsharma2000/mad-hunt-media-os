// Run18 Worker D — REAL DB execution of /workflows/* services.
// Gated: RUN18_DB_RUNTIME=1 npx jest --testPathPatterns=run18-db-runtime --runInBand
//
// What is real here: PGlite (PG17.5 WASM, NOT pinned PG18.6) behind
// pglite-socket TCP; all repo migrations applied; the production
// Prisma singleton (tenant.prisma.ts: agency_app_login DSN +
// `-c role=agency_app` pin via @prisma/adapter-pg); the actual
// DbLifecycleFinanceService / DbContentWorkflowService /
// DbWorkflowController + production KeycloakGuard (local test JWKS
// issuer, NOT Keycloak) over real HTTP. Fallback runner + deltas:
// scripts/run18-db/README.md.
//
// The main harness delta vs production, stated plainly: pglite-socket
// ignores startup parameters, so the `-c role=agency_app` pin does NOT
// take effect here (measured in the LIMIT test below: current_user
// stays the superuser `postgres`, which bypasses RLS). The injected
// TxRunner therefore issues `SET LOCAL ROLE agency_app` as the first
// statement of every transaction, then sets exactly the same
// transaction-local GUCs as tenancy/tenant.prisma.ts
// (withScopedTx/withAgencyScope/withSystemScope semantics copied).
// That proves service SQL + RLS-policy fit AS agency_app
// (non-superuser, NOBYPASSRLS). It does NOT prove: login password
// auth, the `-c role` pin on real PG, PgBouncer, true multi-backend
// concurrency, or PG18.6 behaviour. Those stay LIMIT/BLOCK.
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Supertest } from "./supertest-types";
import { join, resolve } from "node:path";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { APP_GUARD, APP_INTERCEPTOR, Reflector } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
const request = createRequire(__filename)("supertest") as Supertest;
import { prisma } from "../src/tenancy/tenant.prisma";
import { Controller, Inject } from "@nestjs/common";
import { KeycloakGuard } from "../src/auth/keycloak.guard";
import { Roles } from "../src/auth/roles.decorator";
import { TenantContextInterceptor } from "../src/auth/tenant-context.interceptor";
import { DbWorkflowController } from "../src/domain/db-workflow.controller";
import { DbContentWorkflowService } from "../src/domain/db-content-workflow.service";
import { DbLifecycleFinanceService } from "../src/domain/db-lifecycle-finance.service";
import {
  WorkflowRepository, type TxRunner, type WorkflowActor, type WorkflowTx,
} from "../src/domain/db-workflow-repository";
import {
  assertTenantAccess, getTenantContext, hasTenantContext, tenantContextStorage,
  type TenantContext,
} from "../src/tenancy/tenant-context";


/** tsx/esbuild emits no design:paramtypes, so Nest DI cannot resolve
 *  the production controller's constructor under the fallback runner.
 *  Explicit @Inject subclass; routes/logic are the production class's.
 *  Under Jest/ts-jest either class works. */
@Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT")
@Controller("workflows")
class TestDbWorkflowController extends DbWorkflowController {
  constructor(
    @Inject(DbLifecycleFinanceService) lf: DbLifecycleFinanceService,
    @Inject(DbContentWorkflowService) content: DbContentWorkflowService,
  ) { super(lf, content); }
}

const enabled = process.env.RUN18_DB_RUNTIME === "1";
const describeIf = enabled ? describe : describe.skip;
const repoRoot = resolve(__dirname, "../../..");
const req = createRequire(__filename);

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FILE_A = "f0000000-0000-4000-8000-000000000001";
const U = {
  sa: "00000000-0000-4000-8000-000000000001",
  sa2: "00000000-0000-4000-8000-000000000002",
  admin: "00000000-0000-4000-8000-000000000003",
  amA: "00000000-0000-4000-8000-000000000004",
  amB: "00000000-0000-4000-8000-000000000005",
  teamA: "00000000-0000-4000-8000-000000000006",
  clientA: "00000000-0000-4000-8000-000000000007",
  clientB: "00000000-0000-4000-8000-000000000008",
};
const actor = (id: string, role: WorkflowActor["role"], tenantId: string | null,
  accessibleTenantIds: string[] | null, contactType: string | null = null): WorkflowActor =>
  ({ id, role, tenantId, accessibleTenantIds, contactType });
const sa = actor(U.sa, "SUPER_ADMIN", null, null);
const sa2 = actor(U.sa2, "SUPER_ADMIN", null, null);
const admin = actor(U.admin, "ADMIN", null, null);
const amA = actor(U.amA, "ACCOUNT_MANAGER", null, [A]);
const amB = actor(U.amB, "ACCOUNT_MANAGER", null, [B]);
const teamA = actor(U.teamA, "TEAM", null, [A]);
// R25-G: seeded DB users are OWNER contacts; R25 money law requires
// OWNER/BILLING, so actor objects must carry it (was ignored pre-R25).
const clientA = actor(U.clientA, "CLIENT", A, [A], "OWNER");
const clientB = actor(U.clientB, "CLIENT", B, [B], "OWNER");

/** Install the guard-shaped TenantContext the production runner reads. */
function as<T>(a: WorkflowActor, fn: () => Promise<T>): Promise<T> {
  const ctx: TenantContext = {
    userId: a.id, keycloakId: `kc-${a.id.slice(-4)}`, role: a.role,
    tenantId: a.tenantId, accessibleTenantIds: a.accessibleTenantIds, isActive: true,
  };
  return tenantContextStorage.run(ctx, fn);
}

const evidence: Record<string, unknown> = { scope: "PGlite PG17.5 WASM via pglite-socket; NOT PG18.6/PgBouncer/login-auth" };
let port = 0;
let pgliteChild: ChildProcess | undefined;
// pg ships no bundled types here (@types/pg not installed); minimal
// surface this spec uses, same boundary style as supertest-types.ts.
interface PgPoolLike {
  query(sql: string): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<void>;
}
let owner: PgPoolLike;
type ErrorLike = { message?: unknown; code?: unknown; reason?: unknown };
const errInfo = (e: unknown): ErrorLike =>
  (typeof e === "object" && e !== null ? e as ErrorLike : {});
let lf: DbLifecycleFinanceService; let content: DbContentWorkflowService;
const ids: Record<string, string> = {};

const GUC = (over: Record<string, string> = {}): Record<string, string> => ({
  "app.tenant_id": "", "app.user_id": "", "app.role": "", "app.agency_wide": "false",
  "app.auth_keycloak_id": "", "app.webhook": "", "app.webhook_invoice_id": "", ...over,
});

/** One real Prisma interactive tx as agency_app with production GUCs. */
async function txAs<T>(gucs: Record<string, string>, fn: (tx: WorkflowTx) => Promise<T>): Promise<T> {
  // Bounded retry ONLY on socket connection death (pglite-socket
  // single backend drops the connection after some errors; a real
  // pool replaces the dead client). RLS/business errors never retry.
  // Retries are counted in evidence, never hidden.
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL ROLE agency_app");
        for (const [k, v] of Object.entries(gucs)) {
          await tx.$executeRawUnsafe("SELECT set_config($1, $2, true)", k, v);
        }
        return fn(tx as WorkflowTx);
      });
    } catch (e) {
      lastError = e;
      const msg = String(errInfo(e).message ?? e);
      if (!/Connection terminated|not queryable|Server has closed|ECONNRESET/.test(msg)) throw e;
      evidence.txConnectionRetries = ((evidence.txConnectionRetries as number) ?? 0) + 1;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw lastError;
}

/** Verification reads as SA agency-wide through the same single
 *  Prisma pool (a second pool/connection breaks pglite-socket's
 *  single backend — measured ECONNRESET). RLS still applies. */
async function saRaw<T extends Record<string, unknown> = Record<string, unknown>>(
  sql: string,
): Promise<T[]> {
  return txAs(GUC({ "app.user_id": U.sa, "app.role": "SUPER_ADMIN", "app.agency_wide": "true" }),
    async (tx) => tx.$queryRawUnsafe(sql) as Promise<T[]>);
}

/** TxRunner mirroring tenant.prisma.ts scope choice + GUC sets exactly,
 *  plus the SET LOCAL ROLE compensation documented in the header. */
const runner: TxRunner = {
  scoped: (tenantId, fn) => {
    const ctx = getTenantContext();
    if (ctx.role === "SUPER_ADMIN" || ctx.role === "ADMIN" || ctx.role === "AUDITOR") {
      return txAs(GUC({ "app.user_id": ctx.userId, "app.role": ctx.role, "app.agency_wide": "true" }), fn);
    }
    if (tenantId) {
      assertTenantAccess(tenantId);
      return txAs(GUC({ "app.tenant_id": tenantId, "app.user_id": ctx.userId, "app.role": ctx.role }), fn);
    }
    return txAs(GUC({ "app.user_id": ctx.userId, "app.role": ctx.role }), fn);
  },
  agency: (fn) => {
    const ctx = getTenantContext();
    if (!["SUPER_ADMIN", "ADMIN", "AUDITOR"].includes(ctx.role)) {
      throw new Error("DENIED — agency-wide scope is Super Admin / Admin / Auditor only.");
    }
    return txAs(GUC({ "app.user_id": ctx.userId, "app.role": ctx.role, "app.agency_wide": "true" }), fn);
  },
  system: (fn) => {
    if (hasTenantContext()) throw new Error("DENIED — system scope is cron/webhook-internal only.");
    return txAs(GUC({ "app.role": "SUPER_ADMIN", "app.agency_wide": "true" }), fn);
  },
};

describeIf("Run18 D — /workflows services on real (PGlite) DB as agency_app", () => {
  beforeAll(async () => {
    const { Pool } = req(join(repoRoot, "apps/api/node_modules/pg"));
    port = 21000 + (process.pid % 9000);
    // PGlite runs in a child process: its CJS entry dynamic-imports the
    // WASM loader, which Jest's VM blocks. Spec talks TCP only.
    pgliteChild = spawn("node", [join(repoRoot, "scripts/run18-db/pglite-server.mjs"), String(port)],
      { stdio: ["ignore", "pipe", "pipe"] });
    let childLog = "";
    await new Promise<void>((resolveReady, rejectReady) => {
      const timer = setTimeout(() => rejectReady(new Error(`pglite-server not ready: ${childLog}`)), 120_000);
      pgliteChild!.stdout!.on("data", (d) => {
        childLog += String(d);
        if (childLog.includes(`READY ${port}`)) { clearTimeout(timer); resolveReady(); }
      });
      pgliteChild!.stderr!.on("data", (d) => { childLog += String(d); });
      pgliteChild!.on("exit", (code) => {
        clearTimeout(timer);
        rejectReady(new Error(`pglite-server exited ${code}: ${childLog}`));
      });
    });
    const base = `127.0.0.1:${port}/postgres`;
    owner = new Pool({ connectionString: `postgresql://postgres@${base}`, max: 1 });
    evidence.dbVersion = (await owner.query("SELECT version() AS v")).rows[0].v;
    const migDir = join(repoRoot, "packages/db/prisma/migrations");
    const migrations = readdirSync(migDir, { withFileTypes: true })
      .filter((d) => d.isDirectory()).map((d) => d.name).sort();
    // Per-migration recording: a broken migration (e.g. a parallel
    // worker's mid-flight schema change) is a headline finding in
    // evidence, not a reason to zero the whole run. Remaining
    // migrations still apply so service behaviour on the resulting
    // schema is measured as-is.
    evidence.migrationsApplied = [];
    evidence.migrationFailures = [];
    for (const name of migrations) {
      try {
        await owner.query(readFileSync(join(migDir, name, "migration.sql"), "utf8"));
        (evidence.migrationsApplied as string[]).push(name);
      } catch (e) {
        (evidence.migrationFailures as unknown[]).push(
          { migration: name, error: String(errInfo(e).message ?? e).slice(0, 300) });
      }
    }
    const NOW = "2026-12-09T00:00:00Z";
    await owner.query(`
      INSERT INTO "Tenant" (id,"legalName","brandName",status,"updatedAt") VALUES
        ('${A}','Dummy A','Dummy A','ACTIVE','${NOW}'), ('${B}','Dummy B','Dummy B','ACTIVE','${NOW}');
      INSERT INTO "User" (id,"keycloakId",email,"displayName",role,"tenantId","contactType","updatedAt") VALUES
        ('${U.sa}','kc-0001','sa@dummy.invalid','Dummy SA','SUPER_ADMIN',NULL,NULL,'${NOW}'),
        ('${U.sa2}','kc-0002','sa2@dummy.invalid','Dummy SA2','SUPER_ADMIN',NULL,NULL,'${NOW}'),
        ('${U.admin}','kc-0003','admin@dummy.invalid','Dummy Admin','ADMIN',NULL,NULL,'${NOW}'),
        ('${U.amA}','kc-0004','ama@dummy.invalid','Dummy AM A','ACCOUNT_MANAGER',NULL,NULL,'${NOW}'),
        ('${U.amB}','kc-0005','amb@dummy.invalid','Dummy AM B','ACCOUNT_MANAGER',NULL,NULL,'${NOW}'),
        ('${U.teamA}','kc-0006','team@dummy.invalid','Dummy Team A','TEAM',NULL,NULL,'${NOW}'),
        ('${U.clientA}','kc-0007','clienta@dummy.invalid','Dummy Client A','CLIENT','${A}','OWNER','${NOW}'),
        ('${U.clientB}','kc-0008','clientb@dummy.invalid','Dummy Client B','CLIENT','${B}','OWNER','${NOW}');
      INSERT INTO "ClientAssignment" (id,"userId","tenantId","assignedById",reason,kind) VALUES
        (gen_random_uuid(),'${U.amA}','${A}','${U.sa}','dummy','ACCOUNT_MANAGER'),
        (gen_random_uuid(),'${U.teamA}','${A}','${U.sa}','dummy','TEAM'),
        (gen_random_uuid(),'${U.amB}','${B}','${U.sa}','dummy','ACCOUNT_MANAGER');
      INSERT INTO "File" (id,"tenantId","s3Key","displayName","updatedAt") VALUES
        ('${FILE_A}','${A}','dummy/a.png','a.png','${NOW}');
      -- R33-E: HTTP invoice create runs DbInvoiceService (R27), which
      -- derives GST place-of-supply from TaxProfile rows and refuses
      -- without an agency profile. Dummy fixture GSTINs only (same
      -- shape as r27-d-money fixtures); agency+B both state 08.
      INSERT INTO "Agency" (id,name,"legalName",gstin,"placeOfSupply","updatedAt") VALUES
        ('e0000000-0000-4000-8000-000000000001','Dummy Agency','Dummy Agency','08ABCDE1234F1Z5','08','${NOW}');
      INSERT INTO "TaxProfile" (id,"ownerType","agencyId","tenantId","legalName",gstin,"placeOfSupply","sacCode","gstRateBps","isDefault","updatedAt") VALUES
        (gen_random_uuid(),'AGENCY','e0000000-0000-4000-8000-000000000001',NULL,'Dummy Agency','08ABCDE1234F1Z5','08','998314',1800,true,'${NOW}'),
        (gen_random_uuid(),'CLIENT',NULL,'${B}','Dummy B','08ABCDE1234F1Z5','08','998314',1800,true,'${NOW}');
      CREATE ROLE agency_app_login LOGIN PASSWORD 'dummy-local-only' NOBYPASSRLS
        NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
      GRANT agency_app TO agency_app_login;
    `);
    const cat = (await owner.query(`
      SELECT (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relkind='r') AS tables,
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity) AS forced,
      (SELECT count(*)::int FROM pg_policies WHERE schemaname='public') AS policies`)).rows[0];
    evidence.catalog = cat;
    expect(cat.forced).toBe(cat.tables);
    expect(cat.tables).toBeGreaterThanOrEqual(54);
    // pglite-socket = ONE backend: pools must not overlap. End owner,
    // settle, run LIMIT auth/pin probes (separate connections), settle,
    // then the single production Prisma singleton (tenant.prisma lazy
    // client, DATABASE_URL=agency_app_login + `-c role` pin) serves
    // BOTH the workflow runner and the guard — as in production.
    await owner.end();
    await new Promise((r) => setTimeout(r, 1500));
    const { Client, Pool: PgPool } = req(join(repoRoot, "apps/api/node_modules/pg"));
    const observations: Record<string, unknown> = {};
    for (const [label, url] of [
      ["wrongPassword", `postgresql://agency_app_login:WRONG@${base}`],
      ["nonexistentUser", `postgresql://no_such_user_xyz:whatever@${base}`],
    ] as const) {
      const c = new Client({ connectionString: url, connectionTimeoutMillis: 10000 });
      try {
        await c.connect();
        observations[label] = (await c.query("SELECT current_user AS u, session_user AS s")).rows[0];
      } catch (e) {
        observations[label] = { errorCode: errInfo(e).code ?? null, error: String(errInfo(e).message).slice(0, 120) };
      } finally { try { await c.end(); } catch { /* ignore */ } }
      await new Promise((r) => setTimeout(r, 500));
    }
    const pinPool = new PgPool({
      connectionString: `postgresql://agency_app_login:dummy-local-only@${base}`,
      max: 1, options: "-c role=agency_app",
    });
    try {
      observations.rolePin = (await pinPool.query("SELECT current_user AS u, session_user AS s")).rows[0];
    } catch (e) {
      observations.rolePin = { errorCode: errInfo(e).code ?? null, error: String(errInfo(e).message).slice(0, 120) };
    } finally { await pinPool.end().catch(() => undefined); }
    evidence.limitLoginAuthAndRolePin = observations;
    await new Promise((r) => setTimeout(r, 1500));
    process.env.DATABASE_URL = `postgresql://agency_app_login:dummy-local-only@${base}`;
    const repo = new WorkflowRepository(runner);
    const now = () => new Date("2026-12-09T00:00:00.000Z");
    lf = new DbLifecycleFinanceService(repo, now);
    content = new DbContentWorkflowService(repo, now);
  }, 180_000);

  afterAll(async () => {
    try {
      const audits = await saRaw<{ action: string; n: number }>(
        `SELECT action, count(*)::int AS n FROM "AuditLog" GROUP BY action ORDER BY action`);
      evidence.auditByAction = audits;
      evidence.auditTotal = audits.reduce((sum, r) => sum + r.n, 0);
      const chain = await saRaw(`
        SELECT count(*)::int AS total, count("entryHash")::int AS hashed,
               count(DISTINCT "prevHash")::int AS distinct_prev FROM "AuditLog"`);
      evidence.auditChain = chain[0];
    } catch (e) { evidence.auditQueryError = String(e); }
    const dir = join(repoRoot, "scripts/run18-db");
    mkdirSync(dir, { recursive: true });
    try { writeFileSync(join(dir, "evidence.json"), JSON.stringify(evidence, null, 2)); }
    catch (e) { console.log("RUN18-EVIDENCE-WRITE-FAILED", String(e)); }
    console.log("RUN18-EVIDENCE", JSON.stringify(evidence));
    await prisma.$disconnect().catch(() => undefined);
    pgliteChild?.kill("SIGTERM");
  }, 60_000);

  it("effective role inside workflow tx is agency_app, non-superuser, NOBYPASSRLS", async () => {
    const who = await as(sa, () => runner.agency(async (tx) => {
      const rows = await tx.$queryRawUnsafe(
        `SELECT current_user AS u, session_user AS s,
                (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS super,
                (SELECT rolbypassrls FROM pg_roles WHERE rolname=current_user) AS bypass`);
      return (rows as { u: string; super: boolean; bypass: boolean }[])[0];
    }));
    evidence.effectiveRoleInTx = who;
    expect(who.u).toBe("agency_app");
    expect(who.super).toBe(false);
    expect(who.bypass).toBe(false);
  }, 60_000);

  // ---- lifecycle -------------------------------------------------------

  it("SA lead->proposal->accept->convert: tenant+assignment+audit+outbox in DB, replay idempotent", async () => {
    const lead = await as(sa, () => lf.createLead(sa, { contactName: "Lead Two", source: "WhatsApp", niche: "OTHER", ownerId: U.amA }));
    await as(sa, () => lf.moveLead(sa, lead.id, "DISCOVERY"));
    await as(sa, () => lf.moveLead(sa, lead.id, "PROPOSAL"));
    const proposal = await as(sa, () => lf.createProposal(sa, lead.id, { title: "Retainer proposal", amountPaise: 100000 }));
    await as(sa, () => lf.transitionProposal(sa, proposal.id, "SENT"));
    await as(sa, () => lf.transitionProposal(sa, proposal.id, "ACCEPTED"));
    await as(sa, () => lf.moveLead(sa, lead.id, "SIGNED_CONTRACT"));
    const proof = { provider: "esign-test", providerRef: "ref-1", verifiedAt: "2026-12-09T00:00:00.000Z" };
    const tenant = await as(sa, () => lf.convertLeadToClient(sa, lead.id,
      { clientName: "Converted Dummy", accountManagerId: U.amA, signatureProof: proof }));
    ids.convertedTenant = tenant.id; ids.convertedLead = lead.id;
    expect(tenant.status).toBe("ONBOARDING");
    const replay = await as(sa, () => lf.convertLeadToClient(sa, lead.id,
      { clientName: "Converted Dummy", accountManagerId: U.amA, signatureProof: proof }));
    expect(replay.id).toBe(tenant.id);
    const rows = { rows: await saRaw(`
      SELECT (SELECT count(*)::int FROM "Tenant" WHERE "brandName"='Converted Dummy') AS tenants,
             (SELECT count(*)::int FROM "ClientAssignment" WHERE "tenantId"='${tenant.id}') AS assignments,
             (SELECT count(*)::int FROM "AuditLog" WHERE action='lead.convert') AS audits,
             (SELECT count(*)::int FROM "OutboxEvent" WHERE "eventType"='CLIENT_ONBOARDING_STARTED') AS outbox`) };
    expect(rows.rows[0]).toEqual({ tenants: 1, assignments: 1, audits: 1, outbox: 1 });
  }, 60_000);

  it("ACTIVE gate from real rows: denied empty, Admin activates after owner-seeded facts; cross-client opaque", async () => {
    expect(ids.convertedTenant).toBeTruthy();
    await expect(as(admin, () => lf.transitionClient(admin, ids.convertedTenant, "ACTIVE")))
      .rejects.toMatchObject({ reason: "GATE_ONBOARDING" });
    const t = ids.convertedTenant;
    // Onboarding facts seeded as SA agency-wide through RLS (no owner
    // pool overlap with the Prisma pool — single-backend socket).
    for (const sql of [
      `INSERT INTO "ClientContact" (id,"tenantId",name,"isActive","updatedAt") VALUES (gen_random_uuid(),'${t}','Contact',true,now())`,
      `INSERT INTO "BusinessUnit" (id,"tenantId",name,niche,"headlineKpi","updatedAt") VALUES (gen_random_uuid(),'${t}','Main','OTHER','Leads',now())`,
      `INSERT INTO "TaxProfile" (id,"ownerType","tenantId","updatedAt") VALUES (gen_random_uuid(),'CLIENT','${t}',now())`,
      `INSERT INTO "Contract" (id,"tenantId","startDate","endDate",status,"updatedAt") VALUES (gen_random_uuid(),'${t}','2026-12-01','2027-12-01','SIGNED',now())`,
    ]) {
      await txAs(GUC({ "app.user_id": U.sa, "app.role": "SUPER_ADMIN", "app.agency_wide": "true" }),
        async (tx) => tx.$executeRawUnsafe(sql));
    }
    const active = await as(admin, () => lf.transitionClient(admin, t, "ACTIVE"));
    expect(active.status).toBe("ACTIVE");
    await expect(as(clientB, () => lf.getClient(clientB, A))).rejects.toMatchObject({ code: "not_found" });
    expect((await as(clientA, () => lf.getClient(clientA, A))).id).toBe(A);
  }, 60_000);

  // ---- finance ---------------------------------------------------------
  it("retainer + GST invoice generation idempotent; draft invisible to client; Admin/AM-B opaque", async () => {
    const retainer = await as(sa, () => lf.createRetainer(sa, A,
      { amountPaise: 100000, billingCycle: "MONTHLY", startDate: "2026-12-01T00:00:00.000Z" }));
    await as(sa, () => lf.transitionRetainer(sa, A, retainer.id, "ACTIVE"));
    const invoice = await as(sa, () => lf.generateRetainerInvoice(sa, A, retainer.id,
      { periodKey: "2026-12", dueDate: "2026-12-20T00:00:00.000Z", interState: false }));
    ids.retainer = retainer.id; ids.invoice = invoice.id;
    expect(invoice).toMatchObject({ baseAmountPaise: 100000, cgstPaise: 9000, sgstPaise: 9000, totalPaise: 118000, status: "DRAFT" });
    const again = await as(sa, () => lf.generateRetainerInvoice(sa, A, retainer.id,
      { periodKey: "2026-12", dueDate: "2026-12-20T00:00:00.000Z", interState: false }));
    expect(again.id).toBe(invoice.id);
    await expect(as(clientA, () => lf.getInvoice(clientA, A, invoice.id))).rejects.toMatchObject({ code: "not_found" });
    await expect(as(admin, () => lf.getInvoice(admin, A, invoice.id))).rejects.toMatchObject({ code: "not_found" });
    await expect(as(admin, () => lf.listInvoices(admin, A))).rejects.toMatchObject({ code: "not_found" });
    await expect(as(amB, () => lf.getInvoice(amB, A, invoice.id))).rejects.toMatchObject({ code: "not_found" });
    expect((await as(amA, () => lf.getInvoice(amA, A, invoice.id))).id).toBe(invoice.id);
  }, 60_000);

  it("issue/send/payment partial->paid+overpay, replay, summary margin from DB rows", async () => {
    expect(ids.invoice).toBeTruthy();
    await as(sa, () => lf.issueInvoice(sa, A, ids.invoice));
    await as(sa, () => lf.sendInvoice(sa, A, ids.invoice));
    expect((await as(clientA, () => lf.getInvoice(clientA, A, ids.invoice))).status).toBe("SENT");
    await expect(as(clientB, () => lf.getInvoice(clientB, A, ids.invoice))).rejects.toMatchObject({ code: "not_found" });
    const p1 = await as(sa, () => lf.recordPayment(sa, A, ids.invoice,
      { amountPaise: 50000, provider: "bank", providerPaymentId: "r18_pay_1" }));
    expect(p1.invoice.status).toBe("PARTIALLY_PAID");
    const replay = await as(sa, () => lf.recordPayment(sa, A, ids.invoice,
      { amountPaise: 50000, provider: "bank", providerPaymentId: "r18_pay_1" }));
    expect(replay.payment.id).toBe(p1.payment.id);
    const p2 = await as(sa, () => lf.recordPayment(sa, A, ids.invoice,
      { amountPaise: 70000, provider: "bank", providerPaymentId: "r18_pay_2" }));
    expect(p2.invoice.status).toBe("PAID");
    expect(p2.unallocatedPaise).toBe(2000);
    await as(sa, () => lf.recordCost(sa, A, { category: "FREELANCER", amountPaise: 30000, incurredAt: "2026-12-05T00:00:00.000Z" }));
    const s = await as(amA, () => lf.financeSummary(amA, A));
    expect(s).toMatchObject({ revenueExGstPaise: 100000, gstOnIssuedPaise: 18000, cashReceivedPaise: 120000, costPaise: 30000, marginPaise: 70000 });
    await expect(as(admin, () => lf.financeSummary(admin, A))).rejects.toMatchObject({ code: "not_found" });
  }, 60_000);

  it("full refund reopens second invoice; partial refund refused (schema gap)", async () => {
    const inv = await as(sa, () => lf.createInvoice(sa, A,
      { basePaise: 5000, dueDate: "2026-12-20T00:00:00.000Z", interState: true, idempotencyKey: "r18-manual-1" }));
    await as(sa, () => lf.issueInvoice(sa, A, inv.id));
    await as(sa, () => lf.sendInvoice(sa, A, inv.id));
    const total = inv.totalPaise;
    const { payment } = await as(sa, () => lf.recordPayment(sa, A, inv.id,
      { amountPaise: total, provider: "bank", providerPaymentId: "r18_pay_full" }));
    // Branch on tree state: HEAD ad4d5ed refuses partial refunds
    // (PARTIAL_REFUND_UNSUPPORTED schema gap); Worker C's Run18 schema
    // work implements them. Either outcome is recorded, neither faked.
    let partialOutcome: string;
    try {
      const partial = await as(sa, () => lf.refundPayment(sa, A, payment.id, 1000, { idempotencyKey: "r19-gated-partial-1" }));
      partialOutcome = `partial-refund-ok:${partial.status}`;
      expect(partial.status).toBe("PARTIALLY_REFUNDED");
      const refunded = await as(sa, () => lf.refundPayment(sa, A, payment.id, total - 1000, { idempotencyKey: "r19-gated-partial-2" }));
      expect(refunded.status).toBe("REFUNDED");
    } catch (e) {
      partialOutcome = `partial-refund-refused:${errInfo(e).reason ?? errInfo(e).code ?? String(errInfo(e).message).slice(0, 120)}`;
      expect(e).toMatchObject({ reason: "PARTIAL_REFUND_UNSUPPORTED" });
      const refunded = await as(sa, () => lf.refundPayment(sa, A, payment.id, total, { idempotencyKey: "r19-gated-full-1" }));
      expect(refunded.status).toBe("REFUNDED");
    }
    evidence.partialRefundOutcome = partialOutcome;
    expect((await as(sa, () => lf.getInvoice(sa, A, inv.id))).status).toBe("SENT");
  }, 60_000);

  // ---- content ---------------------------------------------------------

  it("report lifecycle to PUBLISHED; client published-only; Admin opaque; metric dedupe", async () => {
    const report = await as(amA, () => content.createReport(amA, A, {
      title: "December report", periodStart: "2026-12-01T00:00:00.000Z",
      periodEnd: "2026-12-31T00:00:00.000Z", source: "Meta Graph API",
      lastSyncAt: "2026-12-09T00:00:00.000Z",
    }));
    ids.report = report.id;
    await expect(as(admin, () => content.createReport(admin, A, {
      title: "x", periodStart: "2026-12-01T00:00:00.000Z", periodEnd: "2026-12-31T00:00:00.000Z",
      source: "s", lastSyncAt: "2026-12-09T00:00:00.000Z",
    }))).rejects.toMatchObject({ code: "not_found" });
    await as(amA, () => content.upsertReportSection(amA, A, report.id, {
      kind: "KPI", title: "Reach", sortOrder: 1, source: "Meta Graph API",
      attributionWindow: "7d click", lastSyncAt: "2026-12-09T00:00:00.000Z",
    }));
    await as(amA, () => content.setReportVerdict(amA, A, report.id, {
      verdict: "Reach grew steadily through the month overall.",
      badNews: "One ad set underperformed and was paused early.",
    }));
    await as(amA, () => content.transitionReport(amA, A, report.id, "IN_REVIEW"));
    await expect(as(clientA, () => content.getReport(clientA, A, report.id)))
      .rejects.toMatchObject({ code: "not_found" });
    await as(sa, () => content.transitionReport(sa, A, report.id, "APPROVED"));
    const published = await as(amA, () => content.transitionReport(amA, A, report.id, "PUBLISHED"));
    expect(published.status).toBe("PUBLISHED");
    expect((await as(clientA, () => content.getReport(clientA, A, report.id))).id).toBe(report.id);
    await expect(as(clientB, () => content.getReport(clientB, A, report.id)))
      .rejects.toMatchObject({ code: "not_found" });
    const dto = { platform: "meta", metric: "reach", date: "2026-12-08T00:00:00.000Z", value: 1234 };
    expect((await as(sa, () => content.ingestMetric(sa, A, dto))).duplicate).toBe(false);
    expect((await as(sa, () => content.ingestMetric(sa, A, dto))).duplicate).toBe(true);
    expect(await as(amA, () => content.queryMetrics(amA, A, "reach"))).toHaveLength(1);
    await expect(as(admin, () => content.queryMetrics(admin, A))).rejects.toMatchObject({ code: "not_found" });
  }, 60_000);

  it("outbox enqueue dedupe + system-scope worker delivers; F120 verify by second SA", async () => {
    const dto = {
      tenantId: A, aggregateType: "Invoice", aggregateId: ids.invoice,
      eventType: "INVOICE_DUE", dedupeKey: "r18:invoice:due:2026-12-09",
      recipientId: U.clientA, recipientTenantId: A, audience: "CLIENT", channel: "WHATSAPP",
    };
    expect((await as(sa, () => content.enqueueNotification(sa, dto))).duplicate).toBe(false);
    expect((await as(sa, () => content.enqueueNotification(sa, dto))).duplicate).toBe(true);
    // Worker pass: NO tenant context (system scope), injected sender.
    const processed = await content.processOutbox(() => ({ ok: true, providerRef: "wamid-r18" }));
    evidence.outboxProcessed = processed;
    expect(processed.delivered.length).toBeGreaterThanOrEqual(1);
    const row = { rows: await saRaw(
      `SELECT status, attempts FROM "OutboxEvent" WHERE "dedupeKey"='r18:invoice:due:2026-12-09'`) };
    expect(row.rows[0]).toMatchObject({ status: "DELIVERED", attempts: 1 });

    const item = await as(sa, () => content.addF120Item(sa, { surface: "WhatsApp number", ownerId: U.sa }));
    await as(sa, () => content.transitionF120Item(sa, item.id, "INVENTORIED"));
    await as(sa, () => content.transitionF120Item(sa, item.id, "IN_PROGRESS"));
    const verified = await as(sa2, () => content.transitionF120Item(sa2, item.id, "VERIFIED",
      { evidenceNote: "Verified coexistence in Meta console" }));
    expect(verified.status).toBe("VERIFIED");
    expect(await as(sa, () => content.f120Summary(sa)))
      .toMatchObject({ total: 1, readiness: "READY", readyPct: 100 });
  }, 60_000);

  // ---- raw RLS negatives (service WHERE bypassed on purpose) -----------
  it("raw RLS: client-B GUC sees zero A invoices/reports; no-GUC zero; Admin agency-wide zero money", async () => {
    const asClientB = await txAs(GUC({ "app.tenant_id": B, "app.user_id": U.clientB, "app.role": "CLIENT" }),
      async (tx) => ({
        invoicesA: await tx.invoice.count({ where: { tenantId: A } }),
        reportsA: await tx.report.count({ where: { tenantId: A } }),
        approvalsA: await tx.approval.count({ where: { tenantId: A } }),
      }));
    expect(asClientB).toEqual({ invoicesA: 0, reportsA: 0, approvalsA: 0 });
    const noGuc = await txAs(GUC(), async (tx) => tx.invoice.count());
    expect(noGuc).toBe(0);
    const asAdmin = await txAs(GUC({ "app.user_id": U.admin, "app.role": "ADMIN", "app.agency_wide": "true" }),
      async (tx) => ({ invoices: await tx.invoice.count(), payments: await tx.payment.count() }));
    expect(asAdmin).toEqual({ invoices: 0, payments: 0 });
    const asClientA = await txAs(GUC({ "app.tenant_id": A, "app.user_id": U.clientA, "app.role": "CLIENT" }),
      async (tx) => tx.invoice.findMany({ select: { id: true, status: true } }));
    evidence.rawRlsClientAInvoices = asClientA;
    expect(asClientA.length).toBeGreaterThanOrEqual(1);
    expect(asClientA.every((i) => i.status !== "DRAFT")).toBe(true);
  }, 60_000);


  it("LIMIT re-measured: login auth ignored + -c role pin not applied by pglite-socket", async () => {
    // Probes ran in beforeAll (separate connections cannot overlap the
    // Prisma pool on the single-backend socket). LIMIT, not a pass:
    // auth is ignored and the pin is not applied on this harness.
    const obs = evidence.limitLoginAuthAndRolePin as { rolePin: { u: string } };
    expect(obs).toBeTruthy();
    expect(obs.rolePin.u).toBe("postgres");
    // Same through the production Prisma singleton, outside any
    // SET LOCAL ROLE tx: DSN user is agency_app_login yet
    // session_user/current_user are the superuser postgres.
    const who = await prisma.$queryRawUnsafe(
      "SELECT current_user AS u, session_user AS s") as { u: string; s: string }[];
    evidence.prismaSessionUserNoTx = who[0];
    expect(who[0].s).toBe("postgres");
    expect(who[0].u).toBe("postgres");
  }, 60_000);

  it("audit rows written in same txs: counts by action + hash chain fields", async () => {
    const byAction = await saRaw<{ action: string; n: number }>(
      `SELECT action, count(*)::int AS n FROM "AuditLog" GROUP BY action ORDER BY action`);
    evidence.auditByAction = byAction;
    evidence.auditTotal = byAction.reduce((sum, r) => sum + r.n, 0);
    const chain = await saRaw(`
      SELECT count(*)::int AS total, count("entryHash")::int AS hashed,
             count(DISTINCT "prevHash")::int AS distinct_prev FROM "AuditLog"`);
    evidence.auditChain = chain[0];
    expect(evidence.auditTotal as number).toBeGreaterThanOrEqual(10);
    expect(chain[0].hashed).toBe(chain[0].total);
    const actions = byAction.map((r) => r.action);
    for (const expected of ["lead.convert", "invoice.create", "payment.record"]) {
      expect(actions).toContain(expected);
    }
  }, 60_000);

  // ---- HTTP e2e ---------------------------------------------------------
  describe("HTTP e2e /workflows/* (real Nest+Fastify, production guard, test JWKS issuer, DB services)", () => {
    let app: NestFastifyApplication; let jwksServer: Server;
    const tokens: Record<string, string> = {};
    const http = () => request(app.getHttpServer());
    const asTok = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });

    beforeAll(async () => {
      const pair = await generateKeyPair("RS256");
      const publicJwk = { ...(await exportJWK(pair.publicKey)), kid: "run18-key-1", alg: "RS256", use: "sig" };
      jwksServer = createServer((reqRes, res) => {
        if (reqRes.url?.endsWith("/protocol/openid-connect/certs")) {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ keys: [publicJwk] }));
        } else { res.statusCode = 404; res.end(); }
      });
      await new Promise<void>((r) => jwksServer.listen(0, "127.0.0.1", r));
      const { port: jwksPort } = jwksServer.address() as { port: number };
      const issuer = `http://127.0.0.1:${jwksPort}/realms/agency-os`;
      process.env.KEYCLOAK_URL = `http://127.0.0.1:${jwksPort}`;
      process.env.KEYCLOAK_REALM = "agency-os";
      process.env.KEYCLOAK_AUDIENCE = "agency-os-api";
      const nowSec = () => Math.floor(Date.now() / 1000);
      const sign = (sub: string) => new SignJWT({ typ: "Bearer", sid: `sid-${sub}`, auth_time: nowSec(), amr: ["pwd"] })
        .setProtectedHeader({ alg: "RS256", kid: "run18-key-1" })
        .setIssuer(issuer).setAudience("agency-os-api").setSubject(sub)
        .setIssuedAt(nowSec()).setExpirationTime(nowSec() + 300)
        .sign(pair.privateKey);
      tokens.sa = await sign("kc-0001");
      tokens.admin = await sign("kc-0003");
      tokens.amA = await sign("kc-0004");
      tokens.amB = await sign("kc-0005");
      tokens.clientA = await sign("kc-0007");
      tokens.clientB = await sign("kc-0008");
      const moduleRef = await Test.createTestingModule({
        controllers: [TestDbWorkflowController],
        providers: [
          // useFactory (not useClass): tsx/esbuild emits no
          // design:paramtypes metadata, so Nest DI cannot resolve
          // Reflector under the fallback runner. Same guard class.
          { provide: APP_GUARD, useFactory: () => new KeycloakGuard(new Reflector()) },
          { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
          { provide: DbLifecycleFinanceService, useValue: lf },
          { provide: DbContentWorkflowService, useValue: content },
        ],
      }).compile();
      app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
      app.setGlobalPrefix("api");
      await app.listen(0, "127.0.0.1");
    }, 120_000);

    afterAll(async () => {
      await app?.close();
      await new Promise<void>((r) => jwksServer.close(() => r()));
    }, 60_000);

    it("no token 401; SA creates lead over HTTP and it persists + audits", async () => {
      await http().get("/api/workflows/leads").expect(401);
      const created = await http().post("/api/workflows/leads").set(asTok("sa"))
        .send({ contactName: "HTTP Lead", source: "form", niche: "OTHER", ownerId: U.amA }).expect(201);
      expect(created.body.contactName).toBe("HTTP Lead");
      const list = await http().get("/api/workflows/leads").set(asTok("sa")).expect(200);
      expect(list.body.map((l) => l.id)).toContain(created.body.id);
      // AM own-pipeline visibility recorded (Lead RLS fit finding:
      // AM actor-scope lead create is 42501; list may also be blind).
      const amList = await http().get("/api/workflows/leads").set(asTok("amA")).expect(200);
      evidence.httpAmLeadListCount = amList.body.length;
      evidence.httpAmSeesSaCreatedLead = amList.body.some((l) => l.id === created.body.id);
      const rows = { rows: await saRaw(`
        SELECT (SELECT count(*)::int FROM "Lead" WHERE id='${created.body.id}') AS leads,
               (SELECT count(*)::int FROM "AuditLog" WHERE "targetId"='${created.body.id}') AS audits`) };
      expect(rows.rows[0].leads).toBe(1);
      expect(rows.rows[0].audits).toBeGreaterThanOrEqual(1);
    }, 60_000);

    it("money over HTTP: Admin 404, client-B 404, client-A own paid invoice 200, AM-B client 404", async () => {
      expect(ids.invoice).toBeTruthy();
      await http().get(`/api/workflows/clients/${A}/invoices`).set(asTok("admin")).expect(404);
      await http().get(`/api/workflows/clients/${A}/invoices/${ids.invoice}`).set(asTok("clientB")).expect(404);
      const own = await http().get(`/api/workflows/clients/${A}/invoices/${ids.invoice}`).set(asTok("clientA")).expect(200);
      expect(own.body.status).toBe("PAID");
      await http().get(`/api/workflows/clients/${A}`).set(asTok("amB")).expect(404);
      const summary = await http().get(`/api/workflows/clients/${A}/finance-summary`).set(asTok("amA")).expect(200);
      expect(summary.body.marginPaise).toBe(75000); // 70000 + refund-test invoice base 5000 (revenue counts issued invoices)
    }, 60_000);

    it("SA creates invoice for tenant B over HTTP; B list contains it; A client cannot read B", async () => {
      // R33-E: no caller `interState` — retired from HTTP in R27;
      // DTO validation rejects unknown fields with 400 (the R32-C
      // gated failure) and DbInvoiceService derives GST from the
      // seeded TaxProfiles (agency+B state 08 = intra-state split).
      const created = await http().post(`/api/workflows/clients/${B}/invoices`).set(asTok("sa"))
        .send({ basePaise: 200000, dueDate: "2026-12-20T00:00:00.000Z" })
        .expect(201);
      expect(created.body.tenantId).toBe(B);
      expect(created.body).toMatchObject({
        baseAmountPaise: 200000, cgstPaise: 18000, sgstPaise: 18000,
        igstPaise: 0, totalPaise: 236000,
      });
      const listB = await http().get(`/api/workflows/clients/${B}/invoices`).set(asTok("sa")).expect(200);
      expect(listB.body.map((i) => i.id)).toContain(created.body.id);
      await http().get(`/api/workflows/clients/${B}/invoices/${created.body.id}`).set(asTok("clientA")).expect(404);
      await http().get(`/api/workflows/clients/${B}/invoices`).set(asTok("clientA")).expect(404);
    }, 60_000);
  });
  it("AM lead create/list/move under actor scope (RLS fit), AM-B opaque", async () => {
    const lead = await as(amA, () => lf.createLead(amA, { contactName: "Lead One", source: "form", niche: "GYM_FITNESS" }));
    ids.leadAm = lead.id;
    expect(lead.ownerId).toBe(U.amA);
    expect((await as(amA, () => lf.listLeads(amA))).map((l) => l.id)).toContain(lead.id);
    expect(await as(amB, () => lf.listLeads(amB))).toEqual([]);
    await expect(as(amB, () => lf.moveLead(amB, lead.id, "DISCOVERY"))).rejects.toMatchObject({ code: "not_found" });
    const moved = await as(amA, () => lf.moveLead(amA, lead.id, "DISCOVERY", { expectedVersion: 1 }));
    expect(moved).toMatchObject({ stage: "DISCOVERY", version: 2 });
  }, 60_000);
  it("approval create (Team, tenant scope) + decide (named AM) + cross-client opaque", async () => {
    const sha = "a".repeat(64);
    const approval = await as(teamA, () => content.createApproval(teamA, A,
      { fileId: FILE_A, fileVersion: 1, sha256: sha, title: "Creative", assignedApproverId: U.amA }));
    ids.approval = approval.id;
    await expect(as(clientB, () => content.getApproval(clientB, A, approval.id)))
      .rejects.toMatchObject({ code: "not_found" });
    await expect(as(clientB, () => content.getApproval(clientB, B, approval.id)))
      .rejects.toMatchObject({ code: "not_found" });
    const decided = await as(amA, () => content.decideApproval(amA, A, approval.id,
      { decision: "APPROVED", expectedVersion: 1, expectedRevision: 1 }));
    expect(decided).toMatchObject({ status: "APPROVED", decidedById: U.amA, version: 2 });
    const rows = { rows: await saRaw(
      `SELECT status FROM "ApprovalVersion" WHERE "approvalId"='${approval.id}'`) };
    expect(rows.rows).toEqual([{ status: "APPROVED" }]);
  }, 60_000);
  it("raw RLS: cross-tenant INSERT denied; audit UPDATE/DELETE denied for agency_app", async () => {
    await expect(txAs(GUC({ "app.tenant_id": B, "app.user_id": U.clientB, "app.role": "CLIENT" }),
      async (tx) => tx.invoice.create({ data: {
        tenantId: A, number: "R18-FORGED-1", baseAmountPaise: 1, totalPaise: 1,
        dueDate: new Date("2026-12-31T00:00:00Z"),
      } }))).rejects.toThrow();
    const auditId = (await saRaw(`SELECT id FROM "AuditLog" LIMIT 1`))[0].id;
    await expect(txAs(GUC({ "app.user_id": U.sa, "app.role": "SUPER_ADMIN", "app.agency_wide": "true" }),
      async (tx) => tx.$executeRawUnsafe(`UPDATE "AuditLog" SET action='tampered' WHERE id=$1`, auditId)))
      .rejects.toThrow();
    await expect(txAs(GUC({ "app.user_id": U.sa, "app.role": "SUPER_ADMIN", "app.agency_wide": "true" }),
      async (tx) => tx.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE id=$1`, auditId)))
      .rejects.toThrow();
    const still = { rows: await saRaw(`SELECT action FROM "AuditLog" WHERE id='${auditId}'`) };
    expect(still.rows[0].action).not.toBe("tampered");
  }, 60_000);

  describe("concurrency probes (LAST: parallel txs may kill the single-backend socket)", () => {
    // ---- concurrency within PGlite limits --------------------------------
    it("concurrency probe: 10 parallel scoped txs alternating tenant GUCs (serialized backend observation)", async () => {
      const started = Date.now();
      const jobs = Array.from({ length: 10 }, (_, i) => {
        const mine = i % 2 === 0;
        return txAs(GUC({
          "app.tenant_id": mine ? A : B,
          "app.user_id": mine ? U.clientA : U.clientB, "app.role": "CLIENT",
        }), async (tx) => {
          const rows = await tx.invoice.findMany({ select: { tenantId: true } });
          return { expectTenant: mine ? A : B, seen: [...new Set(rows.map((r) => r.tenantId))] };
        }).then((r): { ok: true; expectTenant: string; seen: string[] } => ({ ok: true, ...r }),
          (e: unknown): { ok: false; error: string } =>
            ({ ok: false, error: String(errInfo(e).message ?? e).slice(0, 160) }));
      });
      const results = await Promise.all(jobs);
      evidence.parallelScopedTx = { ms: Date.now() - started, results };
      // Whatever the single WASM backend does (serialize or error), a tx
      // must NEVER observe the other tenant. Errors are recorded, not hidden.
      for (const r of results) {
        if (r.ok) expect(r.seen.every((t) => t === r.expectTenant)).toBe(true);
      }
      expect(results.some((r) => r.ok)).toBe(true);
    }, 90_000);

    it("concurrency probe: parallel OCC moveLead same expectedVersion — exactly one wins", async () => {
      const lead = await as(amA, () => lf.createLead(amA, { contactName: "Race Lead", source: "form", niche: "OTHER" }));
      const attempt = () => as(amA, () => lf.moveLead(amA, lead.id, "DISCOVERY", { expectedVersion: 1 }))
        .then(() => "ok", (e: unknown) => `err:${errInfo(e).reason ?? errInfo(e).code ?? String(errInfo(e).message).slice(0, 80)}`);
      const outcomes = await Promise.all([attempt(), attempt()]);
      evidence.parallelOcc = outcomes;
      expect(outcomes.filter((o) => o === "ok")).toHaveLength(1);
      const row = { rows: await saRaw(`SELECT stage, version FROM "Lead" WHERE id='${lead.id}'`) };
      expect(row.rows[0]).toEqual({ stage: "DISCOVERY", version: 2 });
    }, 90_000);

    it("concurrency probe: parallel audit appends both land; hash-chain fork observed, not asserted away", async () => {
      const mk = (n: string) => as(sa, () => lf.createLead(sa, { contactName: n, source: "form", niche: "OTHER", ownerId: U.amA }))
        .then((l) => ({ ok: true, id: l.id }),
        (e: unknown) => ({ ok: false, error: String(errInfo(e).message ?? e).slice(0, 160) }));
      const results = await Promise.all([mk("Parallel Audit 1"), mk("Parallel Audit 2")]);
      evidence.parallelAuditAppends = results;
      expect(results.every((r) => r.ok)).toBe(true);
      const fork = { rows: await saRaw(`
        SELECT "prevHash", count(*)::int AS n FROM "AuditLog"
        WHERE "prevHash" IS NOT NULL GROUP BY "prevHash" HAVING count(*) > 1`) };
      evidence.auditPrevHashForks = fork.rows;
    }, 90_000);
  });
});
