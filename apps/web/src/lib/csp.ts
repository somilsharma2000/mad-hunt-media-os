// apps/web/src/lib/csp.ts — R33-C (R32-E S1 / F-357).
// Pure CSP builder, extracted from middleware.ts so the policy is
// unit-testable without Next's server runtime (test/r33-c-csp.test.mjs).
//
// WHY script-src STILL HAS 'unsafe-inline' IN STATIC MODE (measured,
// Run21 + re-measured R33-C on the prerendered build): every route is
// statically prerendered; the served HTML carries 4 inline scripts per
// route (motion-boot + Next RSC payload) and ZERO nonce attributes —
// Next stamps nonces only when it renders per-request. Enforcing
// 'nonce-…'/'strict-dynamic' against that HTML blocks hydration: a
// broken preview, not a hardened one. Hash-listing is not viable in
// this deploy shape either: RSC payload hashes change per route and
// per build, the flat Vercel deploy is a single `next build` pass, and
// middleware cannot read a post-build hash manifest that does not
// exist yet when it is bundled. Full nonce CSP therefore requires
// opting the layout into per-request rendering (force-dynamic) AND
// flipping CSP_NONCE_MODE=1 together — layout is outside this team's
// ownership and dynamic rendering changes the static preview's
// caching profile, so that flip is a coordinator decision, prepared
// here and proven strict in tests.
//
// What R33-C tightens within static rendering (each checked against
// the prerendered HTML / source, none breaks hydration):
//  - script-src-attr 'none': inline event-handler attributes blocked
//    even though inline script ELEMENTS remain allowed. React/Next
//    emit no onclick= attributes (0 in prerendered HTML).
//  - base-uri 'none' (was 'self'): no <base> is used anywhere.
//  - worker-src 'none' (was 'self' blob:): no Worker/service-worker
//    registration exists in src; blob workers were pure surface.
//  - font-src 'self' (was 'self' data:): next/font self-hosts woff2.
//  - style-src-elem pinned explicitly alongside style-src fallback.
//  - upgrade-insecure-requests on https requests only (never on a
//    plain-http local preview, where it would break subresources).
//  - dev HMR websocket scoped to the request host (was ws:/wss: any).
// Residual, stated plainly: an injected inline <script> element is
// still NOT blocked in static mode, and the PKCE verifier remains in
// sessionStorage (auth/oidc.ts: it must survive the redirect and be
// recoverable for the exchange; encrypting it under a browser-held
// key is theatre). Nonce+dynamic or a BFF closes both; until then
// this is the strongest policy compatible with the static preview.
//
// R34-B: nonce mode is now a TWO-KEY flip so it can be implemented and
// proven locally without an accidental env-only flip breaking the
// static preview. Enforcing nonce CSP requires BOTH
// CSP_NONCE_MODE=1 and CSP_DYNAMIC_RENDERING=1 (the second key is the
// operator's explicit acknowledgement that the layout renders
// per-request, e.g. force-dynamic — middleware cannot observe the
// layout's rendering mode, so it must not guess). CSP_NONCE_MODE=1
// alone = staging: the strict policy is sent Report-Only (violations
// visible, hydration untouched) while the enforced policy stays
// static. Neither key = today's static enforced policy, unchanged.

/** Hash of the hand-written motion-boot inline script in layout.tsx.
 *  Only used in nonce mode: that script cannot take a nonce attribute
 *  from middleware, so it is allowlisted by hash. If its text changes
 *  the hash must be recomputed or the browser blocks it (reduced-motion
 *  pre-paint signal lost, app still runs). */
export const MOTION_BOOT_SCRIPT_HASH =
  "'sha256-YPbybKPdI3QiQfLFaHV8gOzVeBeRMeL+mkgjl6GUmZU='";

export interface CspOptions {
  /** Per-request nonce; null/undefined = static mode. */
  nonce?: string | null;
  isDev?: boolean;
  /** Public Keycloak base URL (connect-src origin), if configured. */
  keycloakUrl?: string;
  /** Public API base URL (connect-src origin), if configured. */
  apiBaseUrl?: string;
  /** True when the request arrived over https (direct or forwarded). */
  isHttps?: boolean;
  /** Request Host header, used only to scope the dev HMR websocket. */
  host?: string | null;
}

function configuredOrigin(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.origin;
  } catch {
    // Relative API base (same-origin proxy style): 'self' already covers it.
    return null;
  }
}

/** Host header values that are safe to embed as a CSP source. Anything
 *  else (spaces, semicolons, wildcards) yields no ws source at all. */
const SAFE_HOST = /^[A-Za-z0-9.-]+(:\d{1,5})?$/;

/** R34-B two-key flip (see header). "report-only" = nonce requested
 *  but dynamic rendering not acknowledged: strict policy is observed,
 *  never enforced against possibly-static HTML. */
export type CspMode = "static" | "report-only" | "nonce";

export function resolveCspMode(env: {
  CSP_NONCE_MODE?: string;
  CSP_DYNAMIC_RENDERING?: string;
  [key: string]: string | undefined;
}): CspMode {
  if (env.CSP_NONCE_MODE !== "1") return "static";
  return env.CSP_DYNAMIC_RENDERING === "1" ? "nonce" : "report-only";
}

/** A nonce is embedded verbatim in the policy, so anything outside
 *  base64/base64url (or too short to be unguessable: middleware mints
 *  128 bits = 24 base64 chars) is a programming error, not a policy.
 *  Throw rather than emit an injectable/weak policy. */
const SAFE_NONCE = /^[A-Za-z0-9+/=_-]{16,}$/;

export function buildCsp(opts: CspOptions = {}): string {
  const nonce = opts.nonce ?? null;
  if (nonce !== null && !SAFE_NONCE.test(nonce)) {
    throw new Error("buildCsp: nonce must be >=16 base64 chars");
  }
  const isDev = opts.isDev === true;
  const connectOrigins = [
    configuredOrigin(opts.keycloakUrl),
    configuredOrigin(opts.apiBaseUrl),
  ].filter((origin): origin is string => origin !== null);
  const connectSrc = ["'self'", ...new Set(connectOrigins)];
  if (isDev && opts.host && SAFE_HOST.test(opts.host)) {
    connectSrc.push(`ws://${opts.host}`, `wss://${opts.host}`);
  }
  const scriptSrc =
    nonce === null
      ? ["'self'", "'unsafe-inline'"]
      : ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", MOTION_BOOT_SCRIPT_HASH];
  // Next dev (HMR / React refresh) evaluates code; production never
  // gets 'unsafe-eval'.
  if (isDev) scriptSrc.push("'unsafe-eval'");
  const directives = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    "script-src-attr 'none'",
    // Runtime <style> ELEMENTS are rendered client-side by
    // sections/shell, and prerendered HTML carries style="" attributes;
    // both need 'unsafe-inline' until those blocks move to external
    // CSS / nonce mode. style-src stays as the fallback for browsers
    // without the -elem/-attr split.
    "style-src 'self' 'unsafe-inline'",
    "style-src-elem 'self' 'unsafe-inline'",
    "style-src-attr 'unsafe-inline'",
    // data: = inline SVG favicon; blob: = artefact-preview object URLs
    // (lib/api/artefact-preview.ts). No external image origin is used.
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${connectSrc.join(" ")}`,
    "media-src 'self' blob:",
    "worker-src 'none'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    // Login/logout are top-level navigations, not form posts; forms
    // may only post same-origin.
    "form-action 'self'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
  ];
  if (opts.isHttps) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}
