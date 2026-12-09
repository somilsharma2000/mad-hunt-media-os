# Agency OS — PRD (Product Requirements Document)

- **Scope LOCKED:** internal operating system for ONE social media / digital agency. **NOT SaaS.** One agency dashboard + one client portal per client. Web-first: desktop dashboard + mobile-responsive. No native app.
- **Quality bar LOCKED:** Advanced, Dubai / US top-agency standard. NOT basic.
- **Status:** foundation (Phase 5 entry). This PRD is the build contract; the research folder (`~/workspace/research_notes/agency-os/`) is the evidence behind it. DECISIONS.md D-01–D-10 govern every choice below.
- **Labels:** Verified / Partial / Unverified as in README.md. No invented statistics.

## 1. The problem (one paragraph)

The agency runs client work across 3–5 separate subscriptions (reporting, CRM, project management, invoicing, chat) that do not share data: reports are built by hand, invoices are chased by memory, approvals live in WhatsApp, and nobody can see — in one place — whether a client is healthy, paid up, and on pace. No competitor covers all 8 modules in one product (12 checked, Phase 1 — Verified snapshot 7 Dec 2026). The OS replaces the stack with one internal system where every number carries its source, its last-sync time, and its tenant.

## 2. Users (roles)

| Role | Sees | Can do | Cannot do |
|---|---|---|---|
| Super Admin (founder/owner) | Everything, all clients, all money, audit logs | Full control: roles, toggles, integrations, billing, offboarding | Nothing is blocked by design — every action is audit-logged |
| Admin (team leads/managers) | Assigned + supervised clients, team workload, revenue | Assign work, approve, view team performance, manage clients | Cannot change system settings, roles, or integrations |
| Account Manager | Assigned clients end-to-end | Onboarding, kickoff, check-ins, approval chasing, renewal, churn watch | Cannot assign/reassign delivery tasks; cannot approve own invoice (F-171 — list owed) |
| Team (staff) | Only assigned clients/tasks | Update own tasks, upload work, log time, reply to tickets | Cannot see unassigned clients, other clients' money, or other clients' reports |
| Client (each client, per contact type) | ONLY their own business | View own reports, invoices, approvals, tickets; approve/reject own work; raise tickets | Cannot see any other client, any team-internal note, or any other client's numbers |
| Vendor / Freelancer | Only assigned tasks, vendor-safe projection | Do one assigned piece of work | No client name, pricing, contacts, internal comments, other tasks, search across tenants (F-172) |
| Auditor (read-only) | Everything, read-only | Audit, CA review | Cannot change anything (later — before first external audit) |

Client contact types (ROLES-DEEP §4.1): Owner / Approver / Billing / Staff / Viewer. Billing sees invoices only; Staff sees no invoices; NOBODY on the client side sees the Lifecycle page (F-185).

## 3. Modules (all stay — no feature cuts)

1. **CRM / Leads** — lead (form / WhatsApp / referral) → pipeline → proposal → signed → auto-creates client + portal + retainer invoice schedule.
2. **Projects / Tasks** — proposal becomes a project → milestones/tasks with named owners + due dates → client sees milestone % only, never the internal task list.
3. **Social / Ads** — client connects Meta/Google accounts once → scheduled sync pulls spend, reach, leads → agency sees all, client sees only theirs.
4. **Analytics / Reporting** — dashboards with spend, leads, traffic, ROI; every report carries source + attribution window + last-sync time + timezone/currency; white-label PDF under agency branding, scheduled weekly/monthly.
5. **Finance** — retainer per client → monthly invoice auto-raised → GST invoice (GSTIN/place of supply) → UPI link / Razorpay → paid/unpaid tracked from webhook, never from a browser callback.
6. **Approvals / Files** — team uploads v1 → client approves/rejects in portal with a comment → only the approved version can be published; WhatsApp approvals do not count until recorded in the OS. Approval binds to file version/ID, not name (F-45).
7. **Chat / Tickets** — client raises a ticket from their portal → linked to client/project → assigned, SLA clock runs, reply goes back in portal + WhatsApp.
8. **Team workload** — Admin sees who is overloaded / free this week, by hours and by client — reassign before a deadline slips.

Plus, per Phase 3 research: **Client Lifecycle** (M-01 renewals, M-02 health, M-03 offboarding, M-05 pacing, M-07 scope, M-10 dunning — Super Admin/Admin/AM only, NEVER Client/Team/Vendor), **Integrations** (ONE Super Admin-only section, 11 connection types), **Onboarding** (Gate A + Gate B, 20 steps — see ONBOARDING.md in the research folder).

