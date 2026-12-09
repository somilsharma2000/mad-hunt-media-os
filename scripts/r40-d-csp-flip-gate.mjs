// R40-D CSP flip-prep gate (F-357 residual) — hardened successor
// candidate for scripts/r37-csp-flip-gate.mjs. Coordinator may swap
// the CI/gates invocation to this file; until then both must agree
// on the committed state (pinned by apps/web/test/r40-d-csp.test.mjs
// importing evaluateCspState from here and re-deriving the state).
//
// The nonce flip is THREE atomic parts (docs/CSP-F357-DECISION.md):
//   1. apps/web/src/app/layout.tsx: export const dynamic =
//      "force-dynamic" (root layout — per-route page exports do NOT
//      count: a new static route would silently break under nonce
//      CSP, so partial dynamic is a failing state here)
//   2. CSP_NONCE_MODE=1 in the deployed env
//   3. CSP_DYNAMIC_RENDERING=1 in the deployed env
// R37 gate gaps closed here:
//   - committed-config scan widened: vercel.json (root + apps/web),
//     turbo.json, package.json files, apps/web/.env.example — a flip
//     armed in any of those was invisible to the R37 scan
//   - JSON assignment shape ("CSP_NONCE_MODE": "1") recognised
//   - partial force-dynamic (some page/layout, not root layout)
//     fails instead of passing as "static"
//   - force-static / other dynamic values in root layout reported
// Still cannot see Vercel/host env: deployed-env half remains the
// operator checklist + post-flip served proof
// (apps/web/scripts/r40-d-csp-served-proof.mjs). A PASS in static
// state is consistency only — F-357 stays OPEN while enforced
// script-src carries 'unsafe-inline'.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function evaluateCspState({
  layoutDynamic,
  partialDynamic = false,
  nonceMode,
  dynamicAck,
}) {
  if (partialDynamic && !layoutDynamic)
    return { state: "PARTIAL-DYNAMIC", ok: false, msg: "force-dynamic found on a non-root segment but root layout is static — nonce CSP would break the remaining static routes, and new routes default static. Put force-dynamic on the root layout (atomic flip) or remove the partial exports." };
  if (nonceMode && dynamicAck && !layoutDynamic)
    return { state: "BROKEN", ok: false, msg: "both CSP env keys set but layout is static — nonce CSP would block hydration (R35-B browser-proven). Add force-dynamic or unset the keys." };
  if (layoutDynamic && !(nonceMode && dynamicAck))
    return { state: "HALF-FLIP", ok: false, msg: "layout is force-dynamic but CSP env keys are not both set in committed config — paying dynamic-rendering cost with no CSP benefit, or deployed env diverges from committed config. Complete the flip or revert layout." };
  if (layoutDynamic && nonceMode && dynamicAck)
    return { state: "nonce", ok: true, msg: "nonce CSP flip complete in committed config. Still requires deployed-env keys + post-flip served proof (r40-d-csp-served-proof + csp-browser-proof, mode nonce) before F-357 may be called closed; style-src 'unsafe-inline' + PKCE/BFF residuals remain." };
  if (nonceMode && !dynamicAck)
    return { state: "report-only", ok: true, msg: "CSP_NONCE_MODE=1 alone = report-only staging; enforced policy stays static unsafe-inline. Blocks nothing." };
  return { state: "static", ok: true, msg: "static prerender, enforced script-src 'unsafe-inline' — F-357 residual OPEN (injected inline script executes, R35-B). Flip per docs/CSP-F357-DECISION.md before real tokens." };
}

/** True when committed config text assigns NAME the value 1.
 *  Shapes: NAME=1, NAME: 1, NAME: "1", "NAME": "1", export NAME=1.
 *  Comment mentions must not count: lines whose first non-space
 *  characters are #, // or * never match (the name must be at line
 *  start, optionally quoted/export-prefixed). */
export function keySetIn(configText, name) {
  const re = new RegExp(
    `^\\s*(?:export\\s+)?"?${name}"?\\s*[:=]\\s*["']?1["']?\\s*[,}]?\\s*(?:#.*)?$`,
    "m",
  );
  return re.test(configText);
}

export const CONFIG_FILES = [
  "docker-compose.yml",
  ".env.example",
  "apps/web/.env.example",
  "apps/web/next.config.ts",
  "vercel.json",
  "apps/web/vercel.json",
  "turbo.json",
  "package.json",
  "apps/web/package.json",
];

function readCommittedConfig(baseRoot) {
  let text = "";
  for (const rel of CONFIG_FILES) {
    const p = join(baseRoot, rel);
    if (existsSync(p)) text += readFileSync(p, "utf8") + "\n";
  }
  const wfDir = join(baseRoot, ".github/workflows");
  if (existsSync(wfDir))
    for (const e of readdirSync(wfDir))
      if (/\.ya?ml$/.test(e)) text += readFileSync(join(wfDir, e), "utf8") + "\n";
  return text;
}

