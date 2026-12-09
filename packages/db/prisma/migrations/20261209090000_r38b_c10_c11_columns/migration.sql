-- R38-B (C-10/C-11/C-19 columns): Retainer contracted terms, Tenant
-- churn taxonomy, ReportSectionFigure FK rows. All new columns are
-- nullable (NULL = not contracted / unknown, never invented 0).
-- Backfills read ONLY the audit detail / section body Json written by
-- the R37-C gates in the same tx as the original mutation; rows with
-- no such record stay NULL (honest unknown). Figure backfill is
-- FAIL-CLOSED: a body figure that does not join a same-tenant
-- MetricSnapshot aborts the migration (data incident to inspect,
-- never silently dropped or reassigned). Preflight on a populated DB
-- (must return 0 rows):
--   SELECT s.id, f->>'metricSnapshotId' FROM "ReportSection" s
--     CROSS JOIN LATERAL jsonb_array_elements(
--       CASE WHEN jsonb_typeof(s.body->'figures')='array'
--            THEN s.body->'figures' ELSE '[]'::jsonb END) f
--     LEFT JOIN "MetricSnapshot" m
--       ON m.id = f->>'metricSnapshotId' AND m."tenantId" = s."tenantId"
--     WHERE m.id IS NULL;
-- Hand-written to Prisma naming conventions; CHECK constraints and RLS
-- are not representable in schema.prisma (migrate-diff ignores them).

BEGIN;

-- C-11: churn taxonomy on Tenant.
CREATE TYPE "ChurnReason" AS ENUM (
  'PRICE', 'RESULTS', 'SERVICE_QUALITY', 'BUSINESS_CLOSED',
  'MOVED_IN_HOUSE', 'COMPETITOR', 'BUDGET_CUT', 'NON_PAYMENT',
  'CONTRACT_END_NO_RENEW', 'OTHER'
);
ALTER TABLE "Tenant" ADD COLUMN "churnReason" "ChurnReason";
ALTER TABLE "Tenant" ADD COLUMN "churnNote" TEXT;
CREATE INDEX "Tenant_status_churnReason_idx" ON "Tenant"("status", "churnReason");

-- Backfill from the latest client.churned audit detail (R37-C gate
-- persisted churnReason/churnNote there). Only still-CHURNED tenants;
-- only taxonomy-valid reasons.
UPDATE "Tenant" t
SET "churnReason" = a.reason::"ChurnReason", "churnNote" = a.note
FROM (
  SELECT DISTINCT ON (al."tenantId")
    al."tenantId" AS tenant_id,
    al.detail->>'churnReason' AS reason,
    NULLIF(al.detail->>'churnNote', '') AS note
  FROM "AuditLog" al
  WHERE al.action = 'client.churned'
    AND al.detail->>'churnReason' IN (
      'PRICE', 'RESULTS', 'SERVICE_QUALITY', 'BUSINESS_CLOSED',
      'MOVED_IN_HOUSE', 'COMPETITOR', 'BUDGET_CUT', 'NON_PAYMENT',
      'CONTRACT_END_NO_RENEW', 'OTHER')
  ORDER BY al."tenantId", al."createdAt" DESC
) a
WHERE t.id = a.tenant_id AND t.status = 'CHURNED' AND t."churnReason" IS NULL;

-- Reason/note exist only on a CHURNED row; OTHER needs a substantive
-- note. Legacy CHURNED rows without a reason stay allowed (unknown)
-- — the app gate refuses NEW unreasoned churn.
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_churn_check" CHECK (
  (status = 'CHURNED' OR ("churnReason" IS NULL AND "churnNote" IS NULL))
  AND ("churnNote" IS NULL OR "churnReason" IS NOT NULL)
  AND ("churnReason" IS DISTINCT FROM 'OTHER'
       OR ("churnNote" IS NOT NULL AND length(btrim("churnNote")) >= 20))
);

