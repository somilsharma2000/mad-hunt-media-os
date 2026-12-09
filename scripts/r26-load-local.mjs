// R26 load harness — LOCAL ONLY. Default target is an in-process fake
// HTTP server (payload sizes modelled on home/health/list responses):
// it proves the harness + percentile math, NOT capacity. Point
// LOAD_TARGET at a real API/web (staging, 50-client fixture) for real
// numbers; production load testing needs owner approval + fixture data.
// Real design (50 clients, month-end fan-out, budgets): run26 e-gates
// report §load. Exit 1 if p95 > BUDGET_P95_MS or error rate > 1%.
import http from "node:http";

const CONCURRENCY = Number(process.env.LOAD_CONCURRENCY || 20);
const DURATION_MS = Number(process.env.LOAD_DURATION_MS || 5000);
const BUDGET_P95 = Number(process.env.BUDGET_P95_MS || 500);
const target = process.env.LOAD_TARGET || "";

let server = null;
let base = target.replace(/\/$/, "");
if (!base) {
  server = http.createServer((req, res) => {
    const body = req.url === "/health"
      ? JSON.stringify({ status: "ok" })
      : JSON.stringify({ rows: Array.from({ length: 50 }, (_, i) => ({ id: i, name: "x".repeat(40) })) });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  console.log("target: IN-PROCESS FAKE (local harness proof only — not capacity, not p95 of the real app)");
} else {
  console.log(`target: ${base} (operator-supplied; label results with environment + fixture)`);
}
const paths = (process.env.LOAD_PATHS || "/health,/list").split(",");
const latencies = [];
let errors = 0;
const deadline = Date.now() + DURATION_MS;
async function worker(id) {
  let i = id;
  while (Date.now() < deadline) {
    const started = performance.now();
    try {
      const res = await fetch(`${base}${paths[i++ % paths.length]}`);
      await res.arrayBuffer();
      if (res.status >= 500) errors++;
      latencies.push(performance.now() - started);
    } catch { errors++; }
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => worker(i)));
if (server) server.close();
latencies.sort((a, b) => a - b);
const pct = (p) => latencies.length ? Math.round(latencies[Math.min(latencies.length - 1, Math.floor(p / 100 * latencies.length))]) : null;
const rps = Math.round(latencies.length / (DURATION_MS / 1000));
const errRate = latencies.length + errors ? errors / (latencies.length + errors) : 1;
console.log(JSON.stringify({
  label: target ? "operator-target" : "LOCAL FAKE ONLY",
  concurrency: CONCURRENCY, durationMs: DURATION_MS, requests: latencies.length,
  rps, errors, errorRate: Number(errRate.toFixed(4)),
  p50Ms: pct(50), p95Ms: pct(95), p99Ms: pct(99), budgetP95Ms: BUDGET_P95,
}, null, 2));
if (!latencies.length || pct(95) > BUDGET_P95 || errRate > 0.01) {
  console.error("FAIL: p95 budget or error-rate breached (or zero requests)");
  process.exit(1);
}
console.log("PASS (harness/local only). Real load proof = staging + 50-client fixture + month-end fan-out — NOT-RUN.");
