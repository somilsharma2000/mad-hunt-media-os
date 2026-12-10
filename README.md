# Agency OS — Real-Build Foundation

- **Scope LOCKED:** internal operating system for ONE social media / digital agency. **NOT SaaS.**
- **Quality bar:** Advanced, Dubai / US top-agency standard. No feature cuts.
- **Status (11 Dec 2026 audit):** production / real-client launch **BLOCKED**. Repository `main` HEAD inspected at `9027d44b0efa821b1c84cfd6451bb02709dd9652`. GitHub Actions CI run #9 for that exact commit is GREEN for `guards`, `typecheck-build`, `test`, and `proofs`; `smoke-load-health` and `real-build-guards` were SKIPPED, so this is not production-release proof: https://github.com/somilsharma2000/mad-hunt-media-os/actions/runs/48410861239. Current release blockers include: no verified hosted API/Postgres/Valkey/Keycloak deployment; no proven real user login/session revocation; demo role selection/seed still fail strict real-build guards; integration adapters remain stubs; no production restore drill, monitoring/alerting proof, or full rendered browser/mobile acceptance. The GitHub repository is currently **public**; confirm source-disclosure intent and move to private before placing sensitive implementation details or operational configuration here. No real credentials, customer records or real payment keys should be committed. Canonical requirements and launch gates: `docs/MASTER-DOCUMENT.md` Appendix C plus the current launch baseline appendix. Preview availability must never be represented as production readiness.
- **Authority:** `~/workspace/research_notes/agency-os/DECISIONS.md` (D-01–D-10). Where this repo and a D-decision disagree, the D-decision governs — flag the conflict, never silently pick a side. The one known conflict is recorded in `ADRs/ADR-011-break-glass-expiry-conflict.md`.
- **Labels:** **Verified** = confirmed by a live/official source opened directly. **Partial** = one source only, or a mechanism confirmed with the consequence judged. **Unverified** = a design decision / judgement. No invented statistics anywhere.

## Stack (per DECISIONS.md)

| Layer | Choice | Status |
|---|---|---|
| Frontend | Next.js 16.4.6 + React 19 + Tailwind v4 + shadcn/ui | Scaffolded, `next build` passes |
| Backend | NestJS 11.2.12 (Fastify) + TypeScript, Node 22 | Scaffolded, `nest build` passes |
| Database | PostgreSQL 18 + Prisma 7.10.1 (NOT 8 RC) | 70 models; Prisma validate/generate/migrate-diff PASS locally |
| Auth | **Keycloak (primary, D-09)** — Better Auth pinned fallback, NOT installed | Realm skeleton + JWKS guard; spike-gated |
| BI | **Apache Superset (primary, D-08)** — Metabase only with written legal sign-off | Not installed; spike-gated |
| Jobs | BullMQ 6.7.13 on Valkey | Queues defined; no workers yet |
| Files | AWS S3 ap-south-1 (dummy config only) | Adapter refuses without credentials |
| Billing | Razorpay adapter (webhook HMAC + idempotency, no live keys) | Handler written, no keys |
| Hosting | Coolify on 1 Mumbai VPS + Cloudflare + GitHub Actions | Compose file for local dev only |

Exact pinned versions + the live re-pin check of 7 Dec 2026: see `PIN-TABLE.md`. D-10 rule: **re-pin live on build-start day from official sources, never from memory.**

## How to run (local dev)

```bash
# 1. Prereqs: Node 22 (see .nvmrc), pnpm 10
#    NOTE: this sandbox runs Node v24.22.1 — engines warn. Use Node 22 on build-start day (see GAPS G-7).
nvm use 22            # or fnm/volts equivalent
corepack enable       # pnpm via corepack; if corepack is absent: npm install -g pnpm@10.0.0

# 2. Install (lockfile committed; --frozen-lockfile in CI)
pnpm install

# 3. Environment — copy and fill from the vault. NEVER commit a filled .env.
cp .env.example .env

# 4. Start infra (Postgres 18, Valkey, Keycloak) — local dev only
docker compose up -d postgres valkey keycloak

# 5. Database — BLOCKED in this sandbox, REQUIRED on build-start day:
pnpm db:generate     # Prisma 7 client (engine download failed here — see FOUNDATION-GAPS.md G-1)
pnpm db:migrate      # apply migrations (none exist yet — first migration is a Phase 5 task)

# 6. Dev servers
pnpm dev              # web :3000, api :3001 (turbo)
```

## What is dummy, what is not built yet

