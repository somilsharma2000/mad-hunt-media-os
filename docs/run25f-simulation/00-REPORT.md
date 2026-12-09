# Run25-F — Client-type simulation (Mad Hunt Media OS)

Date: 2026-12-09 IST. Team R25-F. **SIMULATED** end-to-end daily use for five
client types. No real client, metric, or money anywhere in this folder; KPI
entries are slot names + required source only. Production / real-client /
backend-connected claim: **BLOCK** (unchanged from
`../full-audit/00-SYNTHESIS.md`).

Method: read synthesis; inspected code/demo seed at HEAD `c2e35b7` (R25-C/D/E
+ F2 landed since synthesis snapshot `90d10e9`; Run24 web + other teams' API
files dirty in working tree — not touched, not relied on). Sources listed in
`fixtures/client-type-templates.json` → `meta.sourcesInspected`. Each type
walked through 11 stages: onboarding, services/options, socials/connectors,
analytics/competitors, content/ads/SEO, approvals, reports, invoices,
notifications/reminders, tickets, churn/renewal. Matrix:
`01-PER-CLIENT-MATRIX.md`. Machine-readable templates + validator:
`fixtures/`, `scripts/`.

## Negatives first (new, type-level; synthesis Ranks 1–15 not repeated)

- **R25F-01 — Revenue/lead truth source missing per type.** E-commerce has no
  store-orders connector (not modelled): ROAS would be ads-platform
  self-report. Clinic/gym/local-service primary surface is Google Business
  Profile — only schema-pending modelled (R25-D `MISSING_CONNECTION_TYPES`),
  not in DB enum. Education enquiry→admission truth (counsellor CRM) not
  modelled; `CRM_FORMS` is forms only. All 11 existing adapters are stubs.
- **R25F-02 — Competitors do not exist.** Zero competitor entity/field in
  apps/packages/docs. Every type's daily competitor question (price, offer,
  map-pack, batch, plan) has no home; manual dated notes are the only honest
  option today.
- **R25F-03 — No niche KPI template.** `MetricSnapshot` is generic
  platform/metric/value; `BusinessUnit.headlineKpi` is free text. Nothing
  stops a report mixing ads-reported revenue, client-reported admissions, and
  measured calls unlabelled. Fixture now defines slot+required-source per type.
- **R25F-04 — Claims/compliance has no gate.** Clinic treatment claims, gym
  transformation claims, education results/placement claims, e-commerce
  price/offer validity, local-service starting-price conditions: approval is
  generic OWNER/APPROVER (R25-D) with no evidence link, expiry, disclaimer, or
  second reviewer (medical reviewer ≠ owner). No PHI/student/member-data
  guardrail in code — the rule "no patient/student/member-identifiable data
  in OS" exists nowhere enforceable.
- **R25F-05 — Onboarding gate is generic.** Contacts/services/tax/AM/agreement
  (lifecycle checklist; F2 prerequisite CRUD) but no per-type access/asset
  checklist: store/catalogue/pixel, GBP ownership, plans/pricing source,
  batch calendar, service-area pincodes. Day-1 discovery of missing access
  remains likely for all five.
- **R25F-06 — Scope/options not modelled.** 9 verified services exist
  (`MAD_HUNT_SERVICES`); deliverable quotas, revision rounds, ad-spend
  pass-through vs %-of-spend/performance fee, multi-location split,
  per-batch/seasonal rhythm, pause-vs-churn billing: none modelled. Proposal
  is a single `amountPaise`.
- **R25F-07 — Notification categories miss the daily triggers.** 8 categories
  (due/overdue/approval/token/invoice/renewal/security…) — no offer-expiry,
  stock-out, hot-lead, batch-start, shoot-day, wrong-info-live, review
  reminder. Provider delivery still setup-pending (R25-C), so even existing
  categories cannot reach a phone.
- **R25F-08 — Tickets route by craft, not business impact.** Categories
  (R25-D) send work to the fixing craft, but "checkout broken / wrong price
  live / wrong clinic timing / wrong batch date / wrong phone number" have
  no business-impact field; priority is manual and understates urgency.
