#!/usr/bin/env node
// R28-E observability probe — LOCAL proof only, no external sends.
//
// Default: spawns the built API via scripts/run16-nest-launcher.cjs on a
// free loopback port with DATABASE_URL / VALKEY_* / KEYCLOAK_* scrubbed,
// so readiness MUST answer honest 503 not_configured (a 200 would be a
// fake-ready FAIL). With API_BASE set, probes that base instead and only
// checks readiness self-consistency (200 <=> all checks ok).
//
// Measures: liveness, both readiness paths agreeing, per-path latency
// samples, correlation-id echo (x-request-id / x-correlation-id /
// traceparent), and spawned-process log format (JSON lines vs Nest text,
// whether the sent correlation id appears in logs).
//
// Exit 0 = probe ran and answers were self-consistent; gaps (absent
// correlation id, non-JSON logs, not_ready) are listed in summary.gaps,
// never folded into a pass. Exit 1 = inconsistent/fake answer or no boot.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SAMPLES = Math.max(3, Number(process.env.OBS_SAMPLES || 10));
const gaps = [];
const out = { probe: "obs-r28", at: new Date().toISOString(), mode: null, checks: {}, gaps };

const freePort = () => new Promise((res, rej) => {
  const s = createServer();
  s.once("error", rej);
  s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); });
});
const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
async function timed(url, headers = {}) {
  const t0 = performance.now();
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
  const body = await r.text();
  return { status: r.status, ms: Math.round(performance.now() - t0), headers: r.headers, body };
}

let child = null;
let logText = "";
let base = (process.env.API_BASE || "").replace(/\/$/, "");
try {
  if (!base) {
    out.mode = "spawned-local-scrubbed-env";
    const port = await freePort();
    const env = { ...process.env, API_PORT: String(port), NODE_ENV: "test" };
    for (const k of Object.keys(env)) {
      if (/^(DATABASE_URL|VALKEY_|KEYCLOAK_|JWKS_|TOKEN_ENCRYPTION_KEY|RAZORPAY_)/.test(k)) delete env[k];
    }
    child = spawn("node", [join(repoRoot, "scripts/run16-nest-launcher.cjs")],
      { cwd: repoRoot, env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (d) => { logText += d; });
    child.stderr.on("data", (d) => { logText += d; });
    base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 30_000;
    for (;;) {
      if (child.exitCode !== null) throw new Error(`api exited early code=${child.exitCode}`);
      try { if ((await timed(`${base}/health`)).status === 200) break; } catch { /* not up yet */ }
      if (Date.now() > deadline) throw new Error("api did not answer /health within 30s");
      await new Promise((r) => setTimeout(r, 250));
    }
  } else out.mode = "api-base-env";
  out.base = base;

  // Liveness samples.
  const liveMs = [];
  let live = null;
  for (let i = 0; i < SAMPLES; i++) { live = await timed(`${base}/health`); liveMs.push(live.ms); }
  liveMs.sort((a, b) => a - b);
  out.checks.liveness = {
    path: "/health", status: live.status, body: live.body.slice(0, 200),
    samples: SAMPLES, p50Ms: pct(liveMs, 50), p95Ms: pct(liveMs, 95), maxMs: liveMs.at(-1),
    verdict: live.status === 200 && /"ok"/.test(live.body) ? "PASS" : "FAIL",
  };

  // Readiness: both paths, must agree; consistency with check states.
  const readyMs = [];
  let r1 = null;
  for (let i = 0; i < SAMPLES; i++) { r1 = await timed(`${base}/health/ready`); readyMs.push(r1.ms); }
  readyMs.sort((a, b) => a - b);
  const r2 = await timed(`${base}/api/health/ready`);
  let checks = null;
  try { checks = JSON.parse(r1.body).checks ?? JSON.parse(r1.body).message?.checks ?? null; } catch { /* counted below */ }
  const allOk = checks && Object.values(checks).every((v) => v === "ok");
  const consistent = checks && ((r1.status === 200) === Boolean(allOk));
  const scrubbedHonest = out.mode !== "spawned-local-scrubbed-env" ||
    (r1.status === 503 && checks && Object.values(checks).every((v) => v === "not_configured"));
  out.checks.readiness = {
    paths: { "/health/ready": r1.status, "/api/health/ready": r2.status },
    pathsAgree: r1.status === r2.status, checks, selfConsistent: Boolean(consistent),
    samples: SAMPLES, p50Ms: pct(readyMs, 50), p95Ms: pct(readyMs, 95), maxMs: readyMs.at(-1),
    verdict: consistent && r1.status === r2.status && scrubbedHonest
      ? (r1.status === 200 ? "PASS_READY" : "HONEST_NOT_READY") : "FAIL",
  };
  if (out.checks.readiness.verdict === "HONEST_NOT_READY") {
    gaps.push("readiness not_ready: database/queue/auth not_configured (no live deps in this environment)");
  }

  // Correlation id: send one, look for any echo header.
  const sentId = `r28-${randomUUID()}`;
  const corr = await timed(`${base}/health`, { "x-request-id": sentId });
  const echoed = ["x-request-id", "x-correlation-id", "traceparent"]
    .map((h) => [h, corr.headers.get(h)]).filter(([, v]) => v);
  out.checks.correlationId = {
    sentHeader: "x-request-id", echoedHeaders: Object.fromEntries(echoed),
    verdict: echoed.length ? "PRESENT" : "ABSENT",
  };
  if (!echoed.length) gaps.push("no correlation-id echo header (x-request-id/x-correlation-id/traceparent all absent)");

  // Log format (spawned mode only; API_BASE mode cannot see server logs).
  if (child) {
    await new Promise((r) => setTimeout(r, 300));
    const lines = logText.split(/\r?\n/).filter((l) => l.trim());
    const jsonLines = lines.filter((l) => { try { JSON.parse(l); return true; } catch { return false; } }).length;
    out.checks.structuredLogs = {
      capturedLines: lines.length, jsonLines,
      jsonRatio: lines.length ? +(jsonLines / lines.length).toFixed(3) : 0,
      sentCorrelationIdInLogs: logText.includes(sentId),
      verdict: lines.length && jsonLines === lines.length ? "JSON" : "NOT_STRUCTURED_JSON",
    };
    if (out.checks.structuredLogs.verdict !== "JSON") {
      gaps.push(`logs not structured JSON (${jsonLines}/${lines.length} JSON lines; Nest default text format)`);
    }
    if (!out.checks.structuredLogs.sentCorrelationIdInLogs) {
      gaps.push("sent correlation id does not appear in server logs (no request-scoped log context)");
    }
  } else {
    out.checks.structuredLogs = { verdict: "NOT-RUN", reason: "API_BASE mode: server logs not visible to probe" };
  }

  const failed = [out.checks.liveness, out.checks.readiness].some((c) => c.verdict === "FAIL");
  out.summary = failed ? "FAIL" : "CONSISTENT_WITH_GAPS_LISTED";
  console.log(JSON.stringify(out, null, 2));
  process.exitCode = failed ? 1 : 0;
} catch (err) {
  out.summary = "FAIL";
  out.error = String(err?.message || err);
  console.log(JSON.stringify(out, null, 2));
  process.exitCode = 1;
} finally {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await Promise.race([
      new Promise((r) => child.once("exit", r)),
      new Promise((r) => setTimeout(r, 5000)).then(() => child.kill("SIGKILL")),
    ]);
  }
}
