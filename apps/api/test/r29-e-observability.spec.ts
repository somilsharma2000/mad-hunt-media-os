// R29-E observability proof: correlation-id resolution/echo/ALS,
// structured JSON logging with redaction, and local alert emission
// hooks for all 14 R28 rules. Real Fastify over an ephemeral port for
// the hook layer (same pattern as r27-http-hardening.spec.ts).
// NOT proof of paging/metrics scraping — delivery is LOCAL_LOG_ONLY.
import Fastify from "fastify";
import { map, of, throwError, lastValueFrom } from "rxjs";
import { HttpException } from "@nestjs/common";
import {
  AlertEmitter,
  ALERT_RULES,
  CorrelationInterceptor,
  JsonLogger,
  applyObservability,
  correlationHeaders,
  getCorrelationId,
  resolveCorrelationContext,
  runWithCorrelation,
  withCorrelationId,
} from "../src/common/observability";

const captureLogger = () => {
  const lines: Record<string, unknown>[] = [];
  const logger = new JsonLogger({
    sink: (line) => lines.push(JSON.parse(line) as Record<string, unknown>),
  });
  return { logger, lines };
};

describe("resolveCorrelationContext", () => {
  it("prefers x-request-id, then x-correlation-id, then traceparent", () => {
    expect(
      resolveCorrelationContext({
        "x-request-id": "req-12345678",
        "x-correlation-id": "corr-12345678",
      }),
    ).toEqual({ correlationId: "req-12345678", source: "x-request-id" });
    expect(
      resolveCorrelationContext({ "x-correlation-id": "corr-12345678" }),
    ).toEqual({ correlationId: "corr-12345678", source: "x-correlation-id" });
    expect(
      resolveCorrelationContext({
        traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      }),
    ).toEqual({
      correlationId: "4bf92f3577b34da6a3ce929d0e0e4736",
      source: "traceparent",
    });
  });

  it("generates when absent, unsafe, or all-zero traceparent", () => {
    const gen = () => "generated-id-1";
    expect(resolveCorrelationContext({}, gen)).toEqual({
      correlationId: "generated-id-1",
      source: "generated",
    });
    // Log/header injection attempts are never echoed.
    for (const bad of ["a b", "x\r\nInjected: 1", "<script>1234", "short", "a".repeat(200)]) {
      expect(resolveCorrelationContext({ "x-request-id": bad }, gen).source).toBe(
        "generated",
      );
    }
    expect(
      resolveCorrelationContext(
        { traceparent: `00-${"0".repeat(32)}-00f067aa0ba902b7-01` },
        gen,
      ).source,
    ).toBe("generated");
  });

  it("propagation helpers stamp headers/payload only inside a context", () => {
    expect(correlationHeaders()).toEqual({});
    expect(withCorrelationId({ job: "sync" })).toEqual({ job: "sync" });
    runWithCorrelation({ correlationId: "ctx-12345678", source: "generated" }, () => {
      expect(getCorrelationId()).toBe("ctx-12345678");
      expect(correlationHeaders()).toEqual({
        "x-request-id": "ctx-12345678",
        "x-correlation-id": "ctx-12345678",
      });
      expect(withCorrelationId({ job: "sync" })).toEqual({
        job: "sync",
        correlationId: "ctx-12345678",
      });
    });
  });
});

