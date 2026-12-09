// R27-F http-hardening proof. Real Fastify over an ephemeral port
// (inject() dies in this Jest CJS runtime on light-my-request's ESM
// cookie dep; a real socket is the stronger proof anyway, no DB):
// headers on success/404/429, general + sensitive limits, health exempt,
// config fails loudly on typos. NOT proof of production wiring — main.ts
// does not call installHttpHardening yet (other team owns it this run).
import Fastify from "fastify";
import {
  applyHttpHardening,
  classifyRoute,
  FixedWindowRateLimiter,
  parseHttpHardeningConfig,
  securityHeaders,
  type HttpHardeningConfig,
} from "../src/security/http-hardening";

const config = (over: Partial<HttpHardeningConfig> = {}): HttpHardeningConfig => ({
  windowMs: 60_000,
  maxPerWindow: 3,
  sensitiveMaxPerWindow: 2,
  maxBuckets: 100,
  hsts: false,
  ...over,
});

describe("parseHttpHardeningConfig", () => {
  it("defaults: 300/min general, 60/min sensitive, HSTS prod-only", () => {
    expect(parseHttpHardeningConfig({})).toEqual({
      windowMs: 60_000,
      maxPerWindow: 300,
      sensitiveMaxPerWindow: 60,
      maxBuckets: 10_000,
      hsts: false,
    });
    expect(parseHttpHardeningConfig({ NODE_ENV: "production" }).hsts).toBe(true);
  });

  it("rejects typos and inverted limits instead of silently ignoring them", () => {
    expect(() => parseHttpHardeningConfig({ RATE_LIMIT_MAX: "abc" })).toThrow(
      /RATE_LIMIT_MAX/,
    );
    expect(() => parseHttpHardeningConfig({ RATE_LIMIT_MAX: "0" })).toThrow(
      /positive integer/,
    );
    expect(() =>
      parseHttpHardeningConfig({ RATE_LIMIT_MAX: "10", RATE_LIMIT_SENSITIVE_MAX: "11" }),
    ).toThrow(/must not exceed/);
  });
});

describe("securityHeaders", () => {
  it("CSP has no unsafe-inline/unsafe-eval/wildcard; HSTS only when enabled", () => {
    const dev = securityHeaders({ hsts: false });
    expect(dev["Content-Security-Policy"]).toContain("default-src 'none'");
    expect(dev["Content-Security-Policy"]).not.toMatch(/unsafe-inline|unsafe-eval|\*/);
    expect(dev["X-Content-Type-Options"]).toBe("nosniff");
    expect(dev["X-Frame-Options"]).toBe("DENY");
    expect(dev["Strict-Transport-Security"]).toBeUndefined();
    expect(securityHeaders({ hsts: true })["Strict-Transport-Security"]).toMatch(
      /max-age=31536000/,
    );
  });
});

describe("classifyRoute", () => {
  it("health GET exempt, auth/webhook sensitive, rest general", () => {
    expect(classifyRoute("GET", "/health")).toBe("exempt");
    expect(classifyRoute("GET", "/api/health/ready?x=1")).toBe("exempt");
    expect(classifyRoute("POST", "/health")).toBe("general");
    expect(classifyRoute("POST", "/api/auth/logout")).toBe("sensitive");
    expect(classifyRoute("POST", "/api/webhooks/razorpay")).toBe("sensitive");
    // R29-H: Super-Admin surface is sensitive, incl. slash-collapsed form.
    expect(classifyRoute("POST", "/api/admin/break-glass")).toBe("sensitive");
    expect(classifyRoute("POST", "//api/admin/members/1/offboard")).toBe("sensitive");
    expect(classifyRoute("GET", "/api/domain/clients")).toBe("general");
  });
});

describe("FixedWindowRateLimiter", () => {
  it("allows up to the limit, refuses beyond, resets next window", () => {
    let now = 1_000_000;
    const limiter = new FixedWindowRateLimiter(config(), () => now);
    expect(limiter.check("1.2.3.4", "general").allowed).toBe(true);
    expect(limiter.check("1.2.3.4", "general").remaining).toBe(1);
    expect(limiter.check("1.2.3.4", "general").allowed).toBe(true);
    const refused = limiter.check("1.2.3.4", "general");
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    // A different IP and the sensitive bucket are independent.
    expect(limiter.check("5.6.7.8", "general").allowed).toBe(true);
    expect(limiter.check("1.2.3.4", "sensitive").allowed).toBe(true);
    now += 60_000;
    expect(limiter.check("1.2.3.4", "general").allowed).toBe(true);
  });

  it("bucket cap fails closed for new keys, prunes expired first", () => {
    let now = 0;
    const limiter = new FixedWindowRateLimiter(
      config({ maxBuckets: 2 }),
      () => now,
    );
    limiter.check("a", "general");
    limiter.check("b", "general");
    expect(limiter.check("c", "general").allowed).toBe(false);
    expect(limiter.size).toBe(2);
    now += 60_001;
    expect(limiter.check("c", "general").allowed).toBe(true);
  });
});

describe("applyHttpHardening on real Fastify (ephemeral port)", () => {
  async function build() {
    const app = Fastify();
    applyHttpHardening(app as never, config());
    app.get("/api/domain/clients", async () => ({ ok: true }));
    app.post("/api/auth/login", async () => ({ ok: true }));
    app.get("/health", async () => ({ ok: true }));
    const base = await app.listen({ port: 0, host: "127.0.0.1" });
    return { app, base };
  }

  it("headers ride on success AND 404; no x-powered-by", async () => {
    const { app, base } = await build();
    const ok = await fetch(`${base}/api/domain/clients`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
    expect(ok.headers.get("x-powered-by")).toBeNull();
    expect(ok.headers.get("ratelimit-limit")).toBe("3");
    const missing = await fetch(`${base}/nope`);
    expect(missing.status).toBe(404);
    expect(missing.headers.get("x-frame-options")).toBe("DENY");
    await app.close();
  });

  it("429 with Retry-After after the general limit; sensitive limit is tighter", async () => {
    const { app, base } = await build();
    for (let i = 0; i < 3; i++) {
      expect((await fetch(`${base}/api/domain/clients`)).status).toBe(200);
    }
    const limited = await fetch(`${base}/api/domain/clients`);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(await limited.json()).toMatchObject({ statusCode: 429 });
    expect(limited.headers.get("content-security-policy")).toContain("default-src 'none'");

    const login = () => fetch(`${base}/api/auth/login`, { method: "POST" });
    expect((await login()).status).toBe(200);
    expect((await login()).status).toBe(200);
    expect((await login()).status).toBe(429);
    await app.close();
  });

  it("health probes are never rate-limited", async () => {
    const { app, base } = await build();
    for (let i = 0; i < 10; i++) {
      expect((await fetch(`${base}/health`)).status).toBe(200);
    }
    await app.close();
  });
});
