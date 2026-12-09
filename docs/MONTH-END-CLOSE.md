# Month-End Close Checklist (C-20)
Status: operable only where marked WIRED. Anything NOT_CONNECTED is a
manual step with a named owner — never present it as automated.
Production BLOCK stands until external items (Razorpay, CA/GST sign-off,
hosting/worker, email/WhatsApp providers) close.

## Money (per month, SA + finance reviewer, reviewer ≠ maker)
- [ ] Finance summary for the period (`periodFrom`/`periodTo`, R35 C-06):
      revenue/GST/cash/credit bounded; outstanding is as-of-now, labelled.
- [ ] Disputed invoices reviewed: resolve or credit-note (R35 C-04,
      SA-only, idempotent); no DISPUTED row carried silently >30 days.
- [ ] Reconciliation run reviewed (wiring route, flags only — never
      auto-settles). Settlement source NOT_CONNECTED until Razorpay live:
      record "no settlement feed" explicitly, do not claim reconciled.
- [ ] Dunning plan reviewed (Day 0/3/7/14/30, freeze + quiet-hours);
      Day-14/30 actions need human approval. Sender NOT_CONNECTED until
      email/WhatsApp provider live — reminders are manual until then.
- [ ] Retainer invoices generated for period (idempotent per periodKey);
      catch-up gaps listed, not back-dated silently.
- [ ] GST snapshot spot-check vs CA-confirmed SAC/rate/place-of-supply.
      CA sign-off pending (external) — figures are system-computed, not
      CA-certified, until then.

## Analytics / reports
- [ ] Report drafts reviewed → published with verdict + bad-news fields;
      KPI sections carry source/attribution/lastSyncAt labels.
- [ ] Metric points carry KPI provenance (`kpiSlot` NICHE:slot +
      sourceLabel, cohortLabel when lagged — R36-C); unlabelled figures
      do not enter a client report.
- [ ] Competitor observations past `expiresAt` refreshed or dropped;
      claims past expiry never publish (claims gate in craft path).
- [ ] Token/connection expiry warnings checked (14/7/3-day); freshness
      labels derive from sync state, never hand-typed as live.

## Sign-off
- [ ] Maker + reviewer names + date recorded in OS audit trail.
- [ ] Open flags carried to next month listed explicitly (no silent drop).
