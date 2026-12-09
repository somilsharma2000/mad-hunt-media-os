// Run19 Worker B — back-channel logout handler over real HTTP.
// Boots a real Nest (Fastify, rawBody like main.ts) app with the
// production KeycloakGuard + AuthController and
// configureHttp() (the exact bootstrap wiring main.ts applies). Tokens
// come from a LOCAL test OIDC issuer (jose keypair + localhost JWKS the
// guard/handler fetch remotely — same shape as Keycloak's certs
// endpoint). Identity/revocation/audit rows are fake Prisma delegates
// that enforce the real unique constraints (RevokedSession
// [userId,sessionId], AuditLog.eventId) so replay behaviour is honest.
// Logout tokens are Keycloak-shaped per Run18's real capture:
// aud="agency-os-web" (the client, NOT the API audience), events claim
// with revoke_offline_access, sid+sub, no nonce, form-urlencoded POST.
// NOT proven here: real Keycloak -> Nest delivery, real Postgres/RLS,
// browser login. Those stay NOT-RUN/BLOCK; see run19/B-auth.md.
import { createServer, type Server } from "node:http";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { createRequire } from "node:module";
import type { Supertest } from "./supertest-types";
const request = createRequire(__filename)("supertest") as Supertest;
import { prisma } from "../src/tenancy/tenant.prisma";
import { KeycloakGuard } from "../src/auth/keycloak.guard";
import { TenantContextInterceptor } from "../src/auth/tenant-context.interceptor";
import { AuthController } from "../src/auth/auth.controller";
import { PowerGrantsService } from "../src/auth/grants.service";
import { BreakGlassService } from "../src/auth/break-glass.service";
import { OffboardingService } from "../src/auth/offboarding.service";
import { RevocationService } from "../src/auth/revocation.service";
import { AuditService } from "../src/audit/audit.service";
import { configureHttp } from "../src/http-config";
import { oidcConfigFromEnv } from "../src/auth/oidc";


type UserRow = {
  id: string; keycloakId: string; role: string; tenantId: string | null;
  isActive: boolean; sessionsRevokedBefore: Date | null;
  specialistType: string | null; contactType: string | null;
};
const users: UserRow[] = [
  { id: "sa-1", keycloakId: "kc-sa-1", role: "SUPER_ADMIN", tenantId: null,
    isActive: true, sessionsRevokedBefore: null, specialistType: null, contactType: null },
  { id: "team-1", keycloakId: "kc-team-1", role: "TEAM", tenantId: null,
    isActive: true, sessionsRevokedBefore: null, specialistType: "DESIGNER", contactType: null },
  { id: "team-2", keycloakId: "kc-team-2", role: "TEAM", tenantId: null,
    isActive: true, sessionsRevokedBefore: null, specialistType: null, contactType: null },
];
const revoked = new Map<string, Record<string, unknown>>();
const auditEventIds = new Set<string>();

function installFakeDb(): void {
  const p = prisma as unknown as Record<string, unknown>;
  for (const key of Object.keys(p)) delete p[key];
  p.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  p.$executeRawUnsafe = async () => undefined;
  Object.assign(p, {
    user: {
      findUnique: async ({ where }: { where: { id?: string; keycloakId?: string } }) =>
        users.find((u) => (where.keycloakId ? u.keycloakId === where.keycloakId : u.id === where.id)) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Partial<UserRow> }) => {
        const u = users.find((x) => x.id === where.id)!;
        Object.assign(u, data);
        return u;
      },
    },
    revokedSession: {
      findFirst: async ({ where }: { where: { userId: string; sessionId: { in: string[] } } }) =>
        where.sessionId.in
          .map((sid) => revoked.get(`${where.userId}:${sid}`))
          .find(Boolean) ?? null,
      upsert: async (a: {
        where: { userId_sessionId: { userId: string; sessionId: string } };
        create: Record<string, unknown>; update: Record<string, unknown>;
      }) => {
        const key = `${a.where.userId_sessionId.userId}:${a.where.userId_sessionId.sessionId}`;
        const row = { ...(revoked.get(key) ?? a.create), ...a.update };
        revoked.set(key, row);
        return row;
      },
    },
    clientAssignment: { findMany: async () => [] },
    powerGrant: { findMany: async () => [] },
    auditLog: {
      findMany: async () => [],
      findFirst: async ({ where }: { where: { eventId?: string } }) =>
        where.eventId && auditEventIds.has(where.eventId) ? { entryHash: "seen" } : null,
      findUnique: async ({ where }: { where: { eventId: string } }) =>
        auditEventIds.has(where.eventId) ? { eventId: where.eventId } : null,
      create: async ({ data }: { data: { eventId?: string } }) => {
        if (data.eventId) {
          if (auditEventIds.has(data.eventId)) {
            const err = new Error("Unique constraint failed") as Error & { code: string };
            err.code = "P2002";
            throw err;
          }
          auditEventIds.add(data.eventId);
        }
        return data;
      },
    },
  });
}

