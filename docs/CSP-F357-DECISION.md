# F-357 CSP decision — R37-D (2026-12-09)

## Decision: DO NOT flip in this run. Residual stays OPEN, owned, gated.

Enforced web CSP today: `script-src 'self' 'unsafe-inline'` (static
prerender). An injected inline `<script>` element EXECUTES —
browser-proven R35-B (Chromium, CDP-injected probe ran in static and
report-only modes; blocked only in nonce+dynamic). This is not
closed, not minimised, and must close before real provider tokens
land in a Super Admin browser.

## Why not flip now (scripts/docs/config-only run)

The flip is three atomic parts; this team owns only the third:

1. `apps/web/src/app/layout.tsx`: `export const dynamic = "force-dynamic"`
   — feature/layout code owned by other teams; also changes every
   route to per-request rendering (caching/perf profile of the SSO
   preview) — a coordinator call, not a gates-team side effect.
2. Deployed env `CSP_NONCE_MODE=1` + `CSP_DYNAMIC_RENDERING=1` —
   Vercel/host-side; this run has no deploy. Setting only the env
   keys against static HTML breaks hydration (R35-B: 19 enforce
   violations, app dead). Setting them in committed config without
   the layout change would arm that breakage on next deploy.
3. Consistency gate + this decision record — DONE here:
   `scripts/r37-csp-flip-gate.mjs` (wired into CI guards) fails on
   BROKEN (both keys, static layout) and HALF-FLIP (dynamic layout,
   keys missing) committed states; `--self-test` pins the matrix.

Local safety of the flip itself is already proven: R34-B header
proof + R35-B browser proof (nonce+dynamic: probes blocked,
hydration OK, zero app violations, both bundlers). No new proof was
needed to decide; what is missing is ownership + deploy, not
evidence. Re-running the browser proof against a scratch dynamic
build would only re-prove R35-B.

## Flip checklist (coordinator, one change + one deploy)

1. Layout owner adds `export const dynamic = "force-dynamic"` to
   `apps/web/src/app/layout.tsx`.
2. Same change: set `CSP_NONCE_MODE=1` and
   `CSP_DYNAMIC_RENDERING=1` in the deployed env (and committed
   config if the host reads it there, so the flip gate sees it).
3. Build: all routes ƒ Dynamic. Serve, then prove on the SERVED
   build: `apps/web/scripts/csp-proof.mjs <url> nonce` and
   `apps/web/scripts/csp-browser-proof.mjs <url> nonce` PASS;
   `X-Csp-Mode: nonce`; no `'unsafe-inline'` in enforced script-src.
4. Only then mark F-357 closed. Style-src `'unsafe-inline'` and
   PKCE-verifier-in-sessionStorage remain separate residuals
   (BFF is the token-isolation fix).

Interim option if staging data is wanted first: `CSP_NONCE_MODE=1`
alone = report-only (safe, blocks nothing, ~20 report violations
per page from Next's own scripts — R35-B). Not protection; do not
present it as such.
