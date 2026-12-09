// R35-B: assertion matrix for the CSP browser-execution proof.
// The browser run itself is scripts/csp-browser-proof.mjs (needs a
// served build + Chromium, so not in the unit suite); this pins the
// expected execute/block matrix so a future edit cannot quietly
// weaken what the proof claims — e.g. static mode must keep asserting
// that unnonced inline scripts RUN (the 'unsafe-inline' residual),
// and nonce mode must keep asserting they are BLOCKED.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  EXPECTATIONS,
  evaluateAssertions,
} from "../scripts/csp-browser-proof.mjs";

const observedFor = (mode) => {
  const e = EXPECTATIONS[mode];
  return {
    probe: {
      inline: e.inline,
      wrongNonce: e.wrongNonce,
      nonced: e.nonced,
      external: e.external,
      attr: e.attr,
      motion: e.motion,
    },
    hydration: e.hydration,
    enforcedUnsafeInline: e.enforcedUnsafeInline,
    reportViolationCount: e.reportViolations ? 3 : 0,
    titleOk: true,
    cspHeaderMutated: false,
  };
};

test("matrix: every mode passes its own expected observation", () => {
  for (const mode of Object.keys(EXPECTATIONS)) {
    assert.deepEqual(evaluateAssertions(mode, observedFor(mode)), [], mode);
  }
});

test("matrix: static residual is asserted as executing, not hidden", () => {
  assert.equal(EXPECTATIONS.static.inline, "ran");
  assert.equal(EXPECTATIONS.static.enforcedUnsafeInline, true);
  const lying = observedFor("static");
  lying.probe.inline = "blocked";
  assert.ok(evaluateAssertions("static", lying).length > 0);
});

test("matrix: nonce mode blocks unnonced, allows nonced+hash, hydrates", () => {
  const e = EXPECTATIONS.nonce;
  assert.equal(e.inline, "blocked");
  assert.equal(e.wrongNonce, "blocked");
  assert.equal(e.external, "blocked");
  assert.equal(e.nonced, "ran");
  assert.equal(e.motion, "ran");
  assert.equal(e.hydration, true);
  assert.equal(e.enforcedUnsafeInline, false);
});

test("matrix: broken-static flip is detected via hydration failure", () => {
  assert.equal(EXPECTATIONS["nonce-broken-static"].hydration, false);
  const o = observedFor("nonce");
  o.hydration = false;
  assert.ok(
    evaluateAssertions("nonce", o).some((f) => f.startsWith("hydration")),
  );
});

test("proof script: probes arrive via HTML interception, headers intact", () => {
  const src = readFileSync(
    new URL("../scripts/csp-browser-proof.mjs", import.meta.url),
    "utf8",
  );
  assert.match(src, /Fetch\.requestPaused/);
  assert.match(src, /cspHeaderMutated/);
  assert.match(src, /securitypolicyviolation/);
  // No claim shortcuts: the script must not evaluate probe code itself.
  assert.doesNotMatch(src, /Runtime\.evaluate\([^)]*__cspProbe=/s);
});
