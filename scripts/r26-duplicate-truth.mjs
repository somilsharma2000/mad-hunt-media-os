// R26 duplicate-truth gate, R37-D classifier fix.
//
// OLD GATE BUG (19 strict hits, most false): raw grep counted comment
// mentions, string literals, class/function DEFINITIONS in retired
// test-fixture modules, and UI-preference localStorage writes as
// "runtime second truth". A strict gate that cries wolf on definitions
// gets ignored; worse, it MISSED indirect storage writes
// (store.setItem) entirely.
//
// NEW RULE: a hit counts as RUNTIME duplicate truth only when code
// outside the defining/test-fixture module actually wires it, or a
// browser-storage write persists something other than an allowlisted
// UI preference / labelled session draft. Everything else is reported
// in a separate NON-RUNTIME inventory (visible, never counted).
//
// Runtime hits in preview mode (expected, honest): the wired web
// demo seed (env-guarded constant + buildDemoSeed call in data.ts,
// API-off guarded, labelled preview). --strict therefore FAILS in
// preview mode — correct launch signal, never weaken to pass.
//
// R38-A real-build mode (AGENCY_OS_REAL_BUILD=true or --real-build):
// the demo seed is compile/runtime-excluded (data.ts seedOn
// constant-folds false via the NEXT_PUBLIC_ twin; demo-seed loads
// only via a seedOn-guarded require, proven absent from the real
// artifact by r26-prod-build-guard markers for the pack itself).
// The gate does NOT trust the flag alone: the two demo hits count
// as inventory in real mode ONLY when the exact canonical exclusion
// forms below are present verbatim; any deviation (constant =true,
// static value import of demo-seed — proven to ship the pack under
// Turbopack — unguarded/other call site, seedOn without the
// real-build term) counts as runtime in EVERY mode. Strict+real
// reaching 0 is the launch signal for this gate; the built-artifact
// guard remains a separate required proof.
//
// Modes: (default) ratchet vs baseline (runtime hits only);
// --strict launch gate; --real-build real-build classification;
// --self-test classifier fixtures; --write-baseline regenerate
// baseline (refused in CI and in real-build mode, where a 0-hit
// baseline would silently break the preview ratchet).
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const baselinePath = join(root, "scripts/r26-duplicate-truth-baseline.json");
const strict = process.argv.includes("--strict");
const realBuild = process.env.AGENCY_OS_REAL_BUILD === "true" || process.argv.includes("--real-build");
const writeBaseline = process.argv.includes("--write-baseline");
if (writeBaseline && process.env.CI) { console.error("refusing --write-baseline in CI"); process.exit(1); }
if (writeBaseline && realBuild) { console.error("refusing --write-baseline in real-build mode (baseline is the preview ratchet)"); process.exit(1); }

// R38-A canonical demo-exclusion forms (exact, trimmed). Anything
// else wiring the demo seed is runtime duplicate truth in all modes.
const CANON_SEED_DECL = 'export const DEMO_SEED_ENABLED = process.env.NEXT_PUBLIC_AGENCY_OS_REAL_BUILD !== "true" && process.env.AGENCY_OS_REAL_BUILD !== "true";';
const CANON_REAL_BUILD_DECL = 'export const AGENCY_OS_REAL_BUILD = process.env.NEXT_PUBLIC_AGENCY_OS_REAL_BUILD === "true";';
const CANON_SEED_ON = "const seedOn = !AGENCY_OS_REAL_BUILD && !process.env.NEXT_PUBLIC_API_BASE_URL?.trim();";
const CANON_REQUIRE = 'const demoSeed: typeof DemoSeedModule | null = seedOn ? require("./demo-seed") : null;';
const CANON_PACK = "const pack = demoSeed ? demoSeed.buildDemoSeed(rosterClients, rosterTeam, new Date()) : null;";
const DATA_FILE = "apps/web/src/lib/data.ts";

// Files that DEFINE the retired in-memory mechanisms. Definitions and
// internal wiring inside them are fixture code, not runtime truth —
// PROVIDED nothing outside provides/instantiates them at runtime,
// which the patterns below check separately (module-provider and
// external-use patterns). domain.controller.ts holds an @Optional
// legacy constructor param that is never provided (domain.module.ts
// deliberately omits it) and never called; it is inventoried, and if
// a module ever provides DomainService the module-provider pattern
// fires as runtime.
const FIXTURE_FILES = new Set([
  "apps/api/src/domain/repository.ts",
  "apps/api/src/domain/domain.service.ts",
  "apps/api/src/audit/audit.ts",
]);
const INVENTORY_ONLY_FILES = new Set([
  "apps/api/src/domain/domain.controller.ts",
]);
// UI-preference storage keys: presentation state, not business truth.
// Exact key constants only — a new key/file is a runtime hit.
const UI_PREF_WRITES = new Set([
  "apps/web/src/components/shell/Sidebar.tsx:COLLAPSED_KEY",
  "apps/web/src/lib/theme.ts:MOTION_PREFERENCE_KEY",
]);
// Labelled unsent-text draft mechanism (sessionStorage by default;
// storage="local" opt-in is a separate runtime pattern below).
const DRAFT_FILE = "apps/web/src/components/ui/useLocalDraft.ts";

