// R40-C: remaining blockage signals (WorkerHeartbeat/DbPool/QueueAge/
// Backup/RestoreDrill/SaSensitiveReadBurst/AuthJwksFetchFailing) +
// break-glass per-use audit caller contract. Fake sources only — real
// PG/Valkey/Keycloak/backup/paging remain NOT-RUN, production BLOCK.
import { AlertEmitter } from "../src/common/observability/alert-emitter";
import { JsonLogger } from "../src/common/observability/structured-logger";
import {
  collectQueueOldestJobAgeSeconds, collectRemainingAlertSignals,
  collectSaSensitiveReadBurst, dbPoolWaitingValue, evaluateRemainingAlerts,
  jwksUrlFromEnv, probeJwksFetchFailures, reportedTimestampAgeSeconds,
  REMAINING_ALERT_RULES, type QueueAgeSource,
} from "../src/common/observability/remaining-alert-signals";
import { auditedBreakGlassUse } from "../src/common/observability/break-glass-use-audit";
import { WorkerHeartbeatTracker, WorkerRunner } from "../src/worker/worker-runner";
import {
  buildAlertEvaluationJob, buildRemainingAlertSources, buildWorkerJobs,
} from "../src/worker/worker.module";

const NOW = new Date("2026-12-09T12:00:00Z");
const captureEmitter = () => {
  const lines: Record<string, unknown>[] = [];
  const emitter = new AlertEmitter({
    logger: new JsonLogger({ sink: (l) => lines.push(JSON.parse(l)) }),
  });
  return { emitter, lines };
};

describe("R40-C remaining signals: fail-closed collection", () => {
  it("no sources wired => every rule null/NOT_CONNECTED, never OK", async () => {
    const { emitter } = captureEmitter();
    const { evaluations, collectionErrors } = await evaluateRemainingAlerts(
      emitter, () => collectRemainingAlertSignals({}));
    expect(collectionErrors).toEqual({});
    expect(evaluations.map((e) => e.rule)).toEqual([...REMAINING_ALERT_RULES]);
    expect(evaluations.every((e) => e.state === "NOT_CONNECTED" && e.value === null)).toBe(true);
    expect(evaluations.every((e) => e.paging === "NOT_CONNECTED")).toBe(true);
  });

  it("one throwing source nulls only its rule; others still evaluate", async () => {
    const { emitter } = captureEmitter();
    const { evaluations, collectionErrors } = await evaluateRemainingAlerts(
      emitter, () => collectRemainingAlertSignals({
        workerHeartbeatAgeSeconds: () => 10,
        dbPoolWaiting: () => { throw new Error("pool stats down"); },
        backupAgeSeconds: () => 100_000,
      }));
    const byRule = Object.fromEntries(evaluations.map((e) => [e.rule, e]));
    expect(byRule.WorkerHeartbeatStale.state).toBe("OK");
    expect(byRule.DbPoolSaturation.state).toBe("NOT_CONNECTED");
    expect(byRule.BackupAgeHigh.state).toBe("FIRING");
    expect(collectionErrors).toEqual({ DbPoolSaturation: "pool stats down" });
  });

  it("invalid source values (NaN/negative) are errors, never healthy zeros", async () => {
    const { signals, errors } = await collectRemainingAlertSignals({
      workerHeartbeatAgeSeconds: () => Number.NaN,
      queueOldestJobAgeSeconds: async () => -5,
    });
    expect(signals.WorkerHeartbeatStale).toBeNull();
    expect(signals.QueueOldestJobAgeHigh).toBeNull();
    expect(Object.keys(errors).sort()).toEqual(["QueueOldestJobAgeHigh", "WorkerHeartbeatStale"]);
  });

  it("collector-level throw nulls all seven with errors surfaced", async () => {
    const { emitter } = captureEmitter();
    const { evaluations, collectionErrors } = await evaluateRemainingAlerts(
      emitter, async () => { throw new Error("collector dead"); });
    expect(evaluations.every((e) => e.state === "NOT_CONNECTED")).toBe(true);
    expect(Object.keys(collectionErrors)).toHaveLength(7);
  });
});

