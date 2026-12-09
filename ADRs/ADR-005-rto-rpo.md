# ADR-005 — RTO 4h / RPO 1h (production); prototype has none (D-05)

- **Decision:** D-05 (DECISIONS.md, 7 Dec 2026). **Status:** CHOSEN DEFAULTS — to be validated by a timed restore test.
- **Context:** the current backup (daily `pg_dump` + WAL to S3 Mumbai only, no object-lock, no separate account/region copy, restore never timed, no second host) CANNOT meet these numbers and is not claimed to.
- **Decision:** production RTO 4 hours (OS back serving requests within 4h of a declared outage), RPO 1 hour (at most 1h of committed transactions lost). Prototype: NO RTO/RPO — claiming one for dummy data with no users would be fiction.
- **Production backup (assumed, not current):** immutable off-site copy in a different region/account, separate DB host from the app server, external load balancer, and a **timed restore executed on a second host before production**, with the measured time recorded. The recorded restore time becomes the RTO evidence; until the restore runs, there is no restore claim at all.
- **Validation gate:** one timed restore on a second host before production + a rollback rehearsed once. If the measured restore exceeds 4h, the RTO is re-written here to the measured number (or the backup is fixed until it meets 4h) — the number follows the evidence, not the other way round. Quarterly restore drills thereafter, logged.
- **On-call:** the RTO is meaningless without a named on-call rota (TEAMS-PHASE-3). No production launch without a named on-call person and a minutes-to-respond number in the runbook.
- **Alternatives rejected:** RTO 1h / RPO 15 min (hot-standby architecture — the right target for a later scale, not a chosen default for a single-VPS-origin build; claiming it without the architecture would be fiction); RTO 24h / RPO 24h (a full day down with a day of data lost is not an Advanced-standard answer).
- **Implementation:** `packages/shared/src/index.ts` (`RECOVERY_TARGETS`); `PLAN.md` Step 7 (timed restore before Phase 7); `ARCHITECTURE.md` §8.
- **What would change it:** the timed restore test (the measured number replaces the chosen one), or a move to managed Postgres / multi-host production (which would justify tightening RTO toward 1h).
- **Verification:** Unverified as a claim — CHOSEN DEFAULTS, no restore behind them (see DECISIONS.md §11 W3). **Related failures:** F-160, F-24, F-66.
