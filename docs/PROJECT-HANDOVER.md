# Mad Hunt Media Agency OS — Complete Project Handover

Date: 2026-12-10 IST · Public repo: https://github.com/somilsharma2000/mad-hunt-media-os
Live demo preview (SSO-gated, DEMO data only): https://mad-hunt-media-os.vercel.app
Audit entry file: `CHATGPT-AUDIT-HANDOVER.md` (repo root). This file is the full detail.

> **Honest status first:** UI + backend code + schema exist locally and in this repo.
> **Production is BLOCK** — no hosted DB/API/Keycloak proof, no real login live,
> no real client workflow, no live integrations, no real money/notifications.
> Every number in screenshots is DEMO data, labelled DEMO in the UI.
> CI workflow file pushed (commit 035dcda); CI result unverified — not claimed green.

## 1. What this is / is not
- Internal OS for ONE agency (Mad Hunt Media, Jaipur). **NOT SaaS** for other agencies.
- One dashboard: all clients, tasks, approvals, reports, analytics, finance, tickets, team.
- Client portal: each client sees ONLY own business, work status, approvals, invoices,
  reports, tickets, handlers. Client data must never mix — top security rule.
- All integrations in ONE section, controlled only by Super Admin.
- No feature cuts. Quality bar: advanced Dubai/US top-agency standard, calm premium UI
  (ivory base, maroon accent, red only urgency/destructive), phone + laptop both first-class.

## 2. Roles and who sees what
| Role | Sees | Never sees |
|---|---|---|
| Super Admin (founder) | Everything: clients, money, team, integrations, settings, audit | — |
| Admin (team lead) | Team/workload, approvals, tickets, clients, settings | Agency money |
| Account Manager | Assigned clients end-to-end incl. billing | Unassigned clients |
| Team / specialist | Only own assigned work + tickets | Money, other clients' work |
| Client | Own dashboard, organisation, invoices, reports, approvals, tickets | Other clients, margins, internal costs, health score |

Specialist types (SEO, Designer, Shoot, Content, Paid Ads, Website, Branding, Support,
Finance/Ops) are Team + type tag; FINANCE is view-only for specialists by construction.
Per-person powers (PowerGrant) sit on top of roles; Super Admin creates everyone and can
revoke anything. Preview-as-member: read-only, max 60 min, logged. Break-glass: named
deputy + hardware MFA + second approver + 24h expiry + immutable audit (D-01).

## 3. Screens / sections (screenshots in `docs/screenshots/`)
Captured 2026-12-10 from local build, Super Admin role unless noted.
Laptop = 1440×900, Phone = 390×844. All data shown is DEMO.

| Section | What it does | Laptop | Phone |
|---|---|---|---|
| Dashboard/Home | "Needs you now" ranked decisions first, then money, clients, work summary (Answer→Evidence→footnote) | screenshots/laptop-dashboard.svg | screenshots/phone-dashboard.svg |
| Clients | 9 setup-pending roster entries, client detail, assignments, contacts | screenshots/laptop-clients.svg | screenshots/phone-clients.svg |
| Finance | Money first: billed/collected/outstanding, needs-chasing, invoice register with compact search | screenshots/laptop-finance.svg | screenshots/phone-finance.svg |
| Approvals | Version-locked approval queue; approver ≠ maker; client approves exact version | screenshots/laptop-approvals.svg | screenshots/phone-approvals.svg |
| Tickets | Support queue, SLA clock (P1 4h/P2 24h/P3 72h/P4 5bd), routing | screenshots/laptop-tickets.svg | screenshots/phone-tickets.svg |
| Team | Workload, capacity, leave, specialist assignment | screenshots/laptop-team.svg | screenshots/phone-team.svg |
| Reports | Verdict first, six-section monthly report, bad-news section mandatory, source/sync labels | screenshots/laptop-reports.svg | screenshots/phone-reports.svg |
| Integrations | Super-Admin-only connections, 8 OAuth slots fail-closed, setup-pending states | screenshots/laptop-integrations.svg | screenshots/phone-integrations.svg |
| Settings | Agency settings, roles/powers entry, ops surfaces | screenshots/laptop-settings.svg | screenshots/phone-settings.svg |
| Client dashboard | Client-role home: only own business | screenshots/laptop-client-dashboard.svg | screenshots/phone-client-dashboard.svg |
| Operations (staff route) | Ops/alerts/backup honest surface (PENDING labelled) | screenshots/laptop-operations.svg | screenshots/phone-operations.svg |
| Client work slice (staff route) | Vertical slice surface: client→task→submit→approval→ticket (PENDING labelled) | screenshots/laptop-vertical-slice.svg | screenshots/phone-vertical-slice.svg |
| Login | Keycloak login entry (not live in production yet) | screenshots/laptop-login.svg | screenshots/phone-login.svg |

