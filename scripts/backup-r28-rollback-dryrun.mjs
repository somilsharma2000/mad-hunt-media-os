#!/usr/bin/env node
// R28-E rollback rehearsal — DRY-RUN ONLY. Mutates nothing, deploys
// nothing, refuses --execute. Verifies the preconditions a real rollback
// would need and prints the exact ordered steps with their proof gates,
// so the rehearsal gap is measured instead of assumed.
// Real rollback (web: Vercel promote previous deployment; api/worker/db:
// previous image/commit + migration-compatibility check) needs hosting
// access that does not exist yet — see obs-r28-README.md#rollback.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.argv.includes("--execute")) {
  console.error("REFUSED: backup-r28 rollback is dry-run only; real rollback needs hosting access + coordinator approval.");
  process.exit(2);
}
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const git = (...a) => execFileSync("git", ["-C", repoRoot, ...a], { encoding: "utf8" }).trim();

const head = git("rev-parse", "--short", "HEAD");
const prev = git("rev-parse", "--short", "HEAD~1");
const dirty = git("status", "--porcelain").split("\n").filter(Boolean)
  .filter((l) => !l.includes(".port-markers/"));
const checks = [
  { name: "current commit identified", ok: Boolean(head), detail: head },
  { name: "previous commit exists (rollback source)", ok: Boolean(prev), detail: prev },
  { name: "working tree clean except .port-markers + R28-E new files", ok: dirty.every((l) => /scripts\/(obs|backup)-r28/.test(l)),
    detail: `${dirty.filter((l) => /scripts\/(obs|backup)-r28/.test(l)).length} R28-E file(s), ${dirty.filter((l) => !/scripts\/(obs|backup)-r28/.test(l)).length} other dirty path(s): ${dirty.join("; ") || "clean"}` },
  { name: "api dist present for local boot check", ok: existsSync(join(repoRoot, "apps/api/dist/main.js")), detail: "apps/api/dist/main.js" },
  { name: "health probe script present", ok: existsSync(join(repoRoot, "scripts/obs-r28-probe.mjs")), detail: "scripts/obs-r28-probe.mjs" },
  { name: "backup drill script present", ok: existsSync(join(repoRoot, "scripts/backup-r28-drill.mjs")), detail: "scripts/backup-r28-drill.mjs" },
];
const steps = [
  "1. Declare rollback + freeze writes (named human; no rota exists yet = GAP).",
  "2. Snapshot current state first (DB backup + current deployment id) — never roll back blind.",
  "3. Check migration compatibility: previous code must tolerate current schema (expand-only migrations) or restore DB from pre-deploy backup (data-loss window = RPO decision, human-approved).",
  "4. Web: promote previous Vercel deployment (coordinator only; nobody added to Vercel team until Keycloak auth live).",
  "5. API/worker: redeploy previous commit/image; worker drains in-flight pass on SIGTERM before swap.",
  "6. Verify: GET /health 200, GET /health/ready all checks ok, one authenticated read, worker heartbeat fresh, DLQ depth unchanged.",
  "7. Announce completion + log incident timeline; keep failed version artifacts for diagnosis.",
];
console.log(JSON.stringify({
  rehearsal: "rollback-r28", mode: "DRY_RUN_ONLY", head, rollbackSource: prev,
  checks, steps,
  gaps: ["no hosting/API deployment target exists to roll back",
    "no named on-call/rollback declarer",
    "migration down-path never rehearsed against real PG"],
  verdict: checks.every((c) => c.ok) ? "DRY_RUN_PRECONDITIONS_PASS_REAL_ROLLBACK_NOT_RUN" : "DRY_RUN_PRECONDITIONS_FAIL",
}, null, 2));
process.exit(checks.every((c) => c.ok) ? 0 : 1);