describe("JsonLogger", () => {
  it("emits one JSON object with ts/level/service/event + ALS correlation", () => {
    const { logger, lines } = captureLogger();
    runWithCorrelation({ correlationId: "ctx-12345678", source: "generated" }, () => {
      logger.logEvent("http.request", { route: "/health", status: 200, durationMs: 3 });
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: "info",
      service: "agency-os-api",
      event: "http.request",
      correlationId: "ctx-12345678",
      route: "/health",
      status: 200,
    });
    expect(typeof lines[0].ts).toBe("string");
  });

  it("redacts credential fields and Bearer/key=value secrets in strings", () => {
    const { logger, lines } = captureLogger();
    logger.logEvent(
      "test",
      {
        authorization: "Bearer abc.def",
        nested: { apiKey: "k-123", note: "token=supersecret ok" },
        message: "failed with Bearer abc.def.ghi",
      },
      "error",
    );
    const text = JSON.stringify(lines[0]);
    expect(text).not.toContain("abc.def");
    expect(text).not.toContain("supersecret");
    expect(text).not.toContain("k-123");
    expect(text).toContain("[REDACTED]");
  });

  it("Nest LoggerService surface: context, error stack, level filter", () => {
    const lines: Record<string, unknown>[] = [];
    const logger = new JsonLogger({
      level: "warn",
      sink: (l) => lines.push(JSON.parse(l) as Record<string, unknown>),
    });
    logger.log("boot noise", "NestFactory"); // below warn: dropped
    logger.warn("careful", "MyService");
    logger.error("boom", "Error: boom\n at x", "MyService");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ level: "warn", message: "careful", context: "MyService" });
    expect(lines[1]).toMatchObject({ level: "error", message: "boom", context: "MyService" });
    expect(String(lines[1].stack)).toContain("at x");
  });

  it("invalid LOG_LEVEL fails loudly", () => {
    expect(() => new JsonLogger({ env: { LOG_LEVEL: "chatty" } })).toThrow(/LOG_LEVEL/);
  });
});

describe("AlertEmitter (14 R28 rules, local log only)", () => {
  it("registry has 14 rules; only readiness/http have live signals", () => {
    expect(ALERT_RULES).toHaveLength(15);
    expect(ALERT_RULES.filter((r) => r.signal === "http").map((r) => r.name)).toEqual([
      "Http5xxRatioHigh",
      "HttpP95LatencyHigh",
    ]);
    expect(ALERT_RULES.filter((r) => r.signal === "readiness")).toHaveLength(1);
    expect(ALERT_RULES.filter((r) => r.signal === "external")).toHaveLength(1);
    expect(ALERT_RULES.filter((r) => r.signal === "hook-only")).toHaveLength(11);
  });

  it("firing/ok/not-connected/external states, never fake delivery", () => {
    const { logger, lines } = captureLogger();
    const alerts = new AlertEmitter({ logger });
    const firing = alerts.evaluate("DeadLetterNonEmpty", 3);
    expect(firing).toMatchObject({
      state: "FIRING",
      metric: "agency_os_dead_letter_depth",
      delivery: "LOCAL_LOG_ONLY",
      paging: "NOT_CONNECTED",
      emitted: true,
    });
    expect(alerts.evaluate("DeadLetterNonEmpty", 0).state).toBe("OK");
    expect(alerts.evaluate("DbPoolSaturation", null).state).toBe("NOT_CONNECTED");
    expect(alerts.evaluate("ApiLivenessDown", 0).state).toBe("EXTERNAL_PROBE");
    expect(alerts.evaluate("IntegrationTokenExpiring", 14).state).toBe("FIRING");
    expect(alerts.evaluate("IntegrationTokenExpiring", 15).state).toBe("OK");
    const emitted = lines.filter((l) => l.event === "alert.evaluation");
    expect(emitted.length).toBeGreaterThanOrEqual(5);
    for (const line of emitted) {
      expect(line.delivery).toBe("LOCAL_LOG_ONLY");
      expect(line.paging).toBe("NOT_CONNECTED");
    }
    // Never-evaluated rules report NOT_CONNECTED, not OK.
    const states = Object.fromEntries(alerts.allRuleStates().map((r) => [r.rule, r.state]));
    expect(states.BackupAgeHigh).toBe("NOT_CONNECTED");
    expect(states.ApiLivenessDown).toBe("EXTERNAL_PROBE");
  });

  it("throttles repeat emissions, transitions always emit, labels allowlisted", () => {
    const { logger, lines } = captureLogger();
    let now = 1_000_000;
    const alerts = new AlertEmitter({ logger, cooldownMs: 60_000, now: () => now });
    expect(alerts.evaluate("QueueOldestJobAgeHigh", 1000).emitted).toBe(true);
    expect(alerts.evaluate("QueueOldestJobAgeHigh", 2000).emitted).toBe(false);
    now += 60_001;
    const reminder = alerts.evaluate("QueueOldestJobAgeHigh", 2000, {
      labels: { queue: "sync", tenantId: "must-not-appear" },
    });
    expect(reminder.emitted).toBe(true);
    expect(alerts.evaluate("QueueOldestJobAgeHigh", 10).emitted).toBe(true); // transition
    const text = JSON.stringify(lines);
    expect(text).toContain('"queue":"sync"');
    expect(text).not.toContain("must-not-appear");
    expect(alerts.snapshot().QueueOldestJobAgeHigh).toMatchObject({
      state: "OK",
      evaluations: 4,
      emissions: 3,
    });
  });

  it("unknown rule / non-finite value throw instead of dropping silently", () => {
    const { logger } = captureLogger();
    const alerts = new AlertEmitter({ logger });
    expect(() => alerts.evaluate("NopeRule", 1)).toThrow(/Unknown alert rule/);
    expect(() => alerts.evaluate("DeadLetterNonEmpty", Number.NaN)).toThrow(/finite/);
  });
});

