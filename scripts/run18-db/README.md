# Run18 Worker D — real DB execution harness for /workflows/*

Gated Jest spec (skipped in the normal suite):

```sh
cd apps/api
RUN18_DB_RUNTIME=1 ./node_modules/.bin/jest --testPathPatterns=run18-db-runtime --runInBand --verbose
```

Fallback if Jest cannot write its cache (observed 2026-12-09: /tmp
tmpfs 100% full from parallel workers, cache writes EPERM/ENOSPC):

```sh
cd apps/api
RUN18_DB_RUNTIME=1 NODE_ENV=test node \
  ../../node_modules/.pnpm/tsx@4.23.15/node_modules/tsx/dist/cli.mjs \
  ../../scripts/run18-db/run-spec.ts
```

(`run-spec.ts` is a minimal Jest-global shim for this spec only, not a
suite replacement. Counts may differ slightly from Jest: tsx has no
decorator metadata, hence the explicit-@Inject controller subclass and
guard useFactory in the spec.)

What runs: `pglite-server.mjs` (child process; PGlite PG17.5 WASM +
pglite-socket TCP — NOT pinned PG18.6, no PgBouncer, login auth ignored
by the socket), all repo migrations applied over TCP, dummy seed, then
the actual `DbLifecycleFinanceService` / `DbContentWorkflowService` /
`DbWorkflowController` + production `KeycloakGuard` (local test JWKS
issuer, NOT Keycloak) against the production Prisma singleton
(`tenant.prisma.ts`, agency_app_login DSN + `-c role=agency_app` pin).

Harness deltas vs production, stated plainly:

1. pglite-socket ignores the `-c role=agency_app` startup pin
   (measured: session/current user stay superuser `postgres`), so the
   injected TxRunner issues `SET LOCAL ROLE agency_app` first in every
   tx, then sets exactly the production GUCs. This proves service SQL
   + RLS fit as `agency_app` (non-superuser/NOBYPASSRLS). It does not
   prove login auth, the role pin on real PG, PgBouncer, true
   multi-backend concurrency, or PG18.6.
2. Bounded tx retry (max 3) only on socket connection death, counted
   in evidence (`txConnectionRetries`); RLS/business errors never
   retry. Parallel txs still all terminate — concurrency stays LIMIT.
3. Pools never overlap (single-backend socket): owner pool ends and
   settles before LIMIT probes, which end before Prisma starts.

Machine-readable observations land in `evidence.json` (rewritten each
run). Report: `~/workspace/research_notes/agency-os/run18/D-db-runtime.md`.
