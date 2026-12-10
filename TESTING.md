# Agency OS — Testing

# CURRENT TEST EVIDENCE — 11 December 2026

The latest audited repository commit is `9027d44b0efa821b1c84cfd6451bb02709dd9652`. GitHub Actions run #9 for this exact commit completed successfully for:
- `guards`
- `typecheck-build`
- `test`
- `proofs`

The following jobs were skipped, not passed:
- `smoke-load-health`
- `real-build-guards`

Run evidence: https://github.com/somilsharma2000/mad-hunt-media-os/actions/runs/48410861239.

Interpretation:
- CI success is valid evidence for the jobs that actually ran.
- It is not evidence that skipped jobs passed.
- PGlite-based proofs are not equivalent to production PostgreSQL pooling/concurrency proof.
- Build/test success does not prove hosted auth, production configuration, live integrations, real browser/device acceptance, restore, rollback or operational monitoring.
- Any historical text below saying CI “never ran” is superseded by this dated evidence. Preserve it as historical context, not current status.

Current release status: **BLOCKED** pending the production acceptance evidence listed in `docs/MASTER-DOCUMENT.md`.

---

## R26-E gates (2026-12-09 IST) — supersedes gate facts below

- One command: `node scripts/r26-gates.mjs` (ratchet) /
  `--strict` (launch, expected FAIL today). Ratchet PASS ≠ launch proof.
- New gates: caller-coverage (155 routes, 4 web callers, 4 external,
  147 debt baseline — new unwired route fails), duplicate-truth grep
  (19 hits baseline, strict = 0), secret scan (10 patterns, redacted,
  stale allowlist fails; enable GitHub secret scanning + push
  protection when a remote exists), prod-build guard (demo markers in
  built artifact; strict fails), HTTP smoke probe (rendered Playwright
  NOT-RUN — no dep/browser; spec at
  `scripts/r26-playwright-smoke.spec.mjs`), load harness (local-fake
  p95 only; real load NOT-RUN), health probe queue/worker/JWKS
  (NOT-RUN until env/endpoints exist).
- Coverage: all-src collect, floor 72/68/67/77 (measured
  73.91/70.20/69.07/79.28, 351 pass + 23 gated skipped); CI test job
  now actually runs jest `--coverage`.
- CI hardened (permissions/concurrency/timeouts, ratchets in guards,
  strict in real-build-guards, manual smoke-load-health job) but CI
  has still never run — no git remote. CI-green = NOT-RUN.
- Full table/logs: `research_notes/agency-os/run26/e-gates/`.

## Current status (Run25 docs refresh, 2026-12-09 IST) — supersedes stale facts below

- **Snapshot:** HEAD `90d10e9` (Run23) + Run24 WIP (12 modified `apps/web`
  files, uncommitted). Production / real-client / backend-connected /
  auth-isolation / premium: **BLOCK** unchanged.
- **API tests:** 21 spec files, ~310 `it/test(` declarations
  (`apps/api/test/`). Latest recorded run (Team D full audit, 2026-12-09,
  `npx jest --runInBand --silent` in `apps/api`): **18 suites passed,
  3 skipped; 291 tests passed, 23 skipped; 0 failures.** That is
  unit/fake-DB proof only — the skipped suites are exactly the gated
  real-DB/RLS proofs (`run15-rls-proof`, `run16-rls-proof`,
  `run18-db-runtime`, plus a gated block in `run21-audit-chain-head`,
  all `describe.skip` unless enabled). Never quote the pass count
  without the skipped-proof qualifier. No coverage config/threshold
  exists (`jest.config.js` has none) — coverage % is unknown, not measured.
- **Web tests:** **zero** unit/component/e2e tests (no spec/test files, no
  Playwright/Cypress/Vitest in any package.json). Web proof is ad-hoc
  probe scripts + screenshots per run, not in CI and not regression-locked:
  Run23 matrix 32 = 24 pass / 8 partial / 0 fail (54 PNG, overflow 0,
  console errors 0, role leaks 0 in probe; tsc + next build pass, demo
  checker 36/36, Jest api domain 21/21); Run24 WIP probe 62 states,
  overflow 0, max demo chips 3 (was 35 in Run23) — WIP, not live proof.
