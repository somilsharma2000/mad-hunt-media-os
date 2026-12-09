// R26 demo-seed-in-prod-build guard. guard-demo.mjs checks source/env;
// this checks the BUILT artifact: a production build must not contain
// the demo pack, demo-seed builder, or role self-selection copy in any
// shipped chunk (client or server). Exit: 0 pass, 1 fail, 2 NOT-RUN
// (no build present — never report that as pass).
//   node scripts/r26-prod-build-guard.mjs            report what build contains
//   AGENCY_OS_REAL_BUILD=true node scripts/...       hard-fail on demo content
// Preview builds are EXPECTED to contain demo content (labelled, SSO);
// report mode says so loudly instead of pretending clean.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const nextDir = join(root, "apps/web/.next");
const realBuild = process.env.AGENCY_OS_REAL_BUILD === "true" || process.argv.includes("--strict");

if (!existsSync(join(nextDir, "BUILD_ID"))) {
  console.log("NOT-RUN: apps/web/.next/BUILD_ID absent — no build to inspect. Run a web build first; this is not a pass.");
  process.exit(2);
}
const MARKERS = [
  ["demo-pack-version", /demo-\d{4}-\d{2}-\d{2}\.\d+/],
  ["demo-seed-builder", /buildDemoSeed|DEMO_SEED_ENABLED|demoPackVersion|assumptionNote/],
  ["demo-origin-label", /demo_seed/],
  ["role-self-selection", /pick a role to preview|Demo preview — there is no login/i],
  ["dummy-data-copy", /DUMMY DATA — SIMULATED/],
];
function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "cache") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(js|html|json|rsc|txt)$/.test(e.name)) out.push(p);
  }
  return out;
}
const files = walk(nextDir);
const hits = [];
for (const f of files) {
  let text;
  try { text = readFileSync(f, "utf8"); } catch { continue; }
  for (const [name, re] of MARKERS) if (re.test(text)) hits.push(`${relative(root, f)} [${name}]`);
}
console.log(`prod-build-guard: BUILD_ID=${readFileSync(join(nextDir, "BUILD_ID"), "utf8").trim()} files=${files.length} marker-hits=${hits.length} mode=${realBuild ? "REAL/STRICT" : "report(preview)"}`);
for (const h of hits.slice(0, 40)) console.log(`  ${h}`);
if (hits.length > 40) console.log(`  …and ${hits.length - 40} more`);
const hardHits = hits.filter((h) => !h.includes("[demo-origin-label]"));
if (hardHits.length && realBuild) {
  console.error("FAIL: demo/self-selection content inside a REAL build artifact. Production BLOCK stands.");
  process.exit(1);
}
if (hits.length && !realBuild) {
  console.log("WARNING: this build contains demo content — correct for labelled SSO preview, FORBIDDEN for production. Re-run with AGENCY_OS_REAL_BUILD=true after a real build to gate it.");
  process.exit(0);
}
console.log("PASS: no demo/self-selection markers in build artifact.");
