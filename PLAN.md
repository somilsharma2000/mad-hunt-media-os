# Agency OS — Build Plan (Phase 5, Real Build)

- **Phases (D-04, 8 clean phases):** 1 Research DONE · 2 Audit + Prototype DONE · 3 Polish DONE · 4 Full Audit DONE · **5 Real Build — THIS FILE** · 6 Platform Verification (parallel, from Week 1) · 7 Testing (dummy → 2–3 real clients) · 8 Internal Launch.
- **Build order (locked):** Auth + RBAC + tenant isolation FIRST, then CRM + Projects, then Finance, then Ads/Analytics sync, then Approvals + Tickets, then Client Portal. RBAC + isolation tests on EVERY release, not once.
- **Phase 5 exit gate (fixed now, because it is a safety gate not a schedule):** Phase 5 does not onboard a real client, and Phase 7 does not start real-client testing, until RBAC + tenant-isolation tests pass on every release.
- **Durations and exit gates per phase:** NOT invented here. Each phase gets its duration and exit gate written at its start, in this file, from the actual plan at that time (D-04).

## Step 0 — Entry (before any module work)

- [ ] BUILD-START-CHECKLIST.md §0–§2 complete (Node 22, pnpm install + live re-pin, `prisma generate` + first migration + RLS migration, stub deleted).
- [ ] Keycloak spike started (Week 1, in parallel with module work — D-09).
- [ ] Superset spike started (D-08).
- [ ] Platform verification started (Phase 6, Week 1, in parallel — never at the end).
- [ ] Calendar owners named (one per platform, PIN-TABLE.md).
- [ ] Cost round filed (DECISIONS.md §12). Legal/CA confirmations filed (SAC + GST rate, DPDP/DPO, e-invoicing threshold).
- [ ] F-120 resolved by evidence (live WABA/ad accounts confirmed or "no live accounts" recorded). Deadline 31 Dec 2026.

## Step 1 — Auth + RBAC + tenant isolation (first, non-negotiable)

- Keycloak realm live (from `apps/api/keycloak/realm.json`); login + MFA + role + client-scope flows for 6 role/permission sets; revocation per token type (closes G-3); session lifetimes set + recorded as a DECISIONS.md amendment.
- Assignment model (client-assignment table + Admin assignment UI) — closes G-2. AM decision-rights list written + encoded as a permission-matrix allowlist (closes G-5, F-171).
- RLS migration live (DATABASE.md §3); test proves a query without the RLS setting returns zero client rows.
- Isolation suite green with REAL fixtures (F-06, F-07, F-172, F-185, F-171, F-57, D-01) — placeholders replaced.
- Break-glass alerting wired (portal + email + WhatsApp template) — closes G-4.
- Audit log append-only, verified (no update/delete path exists).

## Step 2 — CRM + Projects

- Leads → pipeline → proposal → signed → auto-create client + portal + retainer invoice schedule.
- Niche field + "Other" fallback + niche-change flow (Super Admin + reason + re-attribution note + KPI re-lock).
- Projects + tasks + milestones; client sees milestone % only.
- Vendor-safe two-brief field set enforced (F-172): separate `brief_vendor`, auto-scrub on save + render, per-file opt-in + content check, due date + 7-day expiry, watermark.
- Multi-business-unit support (two units, separate pipelines/KPIs, reports per unit, never blended).

## Step 3 — Finance

- Retainer → monthly invoice auto-raised → GST computed in-app (CGST/SGST vs IGST) → Razorpay (webhook truth, HMAC + idempotency) → UPI link.
- Dunning Day 0/3/7/14/30 (D-03d) as jobs that CREATE human decisions, never auto-pause (F-176).
- Reconciliation 10% (D-03b): weekly + on-demand before any monthly report; default "send with the mismatch labelled".
- Per-client profitability (M-08 family), burn-down, invoice-number discipline (sequential, gap-free, never reused).

## Step 4 — Ads/Analytics sync

- One adapter per platform from `apps/api/src/integrations/adapters/` (stubs → real). BullMQ jobs, batched, idempotent. Raw JSON stored, then normalised; dashboards read normalised tables only.
- Per-client connection-health page; token-expiry alerts (14/7/3d); quota warnings (80% + 30-day forecast); 429/Retry-After honoured, limits never hard-coded.
- Pacing 110% (D-03c): alert, never auto-pause; computed on spend ≥24h old or with a revision band (Meta revises up to 28 days).
- LinkedIn ships "pending approval" as a release gate from day one (slowest of the five).

## Step 5 — Approvals + Tickets + Lifecycle

- Approvals: version-bound (F-45), WhatsApp approvals don't count until recorded in the OS.
- Tickets: SLA clock per D-06 (starts at creation, never resets on reassignment, pauses only while waiting on a notified client, no manual reset).
- Lifecycle page: Super Admin/Admin/AM only; health score advisory-only + experimental (D-03a); every view audit-logged; exports strip health/churn/dunning.
- Hard blocks (M-01/M-10/M-07): warn + Super Admin human decision + client message, per client, never bulk (F-176).

## Step 6 — Client Portal + Integrations section + BI

- Portal: each client sees ONLY their own business (reports, invoices, approvals, tickets). Contact-type rules enforced (Billing invoices only, Staff no invoices).
- Integrations: ONE Super Admin-only section (11 types, 17-connection shape per FIX-8); per-platform failure domains; one webhook route per platform + dead-letter queues; static fallback health page (no JS) as a launch gate; deploy behind a flag with a drilled rollback.
- BI: Superset embedded per client (locked `client_id`) + white-label PDF; in-app Recharts KPIs stay regardless. Metabase only with written legal sign-off + passing spike.

## Step 7 — Hardening (before Phase 7)

- Timed restore on a second host (D-05); RTO re-written to the measured number if it misses.
- On-call rota named with a minutes-to-respond number (D-05).
- Offboarding revocation per token type (F-181) + retention schedule per data class; SOW versioning + scope re-tag audit (F-182).
- DPDP breach-notification clock with a named owner (F-137).
- Full isolation suite green on a release build; probe log filed with build ID, date, tester, per-test evidence (the PROBE-LOG.md discipline — a "probe passed" without a log is NOT a pass).

## Phase 6 — Platform Verification (parallel, from Week 1)

Meta Business verification + app review, Google Ads / GA4 / YouTube, LinkedIn. Longest, least controllable gate: 2–4 weeks, can reject scopes. Founder supplies business documents + ad account access + named owners (reporting accuracy, GST, DPDP). No real client data onboarded before verification + isolation tests pass.

## Phase 7 — Testing (dummy → 2–3 real clients)

Dummy clients first: full click-through of all roles. Then 2–3 real clients only, with consent, after isolation + RBAC tests pass. Check: reports match platform numbers, invoices match GST rules, approvals publish only the approved version, WhatsApp replies land in the portal.

## Phase 8 — Internal Launch

All clients onboarded, team trained, Super Admin owns integrations. Weekly: integration health check, stale-data check, churn-signal check. Monthly: failure review, add new failures to the registry within 24h, Guardian check.