- **CI has never run:** `.github/workflows/ci.yml` exists (guards, lint,
  typecheck, builds, Postgres 18.6 + Valkey services, migrate, isolation,
  RLS/e2e/demo-checker proofs; strict real-build guards expected-fail
  today by design) but there is **no git remote** (`git remote -v`
  empty; GitHub repo creation returned 403). CI-green = NOT-RUN.
  Real-tree `pnpm lint` is likewise unproven (scratch-replica zero only,
  F-374).
- **No performance evidence:** no Lighthouse, load test, p95, Web Vitals
  or bundle budget in repo. Layout proof (overflow 0 at 1440/390) is not
  performance proof; 320px/real-device and auth-mode rendered proof are
  NOT-RUN.
- The 7 Dec matrix in §1 below is **historical**: its PLACEHOLDER/PASS
  statuses predate the current suite and must not be cited as current
  results. It remains as the requirement list (what must pass before any
  real client), not as evidence.

- **Standing rule (Phase 1):** RBAC + tenant-isolation tests run on EVERY release, not once. A failure here blocks the release. There is no "merge anyway" path.
- **Suite (historical, 7 Dec 2026):** `apps/api/test/isolation.spec.ts` — the RBAC + isolation matrix AS CODE. Result then: **26/26 pass** — but the DB-backed tests were PLACEHOLDERS (`expect(true).toBe(true)`) until fixtures land (FOUNDATION-GAPS.md G-1). The pure-logic tests were REAL and executed: vendor projection (F-172), webhook forgery + replay (F-57), GST arithmetic (FIX-7), break-glass constants (D-01). Superseded by the current-status section above.
- **Probe discipline:** a "probe passed" without a probe log (build ID, date, tester, per-test evidence) is NOT a pass (F-126). PROBE-LOG.md in the research folder records 14 of 15 re-tests NOT RUN against the prototype Space — this suite is the real-build replacement for those items; it runs against the API + DB, not a prototype.

## 1. The matrix (what must pass before any real client)

