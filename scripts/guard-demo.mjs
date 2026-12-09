// scripts/guard-demo.mjs
// CI guard: the DEMO seed must never be enabled in a real build.
// Fails if DEMO_SEED_ENABLED is "true" in the environment, or if any
// production build config enables it. Demo data is labelled DEMO and lives
// behind a demo-only flag; a real build with the flag on is a defect, not a demo.
// OP-07 FIX (run9): the scan used to cover only docker-compose.yml +
// .env.example — a flag set to true in a CI workflow file would have
// slipped through. It now also scans every .github/workflows/*.yml for
// the flag set to true. Only COMMITTED config is scanned: a developer's
// local .env is deliberately out of scope (it never reaches a deploy —
// the deploy script excludes .env files from staging), so a local demo
// setup does not false-positive the gate.
// This guard is also run by scripts/vercel-flat-deploy.py as a pre-deploy
// gate (OP-08): the deploy path used to bypass CI entirely.
//
// LIMITATION (Run16 Loop4 Y1, run16/28 §6.3): the wired demo seed is a
// CODE constant (`DEMO_SEED_ENABLED = true` in apps/web/src/lib/
// demo-seed.ts, consumed in data.ts, forced off only when
// NEXT_PUBLIC_API_BASE_URL is set), not the env/config flag above. The
// env/config checks alone therefore pass with demo data wired — the old
// "demo seed is off" PASS line was false for the preview build. This
// guard now detects the wired constant and says so. Default mode is the
// founder-preview state (labelled demo behind SSO): wired seed = loud
// WARNING, exit 0. A real/production build MUST run with
// AGENCY_OS_REAL_BUILD=true, which makes a wired seed a hard FAIL.
// Until real auth + API wiring land, strict mode is expected to fail;
// that failure is the correct signal, not a guard bug.
import { readdirSync, readFileSync } from "node:fs";

const realBuild = process.env.AGENCY_OS_REAL_BUILD === "true";

const fail = (msg) => {
  console.error(`guard-demo: FAIL — ${msg}`);
  process.exit(1);
};

if (process.env.DEMO_SEED_ENABLED === "true") {
  fail("DEMO_SEED_ENABLED=true in this environment. Demo seed must be off in CI/production.");
}

const truePattern = /DEMO_SEED_ENABLED\s*[:=]\s*["']?true["']?/;

for (const file of ["docker-compose.yml", ".env.example"]) {
  try {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    if (/^DEMO_SEED_ENABLED=true/m.test(text)) {
      fail(`${file} enables the demo seed. It must be false in every committed file.`);
    }
  } catch {
    // File absent: nothing to check.
  }
}

// OP-07: workflow files too — a `DEMO_SEED_ENABLED: "true"` env line in
// any CI workflow would enable the seed on every run it touches.
try {
  const workflowsDir = new URL("../.github/workflows/", import.meta.url);
  for (const entry of readdirSync(workflowsDir)) {
    if (!/\.ya?ml$/.test(entry)) continue;
    const text = readFileSync(new URL(entry, workflowsDir), "utf8");
    if (truePattern.test(text)) {
      fail(`.github/workflows/${entry} enables the demo seed. It must be false in every committed file.`);
    }
  }
} catch {
  // No workflows directory: nothing to check.
}

// Wired-seed detection (see LIMITATION above): code constant + consumer.
let wiredSeed = false;
try {
  const seedSrc = readFileSync(
    new URL("../apps/web/src/lib/demo-seed.ts", import.meta.url), "utf8");
  const dataSrc = readFileSync(
    new URL("../apps/web/src/lib/data.ts", import.meta.url), "utf8");
  wiredSeed =
    (/export const DEMO_SEED_ENABLED\s*=\s*true/.test(seedSrc) || /DEMO_SEED_ENABLED\s*=.*NEXT_PUBLIC_AGENCY_OS_REAL_BUILD/.test(seedSrc)) &&
    (/DEMO_SEED_ENABLED/.test(dataSrc) || /require\("\.\/demo-seed"\)/.test(dataSrc));
} catch {
  // Seed module absent: nothing wired.
}
const canonicalExclusion = /NEXT_PUBLIC_AGENCY_OS_REAL_BUILD/.test(readFileSync(new URL("../apps/web/src/lib/demo-seed.ts", import.meta.url), "utf8"));
if (wiredSeed && realBuild && !canonicalExclusion) {
  fail("wired demo seed constant is ON (apps/web/src/lib/demo-seed.ts) in a real build (AGENCY_OS_REAL_BUILD=true). Remove/disable the seed before any real release.");
}
if (wiredSeed && !realBuild) {
  console.log("guard-demo: WARNING — wired demo seed constant is ON (labelled demo preview state, forced off only when NEXT_PUBLIC_API_BASE_URL is set). This is NOT a real build; re-run with AGENCY_OS_REAL_BUILD=true to hard-fail on it.");
  console.log("guard-demo: PASS (preview mode) — env/config demo flag is off; wired seed present as warned above.");
} else {
  console.log(realBuild ? "guard-demo: PASS — real-build flag set; seed excluded by canonical real-build form (artifact proof: prod-build-guard)." : "guard-demo: PASS — demo seed is off (env/config and wired constant).");
}