describe("R40-C SaSensitiveReadBurst collector", () => {
  const db = (groups: unknown, seen?: { args?: unknown }) => ({
    auditLog: {
      groupBy: async (args: unknown) => { if (seen) seen.args = args; return groups; },
    },
  }) as never;

  it("max per actor in window; query pins actions + 10m window", async () => {
    const seen: { args?: unknown } = {};
    const value = await collectSaSensitiveReadBurst(db([
      { actorId: "sa-1", _count: { _all: 7 } },
      { actorId: "sa-2", _count: { _all: 21 } },
    ], seen), NOW);
    expect(value).toBe(21);
    expect(seen.args).toMatchObject({
      by: ["actorId"],
      where: {
        action: { in: ["CONNECTION_LIST_READ", "CONNECTION_READ"] },
        createdAt: { gte: new Date(NOW.getTime() - 600_000), lte: NOW },
      },
    });
  });

  it("empty window is a measured 0; invalid count throws", async () => {
    await expect(collectSaSensitiveReadBurst(db([]), NOW)).resolves.toBe(0);
    await expect(collectSaSensitiveReadBurst(
      db([{ actorId: "sa-1", _count: { _all: -1 } }]), NOW)).rejects.toThrow(/invalid/);
  });
});

describe("R40-C AuthJwksFetchFailing probe", () => {
  it("unconfigured => null; malformed configured => throw, value withheld", async () => {
    await expect(probeJwksFetchFailures({})).resolves.toEqual(null);
    expect(jwksUrlFromEnv({ KEYCLOAK_URL: "https://kc.example/", KEYCLOAK_REALM: "agency-os" }))
      .toBe("https://kc.example/realms/agency-os/protocol/openid-connect/certs");
    expect(() => jwksUrlFromEnv({ JWKS_URL: "not a url" })).toThrow(/withheld/);
    expect(() => jwksUrlFromEnv({ KEYCLOAK_URL: "https://kc.example" })).toThrow(/both be set/);
    expect(() => jwksUrlFromEnv({ JWKS_URL: "https://user:pw@kc.example/certs" }))
      .toThrow(/credentials/);
    expect(() => jwksUrlFromEnv({ JWKS_URL: "http://kc.example/certs", NODE_ENV: "production" }))
      .toThrow(/https in production/);
  });

  it("keys present => 0; http error/empty keys/fetch throw => 1 (FIRING)", async () => {
    const env = { JWKS_URL: "https://kc.example/certs" };
    const ok = async () => ({ ok: true, status: 200, json: async () => ({ keys: [{ kty: "RSA" }] }) });
    await expect(probeJwksFetchFailures(env, ok)).resolves.toBe(0);
    const http500 = async () => ({ ok: false, status: 500, json: async () => ({}) });
    await expect(probeJwksFetchFailures(env, http500)).resolves.toBe(1);
    const empty = async () => ({ ok: true, status: 200, json: async () => ({ keys: [] }) });
    await expect(probeJwksFetchFailures(env, empty)).resolves.toBe(1);
    const down = async () => { throw new Error("ECONNREFUSED"); };
    await expect(probeJwksFetchFailures(env, down)).resolves.toBe(1);
  });
});

