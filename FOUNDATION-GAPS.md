# Agency OS — Foundation Gaps (Guardian + Devil's Advocate STRICT)

This file lists the weakest parts of the foundation, downgraded honestly.
G-1–G-5 are the original five (Guardian + Devil's Advocate STRICT);
G-13–G-15 were added by the 7 Dec 2026 specialist/ops pass. Each gap names:
what is weak, what attack stands against it, what the downgrade is, and what
closes it. **Verified** = confirmed by a live/official source or by a test
run in this session. **Partial** = one source / mechanism confirmed, consequence
judged. **Unverified** = design decision / judgement.

## G-1 — WEAKEST: the Prisma schema has never been validated by Prisma itself

- **What:** `packages/db/prisma/schema.prisma` (33 models as of 7 Dec 2026, was 21) is written but
  `prisma validate` and `prisma generate` could NOT run in this sandbox.
- **Evidence (Verified, this session + re-attempted 7 Dec 2026 ~19:56 IST):** `prisma validate` failed 3 times with
  `ECONNRESET` / `Error: aborted` at the engine-download step (TLS socket
  closed), and a 4th attempt on 7 Dec 2026 ~19:56 IST failed identically.
  `pnpm rebuild @prisma/engines` ran without error but produced no
  engine binary. `curl -I https://binaries.prisma.sh` returns 200 (via proxy)
  and `registry.npmjs.org` returns 200 — so the reset is specific to the
  Prisma CLI's download path, not a general network outage. The CLI was NOT
  retried a 5th time (a blocked call is not fixed by repetition).
- **Attack that stands:** a hand-written schema can carry a relation error
  (wrong `@relation` name, missing back-relation, bad `@@unique` on nullable
  fields) that only `prisma validate` catches. Until it runs, every claim
  about the schema — including the RLS/isolation design that depends on it —
  is **Unverified as a Prisma fact**. The API type-checks against a stub, not
  the real client, so a schema error would ALSO be invisible to `tsc` today.
- **Downgrade:** the schema is labelled **UNVALIDATED — build-start-day gate**.
  No migration exists. No code path reads a real database. The
  `prisma-client.stub.ts` (in `apps/api/src/tenancy/`) is the ONLY reason
  `tsc` and the isolation suite pass — it is marked as a stub in its header,
  and the build-start checklist requires deleting it after `prisma generate`.
- **Closes when:** on build-start day (normal machine/CI), `pnpm db:generate`
  + `pnpm db:migrate` pass, the `@agency-os/db` paths entry is removed from
  `apps/api/tsconfig.json`, and `tsc` passes against the REAL client.
  Owner: Phase 5 entry check. Until then, no DB-backed claim may be cited.

## G-2 — The assigned-tenant list for Admin / AM / Team is empty by default

- **What:** `KeycloakGuard.resolveAccessibleTenants()` returned `[]` for
  ADMIN / ACCOUNT_MANAGER / TEAM (only TaskAssignee rows were consulted, and
  no assignment model existed yet). Super Admin returns `null` (all); CLIENT
  returns exactly their own tenant.
- **NARROWED 7 Dec 2026 (specialist pass):** the guard now unions three
  sources — ClientAssignment rows (live), PowerGrant tenants, TaskAssignee
  rows — and the specialist dashboard resolves the same three. A member with
  assignments now sees their clients. What is STILL open: a member with no
  rows still sees nothing (deny by default, safe but silent), there is no
  Admin/AM assignment UI, and the AM dashboard route returns a SPEC note,
  not a handoff list. The "empty list" still looks like a data bug, not an
  access bug — and the temptation to "fix" it by widening access is still
  the exact failure (F-07) the guard exists to prevent.
- **Attack that stands:** the guard is deny-by-default, which is safe — but
  it means the first real Admin/AM/Team login will see NOTHING until the
  assignment model lands. The "empty list" is indistinguishable from "no
  assignments" in the UI, so a misconfigured assignment will look like a
  data bug, not an access bug. Worse, the temptation will be to "fix" it by
  widening access — the exact failure (F-07) the guard exists to prevent.
- **Downgrade:** labelled **Unverified — assignment model not built**. The
  guard code states the gap in a comment at the exact line. No widening is
  permitted as a fix: the assignment model (client-assignment table + Admin
  assignment UI) is a Phase 5 first-sprint item, and the isolation suite's
  F-07 tests are placeholders until fixtures land.
- **Closes when:** the assignment model exists, fixtures cover F-07, and the
  F-07 placeholder tests are replaced by real assertions.

## G-3 — Keycloak revocation is a wired call site with no implementation

- **What:** `KeycloakGuard.assertNotRevoked()` is a no-op placeholder. The
  guard calls it on every request (the call site is real), but the revocation
  list does not exist yet.
- **Attack that stands (F-122):** a revoked session — a stolen Super Admin
  token, a fired employee's session, a compromised login — remains valid
  until its natural expiry, because nothing checks revocation. The guard
  verifies the signature (good) but not the session state (the actual
  F-122 failure). A reviewer who reads "revocation checked" in the guard
  and stops there will believe F-122 is closed. It is not.
- **Downgrade:** labelled **Unverified — revocation NOT implemented**. The
  method header says so in plain language. Session lifetimes are also
  undecided (D-09: set in the Phase 5 spike, recorded as an amendment).
- **Closes when:** the Phase 5 Keycloak spike implements the revocation list
  (Keycloak admin events / backchannel logout), the spike's pass criteria
  (D-09) include "session revocation working per token type", and the
  isolation suite asserts a revoked token gets 401.

## G-4 — Break-glass alerting (portal + email + WhatsApp) is not wired

- **What:** `BreakGlassService.createGrant()` writes the grant + the immutable
  audit entry (controls 1–5 of D-01 are enforced in code), but control 6 —
  "instant alert on grant creation AND first use, on every channel" — is a
  comment, not a call. The notifications module does not exist yet.
- **Attack that stands:** a break-glass grant created while the founder is
  unreachable is invisible until the 72h post-use review — which is exactly
  when the founder is back. The grant's whole safety case is "every use is
  visible"; without the alert, the use is visible only in a log nobody is
  watching. A malicious or mistaken use during the grant window would be
  discovered late, not instantly.
- **Downgrade:** labelled **Unverified — alert not wired**. The service
  comment names the gap at the exact line. The audit entry is the record
  meanwhile — it is not the alert.
- **Closes when:** the notifications module exists, the grant creation and
  first-use paths call it, and a test asserts the alert fires (or the
  failure to send appears in the failed-sends list, F-21 family).

## G-5 — F-171 (Account Manager decision-rights) is still open, and the code knows it

- **What:** the isolation suite's F-171 tests are placeholders. The
  human-readable decision-rights list (AM decides X, Admin decides Y, both
  escalate Z) was owed by the Phase 3b fix pass and is still owed. The
  Keycloak realm gives AM a role, and ROLES-DEEP §6.1 states what AM cannot
  do — but there is no machine-readable permission matrix for AM, and no
  test that AM cannot assign/reassign delivery tasks or approve their own
  invoice.
- **Attack that stands:** AM is the role most likely to be handed to a real
  person first (the founder holds it at first, then hires). An AM who can
  reassign delivery tasks — or approve an invoice they raised — is an
  F-171 failure with a real person's name on it. The realm role existing
  without the matrix invites exactly that drift.
- **Downgrade:** labelled **Unverified — decision-rights list owed**.
  `packages/shared` does not encode AM permissions; the guard treats AM like
  Admin for assignment resolution (G-2) until the matrix lands.
- **Closes when:** the AM decision-rights list is written (human-readable),
  encoded as a permission-matrix allowlist (same-user-ID = 403), and the
  F-171 tests pass against fixtures.

## G-13 — Preview read-only is enforced only in the new services

- **What:** `assertNotPreviewMutation()` is called by every new mutation
  service (specialists, assignments, threads, vault) — but the pre-existing
  services (CRM, Finance, Projects) do not call it. A Super Admin inside a
  preview could still mutate through an old service method, because the
  preview flag is never consulted there.
- **Attack that stands:** the preview's whole safety case is "looking, never
  touching". An old mutation path inside a preview breaks it silently — the
  change would be attributed to the previewing admin's own context, not the
  target member, and the audit log would show a mutation during a preview
  with no refusal.
- **Downgrade:** labelled **Unverified — enforcement scope incomplete**.
  New services are covered; old ones are not. No preview may be offered in
  the UI until this closes.
- **Closes when:** a global guard/interceptor refuses mutations when
  `ctx.isPreview` is set (one choke point, not per-service calls), and a
  test asserts a previewed mutation through a pre-existing service is refused.

## G-14 — AM dashboard is a SPEC note, not a handoff list

- **What:** `GET /specialists/am/dashboard` returns a note pointing at
  ARCHITECTURE.md §9. The AM's real dashboard (assigned clients' open
  handoffs + waiting approvals) needs the AM assignment model (G-2
  remainder) and does not exist yet.
