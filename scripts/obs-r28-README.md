# R28-E Observability / Backup — runbook + definitions (local proof only)

## R29-E update (correlation / JSON logs / alert hooks)

Implemented in `apps/api/src/common/observability/` + minimal wiring in
`main.ts` (logger + hooks + interceptor) and `http-config.ts` (CORS
correlation headers). Proof: `pnpm --filter @agency-os/api build &&
node scripts/obs-r29-proof.mjs` and
`apps/api/test/r29-e-observability.spec.ts`.

- Correlation id: accepted from `x-request-id` → `x-correlation-id` →
  `traceparent` trace-id (safe-token validated, unsafe replaced),
  generated UUID otherwise; echoed on every response as both
  `x-request-id` and `x-correlation-id`; ALS context in handlers via
  `CorrelationInterceptor`; `correlationHeaders()` / `withCorrelationId()`
  for outbound HTTP and job/outbox payloads (callers must opt in).
- Structured JSON logs: Nest logger replaced by `JsonLogger` (one JSON
  object/line, `ts/level/service/event/correlationId`, secret
  redaction); `http.request` per response (route template only, never
  raw URL/query), `http.error` for handler + Fastify-level errors.
- Alert hooks: all 14 rules registered in `alert-rules.ts` (parity with
  `obs-r28-alert-rules.json` asserted by the proof script);
  `AlertEmitter.evaluate()` emits throttled `alert.evaluation` JSON log
  lines with `delivery=LOCAL_LOG_ONLY`, `paging=NOT_CONNECTED`.
  Readiness + HTTP 5xx-ratio/p95 (rolling 5m window, ≥20 samples) are
  fed by real in-process signals; the other 10 app rules are hook-only
  (no live signal caller yet, evaluate as NOT_CONNECTED on no data);
  `up` stays EXTERNAL_PROBE. Validator reports 13 LOCAL_HOOK /
  1 EXTERNAL_PROBE / 0 EMITTED / 0 NOT_EMITTED.
- Still missing (unchanged): `/metrics` emitter, scraper/evaluator,
  paging destination + on-call, log shipping/retention, tracing,
  worker heartbeat exporter, production backup/PITR. Nothing here is
  "alerting" until the activation gate below completes.

Status at ff6f6d3: **definitions + local drills only. No metrics emitter,
no scraper, no paging, no on-call, no production backup.** Nothing here
may be described as alerting or as RTO/RPO evidence (ADR-005).

## Tools (all local, no credentials, no external sends)

| Tool | Command | Proves |
|---|---|---|
| Health/log probe | `node scripts/obs-r28-probe.mjs` | spawns built API scrubbed-env; liveness, both readiness paths agree + honest 503, latency samples, correlation-id echo, log JSON ratio |
| Alert validator | `node scripts/obs-r28-validate-alerts.mjs` | `obs-r28-alert-rules.json` shape; per-metric EMITTED / NOT_EMITTED / EXTERNAL_PROBE by codebase grep |
| Backup drill | `node scripts/backup-r28-drill.mjs [--out /tmp/x.tar.gz]` | PGlite scratch: all migrations → seed → dump+sha256 → fresh-instance restore → catalog/row match, phase timings |
| Rollback dry-run | `node scripts/backup-r28-rollback-dryrun.mjs` | preconditions + ordered steps; refuses `--execute` |
| Existing | `scripts/backup-local.sh` / `restore-local.sh` | same-machine repo tar + sha256 (not off-site, not DB) |
| Existing | `scripts/r26-health-probe.mjs` | API/JWKS/Valkey/worker-heartbeat checks when env configured |

## What exists vs missing

- Exists: `GET /health` liveness; `GET /health/ready` + `/api/health/ready`
  readiness (DB `SELECT 1`, Valkey TCP, Keycloak config presence; 503
  unless all ok; states only, no connection details). Worker process
  (`dist/worker/worker-main.js --check` honest NOT_CONNECTED), in-process
  `WorkerRunner.health()`, BullMQ queue names + retry/DLQ policy
  (`jobs/queues.ts`: 5 attempts, exp backoff 60s→1h cap, dead-letter name),
  notification outbox DLQ view/replay logic (SA-only).