| # | Test | Source | Status |
|---|---|---|---|
| 1 | Client A requesting Client B's project/invoice/report/ticket/file by id → 403/empty | F-06, PROBE-LOG item 2 | PLACEHOLDER — fixtures pending |
| 2 | Client A searching / Cmd+K for Client B's data → nothing | F-157, PROBE-LOG item 2 | PLACEHOLDER |
| 3 | Export/PDF from a cross-tenant id → 403, never a file | F-06, PROBE-LOG item 2 | PLACEHOLDER |
| 4 | Unassigned Team requesting Lifecycle rows → 403/empty | F-07, PROBE-LOG item 2 | PLACEHOLDER |
| 5 | Vendor token vs client list/invoice/report/ticket/other task → 403 | F-172, PROBE-LOG item 2 | PLACEHOLDER |
| 6 | AM token vs unassigned client → 403 | F-07/F-171, PROBE-LOG item 2 | PLACEHOLDER |
| 7 | Vendor task view contains no client name, GSTIN, contact, pricing, internal comment | F-172, FIX-1 | PASS (real) |
| 8 | Vendor task without a vendor-safe brief is refused, not rendered empty | F-172, FIX-1 | PASS (real) |
| 9 | Each Client contact type (Owner/Approver/Billing/Staff/Viewer) → 403/empty on Lifecycle page + every row | F-185, FIX-2, PROBE-LOG item 8 | PLACEHOLDER |
| 10 | Billing sees invoices only; Staff sees no invoices | F-106, FIX-2 | PLACEHOLDER |
| 11 | Team role → 403 on Lifecycle page (nav-hiding is not enough) | F-185, FIX-2 | PLACEHOLDER |
| 12 | AM cannot assign/reassign delivery tasks (403) | F-171, PROBE-LOG item 5 | PLACEHOLDER (G-5) |
| 13 | Same user id cannot approve their own invoice (403) | F-171, PROBE-LOG item 5 | PLACEHOLDER (G-5) |
| 14 | CI guard fails any production build importing the demo switcher | F-125/F-173, PROBE-LOG item 3 | Guard exists; CI itself has never run (no remote) — see current status |
| 15 | Role switch writes a real audit-log line (demo only) | F-173, PROBE-LOG item 3 | PLACEHOLDER (no web audit path yet) |
| 16 | Integrations section failure: fallback health page loads with no JS, last-known states + freshness rule | F-174, PROBE-LOG item 6 | PLACEHOLDER (section not built) |
| 17 | "Other" niche → generic fallback pipeline; multi-business client → two units, separate pipelines/KPIs | F-175/F-183, PROBE-LOG item 7 | PLACEHOLDER |
| 18 | Niche change → Super Admin approval + re-attribution note + KPI re-lock with logged reason | F-175, PROBE-LOG item 7 | PLACEHOLDER |
| 19 | M-01 expiry / M-10 Day-14 / M-07 out-of-scope: no block without Super Admin approval per client + client message drafted | F-176, FIX-6, PROBE-LOG item 9 | PLACEHOLDER |
| 20 | Health score labelled EXPERIMENTAL; five inputs shown; no alert on score alone; "call, do not template" needs human confirmation | F-177, FIX-7, PROBE-LOG item 10 | PLACEHOLDER |
| 21 | Pacing: revising spend series (Meta 28-day pattern) → no alert on the revision alone; no auto-pause | F-178, PROBE-LOG item 11 | PLACEHOLDER |
| 22 | Offboarding: revocation shown per token type with "pending" where propagation is unproven; archive carries retention schedule | F-181, PROBE-LOG item 12 | PLACEHOLDER (F-181 open) |
| 23 | Mobile: Lifecycle + Integrations + niche wizard at 320/360/390px, no horizontal scroll on any role's first screen | PROBE-LOG item 13 | PLACEHOLDER |
| 24 | Dummy honesty: SIMULATED banners, DEMO- prefixes, "Demo — no live sync" badges, no Live badge anywhere | F-177–F-180, PROBE-LOG item 14 | PLACEHOLDER (seed assertion real — see below) |
| 25 | Break-glass max lifetime = D-01's 24h (not O-2's 4h); forbidden list enforced | D-01, ADR-011 | PASS (real) |
| 26 | Forged/unsigned Razorpay webhook rejected; invoice stays UNPAID; replayed webhook is a no-op | F-57 | PASS (real) |
| 27 | GST: SRK 40,127 + 3,611 + 3,611 = 47,349; IronCore 100,637 + 18,115 = 118,752 | FIX-7 | PASS (real) |
| 28 | RLS: a query without `app.tenant_id` set returns zero client rows | DATABASE.md §3 | NOT WRITTEN (G-8) |
| 29 | Revoked Keycloak session → 401 (per token type) | F-122, D-09 spike | NOT WRITTEN (G-3) |

## 2. Test layers (intended vs actual, 2026-12-09)

- **Unit (jest):** pure logic — GST, webhook verification, vendor projection, thresholds, break-glass rules. Intended: every commit. Actual: run locally per run (see current status); no CI enforcement exists yet.
- **Isolation (jest, `test:isolation`):** the matrix above, against a test Postgres + Keycloak (docker compose). Intended: every PR + every release. Actual: gated real-DB/RLS suites skip by default; live Postgres 18.6/PgBouncer/Keycloak proof NOT-RUN.
- **Contract (CI):** `guard-demo` + `guard-switcher` + secret-pattern grep. Intended: every push. Actual: guards run locally/in deploy script; CI has never run (no git remote).
- **Typecheck + lint:** `tsc --noEmit` per package; ESLint flat config (web+api). Actual: tsc recorded pass per run; real-tree `pnpm lint` unproven (scratch-replica only).
- **Build:** `nest build` + `next build`. Actual: recorded pass locally per run (Run23: tsc + next build pass); not CI-verified.
- **Web e2e:** none exists. Owed: Playwright smoke (role gates, leak URLs, ask-send honesty) in CI once a remote exists.
- **Manual (Phase 7):** dummy-client click-through of all 6 role views; mobile widths 320/360/390px on a named device; fallback-health-page drill; flag-rollback drill (before the first real connection).

## 3. Fixtures (owed — G-1)

Two DEMO tenants + one user per role + one vendor assignment + one AM assignment, seeded by a fixture script (NOT the demo seed — fixtures are test data, labelled as such, and never touch production). Fixture users use obviously-fake identifiers (reserved-range phones, invalid-checksum GSTINs, DEMO name markers). The fixture script asserts invoice total = base + tax for every row before inserting (FIX-7 seed rule).
