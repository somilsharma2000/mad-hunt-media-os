// scripts/guard-switcher.mjs
// CI guard: the demo role switcher must never ship in a real build (F-125/F-173).
// The demo switcher lived ONLY in apps/web/src/components/demo/ (demo-only
// module) and was DELETED in run9 (F-274 — orphan file with a dead Vendor
// button, imported by nothing). This guard now protects against its
// re-introduction: it fails the build if:
//  (a) any production (non-demo) source imports the demo switcher, or
//  (b) a "Vendor" entry exists in any switcher allowlist outside the demo module, or
//  (b2) any "vendor" token appears in comment-stripped WEB-APP code at all
//      (F-299, run9 round 2 — rule (b) used to require the file to ALSO
//      mention RoleSwitcher, so a Vendor entry in a file with no switcher
//      mention passed: a standalone Vendor section file slipped through),
//  (c) the demo module is imported from a server component / API route.
// Behavioural, not nominal: it checks import edges, not filenames alone.
// Rule (b)/(b2) match code only: comments are stripped before the Vendor
// check, because the no-Vendor rule is DOCUMENTED in comments ("Vendor is
// deliberately ABSENT") and the old comment-blind regex flagged those very
// comments as violations — the guard failed on clean HEAD (run8) with three
// false positives and CI was red because of it (fixed run9). A real Vendor
// entry (a "vendor" string in an allowlist, a Vendor tab/button in JSX)
// survives comment-stripping and still fails.
//
// LIMITATION (Run16 Loop4 Y1, run16/28 §6.4): rules (a)-(c) do NOT catch
// the current in-app role self-selection (RoleGate in app/page.tsx +
// RoleSwitchPanel in components/shell/RoleSwitcher.tsx) — anyone past
// the SSO gate can pick Super Admin in the preview. This guard now
// detects that self-selection and says so. Default mode is the
// founder-preview state: self-selection = loud WARNING, exit 0. A
// real/production build MUST run with AGENCY_OS_REAL_BUILD=true, which
// makes self-selection a hard FAIL. Until real Keycloak login lands,
// strict mode is expected to fail; that is the correct signal.
//
// SCOPE NOTE (F-299): rule (b2) scans ONLY apps/web/src — the shipped
// frontend. The backend (apps/api) legitimately HAS a Vendor role
// (vendor-projection.ts F-172, Keycloak CLIENT/VENDOR guard, specialist
// dashboards), so a tree-wide bare "vendor" rule would false-positive on
// the whole API. The web app has no legitimate Vendor in code at all: the
// only permitted mentions are documentation comments (stripped before the
// check) and this guard file itself (not scanned). If a web file ever needs
// a legitimate "vendor" token in code, add it to ALLOWED_VENDOR_CODE
// explicitly — never widen the rule silently.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const DEMO_DIR = join(ROOT, "apps/web/src/components/demo");
const WEB_SRC = join(ROOT, "apps/web/src");
const failures = [];

// Files under apps/web/src permitted to mention "vendor" in CODE (not
// comments — comments are stripped before the check and never count),
// as repo-relative paths, e.g. "apps/web/src/lib/vendor-names.ts".
// Empty today: no web file has a legitimate code-level vendor token.
// Add a file here only with a comment stating why it is legitimate.
const ALLOWED_VENDOR_CODE = new Set([
  // R29-C: AdminWorkflowPanel member create/role forms must offer the
  // backend VENDOR role (per-task only, no tenant scope) — this is an
  // admin provisioning option, not a demo switcher entry.
  "apps/web/src/components/operations/AdminWorkflowPanel.tsx",
]);

// Build output / dependency trees are not source: node_modules and .next
// both contain the word "vendor" (third-party code), and scanning them
// would false-positive any bare-vendor rule. Skip them in the walk.
const SKIP_DIRS = new Set(["node_modules", ".next", "dist", ".turbo", "coverage", ".git"]);

// Strip /* */ block comments and // line comments, preserving string
// literals (so a URL inside a string is not mangled).
function stripComments(text) {
  const withoutBlocks = text.replace(/\/\*[\s\S]*?\*\//g, "");
  return withoutBlocks.replace(
    /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\/\/.*/g,
    (_m, str) => str ?? "",
  );
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(entry)) continue;
      out.push(...walk(p));
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry)) out.push(p);
  }
  return out;
}

const isInDemo = (p) => p.startsWith(DEMO_DIR);

const selfSelectionFiles = [];
for (const file of walk(join(ROOT, "apps"))) {
  if (isInDemo(file)) continue;
  const text = readFileSync(file, "utf8");
  if (/from\s+['"][^'"]*components\/demo\//.test(text)) {
    failures.push(`${relative(ROOT, file)} imports from the demo-only module.`);
  }
  // Rule (b) runs on comment-stripped code: a Vendor mention in a comment
  // (e.g. "Vendor is deliberately ABSENT") is documentation, not an entry.
  const code = stripComments(text);
  if (/role-switcher|RoleSwitcher/.test(code) && /vendor/i.test(code)) {
    failures.push(`${relative(ROOT, file)} mentions a Vendor entry near a role switcher outside the demo module.`);
  }
  // Rule (b2) — F-299: the web app has NO legitimate Vendor in code, so
  // ANY "vendor" token in comment-stripped web source fails, whether or
  // not the file mentions RoleSwitcher. A standalone Vendor section file
  // (the old gap: { id: "vendor", label: "Vendor" } with no switcher
  // import) is caught here. Backend files are NOT covered by (b2) — the
  // API legitimately has a Vendor role; see the SCOPE NOTE above.
  // Files on ALLOWED_VENDOR_CODE are exempt (none today).
  if (file.startsWith(WEB_SRC) && !ALLOWED_VENDOR_CODE.has(relative(ROOT, file)) && /vendor/i.test(code)) {
    failures.push(`${relative(ROOT, file)} mentions "vendor" in web-app code outside the demo module (F-299 — the web app has no Vendor role; if this is legitimate, add the file to ALLOWED_VENDOR_CODE with a reason).`);
  }
  // Self-selection detection (see LIMITATION above): role-picker UI in
  // shipped web code, comments stripped so documentation never counts.
  if (file.startsWith(WEB_SRC) && /\bRoleGate\b|\bRoleSwitchPanel\b/.test(code)) {
    selfSelectionFiles.push(relative(ROOT, file));
  }
}
if (selfSelectionFiles.length > 0 && process.env.AGENCY_OS_REAL_BUILD === "true") {
  failures.push(`in-app role self-selection present in a real build (AGENCY_OS_REAL_BUILD=true): ${selfSelectionFiles.join(", ")}. Real login must replace the role picker before any real release.`);
}

if (failures.length > 0) {
  console.error("guard-switcher: FAIL");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
if (selfSelectionFiles.length > 0) {
  console.log(`guard-switcher: WARNING — in-app role self-selection present (${selfSelectionFiles.join(", ")}): preview only, anyone past SSO can pick a role. This is NOT a real build; re-run with AGENCY_OS_REAL_BUILD=true to hard-fail on it.`);
  console.log("guard-switcher: PASS (preview mode) — no demo-module import, no Vendor entry; self-selection present as warned above.");
} else {
  console.log("guard-switcher: PASS — no production code imports the demo switcher, no role self-selection.");
}
