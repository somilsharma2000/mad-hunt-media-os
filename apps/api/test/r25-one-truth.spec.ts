// R25 One Truth (D-01/D-02/D-07/D-08/D-30) — fake delegates only: NO
// real DB, NO live Keycloak. Proves canonical DB-backed clients/home/
// tickets work for real DB-UUID actors (SA/Admin/AM/Team/Client),
// authz negative matrix incl. contact types, DTO fuzz = 400 never
// 500, idempotent ticket create, and restart persistence (new service
// instance over the same store reads back the same rows).
import { CanonicalDomainService, type CanonicalActor } from "../src/domain/canonical-domain.service";
import { decideAuthz } from "../src/domain/authz";
import { validateDto, reqString } from "../src/domain/dto-validation";
import { WorkflowRepository, type TxRunner } from "../src/domain/db-workflow-repository";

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
class FakeDb {
  tables = new Map<string, Row[]>(); private n = 0;
  rows(t: string): Row[] { if (!this.tables.has(t)) this.tables.set(t, []); return this.tables.get(t)!; }
  seed(t: string, row: Row): void {
    this.rows(t).push({ version: 1, createdAt: new Date("2026-12-09T00:00:00Z"), ...row });
  }
  delegate(t: string) {
    return {
      create: async ({ data }: { data: Row }) => {
        const row = { id: `${t}-${++this.n}`, version: 1, createdAt: new Date(), ...data };
        this.rows(t).push(row); return { ...row };
      },
      createMany: async ({ data }: { data: Row[] }) => {
        for (const d of data) this.rows(t).push({ version: 1, createdAt: new Date(), ...d });
        return { count: data.length };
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
    const names = ["tenant", "retainer", "ticket", "ticketMessage", "auditLog",
      "outboxEvent", "clientContact", "businessUnit", "taxProfile", "contract",
      "clientAssignment"];
    const tx: Record<string, unknown> = Object.fromEntries(
      names.map((t) => [t, this.delegate(t)]));
    // appendAuditChain fake path: no $queryRawUnsafe -> in-process path
    return tx as never;
  }
  runner(): TxRunner {
    return {
      scoped: async (_t, fn) => fn(this.tx()),
      agency: async (fn) => fn(this.tx()),
      system: async (fn) => fn(this.tx()),
    };
  }
}

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const sa: CanonicalActor = { id: "sa-uuid", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null, isActive: true };
const admin: CanonicalActor = { id: "admin-uuid", role: "ADMIN", tenantId: null, accessibleTenantIds: null, isActive: true };
// R36-D: assignedTenantIds is the assignment-only list money law reads
// (absent fails closed; merged accessible list may hold break-glass).
const am: CanonicalActor = { id: "am-uuid", role: "ACCOUNT_MANAGER", tenantId: null, accessibleTenantIds: [A], assignedTenantIds: [A], isActive: true };
const team: CanonicalActor = { id: "team-uuid", role: "TEAM", tenantId: null, accessibleTenantIds: [A], assignedTenantIds: [A], isActive: true };
const clientOwner: CanonicalActor = { id: "client-uuid", role: "CLIENT", tenantId: A, accessibleTenantIds: [A], contactType: "OWNER", isActive: true };
const clientViewer: CanonicalActor = { ...clientOwner, id: "viewer-uuid", contactType: "VIEWER" };
const clientStaff: CanonicalActor = { ...clientOwner, id: "staff-uuid", contactType: "STAFF" };

function seeded(): { db: FakeDb; svc: CanonicalDomainService } {
  const db = new FakeDb();
  db.seed("tenant", { id: A, brandName: "Alpha", legalName: "Alpha", status: "ACTIVE", currency: "INR", relationshipKind: "CONFIRMED_CLIENT", evidenceKind: "NONE" });
  db.seed("tenant", { id: B, brandName: "Beta", legalName: "Beta", status: "SETUP_PENDING", currency: "INR", relationshipKind: "UNKNOWN", evidenceKind: "NONE" });
  db.seed("retainer", { id: "ret-a", tenantId: A, amountPaise: 5_000_000, status: "ACTIVE", currency: "INR" });
  const svc = new CanonicalDomainService(new WorkflowRepository(db.runner()),
    () => new Date("2026-12-09T10:00:00Z"));
  return { db, svc };
}

describe("canonical clients for real DB-UUID actors", () => {
  it("SA sees all + retainer; Admin all zero-money; AM/Team assigned only; Client own only", async () => {
    const { svc } = seeded();
    const saList = await svc.listClients(sa);
    expect(saList.map((c) => c.id).sort()).toEqual([A, B].sort());
    expect(saList.find((c) => c.id === A)?.retainerAmount).toBe(50000);
    expect(saList.find((c) => c.id === B)?.retainerAmount).toBeNull();
    const adminList = await svc.listClients(admin);
    expect(adminList).toHaveLength(2);
    for (const c of adminList) expect(c).not.toHaveProperty("retainerAmount");
    expect((await svc.listClients(am)).map((c) => c.id)).toEqual([A]);
    expect((await svc.listClients(team)).map((c) => c.id)).toEqual([A]);
    expect((await svc.listClients(clientOwner)).map((c) => c.id)).toEqual([A]);
    await expect(svc.getClient(am, B)).rejects.toMatchObject({ code: "not_found" });
    await expect(svc.getClient(clientOwner, B)).rejects.toMatchObject({ code: "not_found" });
    expect(await svc.getHomeSummary(am)).toMatchObject({
      rosterTotal: 1, active: 1, retainerTotal: 50000, source: "DB_CANONICAL",
    });
    expect((await svc.getHomeSummary(admin)).retainerTotal).toBeNull();
  });

  it("money matrix: SA + assigned AM + client OWNER only; Admin/Team/STAFF/VIEWER denied", async () => {
    const { svc } = seeded();
    expect((await svc.getClientMoney(sa, A)).retainerAmount).toBe(50000);
    expect((await svc.getClientMoney(am, A)).retainerAmount).toBe(50000);
    expect((await svc.getClientMoney(clientOwner, A)).retainerAmount).toBe(50000);
    await expect(svc.getClientMoney(admin, A)).rejects.toMatchObject({ code: "forbidden" });
    await expect(svc.getClientMoney(team, A)).rejects.toMatchObject({ code: "forbidden" });
    await expect(svc.getClientMoney(clientStaff, A)).rejects.toMatchObject({ code: "forbidden" });
    await expect(svc.getClientMoney(clientViewer, A)).rejects.toMatchObject({ code: "forbidden" });
    await expect(svc.getClientMoney(am, B)).rejects.toMatchObject({ code: "not_found" });
  });

  it("create + roster seed are DB rows, idempotent, setup-pending zero money", async () => {
    const { db, svc } = seeded();
    const created = await svc.createClient(admin, { name: "Gamma", idempotencyKey: "k1" });
    expect(created.status).toBe("SETUP_PENDING");
    const again = await svc.createClient(admin, { name: "Gamma", idempotencyKey: "k1" });
    expect(again.id).toBe(created.id);
    await expect(svc.createClient(sa, { name: "Delta", retainerAmount: 100 }))
      .rejects.toMatchObject({ code: "validation", reason: "MONEY_FIELD" });
    await expect(svc.createClient(am, { name: "Nope" })).rejects.toMatchObject({ code: "forbidden" });
    const seeded1 = await svc.seedRosterTenants(sa);
    expect(seeded1.created).toHaveLength(9);
    const seeded2 = await svc.seedRosterTenants(sa);
    expect(seeded2.created).toHaveLength(0);
    expect(seeded2.existing).toHaveLength(9);
    const roster = db.rows("tenant").filter((t) => t.status === "SETUP_PENDING");
    expect(roster.length).toBeGreaterThanOrEqual(9);
    await expect(svc.seedRosterTenants(admin)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("ACTIVE transition via domain surface still hits the onboarding gate", async () => {
    const { svc } = seeded();
    await svc.transitionClient(admin, B, "ONBOARDING");
    await expect(svc.transitionClient(admin, B, "ACTIVE"))
      .rejects.toMatchObject({ code: "conflict", reason: "GATE_ONBOARDING" });
  });
});

describe("canonical tickets", () => {
  it("client creates own ticket (idempotent), cross-client opaque, VIEWER denied; staff flow + internal message hidden from client", async () => {
    const { db, svc } = seeded();
    const t = await svc.createTicket(clientOwner, {
      clientId: A, title: "Help", priority: "P3", idempotencyKey: "tk1",
    });
    expect(t).toMatchObject({ clientId: A, status: "OPEN", priority: "P3" });
    const dup = await svc.createTicket(clientOwner, {
      clientId: A, title: "Help", priority: "P3", idempotencyKey: "tk1",
    });
    expect(dup.id).toBe(t.id);
    expect(db.rows("ticket")).toHaveLength(1);
    await expect(svc.createTicket(clientOwner, {
      clientId: A, title: "Different", priority: "P3", idempotencyKey: "tk1",
    })).rejects.toMatchObject({ code: "conflict", reason: "IDEMPOTENCY_MISMATCH" });
    await expect(svc.createTicket(clientOwner, { clientId: B, title: "X", priority: "P3" }))
      .rejects.toMatchObject({ code: "not_found" });
    await expect(svc.createTicket(clientViewer, { clientId: A, title: "X", priority: "P3" }))
      .rejects.toMatchObject({ code: "forbidden" });
    expect((await svc.listTickets(team)).map((x) => x.id)).toEqual([t.id]);
    expect(await svc.listTickets({ ...team, accessibleTenantIds: [B] })).toEqual([]);

    await svc.addTicketMessage(am, t.id, { body: "internal note", internal: true });
    await svc.addTicketMessage(am, t.id, { body: "on it" });
    const clientMsgs = await svc.listTicketMessages(clientOwner, t.id);
    expect(clientMsgs.map((m) => m.body)).toEqual(["on it"]);
    await expect(svc.addTicketMessage(clientOwner, t.id, { body: "x", internal: true }))
      .rejects.toMatchObject({ code: "forbidden" });

    await expect(svc.transitionTicket(clientOwner, t.id, "IN_PROGRESS"))
      .rejects.toMatchObject({ code: "forbidden" });
    await svc.transitionTicket(am, t.id, "WAITING_CLIENT");
    expect(db.rows("ticket")[0].status).toBe("WAITING_ON_CLIENT");
    await svc.transitionTicket(am, t.id, "RESOLVED");
    const closed = await svc.transitionTicket(clientOwner, t.id, "CLOSED");
    expect(closed.status).toBe("CLOSED");
  });

  it("restart persistence: a new service instance over the same store reads the ticket back", async () => {
    const { db, svc } = seeded();
    const t = await svc.createTicket(am, { clientId: A, title: "Persist", priority: "P2" });
    const restarted = new CanonicalDomainService(new WorkflowRepository(db.runner()));
    expect((await restarted.getTicket(clientOwner, t.id)).title).toBe("Persist");
    expect((await restarted.listClients(am)).map((c) => c.id)).toEqual([A]);
  });
});

describe("authz + DTO negative matrix", () => {
  it("role x contact x scope matrix", () => {
    const cases: [CanonicalActor, Parameters<typeof decideAuthz>[1], string, boolean][] = [
      [sa, "money:read", B, true], [admin, "money:read", A, false],
      [team, "money:read", A, false], [am, "money:read", B, false],
      [clientOwner, "money:read", A, true], [clientStaff, "money:read", A, false],
      [{ ...clientOwner, contactType: "BILLING" }, "money:read", A, true],
      [{ ...clientOwner, contactType: null }, "money:read", A, false],
      [admin, "report:staff", A, false], [am, "report:staff", A, true],
      [team, "report:staff", A, false], [clientOwner, "client:create", A, false],
      [{ ...sa, isActive: false }, "client:read", A, false],
      [{ ...sa, role: "VENDOR" }, "client:read", A, false],
      [{ ...sa, role: "AUDITOR" }, "client:read", A, false],
    ];
    for (const [actor, action, tenant, expected] of cases)
      expect(decideAuthz(actor, action, tenant).allow).toBe(expected);
  });

  it("DTO fuzz: unknown field / wrong type / non-object = validation 400", () => {
    const spec = { name: reqString(), count: { kind: "number" as const, integer: true } };
    for (const bad of [
      { name: "x", evil: 1 }, { name: 42 }, { name: "x", count: "3" },
      { name: "x", count: 1.5 }, null, "str", [1], {},
    ]) {
      try {
        validateDto(bad, spec);
        throw new Error("should have thrown");
      } catch (e) {
        expect(e).toMatchObject({ code: "validation", httpStatus: 400 });
      }
    }
    expect(validateDto({ name: "x", count: 2 }, spec)).toEqual({ name: "x", count: 2 });
  });
});

// ---- HTTP layer: real Nest app, guard stub installs guard-derived
// context from a test header (identity itself is proven in run17). ----
import { Test } from "@nestjs/testing";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { createRequire } from "node:module";
import type { Supertest } from "./supertest-types";
const request = createRequire(__filename)("supertest") as Supertest;
import { DomainController } from "../src/domain/domain.controller";
import { DomainService } from "../src/domain/domain.service";
import { tenantContextStorage, type TenantContext } from "../src/tenancy/tenant-context";

describe("canonical domain over HTTP", () => {
  let app: NestFastifyApplication;
  const ACTORS: Record<string, TenantContext> = {
    am: { userId: "am-uuid", keycloakId: "k", role: "ACCOUNT_MANAGER", tenantId: null, accessibleTenantIds: [A], assignedTenantIds: [A], isActive: true, contactType: null },
    admin: { userId: "admin-uuid", keycloakId: "k", role: "ADMIN", tenantId: null, accessibleTenantIds: null, isActive: true, contactType: null },
    client: { userId: "client-uuid", keycloakId: "k", role: "CLIENT", tenantId: A, accessibleTenantIds: [A], isActive: true, contactType: "OWNER" },
  };
  beforeAll(async () => {
    const { svc } = seeded();
    const guard = {
      canActivate: (ctx: { switchToHttp: () => { getRequest: () => { headers: Record<string, string>; tenantContext?: TenantContext } } }) => {
        const req = ctx.switchToHttp().getRequest();
        req.tenantContext = ACTORS[req.headers["x-actor"] ?? "am"];
        return true;
      },
    };
    const interceptor = {
      intercept: (ctx: { switchToHttp: () => { getRequest: () => { tenantContext: TenantContext } } },
        next: { handle: () => unknown }) =>
        tenantContextStorage.run(ctx.switchToHttp().getRequest().tenantContext,
          () => next.handle()),
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [DomainController],
      providers: [
        { provide: APP_GUARD, useValue: guard },
        { provide: APP_INTERCEPTOR, useValue: interceptor },
        { provide: DomainService, useValue: new DomainService() },
        { provide: CanonicalDomainService, useValue: svc },
      ],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix("api");
    await app.listen(0, "127.0.0.1");
  });
  afterAll(async () => { await app?.close(); });
  const http = () => request(app.getHttpServer());

  it("AM list = assigned DB tenant only; money endpoint assigned-only", async () => {
    const list = await http().get("/api/domain/clients").set("x-actor", "am").expect(200);
    expect((list.body as unknown as { id: string }[]).map((c) => c.id)).toEqual([A]);
    const money = await http().get(`/api/domain/clients/${A}/money`).set("x-actor", "am").expect(200);
    expect(money.body.retainerAmount).toBe(50000);
    await http().get(`/api/domain/clients/${B}`).set("x-actor", "am").expect(404);
    await http().get(`/api/domain/clients/${A}/money`).set("x-actor", "admin").expect(403);
  });
  it("client ticket create works; DTO fuzz = 400 taxonomy, never 500", async () => {
    const created = await http().post("/api/domain/tickets").set("x-actor", "client")
      .send({ clientId: A, title: "HTTP help", priority: "P3", idempotencyKey: "http-1" })
      .expect(201);
    expect(created.body).toMatchObject({ clientId: A, status: "OPEN" });
    for (const bad of [
      { clientId: A, title: "x", priority: "P3", evil: 1 },
      { clientId: A, title: 42, priority: "P3" },
      { clientId: A, title: "x", priority: "P9" },
      { title: "x", priority: "P3" },
    ]) {
      const res = await http().post("/api/domain/tickets").set("x-actor", "client")
        .send(bad).expect(400);
      expect((res.body as unknown as { error: { code: string } }).error.code).toBe("validation");
    }
    await http().post("/api/domain/tickets").set("x-actor", "client")
      .send({ clientId: B, title: "cross", priority: "P3" }).expect(404);
  });
});
