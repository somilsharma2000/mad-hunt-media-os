# DB proof — Run 17 Track C

## What exists

| Harness | Proves | Does NOT prove |
|---|---|---|
| `scripts/db/run16-rls-proof.mjs` | 177 RLS checks, PGlite PG17.5 WASM, `SET LOCAL ROLE agency_app` | login auth, pooling, concurrency, PG18 |
| `scripts/db/run16-pool-proof.mjs` | 16 sequential pool/GUC checks over TCP (pglite-socket) | login auth, true concurrency, PgBouncer |
| `scripts/db-proof/run17-db-proof.mjs` | 29 PASS / 4 LIMIT: migrations over TCP, catalog shape, pg-pool reuse (60 tx), leak negative controls, **Prisma 7 + `@prisma/adapter-pg` runtime scoped queries** | login auth, true concurrency, PgBouncer, PG18.6, startup role pin |

Run: `node scripts/db-proof/run17-db-proof.mjs [--port 55435] [--json]`
Exit 1 on any FAIL. `LIMIT` = measured platform limit, never counted as pass.

## Measured limits (2026-12-09, this VM)

- No `docker`/`podman`/`nerdctl`/`psql`/`postgres`/`pgbouncer` binary, no
  `/var/run/docker.sock`. Docker `postgres:18.6` proof is **NOT-RUN**.
- pglite-socket ignores authentication: nonexistent user connects as
  superuser `postgres`; wrong password drops the connection with no auth
  SQLSTATE. Login-role enforcement is **NOT proven**.
- pglite-socket ignores the startup `-c role=agency_app` pin
  (`current_user=postgres`). Whether the pin works on real PG is
  **unverified** — see runbook step 4. RLS must not depend on it alone:
  the login role itself must be `NOBYPASSRLS` + member of `agency_app`
  only (catalog shape proven in CAT03/CAT04).
- Interleaved concurrent transactions fail on the single WASM backend
  (`Connection terminated unexpectedly`). True concurrency **NOT proven**.
- Native fallback exists but was not installed: apt candidates
  `postgresql-16 16.16-0ubuntu0.24.04.1`, `pgbouncer 1.22.0-1build4`
  (install approval timed out); PGDG `noble-pgdg` index fetch failed, so
  no `postgresql-18` candidate. PG16+PgBouncer would prove mechanics, not
  the pinned 18.6.

## Runbook: real PG18.6 + PgBouncer proof (run where Docker exists)

1. `docker compose up -d postgres` (repo `docker-compose.yml` pins
   `postgres:18.6`). Add PgBouncer (`pool_mode=transaction`,
   `default_pool_size=2`, `max_client_conn=20`) in front for step 6.
2. Apply migrations as owner via `DIRECT_URL` (never pooled):
   `pnpm --filter @agency-os/db migrate:deploy`.
3. Create the login role exactly as CAT03/CAT04 assert:
   `CREATE ROLE agency_app_login LOGIN PASSWORD '…' NOBYPASSRLS NOSUPERUSER
   NOCREATEDB NOCREATEROLE NOREPLICATION; GRANT agency_app TO agency_app_login;`
4. **Role-pin check**: connect with `options=-c role=agency_app` as
   `agency_app_login`; assert `current_user='agency_app'`,
   `session_user='agency_app_login'`. If the pin is ignored on real PG,
   fix `apps/api/src/tenancy/tenant.prisma.ts` (pin is defence-in-depth;
   login-role shape is the enforcement).
5. **Login-auth check**: wrong password and nonexistent user must fail
   with SQLSTATE `28P01`/`28000`; `agency_app` (NOLOGIN) must not log in.
6. **Concurrency + pooling check**: through PgBouncer transaction mode,
   run ≥20 truly concurrent transactions alternating tenant A/B/SA-wide/
   no-GUC scopes (same rotation as POOL02/PRISMA09); each must see only
   its scope. Repeat with the Prisma client (`DATABASE_URL` → PgBouncer).
   Also assert: no session `SET`, temp tables, session advisory locks, or
   prepared statements are used by the app (NEG01–NEG04 hazards).
7. Re-run all three harnesses pointed at real PG where supported, plus
   the 177-check RLS suite as `agency_app_login` (not `SET LOCAL ROLE`).

Until steps 4–6 pass on `postgres:18.6`, production/backend-connected/
auth-isolation claims stay **BLOCK**.
