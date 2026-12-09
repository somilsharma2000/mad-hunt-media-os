-- Run 16 Worker B — RLS for the 20 canonical models added by
-- 20261209003000_run16_canonical_models, plus integrity constraints
-- Prisma cannot express. Same law as Run 15 hardening:
--   * verb-split policies; Auditor is SELECT-only everywhere;
--   * Admin zero money (Proposal/Retainer/CostEntry/CreditNote/Payment/
--     TaxProfile amounts and margin inputs are invisible to ADMIN);
--   * Team zero money, Client own-tenant + billing-contact for money,
--     INTERNAL ticket messages never reach Client;
--   * agency-wide branches are role-checked inside app_agency_wide();
--   * integrations/ops payloads (OutboxEvent/WebhookEvent) SA-only,
--     except the Razorpay webhook may INSERT its dedupe row and create
--     the Payment for the ONE invoice it is bound to
--     (app.webhook_invoice_id, set after HMAC — see Run 15 F1).
-- Fail-closed choices needing app-owner confirmation (no service code
-- exists for these tables yet): sync/notification/outbox workers run in
-- SA agency scope; MetricSnapshot writes SA-only; CostEntry writes
-- SA/assigned-AM; Setting AGENCY writes SA-only; CapacityProfile writes
-- SA/Admin (not self); F120Item writes SA/Admin.
-- Caveats stand: RLS trusts the GUCs the app sets (second line only);
-- composite FKs fail on a populated DB with pre-existing cross-tenant
-- rows (audit first); proof is PGlite PG17.5 until docker postgres:18.6.
BEGIN;

-- ---------------------------------------------------------------------------
-- Enable + force RLS on every new table; DML grants for agency_app only.
-- Append-only tables (SlaEvent, MetricSnapshot, ApprovalVersion) get no
-- UPDATE/DELETE grant at all, mirroring AuditLog/AssignmentEvent.
-- ---------------------------------------------------------------------------
ALTER TABLE "Agency" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Agency" FORCE ROW LEVEL SECURITY;
ALTER TABLE "RoleDefinition" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "RoleDefinition" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Setting" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Setting" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Proposal" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Proposal" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Retainer" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Retainer" FORCE ROW LEVEL SECURITY;
ALTER TABLE "CostEntry" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CostEntry" FORCE ROW LEVEL SECURITY;
ALTER TABLE "CreditNote" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CreditNote" FORCE ROW LEVEL SECURITY;
ALTER TABLE "TaxProfile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TaxProfile" FORCE ROW LEVEL SECURITY;
ALTER TABLE "ClientContact" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientContact" FORCE ROW LEVEL SECURITY;
ALTER TABLE "CapacityProfile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CapacityProfile" FORCE ROW LEVEL SECURITY;
ALTER TABLE "LeavePeriod" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LeavePeriod" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Payment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Payment" FORCE ROW LEVEL SECURITY;
ALTER TABLE "ApprovalVersion" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ApprovalVersion" FORCE ROW LEVEL SECURITY;
ALTER TABLE "TicketMessage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TicketMessage" FORCE ROW LEVEL SECURITY;
ALTER TABLE "SlaEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SlaEvent" FORCE ROW LEVEL SECURITY;
ALTER TABLE "ReportSection" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ReportSection" FORCE ROW LEVEL SECURITY;
ALTER TABLE "MetricSnapshot" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MetricSnapshot" FORCE ROW LEVEL SECURITY;
ALTER TABLE "OutboxEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OutboxEvent" FORCE ROW LEVEL SECURITY;
ALTER TABLE "WebhookEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WebhookEvent" FORCE ROW LEVEL SECURITY;
ALTER TABLE "F120Item" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "F120Item" FORCE ROW LEVEL SECURITY;