- **Downgrade:** labelled **Unverified — SPEC only**. The route exists so
  the URL contract is fixed; it returns no client data.
- **Closes when:** the AM assignment model lands and the route returns the
  AM's handoffs filtered by the same server-side rules as D-17.

## G-15 — INVOICE_DUE / RENEWAL_DUE do not reach CLIENT recipients yet

- **What:** the notification engine builds INVOICE_DUE and RENEWAL_DUE
  drafts only for recipients listed in each invoice/contract's
  `clientUserIds`. The service's recipient resolver leaves those lists
  empty (the client-user list per tenant is not resolved yet), so those two
  categories fire for nobody on the client side. Team-side categories
  (DUE_SOON, OVERDUE, APPROVAL_WAITING, TOKEN_EXPIRY) fire; CLIENT_WAITING
  fires from ticket state.
- **Attack that stands:** none (fail-silent in the safe direction — no
  notification fires, rather than a wrong-client notification). The cost is
  a missing reminder: an invoice due in 3 days produces no client nudge.
- **Downgrade:** labelled **Unverified — resolver owed**. The engine code
  states the gap in a comment at the exact line. The gap is visible in the
  unsent-outbound list only once drafts exist — until the resolver lands,
  the absence itself is invisible, so this entry is the record.
- **Closes when:** the resolver maps each invoice/contract to its tenant's
  billing/owner contacts, and a test asserts an INVOICE_DUE draft reaches
  exactly those users and no one else.