Not built yet (honest): Projects section is a defined-but-not-built nav row.
Search is never the hero: quiet global search + compact list toolbars only.

## 4. Architecture / structure
```
apps/web        Next.js 16.4.6 + React 19 + Tailwind v4 — dashboard + client portal
  src/app       routes: / (sections via ?section=), /operations, /vertical-slice,
                /premium-fixture, /auth/login|callback|logout
  src/components/sections  Home, Clients, Finance, Approvals, Tickets, Team,
                Reports, Integrations, Settings, ConnectionsPanel
  src/lib       roles.ts (nav/visibility single source), demo-seed, api client
apps/api        NestJS 11.2.12 (Fastify), Node 22 — 215 route decorators
  src/auth, tenancy, crm, projects, finance, integrations, connections, craft,
  specialists, assignments, comms, notifications, vault, ops, work, wiring,
  security, audit, health, import, artefacts, worker, jobs
packages/db     PostgreSQL 18 + Prisma, 70 models, tenant_id on rows, RLS migrations
packages/shared Roles, niches, thresholds, health-score, GST constants
docs/           this handover + screenshots; root .md: PRD, ARCHITECTURE, DATABASE,
                API-SPEC, SECURITY, INTEGRATIONS-SPEC, DEPLOY, TESTING, ADRs/
scripts/        CI guards: demo-off, switcher-off, secret scan, caller coverage,
                duplicate-truth, supply-chain, CSP flip gate
```
Auth: Keycloak primary (realm skeleton + JWKS guard, azp/audience pinning), Better Auth
pinned fallback. Jobs: BullMQ on Valkey. Files: S3 adapter refusing without credentials.
Billing: Razorpay adapter, webhook HMAC + idempotency, no live keys. BI: Superset primary
(spike-gated, not installed). Hosting plan: Mumbai VPS + Coolify + Cloudflare.

## 5. Data model — 70 Prisma entities, 10 domains
- Identity/Security: User, RevokedSession, PowerGrant, BreakGlassGrant, PreviewSession, AuditLog, RoleDefinition, MemberSpecialistType
- Agency/Client: Agency, Tenant, BusinessUnit, ClientContact, ClientAssignment, AssignmentEvent, Lead, Proposal
- Work: Project, Task, TaskAssignee, Handoff, Thread, ThreadParticipant, ThreadMessage
- Approvals/Files: Approval, ApprovalVersion, File, VaultDocument, VaultVersion, VaultAccess
- Support: Ticket, TicketMessage, SlaEvent
- Money: Retainer, Contract, Invoice, InvoiceSequence, Payment, PaymentRefund, CreditNote, TaxProfile, DunningEvent, ReconciliationRun, CostEntry
- Reports/Analytics: Report, ReportSection, ReportSectionFigure, MetricSnapshot, HealthSnapshot, Competitor, CompetitorObservation, Claim
- Integrations: Connection, EncryptedToken, OAuthPendingAuthorization, SyncRun, WebhookEvent, OutboxEvent
- Craft: KeywordSet, AdCampaign, ContentCalendarItem, Shoot, WebsitePageTask, PodcastEpisode, WhatsAppTemplateSlot
- Ops: Notification, NotificationPreference, CapacityProfile, LeavePeriod, Setting, F120Item

## 6. Working logic / algorithms (as designed in code)
- **Isolation:** tenant_id on rows + Postgres RLS (FORCE, PGlite-proven locally only);
  deny-by-default; no tenant context = no data; no @Roles = no access. UI hiding is
  never the control — server RBAC + RLS are.
- **Approvals:** DRAFT→IN_REVIEW→APPROVED→DELIVERED handoff machine; version lock;
  approver ≠ maker; client approves the exact version shown.
- **Money:** webhook is truth, never browser callback; GST snapshot frozen on invoice;
  invoice sequence, credit notes, refunds/disputes, reconciliation gap alert >10%;
  dunning Day 0/3/7/14/30, pause/report-hold needs human decision + client message.
- **Health score (internal, advisory, never client-visible):** weights 30/25/20/15/10,
  bands 80/60/40. Weights are judgement defaults, not validated.
- **Pacing/quota alerts:** spend >110% pacing or 3-day spend 2× daily average; quota
  warning at 80% + 30-day forecast; token expiry warnings 14/7/3 days.
