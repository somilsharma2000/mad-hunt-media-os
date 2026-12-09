// R43-B prod-blockage residuals: DbPool/QueueAge signal wiring,
// break-glass audited-use route/guard adoption, backup/restore env
// slots (documented in .env.example). Fake sources only — real
// PG/Valkey/Keycloak/backup remain NOT-RUN, production BLOCK.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AuthController } from "../src/auth/auth.controller";
import { assertGrantAllowsTx } from "../src/auth/break-glass.service";
import { KeycloakGuard } from "../src/auth/keycloak.guard";
import { collectRemainingAlertSignals } from "../src/common/observability/remaining-alert-signals";
import { createQueueAgeProbe, QUEUE_NAMES } from "../src/jobs/queues";
import { dbPoolWaitingCount, prisma } from "../src/tenancy/tenant.prisma";
import { buildRemainingAlertSources } from "../src/worker/worker.module";
import { WorkerHeartbeatTracker } from "../src/worker/worker-runner";

const NOW = new Date("2026-12-09T12:00:00Z");

const emptyQueue = () => ({
  getWaitingCount: async () => 0,
  getPrioritizedCount: async () => 0,
  getWaiting: async () => [],
  getPrioritized: async () => [],
});

describe("R43-B DbPoolSaturation source", () => {
  it("no pool created in this process => null (NOT_CONNECTED), never fabricated 0", () => {
    expect(dbPoolWaitingCount()).toBeNull();
  });

  it("worker sources wire pool+queue; measured values pass through", async () => {
    const sources = buildRemainingAlertSources(
      new WorkerHeartbeatTracker(), {}, () => NOW,
      { dbPoolWaiting: () => 3, queueOldestJobAgeSeconds: async () => 42 },
    );
    const { signals, errors } = await collectRemainingAlertSignals({
      ...sources, saSensitiveReadBurst: undefined, jwksFetchFailures: undefined,
    });
    expect(errors).toEqual({});
    expect(signals.DbPoolSaturation).toBe(3);
    expect(signals.QueueOldestJobAgeHigh).toBe(42);
    expect(signals.BackupAgeHigh).toBeNull();
    expect(signals.RestoreDrillOverdue).toBeNull();
  });

  it("unconfigured Valkey + no pool => both null, no error, no queues created", async () => {
    const sources = buildRemainingAlertSources(new WorkerHeartbeatTracker(), {}, () => NOW);
    expect(await sources.queueOldestJobAgeSeconds!()).toBeNull();
    expect(sources.dbPoolWaiting!()).toBeNull();
  });

  it("invalid pool reading is a collection error, not a healthy zero", async () => {
    const sources = buildRemainingAlertSources(
      new WorkerHeartbeatTracker(), {}, () => NOW, { dbPoolWaiting: () => -1 });
    const { signals, errors } = await collectRemainingAlertSignals({
      dbPoolWaiting: sources.dbPoolWaiting,
    });
    expect(signals.DbPoolSaturation).toBeNull();
    expect(errors.DbPoolSaturation).toMatch(/invalid pool waiting/);
  });
});

describe("R43-B QueueOldestJobAgeHigh probe", () => {
  it("unconfigured => null and factory never called", async () => {
    let called = false;
    const probe = createQueueAgeProbe({}, () => { called = true; return {}; });
    expect(await probe()).toBeNull();
    expect(called).toBe(false);
  });

  it("malformed Valkey config throws (collection error), value withheld", async () => {
    const probe = createQueueAgeProbe({ VALKEY_URL: "not a url" }, () => ({}));
    await expect(probe()).rejects.toThrow(/not a valid URL \(value withheld\)/);
  });

  it("configured: oldest waiting age measured, dead-letter excluded, queues created once", async () => {
    let factoryCalls = 0;
    const factory = () => {
      factoryCalls += 1;
      const queues: Record<string, unknown> = {};
      for (const key of Object.keys(QUEUE_NAMES)) queues[key] = emptyQueue();
      queues.metaSync = {
        getWaitingCount: async () => 1,
        getPrioritizedCount: async () => 0,
        getWaiting: async () => [{ timestamp: NOW.getTime() - 120_000 }],
        getPrioritized: async () => [],
      };
      // Parked DLQ job must not fire the waiting-age rule forever.
      queues.deadLetter = {
        getWaitingCount: async () => 1,
        getPrioritizedCount: async () => 0,
        getWaiting: async () => [{ timestamp: NOW.getTime() - 86_400_000 }],
        getPrioritized: async () => [],
      };
      return queues as never;
    };
    const probe = createQueueAgeProbe(
      { VALKEY_URL: "redis://localhost:6379" }, factory, 5_000, () => NOW);
    expect(await probe()).toBe(120);
    expect(await probe()).toBe(120);
    expect(factoryCalls).toBe(1);
  });

  it("configured but scan hangs => bounded timeout throws, never healthy 0", async () => {
    const hanging = {
      getWaitingCount: () => new Promise<number>(() => undefined),
      getPrioritizedCount: async () => 0,
      getWaiting: async () => [],
      getPrioritized: async () => [],
    };
    const probe = createQueueAgeProbe(
      { VALKEY_URL: "redis://localhost:6379" },
      () => ({ metaSync: hanging }) as never, 20, () => NOW);
    await expect(probe()).rejects.toThrow(/timed out/);
  });

  it("factory returning no queues throws instead of measuring empty", async () => {
    const probe = createQueueAgeProbe(
      { VALKEY_URL: "redis://localhost:6379" }, () => ({}), 5_000, () => NOW);
    await expect(probe()).rejects.toThrow(/no queues/);
  });
});

