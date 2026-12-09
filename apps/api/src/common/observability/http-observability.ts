// apps/api/src/common/observability/http-observability.ts — R29-E.
// Request/error-path observability for the Fastify API, in three layers
// because no single Nest/Fastify seam sees everything:
//
//  1. Fastify hooks (applyObservability): onRequest resolves/generates
//     the correlation id, stashes it on the request, and sets the echo
//     headers BEFORE guards/hardening run — so success, guard rejection
//     (401/403), 404, rate-limit 429 and 5xx all carry the id.
//     onResponse emits one structured JSON "http.request" line per
//     response (route template only, never raw URL/query) and feeds the
//     readiness + HTTP alert hooks. onError emits "http.error" for
//     Fastify-level failures (body parse, hook errors) that Nest's
//     exception layer never sees.
//  2. CorrelationInterceptor (registered via useGlobalInterceptors in
//     main.ts): re-enters the correlation ALS around the handler — the
//     only seam that propagates through handler awaits under
//     Nest+Fastify (same proven constraint as TenantContextInterceptor)
//     — and logs handler/pipe errors as "http.error" before rethrowing
//     unchanged, so Nest's error envelope is untouched.
//  3. JsonLogger (structured-logger.ts) as the Nest logger, so
//     framework/service logs are JSON with the ALS correlation id.
//
// Alert feeding is a local approximation of the PromQL definitions:
// readiness evaluated per readiness response; 5xx-ratio and p95 over a
// rolling in-process window with a minimum-sample guard (one 500 out
// of one request is not a 100%-error incident). Emission is throttled
// by AlertEmitter; delivery stays LOCAL_LOG_ONLY / paging
// NOT_CONNECTED. No /metrics endpoint is claimed by any of this.
import {
  HttpException,
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from "@nestjs/common";
import { catchError, Observable, throwError } from "rxjs";
import {
  CORRELATION_ID_HEADER,
  REQUEST_ID_HEADER,
  resolveCorrelationContext,
  runWithCorrelation,
  type CorrelationContext,
  type HeaderBag,
} from "./correlation";
import { AlertEmitter, registerProcessAlertEmitter } from "./alert-emitter";
import { JsonLogger } from "./structured-logger";

// Minimal structural Fastify surface (same pattern as http-hardening.ts:
// typed locally, the real instance satisfies it, proven by socket tests).
export interface ObservabilityRequest {
  method: string;
  url: string;
  headers: HeaderBag;
  routeOptions?: { url?: string };
  correlationContext?: CorrelationContext;
  correlationId?: string;
  observabilityStartMs?: number;
}
export interface ObservabilityReply {
  statusCode: number;
  header(name: string, value: string): unknown;
}
export interface ObservabilityFastify {
  addHook(
    name: "onRequest",
    hook: (req: ObservabilityRequest, reply: ObservabilityReply) => Promise<void>,
  ): unknown;
  addHook(
    name: "onResponse",
    hook: (req: ObservabilityRequest, reply: ObservabilityReply) => Promise<void>,
  ): unknown;
  addHook(
    name: "onError",
    hook: (
      req: ObservabilityRequest,
      reply: ObservabilityReply,
      error: Error,
    ) => Promise<void>,
  ): unknown;
}

export interface ObservabilityOptions {
  logger?: JsonLogger;
  alerts?: AlertEmitter;
  /** Rolling window for the HTTP alert approximations. Default 5m,
   *  matching the PromQL [5m] rate windows in the rule definitions. */
  httpWindowMs?: number;
  /** Minimum samples in the window before 5xx/p95 alerts evaluate.
   *  Default 20. Below it the rules stay unevaluated (NOT_CONNECTED in
   *  the snapshot), never silently OK. */
  minHttpSamples?: number;
  now?: () => number;
}

export interface ObservabilityHandle {
  logger: JsonLogger;
  alerts: AlertEmitter;
  /** Rolling-window HTTP stats snapshot (local proof/diagnostics). */
  httpStats: () => {
    windowMs: number;
    samples: number;
    serverErrors: number;
    errorRatio: number | null;
    p95Seconds: number | null;
  };
}

const READINESS_PATHS = new Set(["/health/ready", "/api/health/ready"]);
const MAX_SAMPLES = 5000;

interface Sample {
  atMs: number;
  status: number;
  durationMs: number;
}

function routeTemplate(req: ObservabilityRequest): string {
  // Fastify v5 routeOptions.url is the registered template
  // ("/api/domain/clients/:id"). Unmatched (404) has none. Raw req.url
  // is deliberately never logged: query strings can carry tokens and
  // ids would explode label cardinality.
  return req.routeOptions?.url ?? "unmatched";
}

function pathOf(url: string): string {
  return url.split("?")[0] ?? url;
}

export function applyObservability(
  fastify: ObservabilityFastify,
  options: ObservabilityOptions = {},
): ObservabilityHandle {
  const logger = options.logger ?? new JsonLogger();
  const alerts = options.alerts ?? new AlertEmitter({ logger });
  // R44-F: expose this process's emitter to the SA-only ops route.
  registerProcessAlertEmitter(alerts);
  const windowMs = options.httpWindowMs ?? 5 * 60_000;
  const minSamples = options.minHttpSamples ?? 20;
  const now = options.now ?? Date.now;
  const samples: Sample[] = [];

  const prune = (atMs: number) => {
    while (samples.length && atMs - samples[0].atMs > windowMs) samples.shift();
    if (samples.length > MAX_SAMPLES) {
      samples.splice(0, samples.length - MAX_SAMPLES);
    }
  };
  const stats = () => {
    prune(now());
    const serverErrors = samples.filter((s) => s.status >= 500).length;
    let p95Seconds: number | null = null;
    if (samples.length) {
      const durations = samples.map((s) => s.durationMs).sort((a, b) => a - b);
      const idx = Math.min(
        durations.length - 1,
        Math.ceil(0.95 * durations.length) - 1,
      );
      p95Seconds = durations[idx] / 1000;
    }
    return {
      windowMs,
      samples: samples.length,
      serverErrors,
      errorRatio: samples.length ? serverErrors / samples.length : null,
      p95Seconds,
    };
  };

  fastify.addHook("onRequest", async (req, reply) => {
    const context = resolveCorrelationContext(req.headers ?? {});
    req.correlationContext = context;
    req.correlationId = context.correlationId;
    req.observabilityStartMs = now();
    reply.header(REQUEST_ID_HEADER, context.correlationId);
    reply.header(CORRELATION_ID_HEADER, context.correlationId);
  });

  fastify.addHook("onError", async (req, reply, error) => {
    logger.logEvent(
      "http.error",
      {
        method: req.method,
        route: routeTemplate(req),
        status: reply.statusCode || 500,
        errorName: error?.name ?? "Error",
        message: error?.message ?? String(error),
        phase: "fastify",
        correlationId: req.correlationId,
      },
      "error",
    );
  });

  fastify.addHook("onResponse", async (req, reply) => {
    const atMs = now();
    const durationMs =
      req.observabilityStartMs !== undefined
        ? Math.max(0, atMs - req.observabilityStartMs)
        : 0;
    const status = reply.statusCode;
    const route = routeTemplate(req);
    logger.logEvent(
      "http.request",
      {
        method: req.method,
        route,
        status,
        durationMs,
        correlationSource: req.correlationContext?.source,
        correlationId: req.correlationId,
      },
      status >= 500 ? "error" : status >= 400 ? "warn" : "info",
    );

    // Alert hooks fed by real signals. Readiness: every readiness
    // response is a measurement (200 = ready gauge 1, else 0); the
    // emitter throttles repeat emissions, transitions always emit.
    if (READINESS_PATHS.has(pathOf(req.url))) {
      alerts.evaluate("ApiReadinessNotReady", status === 200 ? 1 : 0, {
        correlationId: req.correlationId,
      });
    }
    samples.push({ atMs, status, durationMs });
    prune(atMs);
    if (samples.length >= minSamples) {
      const current = stats();
      if (current.errorRatio !== null) {
        alerts.evaluate("Http5xxRatioHigh", current.errorRatio, {
          correlationId: req.correlationId,
        });
      }
      if (current.p95Seconds !== null) {
        alerts.evaluate("HttpP95LatencyHigh", current.p95Seconds, {
          correlationId: req.correlationId,
        });
      }
    }
  });

  return { logger, alerts, httpStats: stats };
}

/** Nest wiring entry point — main.ts calls this BEFORE
 *  installHttpHardening so correlation headers + request logging also
 *  cover the hardening layer's 429 responses (hooks run in
 *  registration order). Structural type only. */
export function installObservability(
  app: { getHttpAdapter(): { getInstance(): ObservabilityFastify } },
  options: ObservabilityOptions = {},
): ObservabilityHandle {
  return applyObservability(app.getHttpAdapter().getInstance(), options);
}

/** Handler-phase ALS + error logging. Registered in main.ts via
 *  useGlobalInterceptors (no app.module edit). Reads the context the
 *  onRequest hook stashed; falls back to resolving from headers so the
 *  interceptor alone still establishes context (e.g. in tests). */
@Injectable()
export class CorrelationInterceptor implements NestInterceptor {
  constructor(private readonly logger: JsonLogger = new JsonLogger()) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest() as ObservabilityRequest;
    const correlation =
      req?.correlationContext ?? resolveCorrelationContext(req?.headers ?? {});
    if (req) {
      req.correlationContext = correlation;
      req.correlationId = correlation.correlationId;
    }
    // ALS must wrap the SUBSCRIPTION, not just handle() construction:
    // Nest subscribes after intercept() returns, outside any run() that
    // only wrapped building the observable (same pattern/fix as
    // TenantContextInterceptor).
    return new Observable<unknown>((subscriber) =>
      runWithCorrelation(correlation, () =>
        next
          .handle()
          .pipe(
            catchError((error: unknown) => {
              const status =
                error instanceof HttpException ? error.getStatus() : 500;
              this.logger.logEvent(
                "http.error",
                {
                  method: req?.method,
                  route: req ? routeTemplate(req) : "unmatched",
                  status,
                  errorName: error instanceof Error ? error.name : "Error",
                  message:
                    error instanceof Error ? error.message : String(error),
                  phase: "handler",
                  correlationId: correlation.correlationId,
                },
                status >= 500 ? "error" : "warn",
              );
              // Rethrow unchanged: Nest's exception layer owns the
              // response envelope; observability never reshapes errors.
              return throwError(() => error);
            }),
          )
          .subscribe(subscriber),
      ),
    );
  }
}