let app: NestFastifyApplication;
let jwksServer: Server;
let issuer: string;
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
let foreignKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];

const nowSec = () => Math.floor(Date.now() / 1000);
const EVENTS = {
  "http://schemas.openid.net/event/backchannel-logout": {},
  revoke_offline_access: true,
};

async function accessToken(sub: string, sid: string, iatSec = nowSec()): Promise<string> {
  return new SignJWT({ typ: "Bearer", sid, auth_time: iatSec, amr: ["pwd"], azp: "agency-os-web" })
    .setProtectedHeader({ alg: "RS256", kid: "run19-key-1" })
    .setIssuer(issuer).setAudience(["agency-os-api", "account"]).setSubject(sub)
    .setIssuedAt(iatSec).setExpirationTime(iatSec + 300)
    .sign(privateKey);
}

async function logoutToken(opts: {
  sub?: string; sid?: string; aud?: string; iss?: string;
  iatSec?: number; expSec?: number; jti?: string;
  events?: Record<string, unknown>; nonce?: string; foreign?: boolean;
} = {}): Promise<string> {
  const iat = opts.iatSec ?? nowSec();
  const claims: Record<string, unknown> = { events: opts.events ?? EVENTS };
  if (opts.sid !== undefined) claims.sid = opts.sid;
  if (opts.nonce !== undefined) claims.nonce = opts.nonce;
  let jwt = new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "run19-key-1" })
    .setIssuer(opts.iss ?? issuer)
    .setAudience(opts.aud ?? "agency-os-web")
    .setIssuedAt(iat)
    .setExpirationTime(opts.expSec ?? iat + 120)
    .setJti(opts.jti ?? `jti-${Math.random().toString(36).slice(2)}`);
  if (opts.sub !== undefined) jwt = jwt.setSubject(opts.sub);
  return jwt.sign(opts.foreign ? foreignKey : privateKey);
}

const http = () => request(app.getHttpServer());
const me = (token: string) =>
  http().get("/api/auth/me").set("Authorization", `Bearer ${token}`);
const postLogoutForm = (token: string) =>
  http().post("/api/auth/backchannel-logout")
    .type("form").send({ logout_token: token });

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  foreignKey = (await generateKeyPair("RS256")).privateKey;
  const publicJwk = { ...(await exportJWK(pair.publicKey)), kid: "run19-key-1", alg: "RS256", use: "sig" };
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
  process.env.KEYCLOAK_CLIENT_ID = "agency-os-web";
  delete process.env.KEYCLOAK_LOGOUT_AUDIENCE;

  installFakeDb();
  const moduleRef = await Test.createTestingModule({
    controllers: [AuthController],
    providers: [
      { provide: APP_GUARD, useClass: KeycloakGuard },
      { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
      AuditService, PowerGrantsService, BreakGlassService,
      OffboardingService, RevocationService,
    ],
  }).compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter({ bodyLimit: 1024 * 1024 }),
    { rawBody: true },
  );
  configureHttp(app, {});
  await app.listen(0, "127.0.0.1");
});

afterAll(async () => {
  // Jest workers are reused across spec files; do not leak auth env
  // into specs that set only part of it (run16-auth sets AUDIENCE but
  // not CLIENT_ID and would inherit this file's logout audience).
  delete process.env.KEYCLOAK_CLIENT_ID;
  delete process.env.KEYCLOAK_LOGOUT_AUDIENCE;
  await app?.close();
  await new Promise<void>((r) => jwksServer.close(() => r()));
});

describe("config: logout audience is the client, not the API", () => {
  it("oidcConfigFromEnv separates audience and logoutAudience", () => {
    const cfg = oidcConfigFromEnv({
      KEYCLOAK_URL: "https://kc.example", KEYCLOAK_REALM: "agency-os",
      KEYCLOAK_AUDIENCE: "agency-os-api", KEYCLOAK_CLIENT_ID: "agency-os-web",
    } as NodeJS.ProcessEnv);
    expect(cfg.audience).toBe("agency-os-api");
    expect(cfg.logoutAudience).toBe("agency-os-web");
  });
  it("production without KEYCLOAK_CLIENT_ID fails closed", () => {
    expect(() => oidcConfigFromEnv({
      NODE_ENV: "production", KEYCLOAK_URL: "https://kc.example",
      KEYCLOAK_REALM: "agency-os", KEYCLOAK_AUDIENCE: "agency-os-api",
    } as NodeJS.ProcessEnv)).toThrow(/KEYCLOAK_CLIENT_ID/);
  });
});