-- C-10: contracted terms on Retainer.
ALTER TABLE "Retainer" ADD COLUMN "contractedHoursPerCycle" DOUBLE PRECISION;
ALTER TABLE "Retainer" ADD COLUMN "rolloverCarryUnused" BOOLEAN;
ALTER TABLE "Retainer" ADD COLUMN "rolloverCapPaise" INTEGER;
ALTER TABLE "Retainer" ADD COLUMN "rolloverExpiresAfterCycles" INTEGER;

-- Backfill from the retainer.create audit detail terms (R37-C
-- validated them at write). Only rows still fully unconfigured.
UPDATE "Retainer" r
SET "contractedHoursPerCycle" = (a.terms->>'contractedHoursPerCycle')::DOUBLE PRECISION,
    "rolloverCarryUnused" = (a.terms->'rollover'->>'carryUnused')::BOOLEAN,
    "rolloverCapPaise" = (a.terms->'rollover'->>'capPaise')::INTEGER,
    "rolloverExpiresAfterCycles" = (a.terms->'rollover'->>'expiresAfterCycles')::INTEGER
FROM (
  SELECT DISTINCT ON (al."targetId") al."targetId" AS retainer_id,
    al.detail->'terms' AS terms
  FROM "AuditLog" al
  WHERE al.action = 'retainer.create' AND al."targetType" = 'Retainer'
    AND jsonb_typeof(al.detail->'terms') = 'object'
  ORDER BY al."targetId", al."createdAt" DESC
) a
WHERE r.id = a.retainer_id
  AND r."contractedHoursPerCycle" IS NULL AND r."rolloverCarryUnused" IS NULL;

ALTER TABLE "Retainer" ADD CONSTRAINT "Retainer_terms_check" CHECK (
  ("contractedHoursPerCycle" IS NULL
    OR ("contractedHoursPerCycle" > 0 AND "contractedHoursPerCycle" <= 8784))
  AND (
    ("rolloverCarryUnused" IS NULL
      AND "rolloverCapPaise" IS NULL AND "rolloverExpiresAfterCycles" IS NULL)
    OR ("rolloverCarryUnused" = false
      AND "rolloverCapPaise" IS NULL AND "rolloverExpiresAfterCycles" IS NULL)
    OR ("rolloverCarryUnused" = true
      AND "rolloverCapPaise" BETWEEN 1 AND "amountPaise"
      AND "rolloverExpiresAfterCycles" BETWEEN 1 AND 12)
  )
);

-- C-19: figure FK rows.
CREATE UNIQUE INDEX "ReportSection_tenantId_id_key"
  ON "ReportSection"("tenantId", "id");
CREATE UNIQUE INDEX "MetricSnapshot_tenantId_id_key"
  ON "MetricSnapshot"("tenantId", "id");

CREATE TABLE "ReportSectionFigure" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "reportSectionId" TEXT NOT NULL,
    "metricSnapshotId" TEXT NOT NULL,
    "displayedValue" DECIMAL(18,4) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReportSectionFigure_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ReportSectionFigure_tenantId_id_key"
  ON "ReportSectionFigure"("tenantId", "id");
CREATE UNIQUE INDEX "ReportSectionFigure_reportSectionId_metricSnapshotId_key"
  ON "ReportSectionFigure"("reportSectionId", "metricSnapshotId");
CREATE INDEX "ReportSectionFigure_tenantId_idx"
  ON "ReportSectionFigure"("tenantId");
CREATE INDEX "ReportSectionFigure_reportSectionId_idx"
  ON "ReportSectionFigure"("reportSectionId");
CREATE INDEX "ReportSectionFigure_metricSnapshotId_idx"
  ON "ReportSectionFigure"("metricSnapshotId");

ALTER TABLE "ReportSectionFigure"
  ADD CONSTRAINT "ReportSectionFigure_tenantId_fkey"
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ReportSectionFigure"
  ADD CONSTRAINT "ReportSectionFigure_reportSectionId_fkey"
  FOREIGN KEY ("reportSectionId") REFERENCES "ReportSection"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
-- Metric rows are immutable history: a tied figure RESTRICTs deletion.
ALTER TABLE "ReportSectionFigure"
  ADD CONSTRAINT "ReportSectionFigure_metricSnapshotId_fkey"
  FOREIGN KEY ("metricSnapshotId") REFERENCES "MetricSnapshot"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