describe("R40-C QueueOldestJobAgeHigh collector", () => {
  const queue = (waiting: number[], prioritized: number[] = []): QueueAgeSource => ({
    getWaitingCount: async () => waiting.length,
    getPrioritizedCount: async () => prioritized.length,
    getWaiting: async (start, end) =>
      waiting.slice(start, end + 1).map((timestamp) => ({ timestamp })),
    getPrioritized: async (start, end) =>
      prioritized.slice(start, end + 1).map((timestamp) => ({ timestamp })),
  });

  it("no queues => null; all empty => measured 0; oldest age wins regardless of order", async () => {
    await expect(collectQueueOldestJobAgeSeconds(null, NOW)).resolves.toEqual(null);
    await expect(collectQueueOldestJobAgeSeconds([], NOW)).resolves.toEqual(null);
    await expect(collectQueueOldestJobAgeSeconds([queue([]), queue([])], NOW)).resolves.toBe(0);
    const age = await collectQueueOldestJobAgeSeconds([
      queue([NOW.getTime() - 60_000, NOW.getTime() - 1_200_000]),
      queue([], [NOW.getTime() - 300_000]),
    ], NOW);
    expect(age).toBe(1200);
  });

  it("backlog beyond scan cap: unproven below threshold, firing still proven", async () => {
    const many = (ageSec: number) =>
      Array.from({ length: 5 }, () => NOW.getTime() - ageSec * 1000);
    await expect(collectQueueOldestJobAgeSeconds([queue(many(60))], NOW, 2)).resolves.toEqual(null);
    await expect(collectQueueOldestJobAgeSeconds([queue(many(1200))], NOW, 2)).resolves.toBe(1200);
  });

  it("invalid/future job timestamp => null unless firing proven elsewhere", async () => {
    await expect(collectQueueOldestJobAgeSeconds(
      [queue([NOW.getTime() + 60_000])], NOW)).resolves.toEqual(null);
    await expect(collectQueueOldestJobAgeSeconds(
      [queue([Number.NaN, NOW.getTime() - 1_200_000])], NOW)).resolves.toBe(1200);
  });
});

describe("R40-C Backup/RestoreDrill reported timestamps + DbPool value", () => {
  it("unset => null; valid ages; invalid/future throw (never fresh)", () => {
    expect(reportedTimestampAgeSeconds(undefined, NOW)).toBeNull();
    expect(reportedTimestampAgeSeconds("  ", NOW)).toBeNull();
    expect(reportedTimestampAgeSeconds("2026-12-08T12:00:00Z", NOW)).toBe(86_400);
    expect(() => reportedTimestampAgeSeconds("garbage", NOW, "BackupAgeHigh")).toThrow(/invalid/);
    expect(() => reportedTimestampAgeSeconds("2026-12-10T12:00:00Z", NOW)).toThrow(/future/);
  });

  it("pool waiting: null stays null, invalid throws, measured values pass", () => {
    expect(dbPoolWaitingValue(null)).toBeNull();
    expect(dbPoolWaitingValue(0)).toBe(0);
    expect(dbPoolWaitingValue(3)).toBe(3);
    expect(() => dbPoolWaitingValue(-1)).toThrow(/invalid/);
    expect(() => dbPoolWaitingValue(1.5)).toThrow(/invalid/);
  });
});

