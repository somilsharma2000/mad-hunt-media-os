// R26 smoke probe — HONEST harness. Playwright is NOT installed in this
// repo (no dep in any package.json, no browser binary in the VM), so
// rendered role-gate / leak / ask-send checks are NOT-RUN here, printed
// as such, never as pass. What runs: HTTP-level checks against a running
// web app (BASE) — status, noindex, leak-URL responses, not-found
// boundary, and that server HTML does not embed demo money figures.
// When Playwright is added (coordinator: package.json is outside R26-E
// file scope), scripts/r26-playwright-smoke.spec.mjs is the rendered
// suite; this probe then stays as the cheap HTTP layer.
// Exit: 0 HTTP pass (rendered NOT-RUN listed), 1 HTTP fail,
// 2 NOT-RUN (BASE unreachable). --require-rendered turns the rendered
// NOT-RUN into exit 2 (launch gate: rendered proof is mandatory).
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = (process.env.BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
const requireRendered = process.argv.includes("--require-rendered");
const playwrightInstalled = ["node_modules/playwright", "node_modules/@playwright/test",
  "apps/web/node_modules/@playwright/test"].some((p) => existsSync(join(root, p)));

const NOT_RUN = [
  "rendered role gate (client cannot see Finance/Integrations/Settings sections)",
  "rendered leak URLs (?role=client&section=finance etc. show refusal, zero other-client data)",
  "ask-send honesty (Tickets ask: server-ack only, failure keeps draft + honest error, no fake sent)",
  "console errors / overflow 390+1440 / 44px targets (rendered)",
];
let failures = 0;
const check = (name, ok, detail) => { console.log(`${ok ? "PASS" : "FAIL"} ${name} — ${detail}`); if (!ok) failures++; };

async function get(path) {
  const res = await fetch(`${BASE}${path}`, { redirect: "manual" });
  return { status: res.status, headers: res.headers, body: await res.text() };
}
try {
  const home = await get("/");
  check("home responds <500", home.status < 500, `status ${home.status}`);
  check("noindex (header or meta)", /noindex/i.test(home.headers.get("x-robots-tag") || "") ||
    /name="robots"[^>]*noindex/i.test(home.body), "preview must stay unindexed");
  // Leak URLs must at least not 500 / not server-render money. Rendered
  // refusal is NOT-RUN below — client-rendered app, HTML proves little.
  for (const u of ["/?role=client&section=finance", "/?role=client&section=integrations",
    "/?role=team&section=finance", "/?role=admin&section=finance"]) {
    const r = await get(u);
    check(`leak URL ${u} no 5xx`, r.status < 500, `status ${r.status} (rendered check NOT-RUN)`);
    check(`leak URL ${u} server HTML has no ₹ figures`, !/₹\s?[\d,]{4,}/.test(r.body), "SSR leak check only");
  }
  const nf = await get("/r26-definitely-not-a-page");
  check("unknown route 404 + boundary copy", nf.status === 404 && /does not exist/i.test(nf.body), `status ${nf.status}`);
} catch (err) {
  console.log(`NOT-RUN: BASE ${BASE} unreachable (${err?.cause?.code || err.message}). Start the web app first; this is not a pass.`);
  process.exit(2);
}
console.log(`playwright installed: ${playwrightInstalled ? "yes — run scripts/r26-playwright-smoke.spec.mjs" : "NO (no dep, no browser binary)"}`);
for (const n of NOT_RUN) console.log(`NOT-RUN ${n}`);
if (failures) { console.error(`FAIL: ${failures} HTTP checks failed`); process.exit(1); }
if (requireRendered) { console.error("NOT-RUN (launch gate): rendered smoke required but Playwright unavailable"); process.exit(2); }
console.log("PASS (HTTP layer only). Rendered smoke NOT-RUN — do not quote as e2e proof.");