-- Tenant consistency (data-mix guard): figure, section and metric must
-- all belong to the same tenant — unrepresentable otherwise.
ALTER TABLE "ReportSectionFigure"
  ADD CONSTRAINT "ReportSectionFigure_tenant_section_fkey"
  FOREIGN KEY ("tenantId", "reportSectionId")
  REFERENCES "ReportSection"("tenantId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ReportSectionFigure"
  ADD CONSTRAINT "ReportSectionFigure_tenant_metric_fkey"
  FOREIGN KEY ("tenantId", "metricSnapshotId")
  REFERENCES "MetricSnapshot"("tenantId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backfill from section body Json figures (R37-C). Fail closed first:
-- any ref that is not a same-tenant metric aborts the migration.
DO $$
DECLARE bad integer;
BEGIN
  SELECT count(*) INTO bad
  FROM "ReportSection" s
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(s.body->'figures') = 'array'
         THEN s.body->'figures' ELSE '[]'::jsonb END) f
  LEFT JOIN "MetricSnapshot" m
    ON m.id = f->>'metricSnapshotId' AND m."tenantId" = s."tenantId"
  WHERE m.id IS NULL;
  IF bad > 0 THEN
    RAISE EXCEPTION 'R38-B figure backfill: % body figure ref(s) do not join a same-tenant MetricSnapshot; inspect before applying', bad;
  END IF;
END $$;

INSERT INTO "ReportSectionFigure"
  ("id", "tenantId", "reportSectionId", "metricSnapshotId", "displayedValue")
SELECT gen_random_uuid()::TEXT, s."tenantId", s.id,
       f->>'metricSnapshotId', (f->>'displayedValue')::DECIMAL(18,4)
FROM "ReportSection" s
CROSS JOIN LATERAL jsonb_array_elements(
  CASE WHEN jsonb_typeof(s.body->'figures') = 'array'
       THEN s.body->'figures' ELSE '[]'::jsonb END) f
ON CONFLICT ("reportSectionId", "metricSnapshotId") DO NOTHING;

-- RLS: mirror ReportSection. SELECT inherits section visibility (the
-- EXISTS subquery is itself RLS-filtered, so client sees figures only
-- on PUBLISHED reports). Writes mirror the section staff rule;
-- DELETE included because replacing a section's figures is section
-- editing (unlike section delete, which stays SA/AM).
ALTER TABLE "ReportSectionFigure" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ReportSectionFigure" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON "ReportSectionFigure" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON "ReportSectionFigure" TO agency_app;
CREATE POLICY "ReportSectionFigure_select" ON "ReportSectionFigure" FOR SELECT
  USING (EXISTS (SELECT 1 FROM "ReportSection" s WHERE s.id = "reportSectionId"));
CREATE POLICY "ReportSectionFigure_insert" ON "ReportSectionFigure" FOR INSERT
  WITH CHECK (app_sa()
    OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
    OR (app_tenant_role("tenantId", 'TEAM')
        AND app_has_power_grant('REPORTS', "tenantId",
                                'CREATE', 'EDIT', 'PUBLISH')));
CREATE POLICY "ReportSectionFigure_update" ON "ReportSectionFigure" FOR UPDATE
  USING (app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
    OR (app_tenant_role("tenantId", 'TEAM')
        AND app_has_power_grant('REPORTS', "tenantId",
                                'CREATE', 'EDIT', 'PUBLISH')))
  WITH CHECK (app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
    OR (app_tenant_role("tenantId", 'TEAM')
        AND app_has_power_grant('REPORTS', "tenantId",
                                'CREATE', 'EDIT', 'PUBLISH')));
CREATE POLICY "ReportSectionFigure_delete" ON "ReportSectionFigure" FOR DELETE
  USING (app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
    OR (app_tenant_role("tenantId", 'TEAM')
        AND app_has_power_grant('REPORTS', "tenantId",
                                'CREATE', 'EDIT', 'PUBLISH')));

COMMIT;
