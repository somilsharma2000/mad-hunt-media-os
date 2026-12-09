// R37-D CSP flip-consistency gate (F-357 residual).
//
// The nonce flip is a THREE-part change that must land atomically:
//   1. apps/web/src/app/layout.tsx exports dynamic = "force-dynamic"
//   2. CSP_NONCE_MODE=1 in the deployed env
//   3. CSP_DYNAMIC_RENDERING=1 in the deployed env
// Any partial state is either useless or breaking:
//   - both env keys, static layout  -> nonce CSP on unnonced HTML,
//     hydration BLOCKED (browser-proven R35-B: 19 violations)
//   - force-dynamic, no env keys    -> every route server-rendered
//     (caching/perf cost) for zero CSP benefit
//   - CSP_NONCE_MODE=1 alone        -> report-only staging (safe,
//     blocks nothing) — allowed, labelled
// This gate reads committed config (workflows, compose, env example,
// next.config) + layout source and fails on an inconsistent
// committed state. It cannot see Vercel/host env — the deployed-env
// half remains an operator checklist item (docs/CSP-F357-DECISION.md).
// Current committed state: static (no dynamic, no keys) = PASS with
// the unsafe-inline residual stated, NOT a claim F-357 is closed.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function evaluateCspState({ layoutDynamic, nonceMode, dynamicAck }) {
  if (nonceMode && dynamicAck && !layoutDynamic)
    return { state: "BROKEN", ok: false, msg: "both CSP env keys set but layout is static — nonce CSP would block hydration (R35-B browser-proven). Add force-dynamic or unset the keys." };
  if (layoutDynamic && !(nonceMode && dynamicAck))
    return { state: "HALF-FLIP", ok: false, msg: "layout is force-dynamic but CSP env keys are not both set in committed config — paying dynamic-rendering cost with no CSP benefit, or deployed env diverges from committed config. Complete the flip or revert layout." };
  if (layoutDynamic && nonceMode && dynamicAck)
    return { state: "nonce", ok: true, msg: "nonce CSP flip complete in committed config. Still requires deployed-env keys + post-flip csp-proof/browser proof on the served build." };
  if (nonceMode && !dynamicAck)
    return { state: "report-only", ok: true, msg: "CSP_NONCE_MODE=1 alone = report-only staging; enforced policy stays static unsafe-inline. Blocks nothing." };
  return { state: "static", ok: true, msg: "static prerender, enforced script-src 'unsafe-inline' — F-357 residual OPEN (injected inline script executes, R35-B). Flip per docs/CSP-F357-DECISION.md before real tokens." };
}

if (process.argv.includes("--self-test")) {
  const cases = [
    [{ layoutDynamic: false, nonceMode: false, dynamicAck: false }, "static", true],
    [{ layoutDynamic: false, nonceMode: true, dynamicAck: false }, "report-only", true],
    [{ layoutDynamic: false, nonceMode: true, dynamicAck: true }, "BROKEN", false],
    [{ layoutDynamic: true, nonceMode: false, dynamicAck: false }, "HALF-FLIP", false],
    [{ layoutDynamic: true, nonceMode: true, dynamicAck: true }, "nonce", true],
  ];
  let failed = 0;
  for (const [input, state, ok] of cases) {
    const r = evaluateCspState(input);
    if (r.state !== state || r.ok !== ok) { failed++; console.error(`SELF-TEST FAIL ${JSON.stringify(input)} -> ${r.state}/${r.ok}`); }
  }
  console.log(failed ? `csp-flip-gate self-test: FAIL (${failed})` : `csp-flip-gate self-test: PASS (${cases.length} cases)`);
  process.exit(failed ? 1 : 0);
}

const layout = readFileSync(join(root, "apps/web/src/app/layout.tsx"), "utf8");
const layoutDynamic = /export\s+const\s+dynamic\s*=\s*["']force-dynamic["']/.test(layout);

let configText = "";
const configFiles = ["docker-compose.yml", ".env.example", "apps/web/next.config.ts"];
for (const rel of configFiles) {
  const p = join(root, rel);
  if (existsSync(p)) configText += readFileSync(p, "utf8") + "\n";
}
const wfDir = join(root, ".github/workflows");
if (existsSync(wfDir))
  for (const e of readdirSync(wfDir))
    if (/\.ya?ml$/.test(e)) configText += readFileSync(join(wfDir, e), "utf8") + "\n";
// Committed config only; comment mentions (next.config header) must
// not count as set keys — require an assignment shape.
const keySet = (name) =>
  new RegExp(`^\\s*(?:export\\s+)?${name}\\s*[:=]\\s*["']?1["']?\\s*(?:#.*)?$`, "m").test(configText);

const r = evaluateCspState({
  layoutDynamic,
  nonceMode: keySet("CSP_NONCE_MODE"),
  dynamicAck: keySet("CSP_DYNAMIC_RENDERING"),
});
console.log(`csp-flip-gate: state=${r.state} layoutDynamic=${layoutDynamic} — ${r.msg}`);
if (!r.ok) { console.error("FAIL (csp-flip-gate): inconsistent CSP flip state"); process.exit(1); }
console.log("PASS (csp-flip-gate): committed CSP state is consistent (deployed env not visible to this gate).");
