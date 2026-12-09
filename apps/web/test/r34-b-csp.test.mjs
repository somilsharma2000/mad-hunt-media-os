// R34-B — CSP nonce mode made safe to flip (F-357 residual).
// Two-key flip: CSP_NONCE_MODE=1 alone must NOT enforce nonce CSP
// against possibly-static HTML (that blocks hydration — R33-C proof);
// it stages the strict policy Report-Only. Enforcing requires
// CSP_DYNAMIC_RENDERING=1 too (operator ack that layout renders
// per-request). Also: nonce injection guard + motion-boot hash drift.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  buildCsp,
  resolveCspMode,
  MOTION_BOOT_SCRIPT_HASH,
} from "../src/lib/csp.ts";

test("mode matrix: nonce enforces only with both keys", () => {
  assert.equal(resolveCspMode({}), "static");
  assert.equal(resolveCspMode({ CSP_DYNAMIC_RENDERING: "1" }), "static");
  assert.equal(resolveCspMode({ CSP_NONCE_MODE: "1" }), "report-only");
  assert.equal(
    resolveCspMode({ CSP_NONCE_MODE: "1", CSP_DYNAMIC_RENDERING: "0" }),
    "report-only",
  );
  assert.equal(
    resolveCspMode({ CSP_NONCE_MODE: "1", CSP_DYNAMIC_RENDERING: "1" }),
    "nonce",
  );
  // Near-miss values never flip anything (fail to static/report-only).
  assert.equal(resolveCspMode({ CSP_NONCE_MODE: "true" }), "static");
  assert.equal(
    resolveCspMode({ CSP_NONCE_MODE: "1", CSP_DYNAMIC_RENDERING: "yes" }),
    "report-only",
  );
});

test("buildCsp rejects injectable/weak nonces, accepts minted shape", () => {
  for (const bad of ["x'; script-src *", "short", "a b c d e f g h i j", ""]) {
    assert.throws(() => buildCsp({ nonce: bad }), /nonce/);
  }
  // 16 random bytes base64 = 24 chars incl. padding (middleware shape).
  const ok = buildCsp({ nonce: "dGVzdG5vbmNlMTIzNDU2Nzg=" });
  assert.match(ok, /'nonce-dGVzdG5vbmNlMTIzNDU2Nzg='/);
  assert.doesNotMatch(ok, /unsafe-inline'[^;]*; script|script-src[^;]*unsafe-inline/);
});

test("motion-boot hash matches layout.tsx script text (drift guard)", () => {
  const layout = readFileSync(
    new URL("../src/app/layout.tsx", import.meta.url),
    "utf8",
  );
  const m = layout.match(/MOTION_BOOT_SCRIPT = `([^`]+)`/);
  assert.ok(m, "MOTION_BOOT_SCRIPT literal not found in layout.tsx");
  const hash =
    "'sha256-" +
    createHash("sha256").update(m[1], "utf8").digest("base64") +
    "'";
  assert.equal(MOTION_BOOT_SCRIPT_HASH, hash);
});

test("middleware: report-only staging, request stamping only in nonce mode", () => {
  const mw = readFileSync(
    new URL("../src/middleware.ts", import.meta.url),
    "utf8",
  );
  assert.match(mw, /resolveCspMode\(process\.env\)/);
  assert.match(mw, /Content-Security-Policy-Report-Only/);
  assert.match(mw, /mode !== "nonce"/);
  assert.match(mw, /X-Csp-Mode/);
  // The old single-key footgun must be gone.
  assert.doesNotMatch(mw, /const nonceMode = process\.env\.CSP_NONCE_MODE/);
});
