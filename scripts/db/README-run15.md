# Run 15 — DB/RLS proof: how to run

Local dummy data only. Never point any of this at real credentials/data.

## Option 1 — no Docker (what Run 15 actually ran)

```bash
node scripts/db/run15-rls-proof.mjs          # human output, exit 1 if any FAIL
node scripts/db/run15-rls-proof.mjs --json   # machine output
```

- Uses PGlite (real PostgreSQL 17.5 compiled to WASM), found via
  `@electric-sql/pglite` if installed, else the pnpm store copy that ships
  as a Prisma dev dependency, else `$PGLITE_PATH`.
- Applies `packages/db/prisma/migrations/*/migration.sql` in order as the
  owner, seeds dummy fixtures, then runs every check as the
  non-superuser NOBYPASSRLS `agency_app` role with the same
  transaction-local GUCs `apps/api/src/tenancy/tenant.prisma.ts` sets.
- FAIL = observed behaviour breaks the stated role law (leak/gap), with
  the observed row/affected count. A green run is required before any
  "RLS isolation proven" claim; a red run is the current truth.
- Limits: single-connection WASM Postgres 17.x, not the pinned
  postgres:18.6, no pooling/network/Prisma client. Necessary, not
  sufficient, for production.

## Option 2 — Docker Postgres 18.6 (when Docker exists)

```bash
docker compose up -d postgres
# wait for healthcheck, then apply migrations as the OWNER (agencyos):
for f in packages/db/prisma/migrations/*/migration.sql; do
  docker exec -i agency-os-postgres psql -U agencyos -d agencyos -v ON_ERROR_STOP=1 < "$f"
done
# create a LOGIN role that is only a member of agency_app (dummy password,
# local only — production password comes from the secret store):
docker exec -i agency-os-postgres psql -U agencyos -d agencyos <<'SQL'
CREATE ROLE agency_app_login LOGIN PASSWORD 'dummy-local-only' NOBYPASSRLS;
GRANT agency_app TO agency_app_login;
SQL
```

Then re-run the same negative checks connecting as `agency_app_login`
(never as `agencyos`/superuser — superusers bypass RLS even with FORCE).
The check list + GUC scopes in `run15-rls-proof.mjs` are the spec; port
them to psql/`pg` unchanged. Also run, once network allows the engine
download:

```bash
pnpm --filter @agency-os/db validate   # prisma validate (ECONNRESET in Run 15 env)
pnpm --filter @agency-os/db generate
```

## Rules that must hold in every environment

1. Migrations run as owner; the app connects only as a login role whose
   sole membership is `agency_app` (NOBYPASSRLS, non-owner).
2. Every query runs in a transaction that sets the GUCs
   (`app.tenant_id/user_id/role/agency_wide/auth_keycloak_id/webhook`)
   via `set_config(..., true)` — see `tenant.prisma.ts`. Unset GUCs deny.
3. RLS is the second line: it trusts the GUCs the app sets. App policy
   (`auth/policy.ts`) + guard scope resolution remain mandatory; a
   compromised app role can set any GUC.
