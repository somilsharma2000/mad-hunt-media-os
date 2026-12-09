-- R37-B composite tenant FKs (R36-D F-D4, safe subset) + AuditLog tenant FK.
-- Schema-encoded in schema.prisma as *Tenant relations (R32-C pattern:
-- plain relation kept, it binds when tenantId is NULL). SET NULL actions
-- name the parent-id column only — never null tenantId (schema header).
--
-- FAIL-CLOSED APPLY: if cross-tenant / orphan rows already exist, the
-- ADD CONSTRAINT aborts the whole migration. That is deliberate — mixed
-- rows are a data incident to inspect manually, never auto-deleted or
-- auto-reassigned here. Preflight (run before apply on any populated DB;
-- every query must return 0 rows):
--   SELECT o.id FROM "CompetitorObservation" o JOIN "Competitor" c
--     ON c.id=o."competitorId" WHERE c."tenantId"<>o."tenantId";
--   SELECT i.id FROM "ContentCalendarItem" i JOIN "Claim" c
--     ON c.id=i."claimId" WHERE c."tenantId"<>i."tenantId";
--   SELECT t.id FROM "EncryptedToken" t JOIN "Connection" c
--     ON c.id=t."connectionId"
--     WHERE t."tenantId" IS NOT NULL AND c."tenantId" IS DISTINCT FROM t."tenantId";
--   SELECT p.id FROM "Proposal" p JOIN "Lead" l ON l.id=p."leadId"
--     WHERE p."tenantId" IS NOT NULL AND l."tenantId" IS DISTINCT FROM p."tenantId";
--   SELECT pr.id FROM "Project" pr JOIN "Proposal" p ON p.id=pr."proposalId"
--     WHERE p."tenantId" IS DISTINCT FROM pr."tenantId";
--   SELECT cc.id FROM "ClientContact" cc JOIN "User" u ON u.id=cc."userId"
--     WHERE u."tenantId" IS DISTINCT FROM cc."tenantId";
--   SELECT a.id FROM "AuditLog" a LEFT JOIN "Tenant" t ON t.id=a."tenantId"
--     WHERE a."tenantId" IS NOT NULL AND t.id IS NULL;
--   SELECT t.id FROM "EncryptedToken" t LEFT JOIN "Tenant" tn ON tn.id=t."tenantId"
--     WHERE t."tenantId" IS NOT NULL AND tn.id IS NULL;
--
-- NOT in this migration (plan doc run37-b-audit-fk): AssignmentEvent.taskId
-- and Notification(userId,tenantId) cannot take a composite FK without
-- breaking their semantics (exactly-one-of tenant/task; staff recipients
-- have tenantId NULL) — they need the trigger design in the plan.
-- ContentCalendarItem.approvalId (bare scalar, no service tenant pin yet)
-- likewise deferred with reasons there.
-- Extra preflight for Payment.webhookEventId (must return 0 rows):
--   SELECT p.id FROM "Payment" p JOIN "WebhookEvent" w ON w.id=p."webhookEventId"
--     WHERE w."tenantId" IS DISTINCT FROM p."tenantId";

BEGIN;

-- Backfills that are truth by construction (parent owns the child):
-- a converted lead's proposals belong to that tenant; a token belongs
-- to its connection's tenant. Only NULL child tenantIds are filled;
-- a set-but-mismatched tenantId still fails the FK below, loudly.
UPDATE "Proposal" p SET "tenantId" = l."tenantId"
  FROM "Lead" l
  WHERE p."leadId" = l.id AND p."tenantId" IS NULL AND l."tenantId" IS NOT NULL;
UPDATE "EncryptedToken" t SET "tenantId" = c."tenantId"
  FROM "Connection" c
  WHERE t."connectionId" = c.id AND t."tenantId" IS NULL AND c."tenantId" IS NOT NULL;

-- Parent keys for the new composite FKs.
CREATE UNIQUE INDEX "User_tenantId_id_key" ON "User"("tenantId", "id");
CREATE UNIQUE INDEX "Lead_tenantId_id_key" ON "Lead"("tenantId", "id");
CREATE UNIQUE INDEX "Proposal_tenantId_id_key" ON "Proposal"("tenantId", "id");
CREATE UNIQUE INDEX "WebhookEvent_tenantId_id_key" ON "WebhookEvent"("tenantId", "id");

-- Composite tenant FKs (onDelete mirrors each plain relation).
ALTER TABLE "CompetitorObservation" ADD CONSTRAINT "CompetitorObservation_tenant_competitor_fkey"
  FOREIGN KEY ("tenantId", "competitorId") REFERENCES "Competitor"("tenantId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContentCalendarItem" ADD CONSTRAINT "ContentCalendarItem_tenant_claim_fkey"
  FOREIGN KEY ("tenantId", "claimId") REFERENCES "Claim"("tenantId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EncryptedToken" ADD CONSTRAINT "EncryptedToken_tenant_connection_fkey"
  FOREIGN KEY ("tenantId", "connectionId") REFERENCES "Connection"("tenantId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Proposal" ADD CONSTRAINT "Proposal_tenant_lead_fkey"
  FOREIGN KEY ("tenantId", "leadId") REFERENCES "Lead"("tenantId", "id")
  ON DELETE SET NULL ("leadId") ON UPDATE CASCADE;
ALTER TABLE "Project" ADD CONSTRAINT "Project_tenant_proposal_fkey"
  FOREIGN KEY ("tenantId", "proposalId") REFERENCES "Proposal"("tenantId", "id")
  ON DELETE SET NULL ("proposalId") ON UPDATE CASCADE;
ALTER TABLE "ClientContact" ADD CONSTRAINT "ClientContact_tenant_user_fkey"
  FOREIGN KEY ("tenantId", "userId") REFERENCES "User"("tenantId", "id")
  ON DELETE SET NULL ("userId") ON UPDATE CASCADE;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_tenant_webhookEvent_fkey"
  FOREIGN KEY ("tenantId", "webhookEventId") REFERENCES "WebhookEvent"("tenantId", "id")
  ON DELETE SET NULL ("webhookEventId") ON UPDATE CASCADE;

-- Plain tenant FKs that were bare scalars. AuditLog is RESTRICT:
-- tenant hard-delete must never cascade-erase audit history.
ALTER TABLE "EncryptedToken" ADD CONSTRAINT "EncryptedToken_tenantId_fkey"
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_tenantId_fkey"
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
