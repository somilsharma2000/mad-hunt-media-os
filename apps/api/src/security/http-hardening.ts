// apps/api/src/security/http-hardening.ts — R27-F.
// Helmet-equivalent response headers + fixed-window rate limiting for the
// Fastify API, with NO new dependency (helmet/@fastify/rate-limit are not
// installed and this run does no network installs). This module is NOT
// wired yet: main.ts / app.module.ts / http-config.ts are owned by other
// teams this run. Exact wiring (one import + one call in main.ts, after
// configureHttp(app) and before app.listen):
//
//   import { installHttpHardening } from "./security/http-hardening";
//   installHttpHardening(app);
//
// Honest limits, stated plainly:
// - The limiter is PER-PROCESS memory. Behind >1 API replica each replica
//   counts separately, so the effective limit multiplies by replica
//   count. A shared Valkey limiter is still owed before scale-out; this
//   floor stops single-instance abuse (credential stuffing, webhook
//   floods, scrape loops) and nothing more is claimed.
// - Client identity is Fastify's req.ip. trustProxy is NOT enabled here:
//   honouring X-Forwarded-For without a known proxy chain lets any caller
//   spoof a fresh IP per request and walk through the limiter. When the
//   hosting proxy is known, the wiring owner sets trustProxy to that
//   chain explicitly — never `true` blindly.
// - CSP here is for a JSON API: default-src 'none' with NO
//   'unsafe-inline' anywhere. That is feasible precisely because the API
//   serves no HTML/scripts (no Swagger UI is mounted in main.ts). If a
//   docs UI is ever mounted it needs its own scoped policy, not a
//   weakening of this one. The WEB app's CSP still carries
//   script-src 'unsafe-inline' — see apps/web/src/middleware.ts for the
//   measured static-prerender blocker; this module does not fix that.

type Env = Record<string, string | undefined>;

export interface HttpHardeningConfig {
  /** Fixed window length for every bucket. */
  windowMs: number;
  /** Requests per window per client IP, general routes. */
  maxPerWindow: number;
  /** Requests per window per client IP, sensitive routes (auth/webhooks). */
  sensitiveMaxPerWindow: number;
  /** Hard cap on tracked buckets; bounds limiter memory under IP churn. */
  maxBuckets: number;
  /** Emit Strict-Transport-Security (production only by default). */
  hsts: boolean;
}

function parsePositiveInt(env: Env, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    // Fail startup loudly: a silently-ignored typo would run with a
    // limit nobody chose (same law as parseCorsAllowedOrigins).
    throw new Error(`${name} must be a positive integer, got: ${raw}`);
  }
  return value;
}

export function parseHttpHardeningConfig(
  env: Env = process.env,
): HttpHardeningConfig {
  const config: HttpHardeningConfig = {
    windowMs: parsePositiveInt(env, "RATE_LIMIT_WINDOW_MS", 60_000),
    maxPerWindow: parsePositiveInt(env, "RATE_LIMIT_MAX", 300),
    sensitiveMaxPerWindow: parsePositiveInt(
      env,
      "RATE_LIMIT_SENSITIVE_MAX",
      60,
    ),
    maxBuckets: parsePositiveInt(env, "RATE_LIMIT_MAX_BUCKETS", 10_000),
    hsts: env.NODE_ENV === "production",
  };
  if (config.sensitiveMaxPerWindow > config.maxPerWindow) {
    throw new Error(
      "RATE_LIMIT_SENSITIVE_MAX must not exceed RATE_LIMIT_MAX — sensitive routes are never the looser bucket.",
    );
  }
  return config;
}

/** Helmet-equivalent header set for a JSON API. No 'unsafe-inline',
 *  no 'unsafe-eval', no wildcard source anywhere. */
export function securityHeaders(
  config: Pick<HttpHardeningConfig, "hsts">,
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Security-Policy": [
      "default-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy":
      "camera=(), microphone=(), geolocation=(), payment=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Permitted-Cross-Domain-Policies": "none",
    // API responses carry tenant data or tokens; never cacheable by a
    // shared cache. Static assets are the web app's concern, not this API.
    "Cache-Control": "private, no-store",
  };
  if (config.hsts) {
    headers["Strict-Transport-Security"] =
      "max-age=31536000; includeSubDomains";
  }
  return headers;
}

export type RouteClass = "general" | "sensitive" | "exempt";

/** Health probes are exempt: an orchestrator polling liveness must never
 *  be able to rate-limit the process into looking dead. The routes are
 *  public, dependency-states-only, and cheap (health.controller.ts). */
