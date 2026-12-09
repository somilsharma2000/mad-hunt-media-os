# ChatGPT Audit Handover — Mad Hunt Media Agency OS

Date: 2026-12-09 (IST). Repo: https://github.com/somilsharma2000/mad-hunt-media-os
Live demo preview (SSO-gated, demo data only): https://mad-hunt-media-os.vercel.app

## What this is
Internal operating system for ONE social-media/digital agency (Mad Hunt Media, Jaipur).
NOT SaaS for other agencies. One dashboard for all clients, auto-updated
analytics/reports, and a client portal where each client sees only their own
business, work status, approvals, invoices, reports, tickets and handlers.
Roles: Super Admin (founder), Admin (team leads), Team/specialists,
Account Manager (assigned clients only), Client (own data only).
All integrations are controlled only by Super Admin from one section.
No feature cuts; arrange features so neither agency nor client faces issues.
Quality bar: advanced Dubai/US top-agency standard, calm premium UI
(ivory base, maroon accent, red only for urgency/destructive).

## Stack
- Web: Next.js 16.4.6, React 19, Tailwind v4 (`apps/web`)
- API: NestJS 11.2.12, TypeScript, Node 22 (`apps/api`)
- DB: PostgreSQL 18 + Prisma (`packages/db`, 70 models, tenant_id everywhere, RLS)
- Auth: Keycloak primary (realm in `apps/api/keycloak/realm.json`), Better Auth fallback
- Jobs: BullMQ on Valkey; Files: S3 adapter (refuses without credentials)
- Billing: Razorpay adapter (HMAC + idempotency webhook, no live keys)
- Shared: `packages/shared`; Docs: README, ARCHITECTURE, PRD, SECURITY, DEPLOY, ADRs/

## Done (local code, verified by local gates)
- 70 Prisma models / 10 domains: identity/security, agency/client, work,
  approvals/files, support, money, reports/analytics, integrations, craft, ops.
- Role separation + client-data isolation design; demo seed labelled demo.
- Vertical slice code: client -> task -> submit -> client approval (exact version) -> ticket.
- Money logic: retainer, GST invoice snapshot, credit note, dispute, dunning, reconciliation.
- Connections backend/UI: Super-Admin-only, tenant-pinned, 8 OAuth slots fail-closed,
  step-up hardware MFA design, encrypted-token slots.
- Local gates at last run: lint 0/0, caller coverage strict PASS (214 routes, 0 unaccounted),
  axe 0 violations on captures, Prisma validate/generate/migrate-diff PASS,
  web tests 155/155, API Jest passing locally, build PASS.
- Code pushed to this repo 2026-12-09 (469 of 470 files; see CI note below).
- Secret scan: `node scripts/r26-secret-scan.mjs` PASS after scrubbing dev
  passwords out of docker-compose.yml (now env-var required) on 2026-12-09.

## NOT done / BLOCK (honest)
- Production BLOCK: no hosted DB/API/Keycloak/worker proof yet.
- No real login live (preview is SSO-gated demo, role self-selected in demo).
- CI workflow file `.github/workflows/ci.yml` exists locally but could NOT be
  pushed: GitHub App lacks workflow permission (403 on tree creation).
  CI has therefore NOT run on GitHub yet. Add the workflow via web UI or
  grant workflow permission, then verify CI green.
- No live integrations connected (Meta/Google/Instagram/GA4/Drive/Calendar OAuth,
  Razorpay, WhatsApp). All slots fail-closed / setup-pending.
- No real client data, real money, or real notifications delivered yet.
- F-120: Meta WhatsApp INR migration deadline 31 Dec 2026; WABA inventory /
  zero-accounts confirmation still pending from founder.
- Founder items pending: Mumbai hosting/payment/DNS, hardware MFA enrolment,
  GSTIN/legal + CA sign-off, roster/team confirmations, domain fix
  (madhuntmedia.com suspended; live site madhunt.skilluplemon.com).

## Critical path (next, in order)
1. Add CI workflow + CI green on GitHub.
2. Hosted Postgres + Keycloak + API + worker (Mumbai VPS/Coolify), migrations + RLS on real DB.
3. Real Super Admin login, demo/role-picker OFF.
4. One client end-to-end: onboarding -> task -> submit -> client approval -> ticket.
5. Invoice -> Razorpay test payment -> GST snapshot -> report -> one notification delivered.
6. Only then: OAuth breadth, craft/KPI depth, premium polish on real data.

## Audit prompt for ChatGPT
Audit this repository as an independent Devil's Advocate for a top Dubai/US
agency standard. Do not praise; find what breaks in real daily use with real
clients, real money and real data. Check: (1) tenant isolation / RBAC leaks
between clients and roles, (2) auth/session/revocation/break-glass holes,
(3) money correctness (GST, invoice sequence, payments, refunds, dunning),
(4) dead routes/buttons and frontend-backend disconnects, (5) notification
and approval correctness, (6) secrets/PII exposure, (7) what is demo-only
but looks real, (8) missing tests/CI/observability/backup proof.
For each finding: severity, file/line evidence, real-world failure scenario,
and the smallest correct fix. Separate verified findings from speculation.
End with: launch verdict (PASS/BLOCK), top 10 fixes in critical-path order,
and what you could not verify from the repo alone.