| Area | State |
|---|---|
| Demo seed (`packages/db/prisma/seed-demo.ts`) | DEMO only, behind `DEMO_SEED_ENABLED`. CI fails any real build with it on. Two DEMO tenants, DEMO- invoices, GST asserted. |
| Integration adapters (`apps/api/src/integrations/adapters/`) | STUBS. Every `sync()` throws NOT_CONNECTED. No live calls. |
| S3 adapter | Refuses without vault credentials (`DUMMY-NO-STORAGE`). |
| Razorpay | Webhook verification + idempotency implemented; no keys, no live calls. |
| Keycloak | Realm skeleton + guard written; spike NOT run (D-09 gate). Revocation list is a documented gap (G-3). |
| Superset | Not installed; spike NOT run (D-08 gate). |
| Frontend | Dashboard + client portal + role separation built (demo/SSO preview; real login not live). |
| Tests | Isolation suite: 26/26 pass (pure-logic tests real; DB-backed tests are placeholders until fixtures land — G-1). |
| Specialist portals (D-12–D-17, 7 Dec 2026) | Models + pure rules + services + controllers + 22 tests. 8 dashboards (7 specialist + AM), per-person powers, preview-as-member, handoff machine. Pure-logic tests real; DB-backed service paths throw via the stub until a real DB lands (G-1). |
| Assignment / threads / notifications / vault (D-18–D-21, 7 Dec 2026) | Models + pure rules + services + controllers + cron jobs + 23 tests. WhatsApp adapter + e-sign are stubs throwing NOT_CONNECTED / ESIGN_NOT_CONFIGURED — no real message, no real signature. Notification INVOICE_DUE/RENEWAL_DUE to CLIENT recipients does NOT fire yet (client-user resolver owed, G-15). |

## Repo layout

```
apps/web/            Next.js 16 — agency dashboard + client portal (route groups)
apps/api/            NestJS 11 — API, guards, tenant context, modules
  src/auth/          Keycloak guard, roles decorator, break-glass service
  src/tenancy/       TenantContext (AsyncLocalStorage) + tenant-scoped Prisma
  src/crm/ src/projects/   Module skeletons (CRM, Projects + vendor projection)
  src/finance/       GST math + Razorpay webhook (HMAC + idempotency)
  src/integrations/  Adapter interface + 11 platform stubs + S3 adapter
  src/jobs/          BullMQ queue names (one renewal job per surface)
  src/specialists/   Specialist portals: powers, preview, handoff, dashboards (D-12–D-17)
  src/assignments/   Super Admin assignment + handover notes (D-18)
  src/comms/         In-OS threads + WhatsApp channel adapter stub (D-19)
  src/notifications/ Notification engine (pure) + cron jobs (D-20)
  src/vault/         Docs vault + e-sign stub (D-21)
  src/ops/           Ops controller: assignments, threads, notifications, vault routes
  test/              RBAC + isolation matrix as code (isolation.spec.ts) + specialist.spec.ts + assignment-comms.spec.ts
packages/shared/     Roles, niches, thresholds, health-score, GST constants (D-01–D-10) + specialist/notification/vault constants (D-12–D-21)
packages/db/         Prisma schema (tenant_id on every row) + DEMO seed
ADRs/                One ADR per decision D-01–D-10 + ADR-011 (D-01/O-2 conflict)
docs (root .md)      PRD, ARCHITECTURE, DATABASE, API-SPEC, PLAN, TESTING, SECURITY, INTEGRATIONS-SPEC
scripts/             CI guards: guard-demo (demo seed off), guard-switcher (no switcher in prod builds)
```

## The rules that decide everything else

1. **Tenant isolation at the DB/query layer, not by hiding menu items** (F-06). A client URL-guessing another client's ID gets nothing.
2. **Deny by default.** No tenant context = no data. No `@Roles()` = no access.
3. **Super Admin only touches integrations** (F-INT-*). All 11 connection types live in ONE Integrations section.
4. **No threshold fires an irreversible action on its own** (F-176). Blocks are warn + human decision + client message.
5. **Money truth is the webhook, never the browser callback** (F-57).
6. **Health score is advisory-only + experimental, never client-visible** (D-03a).
7. **Demo data is labelled DEMO everywhere** (FIX-7). A realistic-looking demo number is a defect.
8. **The demo role switcher never ships** (F-125/F-173). CI enforces it behaviourally.

## Verification evidence (this foundation, 7 Dec 2026)

- `pnpm install` — PASS, 738 packages, `pnpm-lock.yaml` committed. (Installed in this sandbox with Node v24.22.1; engines warn — see GAPS G-7.)
- `pnpm --filter @agency-os/api exec jest --testPathPatterns=isolation` — **26/26 pass**.
- `tsc --noEmit` (web, api, shared) — clean. `nest build` — `dist/main.js` exists. `next build` — passes (route `/` + middleware).
- `node scripts/guard-demo.mjs` / `guard-switcher.mjs` — PASS.
- Prisma validate/generate/migrate-diff — PASS locally (later runs). Hosted DB proof still BLOCK.
- `pnpm add` — **BLOCKED in this sandbox** (chown EPERM on lockfile temp). `@types/jest` / `@jest/globals` not added; test globals declared in `test/jest-globals.d.ts` shim (G-6).
- Specialist + ops pass (7 Dec 2026 ~20:00 IST): `jest --runInBand` — **71/71 pass** (3 suites: isolation 26 + specialist 22 + assignment-comms 23). `tsc --noEmit` (api) — clean after rebuilding `@agency-os/shared`. Prisma schema now 70 models; validate/generate/migrate-diff PASS locally.

See `FOUNDATION-GAPS.md` for the 5 weakest parts (Guardian + Devil's Advocate STRICT) and `BUILD-START-CHECKLIST.md` for the exact commands that remain.