describe("R43-B backup/restore env slots", () => {
  it(".env.example documents both slots as operator-reported, unset by default", () => {
    const example = readFileSync(join(__dirname, "../../../.env.example"), "utf8");
    expect(example).toContain("# AGENCY_OS_BACKUP_LAST_SUCCESS_AT=");
    expect(example).toContain("# AGENCY_OS_RESTORE_DRILL_LAST_SUCCESS_AT=");
    expect(example).toMatch(/operator-reported, NOT verified backup proof/);
  });
});

const grantRow = (over: Record<string, unknown> = {}) => ({
  id: "bg-1", holderId: "team-1", approverId: "admin-1",
  scopeType: "CLIENT", scopeId: "tenant-a", reason: "incident",
  incidentId: "INC-1", status: "ACTIVE",
  createdAt: new Date(Date.now() - 3_600_000),
  approvedAt: new Date(Date.now() - 3_600_000),
  expiresAt: new Date(Date.now() + 3_600_000),
  revokedAt: null, ...over,
});

describe("R43-B break-glass audited use adoption", () => {
  const fakeTx = (grant: unknown, audits: Record<string, unknown>[], withAudit = true) => ({
    breakGlassGrant: { findUnique: async () => grant },
    ...(withAudit ? {
      auditLog: {
        create: async ({ data }: { data: Record<string, unknown> }) => { audits.push(data); return data; },
        findFirst: async () => null,
      },
    } : {}),
  }) as never;

  it("assertGrantAllowsTx validates + writes BREAK_GLASS_USED", async () => {
    const audits: Record<string, unknown>[] = [];
    await assertGrantAllowsTx(fakeTx(grantRow(), audits),
      { userId: "team-1", role: "TEAM" }, "bg-1", "GET /api/domain/clients/tenant-a",
      { scopeType: "CLIENT", scopeId: "tenant-a" });
    expect(audits.some((a) => a.action === "BREAK_GLASS_USED")).toBe(true);
  });

  it("forbidden action / wrong holder / missing audit store all deny, no audit row", async () => {
    const audits: Record<string, unknown>[] = [];
    await expect(assertGrantAllowsTx(fakeTx(grantRow(), audits),
      { userId: "team-1", role: "TEAM" }, "bg-1", "CHANGE_ROLES",
      { scopeType: "CLIENT", scopeId: "tenant-a" })).rejects.toThrow(/never/);
    await expect(assertGrantAllowsTx(fakeTx(grantRow(), audits),
      { userId: "team-2", role: "TEAM" }, "bg-1", "VIEW_CLIENT",
      { scopeType: "CLIENT", scopeId: "tenant-a" })).rejects.toThrow(/another holder/);
    await expect(assertGrantAllowsTx(fakeTx(grantRow(), audits, false),
      { userId: "team-1", role: "TEAM" }, "bg-1", "VIEW_CLIENT",
      { scopeType: "CLIENT", scopeId: "tenant-a" })).rejects.toThrow(/audit store unavailable/);
    expect(audits).toEqual([]);
  });

  it("use route: INTEGRATION audited but conferral NOT_CONNECTED; refusal propagates", async () => {
    const calls: unknown[] = [];
    const controller = new AuthController(
      {} as never,
      { assertGrantAllows: async (...args: unknown[]) => { calls.push(args); } } as never,
      {} as never, {} as never,
    );
    const out = await controller.useBreakGlass("bg-1", {
      action: "VIEW_CONNECTION", scopeType: "INTEGRATION", scopeId: "conn-1",
    });
    expect(out).toMatchObject({ audited: true, conferral: "NOT_CONNECTED" });
    expect(calls).toHaveLength(1);
    await expect(controller.useBreakGlass("bg-1", {
      action: "VIEW", scopeType: "AGENCY", scopeId: "x",
    })).rejects.toThrow(/scopeType/);

    const refusing = new AuthController(
      {} as never,
      { assertGrantAllows: async () => { throw new Error("DENIED — grant expired"); } } as never,
      {} as never, {} as never,
    );
    await expect(refusing.useBreakGlass("bg-1", {
      action: "VIEW_CLIENT", scopeType: "CLIENT", scopeId: "tenant-a",
    })).rejects.toThrow(/expired/);
  });

  it("guard confers break-glass tenant only on path-named audited requests", async () => {
    const audits: Record<string, unknown>[] = [];
    const grant = grantRow();
    const p = prisma as unknown as Record<string, unknown>;
    for (const key of Object.keys(p)) delete p[key];
    p.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
    p.$executeRawUnsafe = async () => undefined;
    Object.assign(p, {
      clientAssignment: { findMany: async () => [] },
      powerGrant: { findMany: async () => [] },
      breakGlassGrant: {
        findMany: async () => [{ id: "bg-1", scopeId: "tenant-a" }],
        findUnique: async () => grant,
      },
      auditLog: {
        create: async ({ data }: { data: Record<string, unknown> }) => { audits.push(data); return data; },
        findFirst: async () => null,
      },
    });
    const guard = new KeycloakGuard({} as never) as unknown as {
      resolveScope: (u: unknown, m: string, url: string) => Promise<{ accessibleTenantIds: string[] | null }>;
    };
    const user = { id: "team-1", role: "TEAM", tenantId: null };
    // List route not naming the tenant: no conferral, no audit.
    const list = await guard.resolveScope(user, "GET", "/api/domain/clients");
    expect(list.accessibleTenantIds).toEqual([]);
    expect(audits).toEqual([]);
    // Path-named route: conferred + per-use audit row.
    const named = await guard.resolveScope(user, "GET", "/api/domain/clients/tenant-a");
    expect(named.accessibleTenantIds).toEqual(["tenant-a"]);
    expect(audits.some((a) => a.action === "BREAK_GLASS_USED")).toBe(true);
  });
});
