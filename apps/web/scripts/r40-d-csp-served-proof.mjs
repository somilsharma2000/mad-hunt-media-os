#!/usr/bin/env node
// R40-D served-CSP proof, ALL page routes (F-357 flip prep).
// Usage:
//   node scripts/r40-d-csp-served-proof.mjs <baseUrl> <static|report-only|nonce>
//
// Why this exists on top of csp-proof.mjs (R34-B, fetches "/" only):
// the app grew routes since R35-B (/operations, /premium-fixture,
// /vertical-slice, /auth/*). The flip (root-layout force-dynamic +
// CSP_NONCE_MODE=1 + CSP_DYNAMIC_RENDERING=1) changes rendering for
// EVERY route, so flip proof must cover every route — a route that
// stayed static would serve unnonced scripts under nonce CSP and
// break only there. ROUTES is pinned against page.tsx files on disk
// by test/r40-d-csp.test.mjs (new route => proof must grow).
//
// Per route checks: HTTP 200, X-Csp-Mode matches expected mode,
// enforced script-src shape for the mode, every inline script
// nonced-or-hash-allowlisted and every external script nonced
// (nonce mode), documented 'unsafe-inline' residual present and
// labelled (static/report-only — never a flip claim), report-only
// strict policy present only in report-only mode. Nonce mode also
// fetches "/" twice and requires DIFFERENT nonces (per-request
// minting, not a build-time constant). Style-src 'unsafe-inline'
// is reported in the summary, not failed: it is a separate known
// residual in every mode. Header/HTML proof only — browser
// execution proof is csp-browser-proof.mjs (R35-B).
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

export const ROUTES = [
  "/",
  "/operations",
  "/premium-fixture",
  "/vertical-slice",
  "/auth/login",
  "/auth/callback",
  "/auth/logout",
];

const scriptSrcOf = (policy) =>
  policy.split("; ").find((d) => d.startsWith("script-src ")) ?? "";
const styleSrcOf = (policy) =>
  policy.split("; ").find((d) => d.startsWith("style-src ")) ?? "";

export function checkRoute({ route, expected, status, headers, html }) {
  const fail = [];
  const csp = headers.get("content-security-policy") ?? "";
  const reportOnly = headers.get("content-security-policy-report-only") ?? "";
  const mode = headers.get("x-csp-mode") ?? "";
  const scriptSrc = scriptSrcOf(csp);
  const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].map(
    ([, attrs, body]) => ({
      src: /src="([^"]+)"/.exec(attrs)?.[1] ?? null,
      nonce: /nonce="([^"]+)"/.exec(attrs)?.[1] ?? null,
      body,
    }),
  );
  const inline = scripts.filter((s) => !s.src && s.body.trim());
  const external = scripts.filter((s) => s.src);
  if (status !== 200) fail.push(`status ${status}`);
  if (mode !== expected) fail.push(`x-csp-mode=${mode || "(absent)"} expected ${expected}`);
  if (!csp) fail.push("no enforced Content-Security-Policy header");
  if (route === "/" && !html.includes("Mad Hunt Media OS"))
    fail.push("title/demo marker missing on /");

  let nonce = null;
  if (expected === "nonce") {
    nonce = /'nonce-([^']+)'/.exec(scriptSrc)?.[1] ?? null;
    if (!nonce) fail.push("no nonce in enforced script-src");
    if (scriptSrc.includes("'unsafe-inline'"))
      fail.push("unsafe-inline in nonce-mode script-src — flip NOT proven");
    if (!scriptSrc.includes("'strict-dynamic'"))
      fail.push("strict-dynamic missing");
    for (const s of inline) {
      const hash =
        "'sha256-" +
        createHash("sha256").update(s.body, "utf8").digest("base64") +
        "'";
      if (s.nonce !== nonce && !scriptSrc.includes(hash))
        fail.push(`inline script unnonced+unhashed: ${s.body.slice(0, 60)}`);
    }
    for (const s of external)
      if (s.nonce !== nonce) fail.push(`external script unnonced: ${s.src}`);
    if (reportOnly) fail.push("unexpected report-only header in nonce mode");
  } else {
    if (!scriptSrc.includes("'unsafe-inline'"))
      fail.push("static enforced policy lost documented residual (unexpected flip?)");
    if (expected === "report-only") {
      if (!/'nonce-[^']+'/.test(scriptSrcOf(reportOnly)))
        fail.push("report-only policy has no nonce");
      if (scriptSrcOf(reportOnly).includes("'unsafe-inline'"))
        fail.push("report-only script-src has unsafe-inline");
    } else if (reportOnly) {
      fail.push("unexpected report-only header in static mode");
    }
  }
  return {
    route,
    status,
    mode,
    scripts: scripts.length,
    inline: inline.length,
    external: external.length,
    inlineNonced: inline.filter((s) => s.nonce).length,
    externalNonced: external.filter((s) => s.nonce).length,
    scriptSrc,
    styleUnsafeInline: styleSrcOf(csp).includes("'unsafe-inline'"),
    nonce,
    fail,
  };
}

async function fetchRoute(base, route) {
  const res = await fetch(new URL(route, base), {
    headers: { accept: "text/html" },
    redirect: "manual",
  });
  return { status: res.status, headers: res.headers, html: await res.text() };
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const [base, expected] = process.argv.slice(2);
  if (!base || !["static", "report-only", "nonce"].includes(expected)) {
    console.error("usage: r40-d-csp-served-proof.mjs <baseUrl> <static|report-only|nonce>");
    process.exit(2);
  }
  const results = [];
  for (const route of ROUTES) {
    const r = await fetchRoute(base, route);
    results.push(checkRoute({ route, expected, ...r }));
  }
  const fail = results.flatMap((r) => r.fail.map((f) => `${r.route}: ${f}`));
  let nonceUniqueness = null;
  if (expected === "nonce") {
    const again = await fetchRoute(base, "/");
    const second = checkRoute({ route: "/ (2nd fetch)", expected, ...again });
    nonceUniqueness = {
      first: results[0].nonce,
      second: second.nonce,
      distinct: Boolean(results[0].nonce) && results[0].nonce !== second.nonce,
    };
    if (!nonceUniqueness.distinct)
      fail.push("nonce not per-request: two fetches of / returned the same nonce");
    fail.push(...second.fail.map((f) => `/ (2nd fetch): ${f}`));
  }
  console.log(
    JSON.stringify(
      {
        expected,
        base,
        routes: results.map((r) => ({ ...r, nonce: undefined })),
        nonceUniqueness,
        residual:
          expected === "nonce"
            ? "script-src unsafe-inline absent on all routes; style-src unsafe-inline + PKCE/BFF residuals remain"
            : "enforced script-src 'unsafe-inline' present (F-357 OPEN) — this mode is not a flip",
        fail,
      },
      null,
      2,
    ),
  );
  process.exit(fail.length ? 1 : 0);
}
