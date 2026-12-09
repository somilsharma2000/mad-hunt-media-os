// Run17 Loop-2 residuals 1/3/4/5 — regression tests.
//  1. CORS exact-origin allowlist from env (no wildcard + credentials),
//     preflight handled, disallowed origin gets no ACAO header.
//  3. Readiness answers at BOTH /health/ready and /api/health/ready
//     (previously the documented /health/ready 404'd), same body.
//  4. configureHttp installs SIGTERM/SIGINT shutdown hooks with
//     useProcessExit (real process-exit proof is in the Loop-2 report:
//     built API + SIGTERM; a Jest worker cannot SIGTERM itself).
//  5. Dummy-seed nextId() never reuses a seeded id (lead-1 overwrite).
// Boots the real HealthController + production configureHttp() wiring.
import { Test } from "@nestjs/testing";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { createRequire } from "node:module";
import type { Supertest } from "./supertest-types";
const request = createRequire(__filename)("supertest") as Supertest;
import { configureHttp, parseCorsAllowedOrigins } from "../src/http-config";
import { HealthController } from "../src/health/health.controller";
import { DomainService } from "../src/domain/domain.service";
import { seedDummyRepository, seedRosterRepository } from "../src/domain/repository";


describe("CORS origin parsing (exact allowlist, fail closed)", () => {
  it("parses comma list, normalises, dedupes", () => {
    expect(
      parseCorsAllowedOrigins({
        CORS_ALLOWED_ORIGINS: "http://localhost:3000/, https://os.example.com,http://localhost:3000",
      }),
    ).toEqual(["http://localhost:3000", "https://os.example.com"]);
  });
  it("falls back to WEB_URL; unset means no CORS", () => {
    expect(parseCorsAllowedOrigins({ WEB_URL: "http://localhost:3000" })).toEqual([
      "http://localhost:3000",
    ]);
    expect(parseCorsAllowedOrigins({})).toEqual([]);
    expect(parseCorsAllowedOrigins({ CORS_ALLOWED_ORIGINS: "  ", WEB_URL: "" })).toEqual([]);
  });
  it("rejects wildcard and non-origin values at startup", () => {
    expect(() => parseCorsAllowedOrigins({ CORS_ALLOWED_ORIGINS: "*" })).toThrow(/exact origins/);
    expect(() => parseCorsAllowedOrigins({ WEB_URL: "*" })).toThrow(/exact origins/);
    expect(() =>
      parseCorsAllowedOrigins({ CORS_ALLOWED_ORIGINS: "https://os.example.com/app" }),
    ).toThrow(/exact http\(s\) origin/);
    expect(() => parseCorsAllowedOrigins({ CORS_ALLOWED_ORIGINS: "localhost:3000" })).toThrow();
    expect(() =>
      parseCorsAllowedOrigins({ CORS_ALLOWED_ORIGINS: "https://user:pass@os.example.com" }),
    ).toThrow(/exact http\(s\) origin/);
  });
});

describe("shutdown hook wiring", () => {
  it("configureHttp enables SIGTERM/SIGINT hooks with process exit", () => {
    const calls: Record<string, unknown[]> = {};
    const fakeApp = {
      enableCors: (...a: unknown[]) => { calls.enableCors = a; },
      setGlobalPrefix: (...a: unknown[]) => { calls.setGlobalPrefix = a; },
      enableShutdownHooks: (...a: unknown[]) => { calls.enableShutdownHooks = a; },
      getHttpAdapter: () => ({ getInstance: () => ({ get: () => undefined }) }),
    };
    const { corsOrigins } = configureHttp(fakeApp as never, {
      CORS_ALLOWED_ORIGINS: "http://localhost:3000",
    });
    expect(corsOrigins).toEqual(["http://localhost:3000"]);
    expect(calls.enableShutdownHooks).toEqual([
      ["SIGTERM", "SIGINT"],
      { useProcessExit: true },
    ]);
    const cors = calls.enableCors[0] as { origin: string[]; credentials: boolean };
    expect(cors.origin).toEqual(["http://localhost:3000"]);
    expect(cors.credentials).toBe(true);
    expect(cors.origin).not.toContain("*");
  });
});

