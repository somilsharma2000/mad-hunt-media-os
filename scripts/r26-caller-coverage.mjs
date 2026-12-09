// R26 caller-coverage gate (synthesis fix-order 4: "138/138 accounted:
// caller or disabled-with-reason"). Every Nest route must be accounted:
//   caller          literal /api/... path found in apps/web/src
//   external        declared in scripts/r26-route-accounting.json
//                   (webhook / IdP / probe callers, with reason)
//   disabled        declared there with a reason (UI must not offer it)
//   test-only       only tests/scripts reference it — NOT a product caller
//   UNACCOUNTED     none of the above
// Default = ratchet: FAIL if UNACCOUNTED/test-only grows beyond the
// committed baseline list (new dead route cannot land silently), PASS
// with the debt printed. --strict (launch gate): FAIL unless every
// route is caller/external/disabled. --write-baseline regenerates the
// baseline (local only; refused in CI). Never edit baseline to hide a
// route you just added — wire it or disable it with a reason.
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = join(root, "scripts/r26-route-accounting.json");
const strict = process.argv.includes("--strict");
const writeBaseline = process.argv.includes("--write-baseline");
if (writeBaseline && process.env.CI) { console.error("refusing --write-baseline in CI"); process.exit(1); }

function walk(dir, exts, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".next" || e.name === "dist") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, exts, out);
    else if (exts.some((x) => e.name.endsWith(x))) out.push(p);
  }
  return out;
}
const readAll = (files) => files.map((f) => readFileSync(f, "utf8")).join("\n");

// --- routes from controllers ---
const routes = [];
for (const file of walk(join(root, "apps/api/src"), [".controller.ts"])) {
  const src = readFileSync(file, "utf8");
  const prefix = (src.match(/@Controller\(\s*["']([^"']*)["']\s*\)/) || [undefined, ""])[1];
  for (const m of src.matchAll(/@(Get|Post|Patch|Put|Delete)\(\s*(?:["']([^"']*)["'])?\s*\)/g)) {
    const path = ["/api", prefix, m[2] || ""].filter(Boolean).join("/").replace(/\/+/g, "/");
    routes.push({ key: `${m[1].toUpperCase()} ${path}`, path });
  }
}
routes.sort((a, b) => a.key.localeCompare(b.key));
const dupes = routes.filter((r, i) => i && routes[i - 1].key === r.key);
if (dupes.length) console.log(`WARNING duplicate route registrations: ${[...new Set(dupes.map((d) => d.key))].join(", ")}`);

const webSrc = readAll(walk(join(root, "apps/web/src"), [".ts", ".tsx"]));
const testSrc = readAll([
  ...walk(join(root, "apps/api/test"), [".ts"]),
  ...walk(join(root, "apps/web/test"), [".mjs"]),
  ...walk(join(root, "scripts"), [".mjs"]).filter((f) => !f.includes("r26-")),
]);
const manifest = existsSync(manifestPath)
  ? JSON.parse(readFileSync(manifestPath, "utf8"))
  : { external: {}, disabled: {}, baselineUnaccounted: [] };

// Route -> regex over caller source: :param = one segment / template expr.
// R29-C: terminator must end the path (quote/backtick or ?query). A "/"
// or "${" after the final segment is a SUB-path caller (e.g.
// POST /workflows/leads/:id/proposals must not account for
// POST /workflows/leads, replay must not account for outbox enqueue).
function callerRegex(path) {
  const parts = path.split("/").map((seg) =>
    seg.startsWith(":") ? "(?:[^/\"'`\\s]+|\\$\\{[^}]+\\})" : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`["'\`}]${parts.join("/")}(?:["'\`?])`); // } = ${API_BASE}/api/... template caller
}

// Method-aware web call sites: apiGet/apiPost/...("path") plus generic
// fetch. A GET literal must never account for the POST route (R26 fix:
// method-blind matching inflated caller count).
function webHasCaller(method, path) {
  const helper = { GET: "apiGet", POST: "apiPost", PATCH: "apiPatch", PUT: "apiPut", DELETE: "apiDelete" }[method];
  const re = callerRegex(path);
  for (const m of webSrc.matchAll(new RegExp(`${helper}(?:<[^>]*>)?\\(\\s*`, "g"))) {
    if (re.test(webSrc.slice(m.index + m[0].length - 1, m.index + m[0].length + path.length + 80))) return true;
  }
  // Raw fetch with explicit method near the path literal.
  for (const m of webSrc.matchAll(/fetch\(\s*/g)) {
    const window = webSrc.slice(m.index, m.index + 400);
    if (re.test(window) && new RegExp(`method:\\s*["']${method}["']`).test(window)) return true;
    if (method === "GET" && re.test(window) && !/method:/.test(window)) return true;
  }
  return false;
}

const buckets = { caller: [], external: [], disabled: [], testOnly: [], unaccounted: [] };
for (const r of routes) {
  const method = r.key.split(" ")[0];
  if (manifest.external[r.key]) buckets.external.push(r.key);
  else if (manifest.disabled[r.key]) buckets.disabled.push(r.key);
  else if (webHasCaller(method, r.path)) buckets.caller.push(r.key);
  else if (callerRegex(r.path).test(testSrc) || testSrc.includes(r.path.replace(/:[^/]+/g, ""))) buckets.testOnly.push(r.key);
  else buckets.unaccounted.push(r.key);
}
const debt = [...buckets.testOnly, ...buckets.unaccounted].sort();

console.log(`caller-coverage: ${routes.length} routes | caller ${buckets.caller.length} | external ${buckets.external.length} | disabled ${buckets.disabled.length} | test-only ${buckets.testOnly.length} | UNACCOUNTED ${buckets.unaccounted.length}`);
for (const k of buckets.caller) console.log(`  caller      ${k}`);
for (const k of buckets.external) console.log(`  external    ${k} — ${manifest.external[k]}`);
for (const k of buckets.disabled) console.log(`  disabled    ${k} — ${manifest.disabled[k]}`);

if (writeBaseline) {
  manifest.baselineUnaccounted = debt;
  manifest.baselineNote = "R26 ratchet baseline: test-only+unaccounted routes at generation. Shrink only by wiring/disabling; growth fails the gate. --strict is the launch gate.";
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`baseline written: ${debt.length} debt routes`);
  process.exit(0);
}
if (strict) {
  if (debt.length) { console.error(`FAIL (strict): ${debt.length} routes without product caller/disabled-reason:\n${debt.map((d) => "  " + d).join("\n")}`); process.exit(1); }
  console.log("PASS (strict): every route accounted"); process.exit(0);
}
const baseline = new Set(manifest.baselineUnaccounted || []);
const grown = debt.filter((d) => !baseline.has(d));
const shrunk = [...baseline].filter((d) => !debt.includes(d));
if (shrunk.length) console.log(`ratchet improved: ${shrunk.length} baseline routes now accounted — regenerate baseline to lock in:\n${shrunk.map((d) => "  " + d).join("\n")}`);
if (grown.length) { console.error(`FAIL (ratchet): ${grown.length} NEW unaccounted/test-only routes:\n${grown.map((d) => "  " + d).join("\n")}\nWire a web caller, or declare external/disabled with reason in scripts/r26-route-accounting.json.`); process.exit(1); }
console.log(`PASS (ratchet): debt ${debt.length} <= baseline ${baseline.size}. This is NOT launch proof — --strict must pass before real clients.`);
