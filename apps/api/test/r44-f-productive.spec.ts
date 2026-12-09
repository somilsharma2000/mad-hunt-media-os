// R44-F productive fixes: readiness JWKS/authenticated-PING honesty,
// SA-only ops alert/backup surface, vendor tenant binding + expiry,
// vendor filename extension allowlist. Fake servers/sources only —
// real Keycloak/Valkey/DB/backup remain NOT-RUN, production BLOCK.
import { createServer, type Server, type Socket } from "node:net";
import "reflect-metadata";
declare const jest: { mock: (path: string, factory: () => unknown) => void };
import { checkAuthReadiness, checkQueueReadiness } from "../src/health/readiness";
import { AlertEmitter, registerProcessAlertEmitter, processAlertEmitter } from "../src/common/observability/alert-emitter";
import { buildOpsAlertStatus } from "../src/ops/ops-status";
import { OpsController } from "../src/ops/ops.controller";
import { ROLES_KEY } from "../src/auth/roles.decorator";
import { toVendorTaskView, vendorSafeExtension } from "../src/projects/vendor-projection";
import { tenantContextStorage, type TenantContext } from "../src/tenancy/tenant-context";

// Fake Prisma tx for ProjectsService.getVendorTask (module mock; the
// service's own tenant/policy/expiry checks are the code under test).
const fakeDb: { task: unknown; assigned: unknown } = { task: null, assigned: null };
jest.mock("../src/tenancy/tenant.prisma", () => ({
  requireTenant: (t: string) => t,
  withTenant: async (_t: string, fn: (tx: unknown) => unknown) => fn({}),
  withScopedTx: async (_t: string, fn: (tx: unknown) => unknown) => fn({}),
  withActorScope: async (_a: unknown, fn: (tx: unknown) => unknown) =>
    fn({
      task: { findUnique: async () => fakeDb.task },
      taskAssignee: { findUnique: async () => fakeDb.assigned },
      approval: { findFirst: async () => null },
    }),
  prisma: {},
}));
import { ProjectsService } from "../src/projects/projects.service";

const NOW = new Date("2026-12-09T12:00:00Z");

describe("R44-F readiness auth (JWKS probe, never env-presence ok)", () => {
  const okFetch = async () => ({
    ok: true, status: 200,
    json: async () => ({ keys: [{ kty: "RSA" }] }),
  });
  it("unconfigured => not_configured", async () => {
    expect(await checkAuthReadiness({}, 100, okFetch)).toBe("not_configured");
  });
  it("keys present => ok", async () => {
    expect(await checkAuthReadiness(
      { KEYCLOAK_URL: "https://kc.example", KEYCLOAK_REALM: "agency" }, 100, okFetch,
    )).toBe("ok");
  });
  it("probe failure / no keys => down (env present is not ok)", async () => {
    const env = { KEYCLOAK_URL: "https://kc.example", KEYCLOAK_REALM: "agency" };
    expect(await checkAuthReadiness(env, 100, async () => {
      throw new Error("conn refused");
    })).toBe("down");
    expect(await checkAuthReadiness(env, 100, async () => ({
      ok: true, status: 200, json: async () => ({ keys: [] }),
    }))).toBe("down");
    expect(await checkAuthReadiness(env, 100, async () => ({
      ok: false, status: 503, json: async () => ({}),
    }))).toBe("down");
  });
  it("partial/malformed config => down, not not_configured", async () => {
    expect(await checkAuthReadiness({ KEYCLOAK_URL: "https://kc.example" }, 100, okFetch)).toBe("down");
    expect(await checkAuthReadiness({ JWKS_URL: "https://user:pw@kc.example/certs" }, 100, okFetch)).toBe("down");
  });
});