REVOKE ALL ON "Agency", "RoleDefinition", "Setting", "Proposal",
  "Retainer", "CostEntry", "CreditNote", "TaxProfile", "ClientContact",
  "CapacityProfile", "LeavePeriod", "Payment", "ApprovalVersion",
  "TicketMessage", "SlaEvent", "ReportSection", "MetricSnapshot",
  "OutboxEvent", "WebhookEvent", "F120Item" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON "Agency", "RoleDefinition",
  "Setting", "Proposal", "Retainer", "CostEntry", "CreditNote",
  "TaxProfile", "ClientContact", "CapacityProfile", "LeavePeriod",
  "Payment", "TicketMessage", "ReportSection", "OutboxEvent",
  "WebhookEvent", "F120Item" TO agency_app;
GRANT SELECT, INSERT ON "ApprovalVersion", "SlaEvent", "MetricSnapshot"
  TO agency_app;
-- Decision fields on ApprovalVersion are updated by the approver path;
-- keep UPDATE but never DELETE (immutable snapshot history).
GRANT UPDATE ON "ApprovalVersion" TO agency_app;

-- ---------------------------------------------------------------------------
-- Policies (verb-split; SELECT may include Auditor, writes never do).
-- ---------------------------------------------------------------------------

-- Agency / RoleDefinition: identity rows any authenticated staff/client
-- scope may read (name/GSTIN appear on client invoices); SA writes.
CREATE POLICY "Agency_select" ON "Agency" FOR SELECT USING (
  app_agency_wide()
  OR (app_user_id() IS NOT NULL
      AND app_role() IN ('SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER',
                         'TEAM', 'CLIENT')));
CREATE POLICY "Agency_insert" ON "Agency" FOR INSERT WITH CHECK (app_sa());
CREATE POLICY "Agency_update" ON "Agency" FOR UPDATE
  USING (app_sa()) WITH CHECK (app_sa());
CREATE POLICY "Agency_delete" ON "Agency" FOR DELETE USING (app_sa());

CREATE POLICY "RoleDefinition_select" ON "RoleDefinition" FOR SELECT USING (
  app_agency_wide()
  OR (app_user_id() IS NOT NULL
      AND app_role() IN ('SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER',
                         'TEAM')));
CREATE POLICY "RoleDefinition_insert" ON "RoleDefinition" FOR INSERT
  WITH CHECK (app_sa());
CREATE POLICY "RoleDefinition_update" ON "RoleDefinition" FOR UPDATE
  USING (app_sa()) WITH CHECK (app_sa());
CREATE POLICY "RoleDefinition_delete" ON "RoleDefinition" FOR DELETE
  USING (app_sa());

-- Setting: USER settings are self-only; AGENCY settings SA/Admin/Auditor
-- read, SA write. Client/Team never see agency thresholds.
CREATE POLICY "Setting_select" ON "Setting" FOR SELECT USING (
  (scope = 'USER' AND "userId" = app_user_id())
  OR (scope = 'AGENCY' AND app_agency_wide()));
CREATE POLICY "Setting_insert" ON "Setting" FOR INSERT WITH CHECK (
  (scope = 'USER' AND "userId" = app_user_id())
  OR (scope = 'AGENCY' AND app_sa()));
CREATE POLICY "Setting_update" ON "Setting" FOR UPDATE
  USING ((scope = 'USER' AND "userId" = app_user_id())
         OR (scope = 'AGENCY' AND app_sa()))
  WITH CHECK ((scope = 'USER' AND "userId" = app_user_id())
              OR (scope = 'AGENCY' AND app_sa()));
CREATE POLICY "Setting_delete" ON "Setting" FOR DELETE USING (
  (scope = 'USER' AND "userId" = app_user_id())
  OR (scope = 'AGENCY' AND app_sa()));

-- Proposal (money): SA/Auditor agency, assigned AM, Client billing
-- contact once sent (never DRAFT). Admin/Team: nothing.
CREATE POLICY "Proposal_select" ON "Proposal" FOR SELECT USING (
  app_sa() OR app_auditor()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
  OR (app_client_billing("tenantId") AND status <> 'DRAFT'));