export function classifyRoute(method: string, url: string): RouteClass {
  // Normalise path cosmetics so //api/admin/…, /api/./admin/…,
  // /api/x/../admin/…, /api%2fadmin/… and backslash forms cannot dodge
  // the sensitive bucket if a proxy/router normalises them downstream
  // (R32-E). Classification only — routing/authz never read this.
  let raw = (url.split("?")[0] ?? url).replace(/\\/g, "/");
  try { raw = decodeURIComponent(raw); } catch { /* keep raw; still classified below */ }
  const segments: string[] = [];
  for (const seg of raw.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") { segments.pop(); continue; }
    segments.push(seg);
  }
  const path = `/${segments.join("/")}`;
  if (
    (method === "GET" || method === "HEAD") &&
    (path === "/health" || path === "/health/ready" || path === "/api/health/ready")
  ) {
    return "exempt";
  }
  if (
    path === "/api/auth" || path.startsWith("/api/auth/") ||
    // R29-H: Super-Admin surface (break-glass, power-grants, offboard,
    // assignments, connections) gets the stricter bucket, not 300/min.
    path === "/api/admin" || path.startsWith("/api/admin/") ||
    // R36-D: bulk import commit + vault document/access surfaces are
    // SA/Admin data-movement routes; general 300/min was too loose.
    path === "/api/import" || path.startsWith("/api/import/") ||
    path === "/api/vault" || path.startsWith("/api/vault/") ||
    // R43-C: artefact file-preview is a cross-tenant enumeration surface
    // (file ids in path); general 300/min was too loose for probing.
    path === "/api/artefacts" || path.startsWith("/api/artefacts/") ||
    path === "/api/webhooks" || path.startsWith("/api/webhooks/") ||
    path === "/webhooks" || path.startsWith("/webhooks/")
  ) {
    return "sensitive";
  }
  return "general";
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the current window resets (>= 1 when limited). */
  retryAfterSeconds: number;
}

interface Bucket {
  windowStart: number;
  count: number;
}

/** Fixed-window limiter with an injectable clock (tests) and a hard
 *  bucket cap. When the cap is hit, expired buckets are pruned first;
 *  if every bucket is still live, NEW keys are refused (fail closed)
 *  rather than growing memory without bound under IP churn. Existing
 *  keys keep counting normally. */
export class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly config: HttpHardeningConfig,
    private readonly now: () => number = Date.now,
  ) {}

  check(key: string, routeClass: Exclude<RouteClass, "exempt">): RateLimitDecision {
    const limit =
      routeClass === "sensitive"
        ? this.config.sensitiveMaxPerWindow
        : this.config.maxPerWindow;
    const now = this.now();
    const bucketKey = `${routeClass}:${key}`;
    let bucket = this.buckets.get(bucketKey);
    if (!bucket || now - bucket.windowStart >= this.config.windowMs) {
      if (!bucket && this.buckets.size >= this.config.maxBuckets) {
        this.pruneExpired(now);
        if (this.buckets.size >= this.config.maxBuckets) {
          return {
            allowed: false,
            limit,
            remaining: 0,
            retryAfterSeconds: Math.max(
              1,
              Math.ceil(this.config.windowMs / 1000),
            ),
          };
        }
      }
      bucket = { windowStart: now, count: 0 };
      this.buckets.set(bucketKey, bucket);
    }
    bucket.count += 1;
    const resetInMs = bucket.windowStart + this.config.windowMs - now;
    return {
      allowed: bucket.count <= limit,
      limit,
      remaining: Math.max(0, limit - bucket.count),
      retryAfterSeconds: Math.max(1, Math.ceil(resetInMs / 1000)),
    };
  }

  private pruneExpired(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.windowStart >= this.config.windowMs) {
        this.buckets.delete(key);
      }
    }
  }

  /** Tracked bucket count — for tests/observability, never a metric claim. */
  get size(): number {
    return this.buckets.size;
  }
}

// Minimal structural Fastify surface this module needs. Typed locally so
// the module does not depend on Fastify's full generic instance type;
// the real instance satisfies it (proven by the inject tests).
export interface HardeningRequest {
  method: string;
  url: string;
  ip: string;
}
export interface HardeningReply {
  header(name: string, value: string): unknown;
  code(status: number): { send(body: unknown): unknown };
}
export interface HardeningFastify {
  addHook(
    name: "onRequest",
    hook: (req: HardeningRequest, reply: HardeningReply) => Promise<void>,
  ): unknown;
}

/** Register headers + rate limiting on a Fastify instance. Headers are
 *  set in onRequest so they ride on EVERY response — success, 404,
 *  guard rejection and the 429 itself. */
export function applyHttpHardening(
  fastify: HardeningFastify,
  config: HttpHardeningConfig = parseHttpHardeningConfig(),
  limiter: FixedWindowRateLimiter = new FixedWindowRateLimiter(config),
): { config: HttpHardeningConfig; limiter: FixedWindowRateLimiter } {
  const headers = securityHeaders(config);
  fastify.addHook("onRequest", async (req, reply) => {
    for (const [name, value] of Object.entries(headers)) {
      reply.header(name, value);
    }
    const routeClass = classifyRoute(req.method, req.url);
    if (routeClass === "exempt") return;
    const decision = limiter.check(req.ip || "unknown", routeClass);
    reply.header("RateLimit-Limit", String(decision.limit));
    reply.header("RateLimit-Remaining", String(decision.remaining));
    reply.header("RateLimit-Reset", String(decision.retryAfterSeconds));
    if (!decision.allowed) {
      reply.header("Retry-After", String(decision.retryAfterSeconds));
      // Same error envelope shape Nest uses, so clients see one contract.
      reply.code(429).send({
        statusCode: 429,
        error: "Too Many Requests",
        message: "Rate limit exceeded. Retry after the window resets.",
      });
    }
  });
  return { config, limiter };
}

/** Nest wiring entry point — the one line main.ts adds (see header).
 *  Structural type only; NestFastifyApplication satisfies it. */
export function installHttpHardening(
  app: { getHttpAdapter(): { getInstance(): HardeningFastify } },
  env: Env = process.env,
): { config: HttpHardeningConfig; limiter: FixedWindowRateLimiter } {
  return applyHttpHardening(
    app.getHttpAdapter().getInstance(),
    parseHttpHardeningConfig(env),
  );
}
