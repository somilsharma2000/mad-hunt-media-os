# Agency OS — Build-Start Checklist (Phase 5 entry)

Run these on build-start day, in order. Nothing here is optional. Each step
names its evidence: a command that must pass, or a file that must exist.
Do NOT mark a step done on the basis of this foundation alone — several steps
were BLOCKED in the sandbox and are labelled as such.

## 0. Environment (do first)

- [ ] **Node 22 LTS installed** (`node --version` → v22.x). The sandbox ran
  v24.22.1; everything verified here must be re-verified under Node 22.
  Evidence: `node --version` output.
- [ ] **pnpm 10 installed** (`pnpm --version` → 10.x). If `corepack` is
  absent: `npm install -g pnpm@10.0.0` (official npm registry — Verified).
- [ ] **Copy env from the vault:** `cp .env.example .env`, fill every value
  from Coolify secrets / the vault. Never commit `.env`.

## 1. Install + re-pin (D-10 rule)

- [ ] `pnpm install --frozen-lockfile` — must pass with zero engine warnings
  under Node 22.
- [ ] **Re-pin live:** open each official source in `PIN-TABLE.md`, record
  the current version + date + URL, update the `package.json` ranges and
  `PIN-TABLE.md`. Never pin from memory. Evidence: updated PIN-TABLE.md with
  build-start-day dates.
- [ ] **Fix the test-types shim (G-6):** `pnpm add -D @jest/globals @types/jest`
  (blocked in the sandbox by a chown EPERM on the lockfile temp — expect it
  to work on a normal machine/CI), then DELETE
  `apps/api/test/jest-globals.d.ts`. Evidence: `pnpm test:isolation` still
  passes without the shim.

## 2. Database (G-1 — the blocked gate)

- [ ] `docker compose up -d postgres valkey keycloak` — all three healthy.
- [ ] `pnpm db:generate` — **must pass**. Blocked in the sandbox
  (Prisma engine download ECONNRESET, 3 attempts). If it fails here too,
  do not work around it with a stub — diagnose the engine download first.
- [ ] `pnpm db:migrate` — first migration from `schema.prisma`. Evidence:
  migration files exist; `prisma validate` passes.
- [ ] **Remove the stub:** delete `apps/api/src/tenancy/prisma-client.stub.ts`
  and the `@agency-os/db` paths entry in `apps/api/tsconfig.json` and
  `tsconfig.test.json`. Then `pnpm typecheck` must pass against the REAL
  client. Evidence: `tsc --noEmit` clean with no stub in the tree
  (`grep -r "prisma-client.stub" apps/ packages/ || echo "stub gone"`).
- [ ] **RLS migration (G-8):** write the migration that creates the RLS
  policies in `DATABASE.md` §3 (deny-by-default, `app.tenant_id`). Evidence:
  a test that a query without the RLS setting returns zero client rows.

## 3. Spikes (D-08 / D-09 — conditional primaries)

- [ ] **Keycloak spike (D-09, first two weeks of Phase 5):** Keycloak up as a
  Coolify service; login + MFA + role + client-scope flows for all 4 roles
  (+ Account Manager + Vendor sets); session revocation per token type
  (closes G-3); RBAC matrix test passing. **Pass criteria are in D-09.**
  If it fails: switch to Better Auth pinned (re-pinned live) and record the
  switch + reason in `DECISIONS.md` as an amendment.
- [ ] **Superset spike (D-08):** embedded dashboard per client with locked
  `client_id` filter, white-label PDF export path, RBAC mirror demonstrated.
  If it fails: fallback is in-app Recharts only for clients — no embedded BI
  ships half-working.
- [ ] **Session lifetimes + on-call minutes-to-respond:** set in the spikes,
  recorded in `DECISIONS.md` as amendments (D-09 §"What is NOT decided here",
  D-05).

## 4. Verification gates before the first real client

- [ ] `pnpm test:isolation` — 26/26 pass AND the DB-backed placeholder tests
  replaced by real fixture assertions (F-06, F-07, F-172, F-185, F-171).
  Evidence: jest output + fixtures in `apps/api/test/`.
- [ ] `pnpm guard:demo && pnpm guard:switcher` — both PASS in CI.
- [ ] **Timed restore (D-05):** one restore on a second host, measured time
  recorded; RTO re-written to the measured number if it misses 4h.
- [ ] **Cost round (DECISIONS.md §12):** per-user / per-1,000, monthly +
  yearly, with FX rate + date + IGST + WhatsApp + VPS + S3 lines.
- [ ] **Legal/CA confirmations:** Metabase gate (only if Metabase is ever
  proposed — Superset is primary); SAC code + GST rate; DPDP/DPO status;
  e-invoicing threshold applicability.
- [ ] **F-120 (Meta INR migration):** confirm whether any live WABA / ad
  account exists; if none, record "no live accounts" and close F-120 by
  evidence (see `FOUNDER-NEEDED.md` in the research folder — 7 items, all
  F-120). Deadline 31 Dec 2026 (Verified).
- [ ] **Platform verification (Phase 6, from Week 1, in parallel):** Meta
  Business verification + app review, Google Ads / GA4 / YouTube, LinkedIn.
  No real client data onboarded before verification + isolation tests pass.

## 5. What to do with this checklist

- Check a box only with the evidence named beside it. A box checked without
  evidence is a lie in the repo.
- Anything that fails here stops Phase 5 entry. There is no "proceed anyway"
  path — the Guardian review blocks it.