describe("applyObservability on real Fastify (ephemeral port)", () => {
  async function build() {
    const { logger, lines } = captureLogger();
    const app = Fastify();
    const handle = applyObservability(app as never, { logger, minHttpSamples: 4 });
    app.get("/health", async () => ({ status: "ok" }));
    app.get("/health/ready", async (_req, reply) =>
      reply.code(503).send({ status: "not_ready" }),
    );
    app.get("/api/things/:id", async () => ({ ok: true }));
    app.get("/boom", async () => {
      throw new Error("kaboom Bearer abc.def");
    });
    const base = await app.listen({ port: 0, host: "127.0.0.1" });
    return { app, base, lines, handle };
  }
  const settle = () => new Promise((r) => setTimeout(r, 50));

  it("echoes supplied id on both headers; generates when absent/invalid", async () => {
    const { app, base } = await build();
    try {
      const supplied = await fetch(`${base}/health`, {
        headers: { "x-request-id": "r29-test-12345678" },
      });
      expect(supplied.headers.get("x-request-id")).toBe("r29-test-12345678");
      expect(supplied.headers.get("x-correlation-id")).toBe("r29-test-12345678");
      const generated = await fetch(`${base}/health`);
      const gid = generated.headers.get("x-request-id");
      expect(gid).toMatch(/^[0-9a-f-]{36}$/);
      expect(generated.headers.get("x-correlation-id")).toBe(gid);
      const invalid = await fetch(`${base}/health`, {
        headers: { "x-request-id": "bad id with spaces" },
      });
      expect(invalid.headers.get("x-request-id")).not.toBe("bad id with spaces");
      expect(invalid.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    } finally {
      await app.close();
    }
  });

  it("JSON request logs: route template, status, duration, correlation; 404 unmatched", async () => {
    const { app, base, lines } = await build();
    try {
      await fetch(`${base}/api/things/secret-id-123?token=supersecret`, {
        headers: { "x-request-id": "r29-route-12345678" },
      });
      await fetch(`${base}/nope`, { headers: { "x-request-id": "r29-404-12345678" } });
      await settle();
      const requests = lines.filter((l) => l.event === "http.request");
      expect(requests).toHaveLength(2);
      expect(requests[0]).toMatchObject({
        route: "/api/things/:id",
        status: 200,
        correlationId: "r29-route-12345678",
        level: "info",
      });
      expect(typeof requests[0].durationMs).toBe("number");
      expect(requests[1]).toMatchObject({
        route: "unmatched",
        status: 404,
        level: "warn",
        correlationId: "r29-404-12345678",
      });
      // Raw URL/query/id never logged.
      const text = JSON.stringify(lines);
      expect(text).not.toContain("secret-id-123");
      expect(text).not.toContain("supersecret");
    } finally {
      await app.close();
    }
  });

  it("readiness 503 feeds ApiReadinessNotReady FIRING local alert; 500 logs error", async () => {
    const { app, base, lines, handle } = await build();
    try {
      const ready = await fetch(`${base}/health/ready`, {
        headers: { "x-request-id": "r29-ready-12345678" },
      });
      expect(ready.status).toBe(503);
      expect(ready.headers.get("x-request-id")).toBe("r29-ready-12345678");
      const boom = await fetch(`${base}/boom`);
      expect(boom.status).toBe(500);
      await settle();
      const alert = lines.find((l) => l.event === "alert.evaluation");
      expect(alert).toMatchObject({
        rule: "ApiReadinessNotReady",
        state: "FIRING",
        delivery: "LOCAL_LOG_ONLY",
        paging: "NOT_CONNECTED",
        correlationId: "r29-ready-12345678",
        level: "error",
      });
      const errors = lines.filter((l) => l.event === "http.error");
      expect(errors.length).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(errors)).not.toContain("abc.def");
      expect(handle.alerts.snapshot().ApiReadinessNotReady.state).toBe("FIRING");
    } finally {
      await app.close();
    }
  });

  it("5xx ratio alert evaluates only after minimum samples", async () => {
    const { app, base, handle } = await build();
    try {
      await fetch(`${base}/boom`);
      await settle();
      expect(handle.alerts.snapshot().Http5xxRatioHigh).toBeUndefined();
      for (let i = 0; i < 3; i++) await fetch(`${base}/boom`);
      await settle();
      expect(handle.httpStats()).toMatchObject({ samples: 4, serverErrors: 4, errorRatio: 1 });
      expect(handle.alerts.snapshot().Http5xxRatioHigh.state).toBe("FIRING");
      expect(handle.alerts.snapshot().HttpP95LatencyHigh.state).toBe("OK");
    } finally {
      await app.close();
    }
  });
});

