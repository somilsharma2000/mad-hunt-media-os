// apps/web/src/middleware.ts
// F-269 FIX: this middleware passes every request through. It used to
// redirect unauthenticated requests to /login — a route that does not exist,
// so the redirect was a dead end that only pretended auth existed. There is
// NO login screen in this port and NO session check here: the demo has no
// auth at all (role switching is a self-selected preview, dummy data only).
// Do NOT re-add a redirect to /login or any other route until a real login
// exists (Keycloak flow per Phase 5). The missing login stays a known gap;
// this file must never invent a login page or fake auth.
//
// RUN 9 FIX (L-04): the old `config.matcher` listed 9 path prefixes
// (/dashboard, /clients, /projects, /finance, /integrations, /reports,
// /tickets, /team, /portal) for which NO route exists — the app is a single
// route `/` and a direct visit to any of them returned a Next.js 404. The
// matcher is REMOVED, not documented around: a matcher that names routes
// that do not exist is a dead end in config. With no matcher, this
// pass-through middleware runs on every route (and still does nothing).
// When real section routes land (L-04 restructure), re-add a matcher that
// names ONLY routes that exist, and put the auth check in the middleware
// itself — never a redirect to a login page that does not exist.
import { NextResponse, type NextRequest } from "next/server";
import { buildCsp, resolveCspMode } from "./lib/csp";

// RUN 16 (F-349): access control now sits OUTSIDE the app — Vercel
// Authentication (ssoProtection, deploymentType "all") was enabled on the
// project 2026-12-09, so anonymous requests 302 to Vercel SSO before this
// code runs. That is a deployment gate, NOT app auth: anyone who passes it
// can still self-select any role (incl. Super Admin) in the picker, so do
// not add Vercel team members until real app auth (Keycloak) lands. This
// middleware still fakes no login/session. Its only job is defense-in-depth
// headers (duplicating next.config.ts so they survive a config regression)
// plus no-store on document responses, so an authenticated HTML shell is
// never kept by a shared/browser cache after sign-out. Static assets
// (/_next/*, fonts, images) are untouched — they carry no data and must
// stay cacheable.
//
// RUN 21 (Worker B, F-357 narrowing): full Content-Security-Policy.
//
// WHY script-src STILL HAS 'unsafe-inline' (measured, not assumed):
// every route (/, /auth/*) is statically prerendered (build output
// "○ Static", x-nextjs-cache: HIT). A per-request nonce CSP was built
// and tested locally first: the served static HTML carried NO nonce
// attributes on its 13 script tags (Next stamps nonces only when it
// renders per-request), so 'nonce-…' + 'strict-dynamic' would block
// hydration chunks and the inline RSC scripts — a broken preview, not
// a hardened one. Hash-listing the inline scripts is not maintainable
// either: the Turbopack bootstrap + self.__next_f payloads change with
// every build/content edit. And a hash/nonce in the policy makes
// browsers IGNORE 'unsafe-inline', so the motion-boot hash cannot be
// added alongside it without breaking the other inline scripts.
// Therefore the ENFORCED policy below is the strongest one compatible
// with static prerendering: script-src 'self' 'unsafe-inline' (external
// script origins blocked; inline injection NOT blocked — stated
// plainly), with connect-src pinned to 'self' + configured Keycloak/API
// origins, and object/base/form/frame/img/font/media/worker locked
// down. This narrows F-357; it does not close it.
//
// NONCE MODE (R34-B two-key flip, OFF by default): enforcing nonce
// CSP requires CSP_NONCE_MODE=1 AND CSP_DYNAMIC_RENDERING=1, the
// second key being the operator's acknowledgement that the layout
// owner opted into per-request rendering (e.g.
// `export const dynamic = "force-dynamic"` in app/layout.tsx —
// outside this team's ownership; middleware cannot observe the
// layout's rendering mode, so it must not guess). Then this
// middleware mints a per-request nonce, puts the policy on the
// REQUEST headers (Next reads the nonce from the request CSP and
// stamps its scripts) and enforces script-src 'self' 'nonce-…'
// 'strict-dynamic' + the motion-boot hash (that hand-written inline
// script cannot take a nonce from here; hash drift is caught by
// test/r34-b-csp.test.mjs recomputing it from layout.tsx).
// CSP_NONCE_MODE=1 ALONE no longer breaks a static preview: the
// strict policy goes out Report-Only (staging/observation) and the
// enforced policy stays static. That closes the accidental-flip
// footgun R33-C left (env-only flip against static HTML = blocked
// hydration) without claiming F-357 closed: report-only blocks
// nothing. Coordinator flip = force-dynamic + BOTH env keys,
// proven locally in a dynamic scratch copy (run34-b-csp report).
// R33-C: policy builder extracted to lib/csp.ts (unit-tested) and
// tightened within static rendering — script-src-attr 'none',
// base-uri 'none', worker-src 'none', font-src 'self',
// upgrade-insecure-requests on https, dev ws scoped to request host.
export function middleware(req: NextRequest) {
  const mode = resolveCspMode(process.env);
  let nonce: string | null = null;
  if (mode !== "static") {
    const nonceBytes = new Uint8Array(16);
    crypto.getRandomValues(nonceBytes);
    nonce = btoa(String.fromCharCode(...nonceBytes));
  }
  const forwardedProto = (req.headers.get("x-forwarded-proto") ?? "")
    .split(",")[0].trim();
  const shared = {
    isDev: process.env.NODE_ENV === "development",
    keycloakUrl: process.env.NEXT_PUBLIC_KEYCLOAK_URL,
    apiBaseUrl: process.env.NEXT_PUBLIC_API_BASE_URL,
    isHttps: forwardedProto === "https" || req.nextUrl.protocol === "https:",
    host: req.headers.get("host"),
  };
  // Enforced policy: strict only in full nonce mode; report-only
  // staging keeps the static enforced policy untouched.
  const csp = buildCsp({ ...shared, nonce: mode === "nonce" ? nonce : null });

  // In nonce mode Next must see the policy (and x-nonce) on the REQUEST
  // to stamp its scripts; otherwise the request is untouched (in
  // report-only mode stamping must NOT happen — the point is to
  // observe what static HTML would violate).
  const res =
    mode !== "nonce" || nonce === null
      ? NextResponse.next()
      : NextResponse.next({
          request: {
            headers: (() => {
              const headers = new Headers(req.headers);
              headers.set("x-nonce", nonce);
              headers.set("Content-Security-Policy", csp);
              return headers;
            })(),
          },
        });
  res.headers.set("Content-Security-Policy", csp);
  if (mode === "report-only" && nonce !== null) {
    res.headers.set(
      "Content-Security-Policy-Report-Only",
      buildCsp({ ...shared, nonce }),
    );
  }
  // Mode observability for probes/operators (no secret: the nonce
  // itself is already in the policy header when enforced).
  res.headers.set("X-Csp-Mode", mode);
  res.headers.set("X-Robots-Tag", "noindex, nofollow");
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("Referrer-Policy", "no-referrer");
  // R27-F: duplicate next.config.ts Permissions-Policy/HSTS here too, so
  // they survive a config regression like the headers above. HSTS over
  // plain http is ignored by browsers; it binds only on https.
  res.headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=()",
  );
  res.headers.set(
    "Strict-Transport-Security",
    "max-age=31536000; includeSubDomains",
  );
  res.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  const accept = req.headers.get("accept") ?? "";
  if (accept.includes("text/html")) {
    res.headers.set("Cache-Control", "private, no-store");
  }
  return res;
}