describe("R40-C worker heartbeat + job wiring", () => {
  it("tracker: null before first completion, age after, never goes backwards", () => {
    const tracker = new WorkerHeartbeatTracker();
    expect(tracker.ageSeconds(NOW.getTime())).toBeNull();
    tracker.recordCompletion(NOW.getTime() - 30_000);
    expect(tracker.ageSeconds(NOW.getTime())).toBe(30);
    tracker.recordCompletion(NOW.getTime() - 90_000);
    expect(tracker.ageSeconds(NOW.getTime())).toBe(30);
  });

  it("runner records heartbeat on tick completion; health exposes age", async () => {
    let t = NOW.getTime();
    const heartbeat = new WorkerHeartbeatTracker();
    const runner = new WorkerRunner(
      [{ name: "j", intervalMs: 1000, run: async () => { t += 5_000; } }],
      { workerId: "w1", now: () => t, heartbeat },
    );
    expect(runner.health().heartbeatAgeSeconds).toBeNull();
    await runner.tick(true);
    t += 10_000;
    expect(runner.health().heartbeatAgeSeconds).toBe(10);
  });

  it("alert job evaluates remaining rules; source error throws after NOT_CONNECTED", async () => {
    const { emitter } = captureEmitter();
    const job = buildAlertEvaluationJob(
      emitter,
      async () => ({
        DeadLetterNonEmpty: 0, NotificationOutboxStale: 0,
        IntegrationTokenExpiring: null, SyncRunStale: null,
      }),
      () => collectRemainingAlertSignals({
        workerHeartbeatAgeSeconds: () => 999,
        backupAgeSeconds: () => { throw new Error("bad backup timestamp"); },
      }),
    );
    await expect(job.run()).rejects.toThrow(/BackupAgeHigh: bad backup timestamp/);
    const snap = emitter.snapshot();
    expect(snap.WorkerHeartbeatStale.state).toBe("FIRING");
    expect(snap.BackupAgeHigh.state).toBe("NOT_CONNECTED");
    expect(snap.DbPoolSaturation.state).toBe("NOT_CONNECTED");
    expect(snap.QueueOldestJobAgeHigh.state).toBe("NOT_CONNECTED");
  });

  it("default remaining sources: heartbeat/env wired, pool+queue wired (R43-B)", async () => {
    const heartbeat = new WorkerHeartbeatTracker();
    heartbeat.recordCompletion(NOW.getTime() - 5_000);
    const sources = buildRemainingAlertSources(heartbeat, {
      AGENCY_OS_BACKUP_LAST_SUCCESS_AT: "2026-12-09T11:00:00Z",
    }, () => NOW);
    // R43-B: both sources are wired; with no pool created in this
    // process and no Valkey in the explicit env they report null
    // (NOT_CONNECTED), never a fabricated healthy zero.
    expect(typeof sources.dbPoolWaiting).toBe("function");
    expect(typeof sources.queueOldestJobAgeSeconds).toBe("function");
    expect(sources.dbPoolWaiting!()).toBeNull();
    expect(await sources.queueOldestJobAgeSeconds!()).toBeNull();
    const { signals, errors } = await collectRemainingAlertSignals({
      ...sources,
      // DB/JWKS sources need real infra; excluded here, covered above.
      saSensitiveReadBurst: undefined,
      jwksFetchFailures: undefined,
    });
    expect(errors).toEqual({});
    expect(signals.DbPoolSaturation).toBeNull();
    expect(signals.QueueOldestJobAgeHigh).toBeNull();
    expect(signals.WorkerHeartbeatStale).toBe(5);
    expect(signals.BackupAgeHigh).toBe(3600);
    expect(signals.RestoreDrillOverdue).toBeNull();
    expect(buildWorkerJobs({} as never, heartbeat).map((j) => j.name))
      .toContain("ops:alert-evaluation");
  });
});

describe("R40-C break-glass per-use audit caller", () => {
  it("audit assertion runs before the action; result passes through", async () => {
    const order: string[] = [];
    const auditor = {
      assertGrantAllows: async (grantId: string, action: string, scope: unknown) => {
        order.push(`audit:${grantId}:${action}:${JSON.stringify(scope)}`);
      },
    };
    const out = await auditedBreakGlassUse(auditor,
      { grantId: "g1", action: "VIEW_CONNECTION", scopeType: "INTEGRATION", scopeId: "c1" },
      async () => { order.push("action"); return 42; });
    expect(out).toBe(42);
    expect(order).toEqual([
      'audit:g1:VIEW_CONNECTION:{"scopeType":"INTEGRATION","scopeId":"c1"}',
      "action",
    ]);
  });

  it("audit refusal => action never runs (no silent break-glass)", async () => {
    let ran = false;
    const auditor = {
      assertGrantAllows: async () => { throw new Error("DENIED — grant expired"); },
    };
    await expect(auditedBreakGlassUse(auditor,
      { grantId: "g1", action: "VIEW_CLIENT", scopeType: "CLIENT", scopeId: "t1" },
      async () => { ran = true; })).rejects.toThrow(/expired/);
    expect(ran).toBe(false);
  });

  it("malformed use refused before auditor is touched", async () => {
    let audited = false;
    const auditor = { assertGrantAllows: async () => { audited = true; } };
    for (const use of [
      { grantId: "", action: "X", scopeType: "CLIENT", scopeId: "t1" },
      { grantId: "g1", action: " ", scopeType: "CLIENT", scopeId: "t1" },
      { grantId: "g1", action: "X", scopeType: "AGENCY", scopeId: "t1" },
      { grantId: "g1", action: "X", scopeType: "CLIENT", scopeId: "" },
    ] as never[]) {
      await expect(auditedBreakGlassUse(auditor, use, async () => 1)).rejects.toThrow(/refused/);
    }
    expect(audited).toBe(false);
  });
});