const PATTERNS = [
  ["inmemory-domain-repo", /\bInMemoryDomainRepository\b/, "in-memory domain repository",
    (f) => (FIXTURE_FILES.has(f) ? "inventory" : "runtime")],
  ["seed-roster-repo", /\bseedRosterRepository\s*\(/, "roster seed constructing repo",
    (f) => (FIXTURE_FILES.has(f) ? "inventory" : "runtime")],
  ["seed-dummy-repo", /\bseedDummyRepository\s*\(/, "dummy seed constructing repo",
    (f) => (FIXTURE_FILES.has(f) ? "inventory" : "runtime")],
  ["inmemory-audit", /\bInMemoryAuditLog\b/, "in-memory audit log",
    (f) => (FIXTURE_FILES.has(f) ? "inventory" : "runtime")],
  ["domain-service-provided", /\bDomainService\b/, "legacy DomainService in a Nest module (runtime provider)",
    (f) => (f.endsWith(".module.ts") ? "runtime" : "skip")],
  // Anchored to a declaration so env-guard strings/comments
  // (packages/db/prisma/seed-demo.ts) no longer false-positive.
  // Canonical env-guarded form: runtime in preview, inventory in
  // real-build mode; ANY other declaration (incl. =true) is runtime
  // in every mode.
  ["demo-seed-on", /^\s*export\s+const\s+DEMO_SEED_ENABLED\s*=/, "web demo seed constant",
    (f, line, m, ctx) => (line.trim() === CANON_SEED_DECL && ctx.realBuild ? "inventory" : "runtime")],
  // Canonical guarded call in data.ts (full exclusion wiring present
  // verbatim): runtime in preview, inventory in real-build mode.
  // Any other call site/form: runtime in every mode.
  ["build-demo-seed", /\bbuildDemoSeed\s*\(/, "web demo seed builder",
    (f, line, m, ctx) => {
      if (/^\s*export\s+function\s+buildDemoSeed\b/.test(line)) return "inventory";
      if (f === DATA_FILE && line.trim() === CANON_PACK && ctx.canonicalDataWiring)
        return ctx.realBuild ? "inventory" : "runtime";
      return "runtime";
    }],
  // Loading the demo-seed module. Type-only import = inventory.
  // The canonical seedOn-guarded require in data.ts is inventory
  // (the buildDemoSeed call above is the counted wiring hit; the
  // require alone loads side-effect-free definitions). A static
  // value import or any non-canonical require = runtime in every
  // mode: R38-A proved a static import ships the demo pack in a
  // real-build client bundle even with the flag on.
  ["demo-seed-load", /(?:\brequire\(\s*["']\.\/demo-seed["']\s*\)|\bfrom\s+["']\.\/demo-seed["'])/, "web demo seed module load",
    (f, line, m, ctx) => {
      if (/^\s*import\s+type\b/.test(line)) return "inventory";
      if (f === DATA_FILE && line.trim() === CANON_REQUIRE && ctx.canonicalDataWiring) return "inventory";
      return "runtime";
    }],
  ["localstorage-write", /\blocalStorage\.setItem\s*\(\s*([A-Za-z_$][\w$]*)?/, "localStorage write",
    (f, line, m) => (UI_PREF_WRITES.has(`${f}:${m[1] ?? ""}`) ? "inventory" : "runtime")],
  // Indirect writes the old grep missed: any other .setItem( in web
  // src (draft/PKCE inventoried by file).
  ["storage-write-indirect", /(?<!localStorage)(?<!sessionStorage)\.setItem\s*\(/, "indirect storage write",
    (f) => (f === DRAFT_FILE || f === "apps/web/src/app/auth/oidc.ts" ? "inventory" : "runtime")],
  ["draft-local-storage", /storage\s*[:=]\s*["']local["']/, "draft persisted to localStorage (survives tab close)",
    () => "runtime"],
];

/** Blank comment-only lines and trailing // comments (quote-aware). */
export function stripComments(src) {
  return src.split("\n").map((line) => {
    const t = line.trim();
    if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) return "";
    let inS = null;
    for (let i = 0; i < line.length - 1; i++) {
      const c = line[i];
      if (inS) { if (c === inS && line[i - 1] !== "\\") inS = null; }
      else if (c === '"' || c === "'" || c === "`") inS = c;
      else if (c === "/" && line[i + 1] === "/") return line.slice(0, i);
    }
    return line;
  }).join("\n");
}

export function classifyFile(rel, src, opts = {}) {
  const stripped = stripComments(src);
  const lines = stripped.split("\n").map((l) => l.trim());
  const ctx = {
    realBuild: opts.realBuild ?? realBuild,
    canonicalDataWiring:
      lines.includes(CANON_REAL_BUILD_DECL) && lines.includes(CANON_SEED_ON) &&
      lines.includes(CANON_REQUIRE) && lines.includes(CANON_PACK),
  };
  const hits = [];
  stripped.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    for (const [id, re, , classify] of PATTERNS) {
      const m = line.match(re);
      if (!m) continue;
      let kind = classify(rel, line, m, ctx);
      if (kind === "skip") continue;
      if (kind === "runtime" && INVENTORY_ONLY_FILES.has(rel) && id !== "domain-service-provided")
        kind = "inventory";
      hits.push({ id, kind, line: i + 1 });
    }
  });
  return hits;
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".next", "dist", ".turbo"].includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

if (process.argv.includes("--self-test")) {
  const cases = [
    ["apps/api/src/domain/repository.ts", "export class InMemoryDomainRepository {}", []],
    ["apps/api/src/domain/x.service.ts", "const r = seedRosterRepository();", ["seed-roster-repo"]],
    ["apps/api/src/domain/domain.module.ts", "providers: [DomainService]", ["domain-service-provided"]],
    ["packages/db/prisma/seed-demo.ts", 'const m = "set DEMO_SEED_ENABLED=true to run";', []],
    ["apps/web/src/lib/demo-seed.ts", "export const DEMO_SEED_ENABLED = true;", ["demo-seed-on"]],
    // R38-A: canonical env-guarded declaration — runtime in preview,
    // inventory only in real-build mode. 4th element = real expected.
    ["apps/web/src/lib/demo-seed.ts", CANON_SEED_DECL, ["demo-seed-on"], []],
    ["apps/web/src/lib/demo-seed.ts", "export const DEMO_SEED_ENABLED = process.env.NODE_ENV !== 'production';", ["demo-seed-on"]],
    ["apps/web/src/lib/data.ts", "// buildDemoSeed mentioned in a comment", []],
    ["apps/web/src/lib/data.ts", "const pack = buildDemoSeed(a, b, c);", ["build-demo-seed"]],
    // R38-A canonical data.ts wiring: counted once (the call) in
    // preview, zero in real-build mode.
    [DATA_FILE, [CANON_REAL_BUILD_DECL, CANON_SEED_ON, CANON_REQUIRE, CANON_PACK].join("\n"),
      ["build-demo-seed"], []],
    // seedOn without the real-build term breaks canonical wiring:
    // the call stays runtime even in real-build mode.
    [DATA_FILE, [CANON_REAL_BUILD_DECL,
      "const seedOn = !process.env.NEXT_PUBLIC_API_BASE_URL?.trim();",
      CANON_REQUIRE, CANON_PACK].join("\n"),
      ["demo-seed-load", "build-demo-seed"]],
    // Static value import ships the pack in real builds: runtime
    // in every mode. Type-only import: inventory.
    [DATA_FILE, 'import { buildDemoSeed } from "./demo-seed";', ["demo-seed-load"]],
    [DATA_FILE, 'import type * as DemoSeedModule from "./demo-seed";', []],
    ["apps/web/src/lib/x.ts", 'const s = require("./demo-seed");', ["demo-seed-load"]],
    ["apps/web/src/lib/theme.ts", "window.localStorage.setItem(MOTION_PREFERENCE_KEY, p);", []],
    ["apps/web/src/lib/x.ts", "window.localStorage.setItem(BUSINESS_KEY, v);", ["localstorage-write"]],
    ["apps/web/src/lib/x.ts", "store.setItem(key, encoded);", ["storage-write-indirect"]],
    ["apps/web/src/components/ui/useLocalDraft.ts", "else store.setItem(key, encoded);", []],
    ["apps/web/src/components/x.tsx", 'useLocalDraft("s", { storage: "local" })', ["draft-local-storage"]],
    ["apps/api/src/audit/audit.ts", "export class InMemoryAuditLog {}", []],
    ["apps/api/src/x.ts", "const log = new InMemoryAuditLog();", ["inmemory-audit"]],
  ];
  let failed = 0;
  for (const [file, src, expected, expectedReal] of cases) {
    for (const [mode, want] of [["preview", expected], ["real", expectedReal ?? expected]]) {
      const got = classifyFile(file, src, { realBuild: mode === "real" })
        .filter((h) => h.kind === "runtime").map((h) => h.id);
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        failed++;
        console.error(`SELF-TEST FAIL [${mode}] ${file}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
      }
    }
  }
  console.log(failed ? `duplicate-truth self-test: FAIL (${failed})` : `duplicate-truth self-test: PASS (${cases.length} cases x preview/real)`);
  process.exit(failed ? 1 : 0);
}

const files = [...walk(join(root, "apps/api/src")), ...walk(join(root, "apps/web/src")), ...walk(join(root, "packages"))];
const runtime = {}; const inventory = {};
for (const f of files) {
  const rel = relative(root, f);
  for (const h of classifyFile(rel, readFileSync(f, "utf8"))) {
    const bucket = h.kind === "runtime" ? runtime : inventory;
    bucket[h.id] ??= {};
    bucket[h.id][rel] = (bucket[h.id][rel] ?? 0) + 1;
  }
}
const total = (b) => Object.values(b).reduce((a, per) => a + Object.values(per).reduce((x, y) => x + y, 0), 0);
for (const [id, , label] of PATTERNS) {
  const per = runtime[id] ?? {};
  console.log(`${id} (${label}): ${Object.values(per).reduce((a, b) => a + b, 0)} RUNTIME hits`);
  for (const [f, c] of Object.entries(per)) console.log(`  ${f}: ${c}`);
}
console.log(`non-runtime inventory (definitions/comments/UI-prefs/drafts, not counted): ${total(inventory)} hits`);
for (const [id, per] of Object.entries(inventory))
  for (const [f, c] of Object.entries(per)) console.log(`  [inventory] ${id} ${f}: ${c}`);

const runtimeTotal = total(runtime);
console.log(`mode: ${realBuild ? "REAL-BUILD (AGENCY_OS_REAL_BUILD) — canonical demo exclusion verified verbatim, not trusted from the flag" : "preview (labelled demo seed counts as runtime)"}`);
if (realBuild && process.env.NEXT_PUBLIC_AGENCY_OS_REAL_BUILD !== "true")
  console.log("NOTE: a real next build also requires NEXT_PUBLIC_AGENCY_OS_REAL_BUILD=true (data.ts fails closed on a mismatched pair); artifact proof is scripts/r26-prod-build-guard.mjs on the built .next.");
if (writeBaseline) {
  writeFileSync(baselinePath, JSON.stringify({
    note: "R37-D/R38-A ratchet baseline (preview mode): RUNTIME duplicate-truth hits only (classifier in r26-duplicate-truth.mjs). Growth/new runtime file fails. Launch gate: AGENCY_OS_REAL_BUILD=true --strict must reach 0 via the verified canonical demo exclusion; preview --strict correctly FAILs on the labelled demo seed.",
    counts: runtime,
  }, null, 2) + "\n");
  console.log(`baseline written (${runtimeTotal} runtime hits)`); process.exit(0);
}
if (strict) {
  if (runtimeTotal) { console.error(`FAIL (strict${realBuild ? ", real-build" : ", preview"}): ${runtimeTotal} RUNTIME duplicate-truth hits — launch requires 0 in real-build mode (AGENCY_OS_REAL_BUILD=true --strict)${realBuild ? "; canonical exclusion form not verified or other runtime truth present" : "; preview demo seed is expected to fail here"}`); process.exit(1); }
  console.log(`PASS (strict${realBuild ? ", real-build" : ""}): runtime duplicate-truth = 0`); process.exit(0);
}
if (!existsSync(baselinePath)) { console.error("FAIL: no baseline — run --write-baseline locally and review the diff"); process.exit(1); }
const base = JSON.parse(readFileSync(baselinePath, "utf8")).counts;
const violations = [];
for (const [id, per] of Object.entries(runtime)) {
  for (const [f, c] of Object.entries(per)) {
    const b = base[id]?.[f] ?? 0;
    if (c > b) violations.push(`${id} ${f}: ${c} > baseline ${b}${b === 0 ? " (NEW runtime file)" : ""}`);
  }
}
if (violations.length) { console.error(`FAIL (ratchet): runtime duplicate truth grew:\n${violations.map((v) => "  " + v).join("\n")}`); process.exit(1); }
console.log(`PASS (ratchet): no growth vs baseline (${runtimeTotal} runtime hits remain${realBuild ? " in real-build mode" : " — labelled preview demo seed, not proof; AGENCY_OS_REAL_BUILD=true --strict must reach 0"}).`);