- **R25F-09 — Churn/renewal is contract-date only.** `RENEW` stage +
  `RENEWAL_DUE` 30/14/7 + experimental health score exist; pause/churn reason
  taxonomy, batch/season-cycle renewal, price-change proposal, and exit
  handover (GBP/ad-account/catalogue/lead-list ownership, zero-PHI proof)
  do not. Local-service/gym owner-operator non-use will be misread by
  health inputs (report opens, approval turnaround) as disengagement.
- **R25F-10 — Report period misattribution.** Education admissions lag
  enquiries; e-commerce returns lag orders; clinic visits lag enquiries.
  Generic report sections have no cohort/lag labelling, so a monthly report
  will confidently misattribute without the fixture rules.

## Per-type simulation summary

- **E-commerce** (`ECOMMERCE`): onboarding needs store/catalogue/pixel
  ownership; daily loop is sales-vs-spend, which BLOCKs on R25F-01. Offer
  creative expiry + store-vs-ads reconciliation (10% threshold exists in
  shared constants, no store source to run it) are the type-specific fixes.
- **Clinic** (`CLINIC_HEALTHCARE`): GBP + calls are the business; both
  unavailable. Hard guardrail: aggregate counts only, zero patient data in
  OS, no patient reminders from OS. Medical-claim second reviewer needed.
- **Gym** (`GYM_FITNESS`): trial funnel stages are client-reported until a
  membership source exists — must be labelled, never blended. Transformation
  consent/disclaimer gate + seasonal pause are type-specific.
- **Education** (`COACHING_EDUCATION`): batch calendar is the operating
  rhythm; no batch entity. Results claims need cohort evidence + expiry.
  Admission-lag labelling mandatory in reports.
- **Local service** (`LOCAL_SERVICE`): highest shadow-system risk — owner
  lives on calls/WhatsApp, GBP is the primary surface and is schema-pending,
  hot-lead alert does not exist. Portal approval non-use must be designed
  for (delegate/escalation), not punished by health score.

## Fix applied locally (new files only)

- `fixtures/client-type-templates.json` — per-type onboarding checklist,
  services (subset of the 9 verified), connectors with honest status
  (`IN_ENUM_STUB` / `SCHEMA_PENDING_MODELLED` / `NOT_MODELLED`), KPI slots
  with required source and **no values**, competitor manual-only rule,
  workflow, approval, report, invoice, notification, ticket, churn checks,
  compliance guardrails.
- `scripts/validate-client-type-templates.mjs` — validates 5 types × 11
  stages, cross-checks niches/services/connector statuses against real
  schema + demo-seed + integration-health, and **fails if any KPI slot
  carries an invented numeric value**. Run 2026-12-09: PASS (cross-checked
  against `agency-os-build`); negative test with injected `value: 42`
  correctly FAILs.
- `01-PER-CLIENT-MATRIX.md` — 5×11 matrix.
- Copies of fixture/script/matrix committed under
  `agency-os-build/docs/run25f-simulation/` (new files only; Run24 web and
  other teams' API files untouched) — see commit note in handoff.

## Not fixed here (needs owning teams / external)

Schema: GBP/Search Console/Instagram/Website enum, store-orders, competitor,
batch, product/offer, business-impact, pause/churn reason, claim-evidence
entities. Wiring: OAuth/sync for any connector, notification provider
delivery, blind-approval evidence UI, multi-approver sequence. External:
all synthesis blockers (Keycloak, Postgres/PgBouncer, GitHub/CI, Razorpay,
Meta/Google/WhatsApp credentials, CA GST confirmation incl. unregistered
local-service client rule).

## Honesty labels

Simulated: personas, checklists, KPI slots, workflows above. Real (inspected
in code): niche enum, 9 services, 11 stub adapters, 4 schema-pending
connection types, craft/ticket/notification/report/retainer models, R25-C/D/E
+ F2 commit scopes. Not verified: anything live, rendered, or real-client.