## 4. Non-negotiable product rules

- **Tenant isolation at the DB/query layer** (F-06). URL-guessing another client's ID returns nothing. Tested on EVERY release.
- **Every report carries source, attribution window, last-sync time, timezone/currency.** Stale data is labelled stale, never presented as complete.
- **Real-time = webhooks + scheduled sync (15–60 min), not magic live.** Stale data is labelled stale.
- **Token-expiry + quota monitoring built in, not added later** (14/7/3-day warnings, 80% quota warning — D-03e/f).
- **GST e-invoicing on a turnover trigger, not a calendar reminder.**
- **Health score advisory-only + experimental, never client-visible** (D-03a). Alerts fire on individual inputs, never on the composite alone.
- **No hard block fires automatically** (F-176). M-01 / M-10 Day-14 / M-07 each need a Super Admin human decision per client + a client message drafted at the same time.
- **Money truth is the webhook** (F-57). A forged/unsigned webhook never marks an invoice paid.
- **Demo data is labelled DEMO everywhere** (FIX-7). DEMO- invoice prefixes, SIMULATED banners, "Demo — no live sync" badges, no Live badge on demo data.
- **The demo role switcher never ships** (F-125/F-173). Real builds use logged, read-only, expiring preview-as-role only.
- **Break-glass (D-01):** hardware MFA + second approver + 24h auto-expiry + immutable audit + 72h post-use review. Never self-approved, never scope "all", never roles/billing/hard-delete.
- **India edge (Verified as the market gap):** GST invoicing, UPI links, INR retainers with burn-down, two-way WhatsApp + Hindi/Hinglish.
- **Theme (recorded 7 Dec 2026 19:06 IST — Mad Hunt Media identity):** dark maroon, cream, red accent, black, serif headlines, "M" logo. The Phase 5 frontend build applies this theme; the foundation has no design tokens yet (G-11).

## 5. Niches + pipelines (D-02)

7 niches + mandatory "Other / generic" fallback: Restaurant/Cafe, Gym/Fitness, Real Estate, E-commerce, Clinic/Healthcare, Coaching/Education, Local Service, Other. Niche is a field on the client record. Changing niche needs Super Admin approval + logged reason. Every niche pipeline is labelled "Recommendation — unvalidated template" until real-operator interviews validate it (F-175). Headline KPI is niche-specific, locked at kickoff. Two-pipeline clients (real estate, education) get two separate pipeline views. One Company may hold two business units, each with its own niche/pipeline/KPI set; reports are per business unit, never blended.

## 6. Thresholds (D-03 — all CHOSEN DEFAULTS, review after first 3 real clients)

Health-score weights 30/25/20/15/10 (bands 80–100 / 60–79 / 40–59 / <40); reconciliation variance 10% (default "send with the mismatch labelled"); pacing alert 110% of cap or 3-day spend 2× daily average (never auto-pauses); dunning Day 0/3/7/14/30; token warnings 14/7/3 days; quota warning 80% (+30-day forecast). See `packages/shared/src/index.ts` — the single source of truth in code.

## 7. SLA + recovery (D-05 / D-06 — CHOSEN DEFAULTS)

SLA: P1 4h (calendar hours), P2 24h, P3 72h, P4 5 business days (09:00–19:00 IST, Mon–Sat). Clock starts at ticket creation, never resets on reassignment, pauses only while waiting on the client AND the client has been notified. No manual SLA reset — ever. RTO 4h / RPO 1h (production; prototype has none) — validated by a timed restore on a second host before production; until the restore runs, the OS claims no RTO/RPO at all.

## 8. Out of scope (explicitly, so it is not silently added)

- Selling the OS to other agencies (NOT SaaS — locked).
- Native mobile app (web-first + mobile-responsive covers the requirement).
- E-signature provider (M-32 — not decided, no provider researched).
- Cost/budget line (DECISIONS.md §12 — a Phase 5 entry gate, owned by the build).
- SkillUpLemon's course business (students/batches/placements) — SkillUpLemon is a client + talent pipeline, not the OS owner, unless the founder says otherwise.

## 9. Acceptance (Phase 5 exit gates)

- RBAC + isolation tests pass on every release (not once).
- Keycloak spike passes (D-09) or the Better Auth fallback triggers with a recorded reason.
- Superset spike passes (D-08) or the Recharts-only fallback applies.
- Timed restore passes (D-05). Cost round filed. Legal/CA confirmations filed.
- Dummy-client click-through of all roles, then 2–3 real clients only after isolation + RBAC tests pass (Phase 7).