describe("R44-F readiness queue (authenticated PING)", () => {
  let server: Server | undefined;
  const sockets = new Set<Socket>();
  afterEach(async () => {
    for (const s of sockets) s.destroy();
    sockets.clear();
    if (server) await new Promise<void>((r) => server?.close(() => r()));
    server = undefined;
  });
  async function listen(handler: (socket: Socket) => void): Promise<number> {
    server = createServer((socket) => { sockets.add(socket); handler(socket); });
    await new Promise<void>((r) => server?.listen(0, "127.0.0.1", r));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("no listener");
    return addr.port;
  }

  it("unconfigured => not_configured; malformed => down", async () => {
    expect(await checkQueueReadiness({}, 200)).toBe("not_configured");
    expect(await checkQueueReadiness({ VALKEY_URL: "redis://user:pw@" }, 200)).toBe("down");
  });

  it("bare TCP accept without +PONG => down (old check read ok)", async () => {
    const port = await listen((s) => s.end());
    expect(await checkQueueReadiness({ VALKEY_URL: `redis://127.0.0.1:${port}` }, 500)).toBe("down");
  });

  it("PING +PONG => ok; -NOAUTH => down", async () => {
    let port = await listen((s) => s.on("data", () => s.write("+PONG\r\n")));
    expect(await checkQueueReadiness({ VALKEY_URL: `redis://127.0.0.1:${port}` }, 500)).toBe("ok");
    for (const s of sockets) s.destroy();
    await new Promise<void>((r) => server?.close(() => r()));
    port = await listen((s) => s.on("data", () => s.write("-NOAUTH Authentication required.\r\n")));
    expect(await checkQueueReadiness({ VALKEY_URL: `redis://127.0.0.1:${port}` }, 500)).toBe("down");
  });

  it("credentials: AUTH sent before PING; wrong-pass reply => down", async () => {
    const seen: string[] = [];
    const port = await listen((s) => s.on("data", (d) => {
      seen.push(d.toString());
      s.write(seen.length === 1 ? "+OK\r\n" : "+PONG\r\n");
    }));
    expect(await checkQueueReadiness(
      { VALKEY_URL: `redis://default:s3cret-pw@127.0.0.1:${port}` }, 500,
    )).toBe("ok");
    expect(seen[0]).toContain("AUTH");
    expect(seen[0]).toContain("s3cret-pw");
    expect(seen[1]).toContain("PING");

    for (const s of sockets) s.destroy();
    await new Promise<void>((r) => server?.close(() => r()));
    const port2 = await listen((s) => s.on("data", () => s.write("-WRONGPASS invalid\r\n")));
    expect(await checkQueueReadiness(
      { VALKEY_URL: `redis://default:s3cret-pw@127.0.0.1:${port2}` }, 500,
    )).toBe("down");
  });
});

describe("R44-F ops alert/backup surface (SA-only, process-scoped)", () => {
  afterEach(() => registerProcessAlertEmitter(null));

  it("route is SUPER_ADMIN only", () => {
    expect(Reflect.getMetadata(ROLES_KEY, OpsController.prototype.opsAlerts))
      .toEqual(["SUPER_ADMIN"]);
  });

  it("no emitter: all 15 rules present, never-evaluated NOT_CONNECTED, external EXTERNAL_PROBE", () => {
    const status = buildOpsAlertStatus(null, {}, NOW);
    expect(status.scope).toBe("process");
    expect(status.emitterRegistered).toBe(false);
    expect(status.delivery).toBe("LOCAL_LOG_ONLY");
    expect(status.paging).toBe("NOT_CONNECTED");
    expect(status.rules).toHaveLength(15);
    for (const r of status.rules) {
      expect(["NOT_CONNECTED", "EXTERNAL_PROBE"]).toContain(r.state);
    }
    expect(status.rules.find((r) => r.state === "EXTERNAL_PROBE")).toBeDefined();
    expect(status.workerHeartbeat.state).toBe("NOT_CONNECTED");
    expect(status.externalLiveness.state).toBe("EXTERNAL_PROBE");
    expect(status.backup).toEqual({
      state: "NOT_CONNECTED", ageSeconds: null, thresholdSeconds: 90000, verified: false,
    });
  });

  it("emitter states pass through; registry round-trips", () => {
    const emitter = new AlertEmitter({ logger: { logEvent: () => undefined } });
    emitter.evaluate("Http5xxRatioHigh", 0);
    registerProcessAlertEmitter(emitter);
    expect(processAlertEmitter()).toBe(emitter);
    const status = buildOpsAlertStatus(processAlertEmitter(), {}, NOW);
    expect(status.emitterRegistered).toBe(true);
    expect(status.rules.find((r) => r.rule === "Http5xxRatioHigh")?.state).toBe("OK");
    expect(status.rules.find((r) => r.rule === "BackupAgeHigh")?.state).toBe("NOT_CONNECTED");
  });

  it("backup/restore slots: stale/invalid/future/operator-reported labelling, never verified", () => {
    const fresh = buildOpsAlertStatus(null, {
      AGENCY_OS_BACKUP_LAST_SUCCESS_AT: "2026-12-09T11:00:00Z",
      AGENCY_OS_RESTORE_DRILL_LAST_SUCCESS_AT: "2026-12-01T12:00:00Z",
    }, NOW);
    expect(fresh.backup.state).toBe("OPERATOR_REPORTED_NOT_VERIFIED");
    expect(fresh.backup.ageSeconds).toBe(3600);
    expect(fresh.backup.verified).toBe(false);
    expect(fresh.restoreDrill.state).toBe("OPERATOR_REPORTED_NOT_VERIFIED");

    const stale = buildOpsAlertStatus(null, {
      AGENCY_OS_BACKUP_LAST_SUCCESS_AT: "2026-12-01T12:00:00Z",
    }, NOW);
    expect(stale.backup.state).toBe("STALE_OPERATOR_REPORTED_NOT_VERIFIED");

    for (const bad of ["not-a-date", "2027-01-01T00:00:00Z"]) {
      const s = buildOpsAlertStatus(null, { AGENCY_OS_BACKUP_LAST_SUCCESS_AT: bad }, NOW);
      expect(s.backup.state).toBe("INVALID");
      expect(s.backup.ageSeconds).toBeNull();
    }
  });
});

