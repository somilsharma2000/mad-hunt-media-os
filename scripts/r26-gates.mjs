// R26 gate runner — one command, honest table. Runs every locally
// runnable static gate; server-dependent gates (smoke/perf/health/load
// against real targets) are listed NOT-RUN unless env points at them.
//   node scripts/r26-gates.mjs            ratchet mode (CI guards job)
//   node scripts/r26-gates.mjs --strict   launch mode (expected FAIL today)
// Exit 1 if any gate FAILs; NOT-RUN never counts as pass and is printed.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const strict = process.argv.includes("--strict");
const GATES = [
  ["guard-switcher", ["scripts/guard-switcher.mjs"], strict ? { AGENCY_OS_REAL_BUILD: "true" } : {}],
  ["guard-demo", ["scripts/guard-demo.mjs"], strict ? { AGENCY_OS_REAL_BUILD: "true" } : {}],
  ["secret-scan", ["scripts/r26-secret-scan.mjs"], {}],
  ["caller-coverage", ["scripts/r26-caller-coverage.mjs", ...(strict ? ["--strict"] : [])], {}],
  ["duplicate-truth", ["scripts/r26-duplicate-truth.mjs", ...(strict ? ["--strict"] : [])], {}],
  ["prod-build-guard", ["scripts/r26-prod-build-guard.mjs", ...(strict ? ["--strict"] : [])], {}],
  ["demo-seed-checker", ["scripts/check-demo-seed.mjs"], {}],
  ["supply-chain", ["scripts/r37-supply-chain.mjs"], {}],
  ["csp-flip-gate", ["scripts/r37-csp-flip-gate.mjs"], {}],
];
const rows = [];
for (const [name, args, env] of GATES) {
  const r = spawnSync("node", args, { cwd: root, encoding: "utf8", env: { ...process.env, ...env } });
  const state = r.status === 0 ? "PASS" : r.status === 2 ? "NOT-RUN" : "FAIL";
  rows.push([name, state]);
  console.log(`\n===== ${name}: ${state} (exit ${r.status}) =====`);
  process.stdout.write((r.stdout || "").slice(-4000));
  if (r.stderr) process.stderr.write(r.stderr.slice(-2000));
}
console.log("\n===== NOT-RUN in this runner (need server/browser/remote) =====");
for (const n of ["smoke-probe rendered (Playwright absent)", "perf budget (needs running web + build)",
  "health-probe queue/worker/JWKS (needs API_BASE/VALKEY/JWKS env)",
  "load p95 real (needs staging + 50-client fixture)", "CI on remote (no git remote)",
  "lint / tsc / jest coverage (separate CI jobs; run via pnpm)"]) console.log(`NOT-RUN ${n}`);
console.log("\n===== SUMMARY =====");
for (const [n, s] of rows) console.log(`${s.padEnd(7)} ${n}`);
const failed = rows.filter(([, s]) => s === "FAIL").length;
console.log(failed ? `VERDICT: FAIL (${failed} gates) — production BLOCK stands`
  : "VERDICT: ratchet PASS only — NOT launch proof; --strict + NOT-RUN list must clear");
process.exit(failed ? 1 : 0);
