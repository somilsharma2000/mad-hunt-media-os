-- R34-E partial unique indexes for NULL-bearing uniques (R32-E S2).
-- Postgres treats NULLs as distinct, so the Prisma @@unique constraints
-- cannot stop duplicate rows where a key column is NULL; app-level
-- lock+find checks covered only the API path. These partial indexes
-- close the DB-level hole for exactly the NULL combinations, keeping
-- the existing Prisma uniques for the all-non-NULL case. Prisma cannot
-- express partial uniques (same precedent as
-- MemberSpecialistType_one_primary_key, R26 migration), so schema.prisma
-- carries comments pointing here; migrate-diff will show these indexes
-- as hand-written additions, never drop them to silence the diff.
--
-- FAIL-CLOSED APPLY: if duplicate NULL-key rows already exist, CREATE
-- UNIQUE INDEX aborts the whole migration. That is deliberate — an
-- operator must inspect and merge duplicates manually (which row is
-- truth is a business decision); this migration never auto-deletes.
-- Preflight (run before apply on any populated DB):
--   SELECT "tenantId","type","externalAccountId",count(*) FROM "Connection"
--     GROUP BY 1,2,3 HAVING count(*)>1;
--   SELECT "userId","module","action",count(*) FROM "PowerGrant"
--     WHERE "tenantId" IS NULL AND "revokedAt" IS NULL GROUP BY 1,2,3 HAVING count(*)>1;
--   SELECT "userId","tenantId",count(*) FROM "ClientAssignment"
--     WHERE "unassignedAt" IS NULL GROUP BY 1,2 HAVING count(*)>1;
--   SELECT "scope","agencyId","userId","key",count(*) FROM "Setting"
--     GROUP BY 1,2,3,4 HAVING count(*)>1;
--
-- Deliberately NOT indexed (NULL duplicates are intended there):
-- Invoice(series,financialYear,sequenceValue) — unissued drafts share
-- NULL sequence; single-column nullable uniques (gstin, idempotency
-- keys, provider ids) — NULL means "not set", many rows legitimately.

BEGIN;

-- Connection slot: one row per (tenant|agency, type, external account),
-- including agency-level (tenantId NULL) and unmapped (external NULL).
CREATE UNIQUE INDEX "Connection_agency_type_external_key"
  ON "Connection"("type", "externalAccountId")
  WHERE "tenantId" IS NULL AND "externalAccountId" IS NOT NULL;
CREATE UNIQUE INDEX "Connection_tenant_type_unmapped_key"
  ON "Connection"("tenantId", "type")
  WHERE "tenantId" IS NOT NULL AND "externalAccountId" IS NULL;
CREATE UNIQUE INDEX "Connection_agency_type_unmapped_key"
  ON "Connection"("type")
  WHERE "tenantId" IS NULL AND "externalAccountId" IS NULL;

-- PowerGrant: one LIVE agency-wide (NULL-tenant) grant per
-- user+module+action. Revoked rows are history and excluded.
-- NOTE (Devil): expired-but-not-revoked still blocks re-grant at DB
-- level, mirroring the existing non-NULL @@unique; revoke-first is
-- the operator path. Expiry cannot be indexed (volatile predicate).
CREATE UNIQUE INDEX "PowerGrant_live_agency_wide_key"
  ON "PowerGrant"("userId", "module", "action")
  WHERE "tenantId" IS NULL AND "revokedAt" IS NULL;

-- ClientAssignment: one LIVE assignment per user+tenant (kind is not
-- part of the key — assign service law is one live row regardless of
-- kind). Closed rows are history, excluded. The legacy
-- @@unique(userId,tenantId,unassignedAt) stays for Prisma parity; it
-- can still collide two historical rows closed in the same instant —
-- removing it needs a schema @@unique drop + coordinator sign-off.
-- R37 coordinator: foundation already created this identical index;
-- drop-then-create keeps fresh-DB apply working (no live DB applied yet).
DROP INDEX IF EXISTS "ClientAssignment_live_key";
CREATE UNIQUE INDEX "ClientAssignment_live_key"
  ON "ClientAssignment"("userId", "tenantId")
  WHERE "unassignedAt" IS NULL;

-- Setting: full NULLS-NOT-DISTINCT equivalence for
-- (scope, agencyId, userId, key) across the three NULL shapes the
-- code writes (agency setting = both NULL; user setting = agencyId
-- NULL; agency-scoped = userId NULL).
CREATE UNIQUE INDEX "Setting_scope_key_both_null_key"
  ON "Setting"("scope", "key")
  WHERE "agencyId" IS NULL AND "userId" IS NULL;
CREATE UNIQUE INDEX "Setting_scope_user_key_agency_null_key"
  ON "Setting"("scope", "userId", "key")
  WHERE "agencyId" IS NULL AND "userId" IS NOT NULL;
CREATE UNIQUE INDEX "Setting_scope_agency_key_user_null_key"
  ON "Setting"("scope", "agencyId", "key")
  WHERE "agencyId" IS NOT NULL AND "userId" IS NULL;

COMMIT;