describe("HTTP: CORS preflight + health alias (real Nest/Fastify)", () => {
  let app: NestFastifyApplication;
  const savedEnv: Record<string, string | undefined> = {};
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    // Readiness must report not_configured, whatever the shell exports.
    // VALKEY_URL/REDIS_* included: readiness now honours them (canonical
    // in .env.example/CI), so leaving them set would dial a real queue.
    for (const k of ["DATABASE_URL", "VALKEY_URL", "VALKEY_HOST", "VALKEY_PORT", "REDIS_URL", "REDIS_HOST", "REDIS_PORT", "KEYCLOAK_URL", "KEYCLOAK_REALM"]) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureHttp(app, { CORS_ALLOWED_ORIGINS: "http://localhost:3000" });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    // Do not leak SIGTERM/SIGINT handlers into the Jest worker.
    (app as unknown as { unsubscribeFromProcessSignals?: () => void })
      .unsubscribeFromProcessSignals?.();
    await app.close();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("liveness + both readiness paths answer identically", async () => {
    await http().get("/health").expect(200);
    const alias = await http().get("/health/ready").expect(503);
    const prefixed = await http().get("/api/health/ready").expect(503);
    expect(alias.body).toEqual(prefixed.body);
    expect(alias.body).toMatchObject({
      status: "not_ready",
      checks: { database: "not_configured", queue: "not_configured", auth: "not_configured" },
    });
  });

  it("preflight from allowlisted origin: exact ACAO + credentials + headers", async () => {
    const res = await http()
      .options("/api/health/ready")
      .set("Origin", "http://localhost:3000")
      .set("Access-Control-Request-Method", "GET")
      .set("Access-Control-Request-Headers", "authorization,x-preview-session-id")
      .expect(204);
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
    expect(res.headers["access-control-allow-headers"]).toContain("authorization");
    expect(res.headers["access-control-allow-headers"]).toContain("x-preview-session-id");
  });

  it("disallowed origin gets no ACAO (preflight and actual request)", async () => {
    const pre = await http()
      .options("/api/health/ready")
      .set("Origin", "https://evil.example.com")
      .set("Access-Control-Request-Method", "GET");
    expect(pre.headers["access-control-allow-origin"]).toBeUndefined();
    const actual = await http().get("/health").set("Origin", "https://evil.example.com").expect(200);
    expect(actual.headers["access-control-allow-origin"]).toBeUndefined();
    const allowed = await http().get("/health").set("Origin", "http://localhost:3000").expect(200);
    expect(allowed.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
    expect(allowed.headers["access-control-allow-credentials"]).toBe("true");
  });
});

describe("dummy-seed nextId ID collision (Track B residual)", () => {
  it("first created lead does not overwrite seeded lead-1", () => {
    const repo = seedDummyRepository();
    const svc = new DomainService(repo, () => new Date("2026-12-08T00:00:00.000Z"));
    const created = svc.createLead(
      { userId: "sa-1" },
      { name: "Lead SA", company: "Dummy Co 2", ownerId: "am-1" },
    );
    expect(created.id).not.toBe("lead-1");
    expect(repo.leads.size).toBe(2);
    expect(repo.leads.get("lead-1")).toMatchObject({
      name: "Lead One (dummy)",
      ownerId: "am-1",
      status: "NEW",
    });
  });

  it("nextId skips every seeded id across prefixes and stays unique", () => {
    const repo = seedDummyRepository();
    const seeded = new Set([
      ...repo.users.keys(), ...repo.clients.keys(), ...repo.assignments.keys(),
      ...repo.leads.keys(), ...repo.projects.keys(), ...repo.tasks.keys(),
      ...repo.approvals.keys(), ...repo.tickets.keys(), ...repo.ticketMessages.keys(),
      ...repo.reports.keys(), ...repo.files.keys(), ...repo.agreements.keys(),
    ]);
    const generated = new Set<string>();
    for (const prefix of ["lead", "asg", "msg", "approval", "client", "task", "audit", "user"]) {
      for (let i = 0; i < 5; i++) {
        const id = repo.nextId(prefix);
        expect(seeded.has(id)).toBe(false);
        expect(generated.has(id)).toBe(false);
        generated.add(id);
      }
    }
    // Nothing seeded was disturbed by id generation alone.
    expect(repo.assignments.size).toBe(3);
    expect(repo.ticketMessages.size).toBe(2);
  });

  it("roster seed: generated client id never collides with roster ids", () => {
    const repo = seedRosterRepository();
    const id = repo.nextId("client");
    expect(repo.clients.has(id)).toBe(false);
    expect(repo.clients.size).toBe(9);
  });
});