- **Notifications:** 18 types; one type = one audience + channel set + urgency; every
  notification says what changed, which client/task, next action, one deep link;
  staff window 09:00–19:00 IST Mon–Sat, client 09:00–20:00 client TZ, P1 breaks window;
  failures → dead-letter queue visible to Super Admin. Automation sends alerts only —
  never auto-block, auto-publish, or move money.
- **Analytics honesty:** every number carries source, attribution window, last-sync,
  timezone/currency, freshness/stale label. Webhooks where available + scheduled sync
  15–60 min elsewhere; scheduled data is never presented as live.
- **Connections:** Super-Admin-only, tenant-pinned, step-up hardware MFA, encrypted
  token slots, OAuth fail-closed until provider verification completes.
- **Demo safety:** demo seed labelled DEMO everywhere; CI guards fail real builds with
  demo on or role-switcher present; secret scan in CI guards.

## 7. Done (local code, local gates — not production proof)
- 70 models, RLS migrations, role separation, client isolation design, demo seed labelled.
- Vertical slice code: client→task→submit→client approval (exact version)→ticket.
- Money logic, connections backend/UI, craft CRUD routes, notification engine (pure logic).
- Local gates at last full run: lint 0/0, caller coverage strict PASS (214 routes,
  0 unaccounted), axe 0 on captures, Prisma validate/generate/migrate-diff PASS,
  web tests 155/155, API Jest passing locally, build PASS. PGlite ≠ live Postgres.
- Public repo + CI file + secret scan PASS (2026-12-09/10).

## 8. BLOCK / not done (honest)
- No hosted Postgres/Keycloak/API/worker; no real login; preview role is self-selected.
- CI result unverified. No live Meta/Google/Instagram/GA4/Drive/Calendar OAuth,
  Razorpay, or WhatsApp. No real client data/money/notifications delivered.
- F-120: Meta WhatsApp INR migration deadline 31 Dec 2026; WABA inventory or signed
  zero-accounts confirmation pending from founder.
- Founder items: Mumbai hosting/payment/DNS, hardware MFA enrolment, GSTIN/legal +
  CA sign-off, roster/team/Sina confirmations, madhuntmedia.com domain fix (suspended;
  live site madhunt.skilluplemon.com), Cloudflare connection.
- Do not add anyone to the Vercel team until Keycloak app auth is live.

## 9. Launch / operate / manage risks to audit
Day-1 break risk: without live login+DB+one real workflow, agency reverts to
WhatsApp/sheets in week 1. Audit specifically: tenant/RBAC leaks, auth/session/
revocation/break-glass, money correctness (GST, sequence, refunds, dunning),
dead routes/buttons, frontend-backend disconnects, notification/approval correctness,
secrets/PII, demo-looking-real traps, missing CI/observability/backup/restore proof,
token expiry/revocation operations, month-end close process, client offboarding/data
export, support load when syncs fail, and what breaks at 10× clients.

## 10. Critical path (next, in order — worth gate)
1. Verify CI result. 2. Hosted Postgres+Keycloak+API+worker (Mumbai), migrations+RLS
on real DB. 3. Real Super Admin login, demo/role-picker OFF. 4. One client end-to-end.
5. Invoice→Razorpay test payment→GST snapshot→report→one notification delivered.
6. Only then OAuth breadth, craft/KPI depth, premium polish on real data.
No new audit/polish loops before the core slice is live.

## 11. Audit prompt for ChatGPT (copy-paste)
Audit this repository as an independent Devil's Advocate at top Dubai/US agency
standard, using docs/PROJECT-HANDOVER.md and docs/screenshots/ (laptop + phone).
Do not praise. Find: missing parts, problems, post-launch problems, operate/manage
problems, improvements, and additions worth making. For visuals: judge each
screenshot section for laptop and phone separately — layout, hierarchy, spacing,
what to add/remove/change to reach premium authentic (not AI-generated-looking) —
and where useful, describe/regenerate a better version of that screen.
For code: tenant isolation/RBAC leaks, auth/session/revocation/break-glass,
money correctness, dead routes, notification/approval correctness, secrets/PII,
demo-looking-real, tests/CI/observability/backup gaps. Every finding: severity,
file/line or screenshot evidence, real-world failure scenario, smallest correct fix.
Separate verified findings from speculation; label anything unconfirmable NOT-RUN.
End with launch verdict (PASS/BLOCK), top 10 fixes in critical-path order, and
what you could not verify from the repo alone.

Note: screenshots are SVG files embedding the PNG capture (connector pushes UTF-8 only); they render as images on GitHub.