## Other honest limitations (not in the top 5, recorded so they are not lost)

- **G-6 — `pnpm add` blocked in this sandbox** (chown EPERM on the lockfile
  temp file, reproduced twice; plain `chown` works, so the failure is
  pnpm's lockfile-rewrite path on this FS). `@types/jest` + `@jest/globals`
  were NOT added; `test/jest-globals.d.ts` is a shim to be deleted on
  build-start day after running the `pnpm add`. Verified (this session).
- **G-7 — Node version drift:** this sandbox runs Node v24.22.1; the stack
  pins Node 22 LTS. `pnpm install` + all builds/tests ran under v24 with
  engine warnings. Everything verified here must be re-verified under Node 22
  on build-start day. Verified (this session).
- **G-8 — RLS policies are not written.** `DATABASE.md` §3 specifies them and
  `withTenant()` sets `app.tenant_id`, but the migration that creates the
  policies does not exist (no migration exists at all — G-1). RLS is a design
  doc, not a control, until the migration lands. Unverified.
- **G-9 — The Keycloak + Superset spikes have not run.** Both primaries are
  CONDITIONAL (D-08/D-09). If either spike fails, the fallback triggers
  (Better Auth pinned / Recharts-only). No spike result exists. Unverified.
- **G-10 — No cost/budget line.** DECISIONS.md §12: not decided. No number in
  this repo is a budget. Unverified.
- **G-11 — Agency identity (MAD HUNT MEDIA) arrived 19:06 IST, after this
  foundation was scaffolded.** The OS must use the Mad Hunt theme/UI (dark
  maroon, cream, red accent, black, serif headlines, "M" logo) — recorded
  here so the Phase 5 frontend build applies it. The foundation has no
  design tokens yet; the theme is NOT applied. SkillUpLemon is a client +
  talent pipeline, not the OS owner; its course business is out of scope
  unless the founder says otherwise. (Source: MEMORY.md update 7 Dec 2026
  19:06 IST — photo + web research; site claims not independently verified.)
- **G-12 — `nest build` emits `.d.ts` files** (declaration: true). Harmless
  dead weight in dist/; not a defect, recorded for the Phase 5 cleanup.