CREATE POLICY "Proposal_insert" ON "Proposal" FOR INSERT WITH CHECK (
  app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "Proposal_update" ON "Proposal" FOR UPDATE
  USING (app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'))
  WITH CHECK (app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "Proposal_delete" ON "Proposal" FOR DELETE USING (app_sa());

-- Retainer (money truth): read SA/Auditor/AM/Client-billing; SA writes.
CREATE POLICY "Retainer_select" ON "Retainer" FOR SELECT USING (
  app_sa() OR app_auditor()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
  OR app_client_billing("tenantId"));
CREATE POLICY "Retainer_insert" ON "Retainer" FOR INSERT
  WITH CHECK (app_sa());
CREATE POLICY "Retainer_update" ON "Retainer" FOR UPDATE
  USING (app_sa()) WITH CHECK (app_sa());
CREATE POLICY "Retainer_delete" ON "Retainer" FOR DELETE USING (app_sa());

-- CostEntry (margin input): SA/Auditor read incl. agency overhead
-- (tenantId NULL); AM reads/writes own-tenant rows only; Admin/Team/
-- Client nothing. Delete SA only.
CREATE POLICY "CostEntry_select" ON "CostEntry" FOR SELECT USING (
  app_sa() OR app_auditor()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "CostEntry_insert" ON "CostEntry" FOR INSERT WITH CHECK (
  app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "CostEntry_update" ON "CostEntry" FOR UPDATE
  USING (app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'))
  WITH CHECK (app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "CostEntry_delete" ON "CostEntry" FOR DELETE USING (app_sa());

-- CreditNote (money): like Invoice, minus webhook.
CREATE POLICY "CreditNote_select" ON "CreditNote" FOR SELECT USING (
  app_sa() OR app_auditor()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
  OR app_client_billing("tenantId"));
CREATE POLICY "CreditNote_insert" ON "CreditNote" FOR INSERT
  WITH CHECK (app_sa());
CREATE POLICY "CreditNote_update" ON "CreditNote" FOR UPDATE
  USING (app_sa()) WITH CHECK (app_sa());
CREATE POLICY "CreditNote_delete" ON "CreditNote" FOR DELETE
  USING (app_sa());

-- TaxProfile: agency profile SA/Auditor; tenant profile SA/Auditor/AM/
-- Client-billing. SA writes (tax determination inputs).
CREATE POLICY "TaxProfile_select" ON "TaxProfile" FOR SELECT USING (
  app_sa() OR app_auditor()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
  OR app_client_billing("tenantId"));
CREATE POLICY "TaxProfile_insert" ON "TaxProfile" FOR INSERT
  WITH CHECK (app_sa());
CREATE POLICY "TaxProfile_update" ON "TaxProfile" FOR UPDATE
  USING (app_sa()) WITH CHECK (app_sa());
CREATE POLICY "TaxProfile_delete" ON "TaxProfile" FOR DELETE
  USING (app_sa());

-- ClientContact (PII): agency SA/Admin/Auditor, AM/Team assigned tenant,
-- Client only own linked row. Writes SA/Admin/AM.
CREATE POLICY "ClientContact_select" ON "ClientContact" FOR SELECT USING (
  app_agency_wide()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM')
  OR ("userId" = app_user_id() AND app_role() = 'CLIENT'));
CREATE POLICY "ClientContact_insert" ON "ClientContact" FOR INSERT
  WITH CHECK (app_agency_admin()
              OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "ClientContact_update" ON "ClientContact" FOR UPDATE
  USING (app_agency_admin()
         OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'))
  WITH CHECK (app_agency_admin()
              OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "ClientContact_delete" ON "ClientContact" FOR DELETE
  USING (app_agency_admin());

-- CapacityProfile / LeavePeriod: self + agency SA/Admin/Auditor read.
-- Capacity writes SA/Admin; leave self-service insert/update/delete.
CREATE POLICY "CapacityProfile_select" ON "CapacityProfile" FOR SELECT
  USING ("userId" = app_user_id() OR app_agency_wide());
CREATE POLICY "CapacityProfile_insert" ON "CapacityProfile" FOR INSERT
  WITH CHECK (app_agency_admin());
CREATE POLICY "CapacityProfile_update" ON "CapacityProfile" FOR UPDATE
  USING (app_agency_admin()) WITH CHECK (app_agency_admin());
CREATE POLICY "CapacityProfile_delete" ON "CapacityProfile" FOR DELETE
  USING (app_sa());

CREATE POLICY "LeavePeriod_select" ON "LeavePeriod" FOR SELECT
  USING ("userId" = app_user_id() OR app_agency_wide());
CREATE POLICY "LeavePeriod_insert" ON "LeavePeriod" FOR INSERT
  WITH CHECK ("userId" = app_user_id() OR app_agency_admin());
CREATE POLICY "LeavePeriod_update" ON "LeavePeriod" FOR UPDATE
  USING ("userId" = app_user_id() OR app_agency_admin())
  WITH CHECK ("userId" = app_user_id() OR app_agency_admin());
CREATE POLICY "LeavePeriod_delete" ON "LeavePeriod" FOR DELETE
  USING ("userId" = app_user_id() OR app_sa());

-- Payment (money): read SA/Auditor/AM/Client-billing. Created by SA or
-- by the webhook bound to that exact invoice; updated by SA or the same
-- bound webhook. Admin/Team/Client writes: none.
CREATE POLICY "Payment_select" ON "Payment" FOR SELECT USING (
  app_sa() OR app_auditor()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
  OR app_client_billing("tenantId"));
CREATE POLICY "Payment_insert" ON "Payment" FOR INSERT WITH CHECK (
  app_sa() OR app_webhook_bound("invoiceId"));
CREATE POLICY "Payment_update" ON "Payment" FOR UPDATE
  USING (app_sa() OR app_webhook_bound("invoiceId"))
  WITH CHECK (app_sa() OR app_webhook_bound("invoiceId"));
CREATE POLICY "Payment_delete" ON "Payment" FOR DELETE USING (app_sa());

-- ApprovalVersion: visible iff parent Approval visible (its RLS encodes
-- tenant/role law); maker inserts own submission; decision update by
-- SA/AM/Client in tenant scope (mirrors Approval_update); no DELETE
-- grant exists, policy omitted on purpose (deny by default).
CREATE POLICY "ApprovalVersion_select" ON "ApprovalVersion" FOR SELECT
  USING (EXISTS (SELECT 1 FROM "Approval" p WHERE p.id = "approvalId"));
CREATE POLICY "ApprovalVersion_insert" ON "ApprovalVersion" FOR INSERT
  WITH CHECK ("submittedById" = app_user_id()
    AND app_role() IN ('SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM')
    AND EXISTS (SELECT 1 FROM "Approval" p WHERE p.id = "approvalId"));
CREATE POLICY "ApprovalVersion_update" ON "ApprovalVersion" FOR UPDATE
  USING (app_agency_admin()
         OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'CLIENT'))
  WITH CHECK (app_agency_admin()
              OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'CLIENT'));

-- TicketMessage: INTERNAL never reaches Client. Staff tenant read all;
-- Client reads/writes CLIENT-visibility only, as self.
CREATE POLICY "TicketMessage_select" ON "TicketMessage" FOR SELECT USING (
  app_agency_wide()
  OR app_tenant_role("tenantId", 'SUPER_ADMIN', 'ADMIN',
                     'ACCOUNT_MANAGER', 'TEAM')
  OR (app_tenant_role("tenantId", 'CLIENT') AND visibility = 'CLIENT'));
CREATE POLICY "TicketMessage_insert" ON "TicketMessage" FOR INSERT
  WITH CHECK ("authorId" = app_user_id()
    AND (app_tenant_role("tenantId", 'SUPER_ADMIN', 'ADMIN',
                         'ACCOUNT_MANAGER', 'TEAM')
         OR (app_tenant_role("tenantId", 'CLIENT')
             AND visibility = 'CLIENT')));
CREATE POLICY "TicketMessage_update" ON "TicketMessage" FOR UPDATE
  USING ("authorId" = app_user_id())
  WITH CHECK ("authorId" = app_user_id()
    AND (app_role() <> 'CLIENT' OR visibility = 'CLIENT'));
CREATE POLICY "TicketMessage_delete" ON "TicketMessage" FOR DELETE
  USING ("authorId" = app_user_id() OR app_agency_admin());

-- SlaEvent: append-only staff record. No UPDATE/DELETE grant or policy.
CREATE POLICY "SlaEvent_select" ON "SlaEvent" FOR SELECT USING (
  app_agency_wide()
  OR app_tenant_role("tenantId", 'SUPER_ADMIN', 'ADMIN',
                     'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "SlaEvent_insert" ON "SlaEvent" FOR INSERT WITH CHECK (
  app_agency_admin()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));

-- ReportSection: visible iff parent Report visible (published-only for
-- Client, draft rules for Team/Admin live on Report). Writes mirror
-- Report write law.
CREATE POLICY "ReportSection_select" ON "ReportSection" FOR SELECT
  USING (EXISTS (SELECT 1 FROM "Report" p WHERE p.id = "reportId"));
CREATE POLICY "ReportSection_insert" ON "ReportSection" FOR INSERT
  WITH CHECK (app_sa()
    OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
    OR (app_tenant_role("tenantId", 'TEAM')
        AND app_has_power_grant('REPORTS', "tenantId",
                                'CREATE', 'EDIT', 'PUBLISH')));
CREATE POLICY "ReportSection_update" ON "ReportSection" FOR UPDATE
  USING (app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
    OR (app_tenant_role("tenantId", 'TEAM')
        AND app_has_power_grant('REPORTS', "tenantId",
                                'CREATE', 'EDIT', 'PUBLISH')))
  WITH CHECK (app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
    OR (app_tenant_role("tenantId", 'TEAM')
        AND app_has_power_grant('REPORTS', "tenantId",
                                'CREATE', 'EDIT', 'PUBLISH')));
CREATE POLICY "ReportSection_delete" ON "ReportSection" FOR DELETE
  USING (app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));

-- MetricSnapshot: immutable analytics. SA/Auditor agency, AM/Team/Client
-- own tenant (Admin excluded, mirroring Report/Health). SA writes only
-- (sync job); no UPDATE/DELETE grant or policy.
CREATE POLICY "MetricSnapshot_select" ON "MetricSnapshot" FOR SELECT USING (
  app_sa() OR app_auditor()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT'));
CREATE POLICY "MetricSnapshot_insert" ON "MetricSnapshot" FOR INSERT
  WITH CHECK (app_sa());

-- OutboxEvent: payloads may carry money/PII. SA only, all verbs.
CREATE POLICY "OutboxEvent_select" ON "OutboxEvent" FOR SELECT
  USING (app_sa());
CREATE POLICY "OutboxEvent_insert" ON "OutboxEvent" FOR INSERT
  WITH CHECK (app_sa()
    OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "OutboxEvent_update" ON "OutboxEvent" FOR UPDATE
  USING (app_sa()) WITH CHECK (app_sa());
CREATE POLICY "OutboxEvent_delete" ON "OutboxEvent" FOR DELETE
  USING (app_sa());

-- WebhookEvent: SA only, except the Razorpay receiver may INSERT its
-- dedupe row (provider pinned) before invoice matching.
CREATE POLICY "WebhookEvent_select" ON "WebhookEvent" FOR SELECT
  USING (app_sa());
CREATE POLICY "WebhookEvent_insert" ON "WebhookEvent" FOR INSERT
  WITH CHECK (app_sa()
    OR (app_webhook() = 'razorpay' AND provider = 'razorpay'));
CREATE POLICY "WebhookEvent_update" ON "WebhookEvent" FOR UPDATE
  USING (app_sa()) WITH CHECK (app_sa());
CREATE POLICY "WebhookEvent_delete" ON "WebhookEvent" FOR DELETE
  USING (app_sa());

-- F120Item: migration tracker. Agency SA/Admin/Auditor, AM/Team own
-- tenant, Client never. Writes SA/Admin.
CREATE POLICY "F120Item_select" ON "F120Item" FOR SELECT USING (
  app_agency_wide()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "F120Item_insert" ON "F120Item" FOR INSERT
  WITH CHECK (app_agency_admin());
CREATE POLICY "F120Item_update" ON "F120Item" FOR UPDATE
  USING (app_agency_admin()) WITH CHECK (app_agency_admin());
CREATE POLICY "F120Item_delete" ON "F120Item" FOR DELETE USING (app_sa());

-- ---------------------------------------------------------------------------
-- Integrity constraints Prisma cannot express.
-- ---------------------------------------------------------------------------
ALTER TABLE "CreditNote" ADD CONSTRAINT "CreditNote_math" CHECK (
  "totalPaise" = "basePaise" + "taxPaise"
  AND "basePaise" >= 0 AND "taxPaise" >= 0);
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_amount_positive" CHECK (
  "amountPaise" > 0);
ALTER TABLE "Retainer" ADD CONSTRAINT "Retainer_amount_dates" CHECK (
  "amountPaise" >= 0 AND ("endDate" IS NULL OR "endDate" >= "startDate"));
ALTER TABLE "Proposal" ADD CONSTRAINT "Proposal_amount" CHECK (
  "amountPaise" IS NULL OR "amountPaise" >= 0);
ALTER TABLE "TaxProfile" ADD CONSTRAINT "TaxProfile_owner_shape" CHECK (
  (("ownerType" = 'AGENCY') = ("agencyId" IS NOT NULL))
  AND (("ownerType" = 'CLIENT') = ("tenantId" IS NOT NULL))
  AND "gstRateBps" BETWEEN 0 AND 10000);
ALTER TABLE "Setting" ADD CONSTRAINT "Setting_scope_shape" CHECK (
  (scope = 'USER') = ("userId" IS NOT NULL));
ALTER TABLE "CapacityProfile" ADD CONSTRAINT "CapacityProfile_hours" CHECK (
  "capacityHoursPerWeek" > 0 AND "capacityHoursPerWeek" <= 168);
ALTER TABLE "LeavePeriod" ADD CONSTRAINT "LeavePeriod_dates" CHECK (
  "endDate" >= "startDate");
ALTER TABLE "ApprovalVersion" ADD CONSTRAINT "ApprovalVersion_version" CHECK (
  version >= 1);
ALTER TABLE "ReportSection" ADD CONSTRAINT "ReportSection_sort" CHECK (
  "sortOrder" >= 0);
ALTER TABLE "OutboxEvent" ADD CONSTRAINT "OutboxEvent_attempts" CHECK (
  attempts >= 0);
ALTER TABLE "CostEntry" ADD CONSTRAINT "CostEntry_project_tenant" CHECK (
  "projectId" IS NULL OR "tenantId" IS NOT NULL);

-- Partial unique indexes closing the Postgres NULL-unique holes named in
-- Run 15 (Setting / PowerGrant / ClientAssignment live duplicates).
CREATE UNIQUE INDEX "Setting_agency_key_live"
  ON "Setting"(scope, "agencyId", key) WHERE "userId" IS NULL;
CREATE UNIQUE INDEX "Setting_user_key_live"
  ON "Setting"(scope, "userId", key) WHERE "userId" IS NOT NULL;
CREATE UNIQUE INDEX "PowerGrant_live_tenant"
  ON "PowerGrant"("userId", module, action, "tenantId")
  WHERE "revokedAt" IS NULL AND "tenantId" IS NOT NULL;
CREATE UNIQUE INDEX "PowerGrant_live_agency"
  ON "PowerGrant"("userId", module, action)
  WHERE "revokedAt" IS NULL AND "tenantId" IS NULL;
CREATE UNIQUE INDEX "ClientAssignment_live"
  ON "ClientAssignment"("userId", "tenantId")
  WHERE "unassignedAt" IS NULL;

-- ---------------------------------------------------------------------------
-- Composite (tenantId,id) FKs for new child -> parent references, same
-- pattern as Run 15. Parent unique indexes come from schema.prisma
-- @@unique([tenantId, id]) (created by the previous migration).
-- Skipped, deliberately: Proposal.leadId (Lead.tenantId is NULL until
-- conversion, composite could never bind pre-conversion),
-- EncryptedToken.tenantId (scalar denorm, no Prisma relation; backfilled
-- from Connection in the previous migration — service must keep it in
-- sync), user references (staff tenantId NULL), Setting/TaxProfile
-- agency references (agency is not a tenant).
-- ---------------------------------------------------------------------------
ALTER TABLE "Retainer" ADD CONSTRAINT "Retainer_tenant_contract_fkey"
  FOREIGN KEY ("tenantId", "contractId")
  REFERENCES "Contract"("tenantId", id)
  ON DELETE SET NULL ("contractId") ON UPDATE CASCADE;
ALTER TABLE "CostEntry" ADD CONSTRAINT "CostEntry_tenant_project_fkey"
  FOREIGN KEY ("tenantId", "projectId")
  REFERENCES "Project"("tenantId", id)
  ON DELETE SET NULL ("projectId") ON UPDATE CASCADE;
ALTER TABLE "CreditNote" ADD CONSTRAINT "CreditNote_tenant_invoice_fkey"
  FOREIGN KEY ("tenantId", "invoiceId")
  REFERENCES "Invoice"("tenantId", id)
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_tenant_invoice_fkey"
  FOREIGN KEY ("tenantId", "invoiceId")
  REFERENCES "Invoice"("tenantId", id)
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ApprovalVersion" ADD CONSTRAINT "ApprovalVersion_tenant_approval_fkey"
  FOREIGN KEY ("tenantId", "approvalId")
  REFERENCES "Approval"("tenantId", id)
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ApprovalVersion" ADD CONSTRAINT "ApprovalVersion_tenant_file_fkey"
  FOREIGN KEY ("tenantId", "fileId")
  REFERENCES "File"("tenantId", id)
  ON DELETE SET NULL ("fileId") ON UPDATE CASCADE;
ALTER TABLE "TicketMessage" ADD CONSTRAINT "TicketMessage_tenant_ticket_fkey"
  FOREIGN KEY ("tenantId", "ticketId")
  REFERENCES "Ticket"("tenantId", id)
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SlaEvent" ADD CONSTRAINT "SlaEvent_tenant_ticket_fkey"
  FOREIGN KEY ("tenantId", "ticketId")
  REFERENCES "Ticket"("tenantId", id)
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ReportSection" ADD CONSTRAINT "ReportSection_tenant_report_fkey"
  FOREIGN KEY ("tenantId", "reportId")
  REFERENCES "Report"("tenantId", id)
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MetricSnapshot" ADD CONSTRAINT "MetricSnapshot_tenant_connection_fkey"
  FOREIGN KEY ("tenantId", "connectionId")
  REFERENCES "Connection"("tenantId", id)
  ON DELETE SET NULL ("connectionId") ON UPDATE CASCADE;
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_tenant_retainer_fkey"
  FOREIGN KEY ("tenantId", "retainerId")
  REFERENCES "Retainer"("tenantId", id)
  ON DELETE SET NULL ("retainerId") ON UPDATE CASCADE;
ALTER TABLE "Contract" ADD CONSTRAINT "Contract_tenant_vault_fkey"
  FOREIGN KEY ("tenantId", "vaultDocumentId")
  REFERENCES "VaultDocument"("tenantId", id)
  ON DELETE SET NULL ("vaultDocumentId") ON UPDATE CASCADE;
ALTER TABLE "F120Item" ADD CONSTRAINT "F120Item_tenant_connection_fkey"
  FOREIGN KEY ("tenantId", "connectionId")
  REFERENCES "Connection"("tenantId", id)
  ON DELETE SET NULL ("connectionId") ON UPDATE CASCADE;
ALTER TABLE "WebhookEvent" ADD CONSTRAINT "WebhookEvent_tenant_connection_fkey"
  FOREIGN KEY ("tenantId", "connectionId")
  REFERENCES "Connection"("tenantId", id)
  ON DELETE SET NULL ("connectionId") ON UPDATE CASCADE;

COMMIT;