describe("back-channel logout over HTTP (Keycloak-shaped delivery)", () => {
  it("valid form POST revokes the sid: next request 401, other session unaffected", async () => {
    const doomed = await accessToken("kc-team-1", "sid-doomed");
    const survivor = await accessToken("kc-team-1", "sid-survivor");
    await me(doomed).expect(200);

    const res = await postLogoutForm(
      await logoutToken({ sub: "kc-team-1", sid: "sid-doomed", jti: "logout-1" }),
    ).expect(200);
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(revoked.has("team-1:sid-doomed")).toBe(true);

    await me(doomed).expect(401);
    await me(survivor).expect(200);
  });

  it("replay of the same logout_token is idempotent 200, not a 500", async () => {
    const token = await logoutToken({ sub: "kc-team-1", sid: "sid-replay", jti: "logout-replay" });
    await postLogoutForm(token).expect(200);
    await postLogoutForm(token).expect(200);
    await postLogoutForm(token).expect(200);
  });

  it("rejects bad signature / wrong aud / wrong iss / expired / stale / no events / nonce", async () => {
    const guard = await accessToken("kc-team-2", "sid-guard");
    const cases: Record<string, string> = {
      foreignKey: await logoutToken({ sub: "kc-team-2", sid: "sid-guard", foreign: true }),
      // The pre-Run19 shipped expectation: aud = API audience. A real
      // Keycloak logout_token never carries this; accepting it would
      // mean the audience check is pointed at the wrong party.
      apiAudience: await logoutToken({ sub: "kc-team-2", sid: "sid-guard", aud: "agency-os-api" }),
      wrongIssuer: await logoutToken({ sub: "kc-team-2", sid: "sid-guard", iss: `${issuer}-evil` }),
      expired: await logoutToken({
        sub: "kc-team-2", sid: "sid-guard",
        iatSec: nowSec() - 120, expSec: nowSec() - 60,
      }),
      stale: await logoutToken({
        sub: "kc-team-2", sid: "sid-guard",
        iatSec: nowSec() - 3600, expSec: nowSec() + 120,
      }),
      noEvents: await logoutToken({ sub: "kc-team-2", sid: "sid-guard", events: {} }),
      nonce: await logoutToken({ sub: "kc-team-2", sid: "sid-guard", nonce: "n-1" }),
    };
    for (const [name, token] of Object.entries(cases)) {
      const res = await postLogoutForm(token);
      expect([name, res.status]).toEqual([name, 401]);
    }
    expect(revoked.has("team-2:sid-guard")).toBe(false);
    await me(guard).expect(200);
  });

  it("unknown subject: valid token still 200 (no account-existence oracle)", async () => {
    await postLogoutForm(
      await logoutToken({ sub: "kc-nobody", sid: "sid-nobody", jti: "logout-nobody" }),
    ).expect(200);
  });

  it("missing logout_token is 400 (form body parsed by Nest's adapter)", async () => {
    // Characterization, Run19: @nestjs/platform-fastify registers an
    // application/x-www-form-urlencoded parser itself, so Keycloak's
    // form delivery reaches the controller as shipped. (Plain Fastify
    // 415s it — that is NOT this app's behaviour; verified by this
    // spec's form POSTs succeeding without any custom parser.)
    await http().post("/api/auth/backchannel-logout").type("form").send({}).expect(400);
  });

  it("sub-only logout pins the watermark to iat; replay cannot kill a later login", async () => {
    const logoutIat = nowSec();
    const before = await accessToken("kc-team-2", "sid-before", logoutIat - 60);
    await me(before).expect(200);

    const token = await logoutToken({ sub: "kc-team-2", iatSec: logoutIat, jti: "logout-sub-only" });
    await postLogoutForm(token).expect(200);
    await me(before).expect(401);
    expect(users.find((u) => u.id === "team-2")!.sessionsRevokedBefore?.getTime()).toBe(logoutIat * 1000);

    // Fresh login after the logout (iat beyond the watermark; +2s is
    // inside the guard's 5s clock tolerance), then replay the captured
    // logout_token: the fresh session must survive.
    const fresh = await accessToken("kc-team-2", "sid-fresh", logoutIat + 2);
    await me(fresh).expect(200);
    await postLogoutForm(token).expect(200);
    expect(users.find((u) => u.id === "team-2")!.sessionsRevokedBefore?.getTime()).toBe(logoutIat * 1000);
    await me(fresh).expect(200);
  });
});
