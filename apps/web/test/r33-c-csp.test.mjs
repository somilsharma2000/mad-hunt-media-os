// R33-C — web CSP surface reduction (R32-E S1 / F-357). Static
// prerender keeps script-src 'unsafe-inline' (proven: prerendered HTML
// has inline RSC scripts and zero nonce attributes); everything else
// that can be tightened without breaking the static preview is pinned
// here. Nonce mode must stay strict for the dynamic-rendering flip.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCsp } from "../src/lib/csp.ts";

const directive = (csp, name) =>
  csp.split("; ").find((d) => d === name || d.startsWith(`${name} `));

test("static mode: documented residual only, no eval/wildcard/external script", () => {
  const csp = buildCsp({});
  assert.equal(directive(csp, "script-src"), "script-src 'self' 'unsafe-inline'");
  assert.doesNotMatch(csp, /unsafe-eval|\*/);
  assert.equal(directive(csp, "default-src"), "default-src 'self'");
  assert.equal(directive(csp, "connect-src"), "connect-src 'self'");
});

test("static mode: inline event handlers, base, workers, objects, frames denied", () => {
  const csp = buildCsp({});
  assert.equal(directive(csp, "script-src-attr"), "script-src-attr 'none'");
  assert.equal(directive(csp, "base-uri"), "base-uri 'none'");
  assert.equal(directive(csp, "worker-src"), "worker-src 'none'");
  assert.equal(directive(csp, "object-src"), "object-src 'none'");
  assert.equal(directive(csp, "frame-ancestors"), "frame-ancestors 'none'");
  assert.equal(directive(csp, "frame-src"), "frame-src 'none'");
  assert.equal(directive(csp, "form-action"), "form-action 'self'");
  // Fonts are self-hosted by next/font; no data: font surface.
  assert.equal(directive(csp, "font-src"), "font-src 'self'");
  // blob:/data: stay only where the app provably needs them
  // (artefact preview object URLs, inline SVG favicon).
  assert.equal(directive(csp, "img-src"), "img-src 'self' data: blob:");
  assert.equal(directive(csp, "media-src"), "media-src 'self' blob:");
});

test("nonce mode: no unsafe-inline, nonce + strict-dynamic + motion hash", () => {
  const csp = buildCsp({ nonce: "dGVzdG5vbmNlMTIzNDU2Nzg=" });
  const script = directive(csp, "script-src");
  assert.match(script, /'nonce-dGVzdG5vbmNlMTIzNDU2Nzg='/);
  assert.match(script, /'strict-dynamic'/);
  assert.match(script, /'sha256-[A-Za-z0-9+/=]+'/);
  assert.doesNotMatch(script, /unsafe-inline/);
  assert.equal(directive(csp, "script-src-attr"), "script-src-attr 'none'");
});

test("connect-src: only configured Keycloak/API origins, deduped, junk ignored", () => {
  const csp = buildCsp({
    keycloakUrl: "https://auth.example.com/",
    apiBaseUrl: "https://auth.example.com",
  });
  assert.equal(directive(csp, "connect-src"), "connect-src 'self' https://auth.example.com");
  const junk = buildCsp({ keycloakUrl: "not a url", apiBaseUrl: "/relative" });
  assert.equal(directive(junk, "connect-src"), "connect-src 'self'");
  const evil = buildCsp({ keycloakUrl: "javascript:alert(1)" });
  assert.equal(directive(evil, "connect-src"), "connect-src 'self'");
});

test("upgrade-insecure-requests only on https; dev eval/ws scoped to dev host", () => {
  assert.match(buildCsp({ isHttps: true }), /upgrade-insecure-requests/);
  assert.doesNotMatch(buildCsp({ isHttps: false }), /upgrade-insecure-requests/);
  const dev = buildCsp({ isDev: true, host: "localhost:3000" });
  assert.match(directive(dev, "script-src"), /'unsafe-eval'/);
  assert.equal(
    directive(dev, "connect-src"),
    "connect-src 'self' ws://localhost:3000 wss://localhost:3000",
  );
  // A hostile Host header must not inject CSP sources.
  const bad = buildCsp({ isDev: true, host: "x; script-src *" });
  assert.doesNotMatch(bad, /ws:/);
  assert.doesNotMatch(buildCsp({}), /ws:|unsafe-eval/);
});

test("middleware wires buildCsp and keeps nonce mode env-gated (static-safe)", () => {
  const mw = readFileSync(new URL("../src/middleware.ts", import.meta.url), "utf8");
  assert.match(mw, /buildCsp\(/);
  // R34-B: single-key check replaced by two-key resolveCspMode.
  assert.match(mw, /resolveCspMode\(process\.env\)/);
  assert.match(mw, /res\.headers\.set\("Content-Security-Policy", csp\)/);
});
