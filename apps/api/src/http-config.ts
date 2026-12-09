// apps/api/src/http-config.ts — Run17 Loop-2 residuals 1/3/4.
// Single place for the HTTP bootstrap wiring main.ts applies, so tests
// exercise the exact production configuration instead of a copy:
//  - CORS: exact-origin allowlist from env, credentials on, never "*".
//  - Global prefix "api" (/health excluded) plus a /health/ready alias,
//    so readiness answers at both /health/ready and /api/health/ready.
//  - Graceful shutdown: SIGTERM/SIGINT run Nest shutdown hooks (server
//    close + provider teardown), then the process exits 0.
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { PREVIEW_SESSION_HEADER } from "./auth/preview-session";
import { probeReadiness } from "./health/health.controller";

type Env = Record<string, string | undefined>;

/** Exact CORS origins from env. CORS_ALLOWED_ORIGINS (comma-separated)
 *  wins; otherwise the single WEB_URL origin. Unset/empty => no CORS at
 *  all (same-origin/proxy deployments need none). A wildcard or a
 *  non-origin value (path/query/credentials/non-http) is a config error
 *  and fails startup loudly — with credentials enabled a wildcard would
 *  reflect any site, which is exactly what this allowlist exists to stop. */
export function parseCorsAllowedOrigins(env: Env): string[] {
  const fromList = env.CORS_ALLOWED_ORIGINS?.trim();
  const raw = fromList ? fromList : (env.WEB_URL?.trim() ?? "");
  const source = fromList ? "CORS_ALLOWED_ORIGINS" : "WEB_URL";
  if (!raw) return [];
  const origins: string[] = [];
  for (const entry of raw.split(",")) {
    const value = entry.trim();
    if (!value) continue;
    if (value === "*") {
      throw new Error(
        `${source} must list exact origins, not "*" — CORS runs with credentials.`,
      );
    }
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`${source} entry is not a valid origin: ${value}`);
    }
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      throw new Error(
        `${source} entry must be an exact http(s) origin with no path/query/credentials: ${value}`,
      );
    }
    if (!origins.includes(url.origin)) origins.push(url.origin);
  }
  return origins;
}

/** Apply CORS (if configured), the "api" prefix + health exclusions, and
 *  shutdown hooks. Returns the CORS allowlist actually applied. */
export function configureHttp(
  app: NestFastifyApplication,
  env: Env = process.env,
): { corsOrigins: string[] } {
  const corsOrigins = parseCorsAllowedOrigins(env);
  if (corsOrigins.length > 0) {
    app.enableCors({
      // Exact origins only; Nest/@fastify/cors reflects the request
      // Origin only when it is on this list, and answers preflight
      // (OPTIONS) before guards run. Credentials require exact origins.
      origin: corsOrigins,
      credentials: true,
      methods: ["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
      // R29-E: correlation headers are allowed inbound (browser clients
      // may supply/join an id) and exposed outbound (browser JS may read
      // the echoed id to quote in support reports). Values are validated
      // server-side in common/observability/correlation.ts.
      allowedHeaders: [
        "authorization",
        "content-type",
        PREVIEW_SESSION_HEADER,
        "x-request-id",
        "x-correlation-id",
        "traceparent",
      ],
      exposedHeaders: ["x-request-id", "x-correlation-id"],
      maxAge: 600,
    });
  }
  // /health (liveness) lives outside the prefix for probes; readiness
  // is /api/health/ready via the controller. Nest's prefix exclude
  // REPLACES the prefixed route rather than adding an alias (excluding
  // "health/ready" would 404 /api/health/ready, which run16 e2e uses),
  // so /health/ready is registered directly on Fastify with the same
  // probeReadiness() the controller calls — both paths, one answer.
  // Public by design, like the @Public() controller route: dependency
  // states only, no client data, no tokens.
  app.setGlobalPrefix("api", { exclude: ["/health"] });
  app.getHttpAdapter().getInstance().get("/health/ready", async (_req, reply) => {
    const { statusCode, body } = await probeReadiness();
    return reply.code(statusCode).send(body);
  });
  // SIGTERM (deploy/orchestrator stop) + SIGINT (Ctrl-C): Nest closes
  // the HTTP server and runs provider shutdown hooks, then exits 0
  // (useProcessExit) instead of hanging until SIGKILL (Run17 ops §3).
  app.enableShutdownHooks(["SIGTERM", "SIGINT"], { useProcessExit: true });
  return { corsOrigins };
}