const DYNAMIC_EXPORT =
  /export\s+const\s+dynamic\s*=\s*["']([^"']+)["']/;

function scanSegments(baseRoot) {
  const appDir = join(baseRoot, "apps/web/src/app");
  const rootLayout = readFileSync(join(appDir, "layout.tsx"), "utf8");
  const rootValue = DYNAMIC_EXPORT.exec(rootLayout)?.[1] ?? null;
  let partialDynamic = false;
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/^(page|layout)\.tsx$/.test(e.name) && p !== join(appDir, "layout.tsx")) {
        const v = DYNAMIC_EXPORT.exec(readFileSync(p, "utf8"))?.[1];
        if (v === "force-dynamic") partialDynamic = true;
      }
    }
  };
  walk(appDir);
  return { rootValue, layoutDynamic: rootValue === "force-dynamic", partialDynamic };
}

export function currentCspState(baseRoot = root) {
  const { rootValue, layoutDynamic, partialDynamic } = scanSegments(baseRoot);
  const configText = readCommittedConfig(baseRoot);
  const input = {
    layoutDynamic,
    partialDynamic,
    nonceMode: keySetIn(configText, "CSP_NONCE_MODE"),
    dynamicAck: keySetIn(configText, "CSP_DYNAMIC_RENDERING"),
  };
  return { ...evaluateCspState(input), ...input, rootDynamicValue: rootValue };
}

function selfTest() {
  const cases = [
    [{ layoutDynamic: false, nonceMode: false, dynamicAck: false }, "static", true],
    [{ layoutDynamic: false, nonceMode: true, dynamicAck: false }, "report-only", true],
    [{ layoutDynamic: false, nonceMode: true, dynamicAck: true }, "BROKEN", false],
    [{ layoutDynamic: true, nonceMode: false, dynamicAck: false }, "HALF-FLIP", false],
    [{ layoutDynamic: true, nonceMode: true, dynamicAck: true }, "nonce", true],
    [{ layoutDynamic: false, partialDynamic: true, nonceMode: false, dynamicAck: false }, "PARTIAL-DYNAMIC", false],
    [{ layoutDynamic: false, partialDynamic: true, nonceMode: true, dynamicAck: true }, "PARTIAL-DYNAMIC", false],
    [{ layoutDynamic: true, partialDynamic: true, nonceMode: true, dynamicAck: true }, "nonce", true],
  ];
  const keyCases = [
    ["CSP_NONCE_MODE=1\n", true],
    ["CSP_NONCE_MODE: \"1\"\n", true],
    ['  "CSP_NONCE_MODE": "1",\n', true],
    ["export CSP_NONCE_MODE=1\n", true],
    ["# CSP_NONCE_MODE=1\n", false],
    ["// CSP_NONCE_MODE=1 + CSP_DYNAMIC_RENDERING=1\n", false],
    ["CSP_NONCE_MODE=0\n", false],
    ["CSP_NONCE_MODE=true\n", false],
    ["XCSP_NONCE_MODE=1\n", false],
  ];
  let failed = 0;
  for (const [input, state, ok] of cases) {
    const r = evaluateCspState(input);
    if (r.state !== state || r.ok !== ok) { failed++; console.error(`SELF-TEST FAIL ${JSON.stringify(input)} -> ${r.state}/${r.ok}`); }
  }
  for (const [text, want] of keyCases) {
    if (keySetIn(text, "CSP_NONCE_MODE") !== want) { failed++; console.error(`SELF-TEST FAIL keySet ${JSON.stringify(text)} want ${want}`); }
  }
  const total = cases.length + keyCases.length;
  console.log(failed ? `r40-d-csp-flip-gate self-test: FAIL (${failed}/${total})` : `r40-d-csp-flip-gate self-test: PASS (${total} cases)`);
  return failed ? 1 : 0;
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  if (process.argv.includes("--self-test")) process.exit(selfTest());
  const r = currentCspState();
  console.log(
    `r40-d-csp-flip-gate: state=${r.state} layoutDynamic=${r.layoutDynamic}` +
      ` partialDynamic=${r.partialDynamic} nonceKey=${r.nonceMode} dynamicAckKey=${r.dynamicAck}` +
      ` rootDynamicValue=${r.rootDynamicValue ?? "unset"} — ${r.msg}`,
  );
  if (!r.ok) { console.error("FAIL (r40-d-csp-flip-gate): inconsistent CSP flip state"); process.exit(1); }
  console.log("PASS (r40-d-csp-flip-gate): committed CSP state is consistent (deployed env not visible to this gate; PASS != F-357 closed).");
}