describe("CorrelationInterceptor", () => {
  const fakeContext = (req: Record<string, unknown>) =>
    ({
      switchToHttp: () => ({ getRequest: () => req }),
    }) as never;

  it("ALS visible inside handler across awaits; id stashed on request", async () => {
    const { logger } = captureLogger();
    const interceptor = new CorrelationInterceptor(logger);
    const req: Record<string, unknown> = {
      method: "GET",
      headers: { "x-request-id": "r29-als-12345678" },
    };
    const seen: (string | undefined)[] = [];
    const handler = {
      handle: () =>
        of(null).pipe(
          map(() => {
            seen.push(getCorrelationId());
            return "done";
          }),
        ),
    };
    const result = await lastValueFrom(
      interceptor.intercept(fakeContext(req), handler as never),
    );
    expect(result).toBe("done");
    expect(seen).toEqual(["r29-als-12345678"]);
    expect(req.correlationId).toBe("r29-als-12345678");
    expect(getCorrelationId()).toBeUndefined();
  });

  it("logs handler errors as http.error and rethrows unchanged", async () => {
    const { logger, lines } = captureLogger();
    const interceptor = new CorrelationInterceptor(logger);
    const req: Record<string, unknown> = {
      method: "POST",
      headers: { "x-request-id": "r29-err-12345678" },
      routeOptions: { url: "/api/things" },
    };
    const failure = new HttpException("nope", 422);
    await expect(
      lastValueFrom(
        interceptor.intercept(fakeContext(req), {
          handle: () => throwError(() => failure),
        } as never),
      ),
    ).rejects.toBe(failure);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      event: "http.error",
      phase: "handler",
      status: 422,
      level: "warn",
      correlationId: "r29-err-12345678",
      route: "/api/things",
    });
  });
});
