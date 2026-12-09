// Local perf + observability proof (Run25-E; synthesis Rank 13: zero
// performance/load evidence, no observability beyond health endpoint).
//
// What this proves, locally only: response timing/size/headers of the
// running web app, static bundle weight from .next, and (if API_BASE is
// set) the API health endpoint shape. What it does NOT prove: production
// latency, load capacity, alerting, or uptime. Budgets are explicit and
// overridable; a breach exits non-zero instead of printing green.
//
// Usage:
//   BASE=http://127.0.0.1:3000 node scripts/perf-observability-local.mjs
//   API_BASE=http://127.0.0.1:4000 BASE=... node scripts/perf-observability-local.mjs --out proof.json
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = (process.env.BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
const API_BASE = (process.env.API_BASE || "").replace(/\/$/, "");
const outIdx = process.argv.indexOf("--out");
const OUT = outIdx >= 0 ? process.argv[outIdx + 1] : null;

// Budgets: local-machine guardrails against regressions, NOT production
// SLOs. Tighten only with measured baselines, never to force a pass.
const BUDGET = {
  homeTotalMs: Number(process.env.BUDGET_HOME_MS || 3000),
  homeHtmlBytes: Number(process.env.BUDGET_HOME_BYTES || 600_000),
  staticJsBytes: Number(process.env.BUDGET_STATIC_JS_BYTES || 2_500_000),
  // R26 extensions: tail latency over repeated samples, CSS weight,
  // single-chunk ceiling (one fat chunk = slow first paint on phones).
  homeP95Ms: Number(process.env.BUDGET_HOME_P95_MS || 3000),
  staticCssBytes: Number(process.env.BUDGET_STATIC_CSS_BYTES || 400_000),
  largestJsChunkBytes: Number(process.env.BUDGET_LARGEST_JS_CHUNK_BYTES || 1_200_000),
};
const SAMPLES = Math.max(1, Number(process.env.PERF_SAMPLES || 10));

const results = { base: BASE, at: new Date().toISOString(), checks: [], failures: [] };
const check = (name, ok, detail) => {
  results.checks.push({ name, ok, detail });
  if (!ok) results.failures.push(name);
};

async function timedFetch(url) {
  const started = performance.now();
  const res = await fetch(url, { redirect: "manual" });
  const body = Buffer.from(await res.arrayBuffer());
  return { res, body, ms: Math.round(performance.now() - started) };
}

try {
  const home = await timedFetch(`${BASE}/`);
  check("home responds", home.res.status < 500, `status ${home.res.status}`);
  check(
    "home total time within local budget",
    home.ms <= BUDGET.homeTotalMs,
    `${home.ms}ms (budget ${BUDGET.homeTotalMs}ms, local only)`,
  );
  check(
    "home HTML size within budget",
    home.body.length <= BUDGET.homeHtmlBytes,
    `${home.body.length} bytes (budget ${BUDGET.homeHtmlBytes})`,
  );
  const robots = home.res.headers.get("x-robots-tag") || "";
  const html = home.body.toString("utf8");
  check(
    "noindex protection present (header or meta)",
    /noindex/i.test(robots) || /name="robots"[^>]*noindex/i.test(html),
    robots ? `x-robots-tag: ${robots}` : "meta robots checked",
  );

  // R26: repeated samples -> p50/p95 (single timing hides tail latency).
  const samples = [home.ms];
  for (let i = 1; i < SAMPLES; i++) samples.push((await timedFetch(`${BASE}/`)).ms);
  samples.sort((a, b) => a - b);
  const pct = (p) => samples[Math.min(samples.length - 1, Math.floor(p / 100 * samples.length))];
  results.homeSamplesMs = samples;
  check("home p95 within local budget", pct(95) <= BUDGET.homeP95Ms,
    `p50 ${pct(50)}ms p95 ${pct(95)}ms over ${samples.length} samples (budget ${BUDGET.homeP95Ms}ms, local only)`);

  const missing = await timedFetch(`${BASE}/r25e-definitely-not-a-page`);
  check(
    "unknown route returns 404 (not-found boundary)",
    missing.res.status === 404,
    `status ${missing.res.status}`,
  );
  check(
    "not-found page explains itself",
    /does not exist/i.test(missing.body.toString("utf8")),
    "boundary copy present in HTML",
  );
} catch (err) {
  check("web reachable", false, String(err?.cause || err));
}

// Static bundle weight from the last local build, if present.
const root = path.dirname(fileURLToPath(import.meta.url));
const staticDir = path.join(root, "..", "apps", "web", ".next", "static");
if (fs.existsSync(staticDir)) {
  let jsBytes = 0;
  let jsFiles = 0;
  let cssBytes = 0;
  let largestJs = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".js")) {
        const size = fs.statSync(full).size;
        jsBytes += size;
        jsFiles += 1;
        largestJs = Math.max(largestJs, size);
      } else if (entry.name.endsWith(".css")) {
        cssBytes += fs.statSync(full).size;
      }
    }
  };
  walk(staticDir);
  check(
    "static JS weight within budget",
    jsBytes <= BUDGET.staticJsBytes,
    `${jsBytes} bytes across ${jsFiles} files (budget ${BUDGET.staticJsBytes})`,
  );
  check("static CSS weight within budget", cssBytes <= BUDGET.staticCssBytes,
    `${cssBytes} bytes (budget ${BUDGET.staticCssBytes})`);
  check("largest JS chunk within budget", largestJs <= BUDGET.largestJsChunkBytes,
    `${largestJs} bytes (budget ${BUDGET.largestJsChunkBytes})`);
} else {
  check("static bundle present", false, "apps/web/.next/static missing — run a build first");
}

// API health: only when explicitly pointed at an API. Absence is
// reported as SKIPPED, never as pass.
if (API_BASE) {
  try {
    const health = await timedFetch(`${API_BASE}/health`);
    check("api /health responds", health.res.status < 500, `status ${health.res.status} in ${health.ms}ms`);
  } catch (err) {
    check("api /health reachable", false, String(err?.cause || err));
  }
} else {
  results.checks.push({
    name: "api /health",
    ok: null,
    detail: "SKIPPED — API_BASE not set; no API proof claimed",
  });
}

const summary = {
  ...results,
  verdict: results.failures.length === 0 ? "LOCAL PASS (not production proof)" : "LOCAL FAIL",
};
console.log(JSON.stringify(summary, null, 2));
if (OUT) fs.writeFileSync(OUT, JSON.stringify(summary, null, 2) + "\n");
process.exit(results.failures.length === 0 ? 0 : 1);
