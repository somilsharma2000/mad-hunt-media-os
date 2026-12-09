// R39-B: inbox routes (service existed, no HTTP route) + DB-backed
// alert signal evaluation (hook-only rules had no caller). Fake
// delegates only — real PG/worker/paging remain NOT-RUN, production BLOCK.
import { OpsController } from "../src/ops/ops.controller";
import { AlertEmitter } from "../src/common/observability/alert-emitter";
import { JsonLogger } from "../src/common/observability/structured-logger";
import {
  collectDbAlertSignals, evaluateDbAlerts, type AlertSignalDb,
} from "../src/common/observability/alert-signals";
import { buildAlertEvaluationJob, buildWorkerJobs } from "../src/worker/worker.module";

const NOW = new Date("2026-12-09T12:00:00Z");

function fakeDb(over: Partial<Record<string, unknown>> = {}): AlertSignalDb {
  return {
    outboxEvent: {
      count: async () => (over.deadLetters as number) ?? 0,
      findFirst: async () => (over.oldestPending as { createdAt: Date } | null) ?? null,
    },
    connection: {
      findFirst: async () => (over.soonestToken as { tokenExpiresAt: Date } | null) ?? null,
    },
    syncRun: {
      findFirst: async () => (over.lastSync as { finishedAt: Date } | null) ?? null,
    },
  } as AlertSignalDb;
}

const captureEmitter = () => {
  const lines: Record<string, unknown>[] = [];
  const emitter = new AlertEmitter({
    logger: new JsonLogger({ sink: (l) => lines.push(JSON.parse(l)) }),
  });
  return { emitter, lines };
};

describe("R39-B inbox routes", () => {
  const calls: unknown[] = [];
  const notifications = {
    listInbox: async (opts: unknown) => { calls.push(opts); return { rows: [], hasMore: false, nextCursor: null }; },
    unreadCount: async () => 3,
    markInboxRead: async (id: string) => ({ updated: id === "n1" ? 1 : 0 }),
  };
  const controller = new OpsController(
    {} as never, {} as never, notifications as never, {} as never, {} as never,
  );

  it("delegates validated query; unread-count and mark-read shapes", async () => {
    await expect(controller.listInbox("cur1", "25", "true")).resolves.toMatchObject({ hasMore: false });
    expect(calls).toEqual([{ cursor: "cur1", limit: 25, unreadOnly: true }]);
    await expect(controller.inboxUnreadCount()).resolves.toEqual({ unread: 3 });
    await expect(controller.markInboxRead("n1")).resolves.toEqual({ updated: 1 });
    await expect(controller.markInboxRead("foreign")).resolves.toEqual({ updated: 0 });
  });

  it("rejects bad limit/unreadOnly/cursor with 400, never reaches service", async () => {
    for (const args of [[undefined, "0"], [undefined, "201"], [undefined, "x"], [undefined, undefined, "yes"], ["", undefined]] as const) {
      await expect(controller.listInbox(...(args as unknown as [string?, string?, string?])))
        .rejects.toMatchObject({ status: 400 });
    }
    expect(calls).toHaveLength(1);
  });
});

describe("R39-B DB alert signals", () => {
  it("zero dead-letter/no pending = measured 0; no token/no sync = null", async () => {
    await expect(collectDbAlertSignals(fakeDb(), NOW)).resolves.toEqual({
      DeadLetterNonEmpty: 0,
      NotificationOutboxStale: 0,
      IntegrationTokenExpiring: null,
      SyncRunStale: null,
    });
  });

  it("ages and expiry days computed from rows", async () => {
    const signals = await collectDbAlertSignals(fakeDb({
      deadLetters: 2,
      oldestPending: { createdAt: new Date(NOW.getTime() - 3600_000) },
      soonestToken: { tokenExpiresAt: new Date(NOW.getTime() + 10 * 86_400_000) },
      lastSync: { finishedAt: new Date(NOW.getTime() - 2 * 86_400_000) },
    }), NOW);
    expect(signals).toEqual({
      DeadLetterNonEmpty: 2,
      NotificationOutboxStale: 3600,
      IntegrationTokenExpiring: 10,
      SyncRunStale: 172800,
    });
  });

  it("evaluation: firing vs OK vs NOT_CONNECTED, paging never claimed", async () => {
    const { emitter } = captureEmitter();
    const { evaluations, collectionError } = await evaluateDbAlerts(emitter, () =>
      collectDbAlertSignals(fakeDb({ deadLetters: 1 }), NOW));
    expect(collectionError).toBeNull();
    const byRule = Object.fromEntries(evaluations.map((e) => [e.rule, e]));
    expect(byRule.DeadLetterNonEmpty.state).toBe("FIRING");
    expect(byRule.NotificationOutboxStale.state).toBe("OK");
    expect(byRule.IntegrationTokenExpiring.state).toBe("NOT_CONNECTED");
    expect(byRule.SyncRunStale.state).toBe("NOT_CONNECTED");
    expect(evaluations.every((e) => e.paging === "NOT_CONNECTED" && e.delivery === "LOCAL_LOG_ONLY")).toBe(true);
  });

  it("collection failure => all NOT_CONNECTED + error surfaced, never OK", async () => {
    const { emitter } = captureEmitter();
    const { evaluations, collectionError } = await evaluateDbAlerts(emitter, async () => {
      throw new Error("db down");
    });
    expect(collectionError).toBe("db down");
    expect(evaluations.every((e) => e.state === "NOT_CONNECTED" && e.value === null)).toBe(true);
  });

  it("worker job present; failure throws after NOT_CONNECTED evaluation", async () => {
    const jobs = buildWorkerJobs({} as never);
    expect(jobs.map((j) => j.name)).toContain("ops:alert-evaluation");
    const { emitter } = captureEmitter();
    const job = buildAlertEvaluationJob(emitter, async () => { throw new Error("no db"); });
    await expect(job.run()).rejects.toThrow(/NOT_CONNECTED/);
    expect(emitter.snapshot().DeadLetterNonEmpty.state).toBe("NOT_CONNECTED");
  });
});