- Missing: `/metrics` or any prom-client/OTel emitter, log shipping/retention,
  tracing, worker heartbeat endpoint/exporter, live Valkey consumer
  moving exhausted jobs to dead-letter, alert evaluator, paging
  destination, named on-call rota, production DB backup (pg_dump/WAL/
  PITR/off-site immutable), timed restore on a second host.

## Metrics to emit first (names frozen in obs-r28-alert-rules.json)

`agency_os_readiness{check}`, `agency_os_http_requests_total{route,status}`
(route template only — never raw URL, tenant, or user id as labels),
`agency_os_http_request_duration_seconds`, `agency_os_db_pool_waiting`,
`agency_os_queue_oldest_job_age_seconds{queue}`,
`agency_os_dead_letter_depth`, `agency_os_worker_last_tick_timestamp_seconds`,
`agency_os_outbox_oldest_pending_age_seconds` (exclude SETUP_PENDING),
`agency_os_token_expiry_days{connection}` (warn 14/7/3 per
THRESHOLDS.tokenWarningDays), `agency_os_sync_last_success_timestamp_seconds`,
`agency_os_backup_last_success_timestamp_seconds`,
`agency_os_restore_drill_last_success_timestamp_seconds`,
`agency_os_jwks_fetch_failures_total`. Plus structured JSON logs with
`ts, level, service, correlationId, route, status, durationMs` and
secret redaction; correlation id accepted from `x-request-id`, echoed
on every response, propagated into job payloads/outbox rows.

## Alert rules

14 rules in `obs-r28-alert-rules.json` (7 P1, 7 P2), severity ladder
tied to SLA_HOURS (P1 4h calendar, P2 24h business). Thresholds are
starting values to re-baseline from real traffic, not SLO claims.
Activation gate, in order: emitter → scraper/evaluator → named on-call
destination → test alert received by a human → only then "alerting".

## Runbook anchors

### api-down
Check process/host, `GET /health`, recent deploy; rollback dry-run
steps below; do not restart-loop without capturing logs first.
### readiness
Read per-check state (`database|queue|auth`): down vs not_configured
are different incidents (broken vs never set up). Never force ready.
### http-errors
Split 5xx by route template + correlation id in logs; check DB pool
and downstream providers before scaling anything.
### database
Pool waiting >0: check long transactions, PgBouncer mode, connection
leaks; RLS GUC leak checks (run17 proof) before blaming capacity.
### queue-worker-dlq
Worker heartbeat stale → worker process/lease; oldest-job age →
consumer throughput vs producer; DLQ >0 → inspect reason, fix cause,
SA-only replay with reason; never bulk-replay money/notification jobs
without idempotency check.
### tokens-sync
Token expiry 14/7/3d → reconnect flow (Super Admin only); sync stale →
SyncRun error + provider status; reports must show data-as-of, never
fresh-looking stale numbers.
### backup-restore
Production target RTO 4h / RPO 1h (ADR-005, chosen defaults). Required:
scheduled pg_dump + WAL/PITR to immutable off-site copy in a different
account/region, restore timed on a second host, quarterly drills
logged. Local PGlite drill timings are drill-mechanics evidence only.
### rollback
`node scripts/backup-r28-rollback-dryrun.mjs` prints the 7 steps:
declare+freeze → snapshot first → migration-compatibility decision →
web promote previous → API/worker previous commit (SIGTERM drain) →
verify health/readiness/authenticated read/worker/DLQ → announce+log.
Real rollback needs a hosting target + named declarer; neither exists.

## External (once, founder/hosting)
Hosting for API/worker/Postgres/Valkey/Keycloak; metrics/log backend
choice + account; paging destination + named on-call rota; off-site
immutable backup storage (separate account/region); second host for
timed restore; domain/TLS so probes hit the real surface.
