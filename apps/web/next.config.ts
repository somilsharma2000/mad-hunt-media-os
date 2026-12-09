import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The demo role switcher lives in src/components/demo/ and is excluded
  // from production builds by the CI guard (scripts/guard-switcher.mjs).
  // There is no runtime switcher in a real build — only logged, read-only,
  // expiring preview-as-role (F-125/F-173).
  reactStrictMode: true,
  poweredByHeader: false,
  // Run 15 stop-the-bleeding (F-349) + run16: this internal OS must not be
  // indexed or framed. headers() is supported by the flat Vercel deploy:
  // the deploy script copies all of apps/web (this file included — see
  // .vercel-flat-manifest.json) and Vercel runs `next build`. These headers
  // are NOT access control — the access gate is Vercel Authentication
  // (ssoProtection "all", enabled 2026-12-09; see src/middleware.ts), and
  // real app auth (Keycloak) is still owed. Run21: the full CSP now lives
  // in src/middleware.ts (script-src/connect-src/etc.; nonce mode prepared
  // behind CSP_NONCE_MODE=1, off while routes are static — see that file).
  // R40-D flip prep (F-357, still OPEN): the flip is atomic — root
  // layout force-dynamic + both env keys (CSP_NONCE_MODE and
  // CSP_DYNAMIC_RENDERING set to 1 in the deployed env) in one change,
  // then scripts/r40-d-csp-served-proof.mjs + csp-browser-proof.mjs in
  // nonce mode against the served build. Do NOT set the keys here or
  // in any committed config without the layout change: nonce CSP on
  // static HTML blocks hydration (scripts/r40-d-csp-flip-gate.mjs
  // fails that state; docs/CSP-F357-DECISION.md is the checklist).
  // The frame-ancestors policy below stays as a fallback: if both headers
  // are present browsers enforce the intersection, and if middleware is
  // ever bypassed framing is still denied.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'",
          },
          { key: "Referrer-Policy", value: "no-referrer" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=()",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains",
          },
        ],
      },
    ];
  },
  experimental: {
    optimizePackageImports: ["@agency-os/shared"],
  },
};

export default nextConfig;