describe("R44-F vendor tenant binding + expiry (R44-C H1)", () => {
  const svc = new ProjectsService();
  const ctx = (over: Partial<TenantContext> = {}): TenantContext => ({
    userId: "vendor-1", keycloakId: "kc-1", role: "VENDOR",
    tenantId: "tenant-a", accessibleTenantIds: [], assignedTenantIds: [],
    isActive: true, ...over,
  });
  const task = (over: Record<string, unknown> = {}) => ({
    id: "task-1", tenantId: "tenant-a", title: "Edit reel",
    briefVendor: "Cut a 30s reel.", status: "TODO",
    dueDate: new Date(Date.now() + 86_400_000),
    files: [], vendorRevisionNote: null, ...over,
  });
  const run = (c: TenantContext) =>
    tenantContextStorage.run(c, () => svc.getVendorTask("task-1"));

  it("own-tenant assigned task with due date => projection", async () => {
    fakeDb.task = task(); fakeDb.assigned = { taskId: "task-1", userId: "vendor-1" };
    const view = await run(ctx());
    expect(view.taskId).toBe("task-1");
  });

  it("cross-tenant assigned task => denied (stray assignment confers nothing)", async () => {
    fakeDb.task = task({ tenantId: "tenant-b" });
    fakeDb.assigned = { taskId: "task-1", userId: "vendor-1" };
    await expect(run(ctx())).rejects.toThrow(/not assigned to you/);
  });

  it("vendor with no tenant bound => denied", async () => {
    fakeDb.task = task(); fakeDb.assigned = { taskId: "task-1", userId: "vendor-1" };
    await expect(run(ctx({ tenantId: null }))).rejects.toThrow(/not assigned to you/);
  });

  it("dueDate=null => denied, never never-expiring access", async () => {
    fakeDb.task = task({ dueDate: null });
    fakeDb.assigned = { taskId: "task-1", userId: "vendor-1" };
    await expect(run(ctx())).rejects.toThrow(/due date/);
  });

  it("expired (due+7) => denied; unassigned => denied", async () => {
    fakeDb.task = task({ dueDate: new Date(Date.now() - 8 * 86_400_000) });
    fakeDb.assigned = { taskId: "task-1", userId: "vendor-1" };
    await expect(run(ctx())).rejects.toThrow(/expired/);
    fakeDb.task = task(); fakeDb.assigned = null;
    await expect(run(ctx())).rejects.toThrow(/not assigned to you/);
  });
});

describe("R44-F vendor filename extension allowlist (R44-C H2)", () => {
  it("dotless / unknown / trailing-dot names leak nothing", () => {
    expect(vendorSafeExtension("ClientSecretBrief")).toBe("file");
    expect(vendorSafeExtension("brief.exe")).toBe("file");
    expect(vendorSafeExtension("brief.")).toBe("file");
    expect(vendorSafeExtension(".mp4")).toBe("file");
    expect(vendorSafeExtension("raw.MP4")).toBe("mp4");
    expect(vendorSafeExtension("a.b.c.png")).toBe("png");
  });

  it("projection task-scoped name carries no original filename", () => {
    const view = toVendorTaskView({
      id: "task-1", title: "Edit", briefVendor: "brief", dueDate: null,
      status: "TODO",
      files: [
        { id: "f1", displayName: "SpiceRouteSecretBrief", sharedWithVendor: true, vendorContentChecked: true },
        { id: "f2", displayName: "SpiceRoute-raw.mp4", sharedWithVendor: true, vendorContentChecked: true },
      ],
      approvals: [],
    }, "vendor-1");
    expect(view.files.map((f) => f.taskScopedName)).toEqual(["task-1.file", "task-1.mp4"]);
    expect(JSON.stringify(view.files)).not.toContain("SpiceRoute");
  });
});
