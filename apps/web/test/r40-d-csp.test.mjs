// R40-D — CSP flip prep pins (F-357 residual, still OPEN in static
// default). Guards: hardened flip gate agrees with committed state,
// served-proof route list cannot drift from page.tsx files, nonce
// mode never carries script 'unsafe-inline' while style residual
// stays honestly present, PKCE/BFF residual stays documented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { buildCsp, resolveCspMode } from "../src/lib/csp.ts";
import { ROUTES, checkRoute } from "../scripts/r40-d-csp-served-proof.mjs";
import {
  evaluateCspState,
  keySetIn,
  currentCspState,
} from "../../../scripts/r40-d-csp-flip-gate.mjs";

test("flip gate matrix: only atomic flip reaches nonce", () => {
  const s = (o) => evaluateCspState(o).state;
  assert.equal(s({ layoutDynamic: false, nonceMode: false, dynamicAck: false }), "static");
  assert.equal(s({ layoutDynamic: false, nonceMode: true, dynamicAck: false }), "report-only");
  assert.equal(s({ layoutDynamic: false, nonceMode: true, dynamicAck: true }), "BROKEN");
  assert.equal(s({ layoutDynamic: true, nonceMode: false, dynamicAck: false }), "HALF-FLIP");
  assert.equal(s({ layoutDynamic: true, nonceMode: true, dynamicAck: true }), "nonce");
  assert.equal(
    s({ layoutDynamic: false, partialDynamic: true, nonceMode: true, dynamicAck: true }),
    "PARTIAL-DYNAMIC",
  );
  // Every non-nonce state message must not claim closure.
  for (const o of [
    { layoutDynamic: false, nonceMode: false, dynamicAck: false },
    { layoutDynamic: false, nonceMode: true, dynamicAck: false },
  ]) assert.match(evaluateCspState(o).msg, /OPEN|Blocks nothing/);
});

test("gate key scan: assignments count, comments/near-misses do not", () => {
  assert.equal(keySetIn("CSP_NONCE_MODE=1\n", "CSP_NONCE_MODE"), true);
  assert.equal(keySetIn('  "CSP_NONCE_MODE": "1",\n', "CSP_NONCE_MODE"), true);
  assert.equal(keySetIn("# CSP_NONCE_MODE=1\n", "CSP_NONCE_MODE"), false);
  assert.equal(keySetIn("// CSP_NONCE_MODE=1\n", "CSP_NONCE_MODE"), false);
  assert.equal(keySetIn("CSP_NONCE_MODE=true\n", "CSP_NONCE_MODE"), false);
});

test("committed repo state is consistent (whatever mode coordinator left)", () => {
  const r = currentCspState();
  assert.equal(r.ok, true, `${r.state}: ${r.msg}`);
  // Middleware mode resolution must agree with the gate's key reading
  // when both keys are committed; static/report-only stay safe.
  const envMode = resolveCspMode({
    CSP_NONCE_MODE: r.nonceMode ? "1" : undefined,
    CSP_DYNAMIC_RENDERING: r.dynamicAck ? "1" : undefined,
  });
  if (r.state === "nonce") assert.equal(envMode, "nonce");
  if (r.state === "static") assert.equal(envMode, "static");
});

test("served-proof ROUTES match page.tsx files on disk (drift guard)", () => {
  const appDir = new URL("../src/app/", import.meta.url).pathname;
  const found = [];
  const walk = (dir, prefix) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        // Route groups (name) do not add a URL segment.
        const seg = /^\(.*\)$/.test(e.name) ? prefix : `${prefix}/${e.name}`;
        walk(join(dir, e.name), seg);
      } else if (e.name === "page.tsx") {
        found.push(prefix === "" ? "/" : prefix);
      }
    }
  };
  walk(appDir, "");
  assert.deepEqual([...ROUTES].sort(), found.sort());
});

test("nonce policy: no script unsafe-inline; style residual stays labelled", () => {
  const policy = buildCsp({ nonce: "dGVzdG5vbmNlMTIzNDU2Nzg=" });
  const scriptSrc = policy.split("; ").find((d) => d.startsWith("script-src "));
  assert.doesNotMatch(scriptSrc, /unsafe-inline/);
  assert.match(scriptSrc, /strict-dynamic/);
  // Honesty pin: style-src unsafe-inline is a known residual in
  // every mode — if it is ever removed, update docs/report claims.
  assert.match(policy, /style-src 'self' 'unsafe-inline'/);
  const staticPolicy = buildCsp({});
  assert.match(staticPolicy, /script-src 'self' 'unsafe-inline'/);
});

test("checkRoute catches both-keys-on-static (unnonced scripts)", () => {
  const headers = new Headers({
    "content-security-policy":
      "script-src 'self' 'nonce-abc123abc123abc123' 'strict-dynamic'; style-src 'self' 'unsafe-inline'",
    "x-csp-mode": "nonce",
  });
  const html =
    "<title>Mad Hunt Media OS</title><script>self.__next_f=[]</script>" +
    '<script src="/_next/static/chunk.js"></script>';
  const r = checkRoute({ route: "/", expected: "nonce", status: 200, headers, html });
  assert.ok(r.fail.length >= 2, JSON.stringify(r.fail));
  assert.equal(r.styleUnsafeInline, true);
});

test("PKCE/BFF residual remains documented where tokens are handled", () => {
  const oidc = readFileSync(new URL("../src/app/auth/oidc.ts", import.meta.url), "utf8");
  assert.match(oidc, /sessionStorage/);
  assert.match(oidc, /BFF/);
  const csp = readFileSync(new URL("../src/lib/csp.ts", import.meta.url), "utf8");
  assert.match(csp, /PKCE verifier remains in/);
});
