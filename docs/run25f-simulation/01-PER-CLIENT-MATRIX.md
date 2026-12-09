# Run25-F — Per-client matrix (SIMULATED, 2026-12-09)

Legend: **BLOCK** = cannot run as launched daily use · **MODEL** = schema/logic
exists, not wired/live · **GAP** = not modelled at all · **OK-SIM** = simulated
flow is coherent on paper only. No cell is real-client proof. Production
remains **BLOCK** (full-audit synthesis). Detail: `fixtures/client-type-templates.json`.

| Stage | E-commerce | Clinic | Gym | Education | Local service |
|---|---|---|---|---|---|
| Onboarding | MODEL: generic gate; GAP store/catalogue/pixel checklist | MODEL gate; GAP GBP/claim file, no-PHI rule | MODEL gate; GAP plans/consent checklist | MODEL gate; GAP batch/claim-evidence checklist | MODEL gate; GAP service-area/GBP checklist |
| Services/options | 9 verified services; GAP quotas, %-fee | 9 services; GAP multi-location scope | 9 services; GAP seasonal scope | 9 services; GAP per-batch scope | 9 services; GAP small-retainer scope |
| Socials/connectors | META/GA4 stub; GAP store orders, merchant/catalogue | GBP schema-pending; GAP booking/call (aggregate only) | GBP schema-pending; GAP membership (aggregate only) | Forms stub; GAP counsellor CRM/LMS (aggregate only) | GBP schema-pending = primary surface missing; GAP call/reviews |
| Analytics/competitors | KPI slots defined; BLOCK no store truth; competitor GAP | KPI slots; BLOCK no GBP/call data; competitor GAP | KPI slots; funnel client-reported; competitor GAP | KPI slots; admission-lag GAP; competitor GAP | KPI slots; spam-lead GAP; competitor GAP |
| Content/ads/SEO | Campaign/keyword MODEL-only; GAP product/offer entity | Claim-review workflow GAP | Transformation-consent GAP | Batch entity GAP; results-evidence GAP | Job-photo consent GAP; area-page SEO MODEL |
| Approvals | OWNER/APPROVER gate MODEL; offer-expiry GAP | Multi-approver (medical+owner) GAP | Sole-approver delegate GAP | Claim evidence+expiry GAP | Phone-first non-use risk highest |
| Reports | Reconciliation cannot run (no store source) | Enquiry-quality loop GAP | Funnel stages must label client-reported | Cohort/lag labelling GAP | One-screen phone report GAP |
| Invoices | Retainer/GST MODEL; ad-spend/%-fee GAP | Multi-location split GAP | Seasonal pause GAP | Per-batch rhythm GAP | Unregistered-GST rule unconfirmed; pass-through GAP |
| Notifications | Offer-expiry/stock/pacing categories GAP | Wrong-timings/review GAP; no patient reminders by design | Shoot/offer/hot-lead GAP | Batch/webinar GAP | Hot-lead alert GAP — core need |
| Tickets | Craft categories MODEL; business-impact GAP | Same | Same | Same | Same |
| Churn/renewal | Pause-reason + handover GAP | Doctor-exit + zero-PHI proof GAP | Season vs contract-date GAP | Batch-cycle renewal GAP | Non-use misread as disengagement |

Common to all five (from synthesis, still true at HEAD `c2e35b7` + dirty
Run24/other-team WIP): no real login, all 11 connector adapters stub
(`sync()` throws NOT_CONNECTED), provider notification delivery
setup-pending, craft entities model-only/schema-pending, FINANCE_OPS
schema-pending, competitor entity absent everywhere (grep: 0 hits in
apps/packages/docs).
