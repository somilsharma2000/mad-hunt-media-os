#!/usr/bin/env node
// R34-B served-CSP proof. Usage:
//   node scripts/csp-proof.mjs <baseUrl> <static|report-only|nonce>
// Fetches / and checks the ENFORCED policy against the actual HTML:
//  - nonce mode: no 'unsafe-inline' in script-src; every inline script
//    either carries the policy nonce or its sha256 is allowlisted;
//    every external script carries the nonce (strict-dynamic chain).
//  - static/report-only: enforced script-src keeps the documented
//    'unsafe-inline' residual; report-only additionally requires a
//    strict Report-Only policy with a nonce and no unsafe-inline.
// Exits non-zero on any mismatch. This is a header/HTML proof, not a
// browser execution proof (no browser in tree — stated in report).
import { createHash } from "node:crypto";

const [base, expected] = process.argv.slice(2);
if (!base || !["static", "report-only", "nonce"].includes(expected)) {
  console.error("usage: csp-proof.mjs <baseUrl> <static|report-only|nonce>");
  process.exit(2);
}
const res = await fetch(new URL("/", base), {
  headers: { accept: "text/html" },
});
const html = await res.text();
const csp = res.headers.get("content-security-policy") ?? "";
const reportOnly =
  res.headers.get("content-security-policy-report-only") ?? "";
const mode = res.headers.get("x-csp-mode") ?? "";
const scriptSrc = (policy) =>
  policy.split("; ").find((d) => d.startsWith("script-src ")) ?? "";
const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].map(
  ([, attrs, body]) => ({
    src: /src="([^"]+)"/.exec(attrs)?.[1] ?? null,
    nonce: /nonce="([^"]+)"/.exec(attrs)?.[1] ?? null,
    body,
  }),
);
const inline = scripts.filter((s) => !s.src && s.body.trim());
const external = scripts.filter((s) => s.src);
const fail = [];
if (res.status !== 200) fail.push(`status ${res.status}`);
if (mode !== expected) fail.push(`x-csp-mode=${mode} expected ${expected}`);
if (!html.includes("Mad Hunt Media OS")) fail.push("title marker missing");

if (expected === "nonce") {
  const nonce = /'nonce-([^']+)'/.exec(scriptSrc(csp))?.[1];
  if (!nonce) fail.push("no nonce in enforced script-src");
  if (scriptSrc(csp).includes("unsafe-inline"))
    fail.push("unsafe-inline in nonce-mode script-src");
  if (!scriptSrc(csp).includes("strict-dynamic"))
    fail.push("strict-dynamic missing");
  for (const s of inline) {
    const hash =
      "'sha256-" +
      createHash("sha256").update(s.body, "utf8").digest("base64") +
      "'";
    if (s.nonce !== nonce && !scriptSrc(csp).includes(hash))
      fail.push(`inline script unnonced+unhashed: ${s.body.slice(0, 60)}`);
  }
  for (const s of external) {
    if (s.nonce !== nonce) fail.push(`external script unnonced: ${s.src}`);
  }
} else {
  if (!scriptSrc(csp).includes("'unsafe-inline'"))
    fail.push("static enforced policy lost documented residual");
  if (expected === "report-only") {
    if (!/'nonce-[^']+'/.test(scriptSrc(reportOnly)))
      fail.push("report-only policy has no nonce");
    if (scriptSrc(reportOnly).includes("unsafe-inline"))
      fail.push("report-only script-src has unsafe-inline");
  } else if (reportOnly) {
    fail.push("unexpected report-only header in static mode");
  }
}
console.log(
  JSON.stringify(
    {
      expected,
      mode,
      status: res.status,
      scripts: scripts.length,
      inline: inline.length,
      external: external.length,
      inlineNonced: inline.filter((s) => s.nonce).length,
      externalNonced: external.filter((s) => s.nonce).length,
      scriptSrc: scriptSrc(csp),
      reportOnlyScriptSrc: scriptSrc(reportOnly) || null,
      fail,
    },
    null,
    2,
  ),
);
process.exit(fail.length ? 1 : 0);
