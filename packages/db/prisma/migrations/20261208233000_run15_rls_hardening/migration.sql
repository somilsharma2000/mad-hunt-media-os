-- Run 15 Fix F1 — RLS policy hardening.
-- Fixes the 23 FAILs proven by scripts/db/run15-rls-proof.mjs against the
-- foundation + auth-bootstrap migrations (59 pass / 23 fail on PGlite
-- PostgreSQL 17.5 as non-superuser agency_app). Root causes fixed here:
--   1. FOR ALL tenant-only policies (Client saw internal Task/Health,
--      STAFF-contact invoices, Client could UPDATE published Report /
--      mark Invoice PAID / DELETE Invoice, Team saw Invoice+Dunning+
--      draft Reports, Notification was tenant-readable not
--      recipient-only, VaultDocument needed no per-document grant).
--   2. app_agency_wide() branches with no role check (Admin saw draft
--      Reports/Health/AuditLog; forced agency_wide=true did not confine
--      Team/Client).
--   3. Auditor was write-capable (agency-wide FOR ALL).
--   4. Webhook scope could enumerate/settle every tenant's invoices.
--   5. No composite (tenantId,id) FKs: cross-tenant child->parent rows
--      inserted cleanly.
--   6. BreakGlassGrant holder could DELETE own grant via FOR ALL USING;
--      auth worker needs an explicit self-SELECT policy.
-- Design: every policy is split by verb. SELECT may include the Auditor
-- (read-only); INSERT/UPDATE/DELETE never do. app_agency_wide() itself
-- now requires role SUPER_ADMIN/ADMIN/AUDITOR, so a forced GUC cannot
-- widen TEAM/CLIENT/VENDOR. Admin is excluded from money/report/health/
-- audit/connection/vault. Team is excluded from money and from draft
-- reports without a live REPORTS PowerGrant. Client invoice access
-- requires an OWNER/BILLING contact row. Notification is recipient-only
-- (Super Admin sees only unsent rows for ops). VaultDocument requires a
-- live VaultAccess grant for TEAM/CLIENT/VENDOR.
-- NEW GUC CONTRACT (app handoff, tenant.prisma.ts not owned here):
-- withWebhookScope must set app.webhook_invoice_id to the ONE invoice id
-- matched after HMAC verification, in addition to app.webhook='razorpay'.
-- Until it does, webhook scope matches zero invoices (fail closed).
-- Caveats stand: a compromised app role can set GUCs, so app policy
-- checks remain mandatory; composite FKs will fail to apply on a
-- populated DB containing pre-existing cross-tenant rows (audit first);
-- dummy-data proof only, re-run on docker postgres:18.6 before any
-- production claim.
BEGIN;

-- ---------------------------------------------------------------------------
-- Helpers. app_agency_wide() is redefined role-checked: every pre-existing
-- policy that references it (Connection/EncryptedToken/SyncRun SA-only,
-- RevokedSession SA write, User bootstrap unaffected) inherits the check.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_agency_wide() RETURNS boolean
  LANGUAGE sql STABLE AS $$
    SELECT app_guc('app.agency_wide') = 'true'
       AND app_role() IN ('SUPER_ADMIN', 'ADMIN', 'AUDITOR') $$;
CREATE OR REPLACE FUNCTION app_sa() RETURNS boolean
  LANGUAGE sql STABLE AS $$
    SELECT app_agency_wide() AND app_role() = 'SUPER_ADMIN' $$;
CREATE OR REPLACE FUNCTION app_agency_admin() RETURNS boolean
  LANGUAGE sql STABLE AS $$
    SELECT app_agency_wide() AND app_role() IN ('SUPER_ADMIN', 'ADMIN') $$;
CREATE OR REPLACE FUNCTION app_auditor() RETURNS boolean
  LANGUAGE sql STABLE AS $$
    SELECT app_agency_wide() AND app_role() = 'AUDITOR' $$;
CREATE OR REPLACE FUNCTION app_tenant_role(t text, VARIADIC roles text[])
  RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT t IS NOT NULL AND t = app_tenant_id() AND app_role() = ANY (roles) $$;
CREATE OR REPLACE FUNCTION app_webhook_invoice_id() RETURNS text
  LANGUAGE sql STABLE AS $$ SELECT app_guc('app.webhook_invoice_id') $$;
CREATE OR REPLACE FUNCTION app_webhook_bound(invoice_id text) RETURNS boolean
  LANGUAGE sql STABLE AS $$
    SELECT app_webhook() = 'razorpay'
       AND invoice_id = app_webhook_invoice_id() $$;

-- Cross-table checks. SECURITY DEFINER with a pinned search_path; each
-- returns only a boolean about the CURRENT GUC actor. They also work if
-- the function owner is subject to FORCE RLS, because the inner tables'
-- self-read policies (User self, PowerGrant self, VaultAccess self)
-- admit exactly the actor's own rows. VaultAccess policy deliberately
-- does not reference VaultDocument, so no policy recursion cycle exists.
CREATE OR REPLACE FUNCTION app_client_billing(t text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT app_role() = 'CLIENT' AND t = app_tenant_id() AND EXISTS (
      SELECT 1 FROM "User" u
       WHERE u.id = app_user_id() AND u."tenantId" = t
         AND u.role = 'CLIENT' AND u."contactType" IN ('OWNER', 'BILLING')) $$;
CREATE OR REPLACE FUNCTION app_has_vault_access(doc_id text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT EXISTS (
      SELECT 1 FROM "VaultAccess" va
       WHERE va."documentId" = doc_id AND va."userId" = app_user_id()
         AND va."revokedAt" IS NULL
         AND (va."expiresAt" IS NULL OR va."expiresAt" > now())) $$;
CREATE OR REPLACE FUNCTION app_has_power_grant(
    mod text, t text, VARIADIC actions text[]) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT EXISTS (
      SELECT 1 FROM "PowerGrant" pg
       WHERE pg."userId" = app_user_id() AND pg.module::text = mod
         AND (cardinality(actions) = 0 OR pg.action::text = ANY (actions))
         AND (pg."tenantId" IS NULL OR pg."tenantId" = t)
         AND pg."revokedAt" IS NULL
         AND (pg."expiresAt" IS NULL OR pg."expiresAt" > now())) $$;

REVOKE EXECUTE ON FUNCTION app_guc(text), app_tenant_id(), app_agency_wide(),
  app_role(), app_user_id(), app_auth_keycloak_id(), app_webhook(),
  app_sa(), app_agency_admin(), app_auditor(),
  app_tenant_role(text, text[]), app_webhook_invoice_id(),
  app_webhook_bound(text), app_client_billing(text),
  app_has_vault_access(text), app_has_power_grant(text, text, text[])
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_guc(text), app_tenant_id(), app_agency_wide(),
  app_role(), app_user_id(), app_auth_keycloak_id(), app_webhook(),
  app_sa(), app_agency_admin(), app_auditor(),
  app_tenant_role(text, text[]), app_webhook_invoice_id(),
  app_webhook_bound(text), app_client_billing(text),
  app_has_vault_access(text), app_has_power_grant(text, text, text[])
  TO agency_app;

-- ---------------------------------------------------------------------------
-- Drop every FOR ALL / over-broad policy being replaced. Kept as-is:
-- User_auth_bootstrap (exact subject), RevokedSession_* (self/SA split),
-- Connection_sa_only / EncryptedToken_sa_only / SyncRun_sa_only
-- (SA-only, now also role-checked via app_agency_wide()).
-- ---------------------------------------------------------------------------
DROP POLICY "Tenant_scope" ON "Tenant";
DROP POLICY "User_scope" ON "User";
DROP POLICY "User_write" ON "User";
DROP POLICY "BusinessUnit_scope" ON "BusinessUnit";
DROP POLICY "Lead_scope" ON "Lead";
DROP POLICY "Project_scope" ON "Project";
DROP POLICY "Task_scope" ON "Task";
DROP POLICY "TaskAssignee_scope" ON "TaskAssignee";
DROP POLICY "Invoice_scope" ON "Invoice";
DROP POLICY "Invoice_webhook_read" ON "Invoice";
DROP POLICY "Invoice_webhook_settle" ON "Invoice";
DROP POLICY "DunningEvent_scope" ON "DunningEvent";
DROP POLICY "Contract_scope" ON "Contract";
DROP POLICY "File_scope" ON "File";
DROP POLICY "Approval_scope" ON "Approval";
DROP POLICY "Ticket_scope" ON "Ticket";
DROP POLICY "Report_scope" ON "Report";
DROP POLICY "HealthSnapshot_scope" ON "HealthSnapshot";
DROP POLICY "AuditLog_insert" ON "AuditLog";
DROP POLICY "AuditLog_read" ON "AuditLog";
DROP POLICY "BreakGlass_scope" ON "BreakGlassGrant";
DROP POLICY "PowerGrant_scope" ON "PowerGrant";
DROP POLICY "PowerGrant_self_read" ON "PowerGrant";
DROP POLICY "Preview_scope" ON "PreviewSession";
DROP POLICY "ClientAssignment_scope" ON "ClientAssignment";
DROP POLICY "ClientAssignment_self_read" ON "ClientAssignment";
DROP POLICY "AssignmentEvent_scope" ON "AssignmentEvent";
DROP POLICY "Thread_scope" ON "Thread";
DROP POLICY "ThreadParticipant_scope" ON "ThreadParticipant";
DROP POLICY "ThreadMessage_scope" ON "ThreadMessage";
DROP POLICY "Notification_scope" ON "Notification";
DROP POLICY "NotificationPreference_self" ON "NotificationPreference";
DROP POLICY "VaultDocument_scope" ON "VaultDocument";
DROP POLICY "VaultVersion_scope" ON "VaultVersion";
DROP POLICY "VaultAccess_scope" ON "VaultAccess";
DROP POLICY "Handoff_scope" ON "Handoff";

-- ---------------------------------------------------------------------------
-- Verb/role-split policies. Pattern: SELECT may include agency-wide
-- Auditor; writes are Super Admin / Admin / assigned-tenant staff only,
-- never Auditor, and Client/Vendor only where the entity law allows.
-- ---------------------------------------------------------------------------

-- Tenant: own row in tenant scope; agency SA/Admin/Auditor read;
-- create by SA/Admin, update SA/Admin or assigned AM, delete SA only.
CREATE POLICY "Tenant_select" ON "Tenant" FOR SELECT USING (
  (id = app_tenant_id() AND app_role() IS NOT NULL) OR app_agency_wide());
CREATE POLICY "Tenant_insert" ON "Tenant" FOR INSERT
  WITH CHECK (app_agency_admin());
CREATE POLICY "Tenant_update" ON "Tenant" FOR UPDATE
  USING (app_agency_admin() OR app_tenant_role(id, 'ACCOUNT_MANAGER'))
  WITH CHECK (app_agency_admin() OR app_tenant_role(id, 'ACCOUNT_MANAGER'));
CREATE POLICY "Tenant_delete" ON "Tenant" FOR DELETE USING (app_sa());

-- User: self / own-tenant contacts / agency read (+ bootstrap policy
-- kept); all writes Super Admin agency-wide only.
CREATE POLICY "User_select" ON "User" FOR SELECT USING (
  id = app_user_id()
  OR ("tenantId" = app_tenant_id() AND app_role() IS NOT NULL)
  OR app_agency_wide());
CREATE POLICY "User_insert" ON "User" FOR INSERT WITH CHECK (app_sa());
CREATE POLICY "User_update" ON "User" FOR UPDATE
  USING (app_sa()) WITH CHECK (app_sa());
CREATE POLICY "User_delete" ON "User" FOR DELETE USING (app_sa());

-- BusinessUnit: tenant staff+client read; SA/Admin or AM write.
CREATE POLICY "BusinessUnit_select" ON "BusinessUnit" FOR SELECT USING (
  app_tenant_role("tenantId", 'SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT')
  OR app_agency_wide());
CREATE POLICY "BusinessUnit_insert" ON "BusinessUnit" FOR INSERT WITH CHECK (
  app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "BusinessUnit_update" ON "BusinessUnit" FOR UPDATE
  USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'))
  WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "BusinessUnit_delete" ON "BusinessUnit" FOR DELETE USING (app_sa());

-- Lead: agency CRM only, never Client/Vendor.
CREATE POLICY "Lead_select" ON "Lead" FOR SELECT USING (
  app_agency_wide()
  OR app_tenant_role("tenantId", 'SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "Lead_insert" ON "Lead" FOR INSERT WITH CHECK (
  app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "Lead_update" ON "Lead" FOR UPDATE
  USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'))
  WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "Lead_delete" ON "Lead" FOR DELETE USING (
  app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));

-- Project: tenant staff+client read; SA/Admin or AM write.
CREATE POLICY "Project_select" ON "Project" FOR SELECT USING (
  app_tenant_role("tenantId", 'SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT')
  OR app_agency_wide());
CREATE POLICY "Project_insert" ON "Project" FOR INSERT WITH CHECK (
  app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "Project_update" ON "Project" FOR UPDATE
  USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'))
  WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "Project_delete" ON "Project" FOR DELETE USING (app_sa());

-- Task: internal only — Client/Vendor never (briefInternal). Team may
-- create/update in assigned tenant; delete SA/Admin or AM.
CREATE POLICY "Task_select" ON "Task" FOR SELECT USING (
  app_tenant_role("tenantId", 'SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM')
  OR app_agency_wide());
CREATE POLICY "Task_insert" ON "Task" FOR INSERT WITH CHECK (
  app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "Task_update" ON "Task" FOR UPDATE
  USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'))
  WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "Task_delete" ON "Task" FOR DELETE USING (
  app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));

-- TaskAssignee: visible iff parent Task is visible (Task RLS applies
-- inside the subquery); assignment writes SA/Admin/AM only.
CREATE POLICY "TaskAssignee_select" ON "TaskAssignee" FOR SELECT USING (
  EXISTS (SELECT 1 FROM "Task" p WHERE p.id = "taskId"));
CREATE POLICY "TaskAssignee_insert" ON "TaskAssignee" FOR INSERT WITH CHECK (
  app_role() IN ('SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER')
  AND EXISTS (SELECT 1 FROM "Task" p WHERE p.id = "taskId"));
CREATE POLICY "TaskAssignee_update" ON "TaskAssignee" FOR UPDATE
  USING (app_role() IN ('SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER')
    AND EXISTS (SELECT 1 FROM "Task" p WHERE p.id = "taskId"))
  WITH CHECK (app_role() IN ('SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER')
    AND EXISTS (SELECT 1 FROM "Task" p WHERE p.id = "taskId"));
CREATE POLICY "TaskAssignee_delete" ON "TaskAssignee" FOR DELETE USING (
  app_role() IN ('SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER')
  AND EXISTS (SELECT 1 FROM "Task" p WHERE p.id = "taskId"));

-- Invoice (money): read SA/Auditor agency, assigned AM, or Client
-- OWNER/BILLING contact of that tenant, or the one webhook-bound
-- invoice. Admin/Team/Vendor/STAFF-contact: nothing. Writes SA only,
-- plus webhook settle of the bound invoice UNPAID/OVERDUE -> PAID.
CREATE POLICY "Invoice_select" ON "Invoice" FOR SELECT USING (
  app_sa() OR app_auditor()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
  OR app_client_billing("tenantId")
  OR app_webhook_bound(id));
CREATE POLICY "Invoice_insert" ON "Invoice" FOR INSERT WITH CHECK (app_sa());
CREATE POLICY "Invoice_update" ON "Invoice" FOR UPDATE
  USING (app_sa()
    OR (app_webhook_bound(id) AND status IN ('UNPAID', 'OVERDUE')))
  WITH CHECK (app_sa()
    OR (app_webhook_bound(id) AND status = 'PAID'));
CREATE POLICY "Invoice_delete" ON "Invoice" FOR DELETE USING (app_sa());

-- Webhook settle may touch only settlement fields of the bound invoice;
-- amount/tenant/number/due-date tampering raises even for that invoice.
CREATE OR REPLACE FUNCTION app_guard_webhook_invoice_update() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF app_webhook() = 'razorpay' AND (
       NEW.id IS DISTINCT FROM OLD.id
    OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
    OR NEW.number IS DISTINCT FROM OLD.number
    OR NEW."baseAmountPaise" IS DISTINCT FROM OLD."baseAmountPaise"
    OR NEW."cgstPaise" IS DISTINCT FROM OLD."cgstPaise"
    OR NEW."sgstPaise" IS DISTINCT FROM OLD."sgstPaise"
    OR NEW."igstPaise" IS DISTINCT FROM OLD."igstPaise"
    OR NEW."totalPaise" IS DISTINCT FROM OLD."totalPaise"
    OR NEW."dueDate" IS DISTINCT FROM OLD."dueDate"
    OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
    OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt") THEN
    RAISE EXCEPTION 'webhook scope may only settle the bound invoice';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION app_guard_webhook_invoice_update() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_guard_webhook_invoice_update() TO agency_app;
CREATE TRIGGER "Invoice_webhook_guard" BEFORE UPDATE ON "Invoice"
  FOR EACH ROW EXECUTE FUNCTION app_guard_webhook_invoice_update();

-- DunningEvent (money): read SA/Auditor/assigned AM; write SA or AM.
CREATE POLICY "DunningEvent_select" ON "DunningEvent" FOR SELECT USING (
  app_sa() OR app_auditor() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "DunningEvent_insert" ON "DunningEvent" FOR INSERT WITH CHECK (
  app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "DunningEvent_update" ON "DunningEvent" FOR UPDATE
  USING (app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'))
  WITH CHECK (app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "DunningEvent_delete" ON "DunningEvent" FOR DELETE USING (app_sa());

-- Contract: tenant staff+client read; SA/Admin or AM write.
CREATE POLICY "Contract_select" ON "Contract" FOR SELECT USING (
  app_tenant_role("tenantId", 'SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT')
  OR app_agency_wide());
CREATE POLICY "Contract_insert" ON "Contract" FOR INSERT WITH CHECK (
  app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "Contract_update" ON "Contract" FOR UPDATE
  USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'))
  WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "Contract_delete" ON "Contract" FOR DELETE USING (app_sa());

-- File: tenant staff+client read; staff write only.
CREATE POLICY "File_select" ON "File" FOR SELECT USING (
  app_tenant_role("tenantId", 'SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT')
  OR app_agency_wide());
CREATE POLICY "File_insert" ON "File" FOR INSERT WITH CHECK (
  app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "File_update" ON "File" FOR UPDATE
  USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'))
  WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "File_delete" ON "File" FOR DELETE USING (
  app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));

-- Approval: tenant staff+client read; staff request, Client decides.
CREATE POLICY "Approval_select" ON "Approval" FOR SELECT USING (
  app_tenant_role("tenantId", 'SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT')
  OR app_agency_wide());
CREATE POLICY "Approval_insert" ON "Approval" FOR INSERT WITH CHECK (
  app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "Approval_update" ON "Approval" FOR UPDATE
  USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'CLIENT'))
  WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'CLIENT'));
CREATE POLICY "Approval_delete" ON "Approval" FOR DELETE USING (
  app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));

-- Ticket: tenant staff+client read; Client may raise/update own-tenant.
CREATE POLICY "Ticket_select" ON "Ticket" FOR SELECT USING (
  app_tenant_role("tenantId", 'SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT')
  OR app_agency_wide());
CREATE POLICY "Ticket_insert" ON "Ticket" FOR INSERT WITH CHECK (
  app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT'));
CREATE POLICY "Ticket_update" ON "Ticket" FOR UPDATE
  USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT'))
  WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT'));
CREATE POLICY "Ticket_delete" ON "Ticket" FOR DELETE USING (
  app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));

-- Report: Admin none at all. Client published-only. Team published, or
-- draft only with a live REPORTS PowerGrant for that tenant. AM assigned
-- tenant full read. Writes SA / AM / Team-with-REPORTS-write-grant.
CREATE POLICY "Report_select" ON "Report" FOR SELECT USING (
  app_sa() OR app_auditor()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
  OR (app_tenant_role("tenantId", 'TEAM') AND (
        status = 'PUBLISHED'
        OR app_has_power_grant('REPORTS', "tenantId",
             'VIEW', 'CREATE', 'EDIT', 'PUBLISH')))
  OR (app_tenant_role("tenantId", 'CLIENT') AND status = 'PUBLISHED'));
CREATE POLICY "Report_insert" ON "Report" FOR INSERT WITH CHECK (
  app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
  OR (app_tenant_role("tenantId", 'TEAM')
      AND app_has_power_grant('REPORTS', "tenantId", 'CREATE', 'EDIT', 'PUBLISH')));
CREATE POLICY "Report_update" ON "Report" FOR UPDATE
  USING (app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
    OR (app_tenant_role("tenantId", 'TEAM')
        AND app_has_power_grant('REPORTS', "tenantId", 'CREATE', 'EDIT', 'PUBLISH')))
  WITH CHECK (app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
    OR (app_tenant_role("tenantId", 'TEAM')
        AND app_has_power_grant('REPORTS', "tenantId", 'CREATE', 'EDIT', 'PUBLISH')));
CREATE POLICY "Report_delete" ON "Report" FOR DELETE USING (
  app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));

-- HealthSnapshot (money-derived): SA/Auditor/assigned AM read; SA write.
CREATE POLICY "HealthSnapshot_select" ON "HealthSnapshot" FOR SELECT USING (
  app_sa() OR app_auditor() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "HealthSnapshot_insert" ON "HealthSnapshot" FOR INSERT
  WITH CHECK (app_sa());
CREATE POLICY "HealthSnapshot_update" ON "HealthSnapshot" FOR UPDATE
  USING (app_sa()) WITH CHECK (app_sa());
CREATE POLICY "HealthSnapshot_delete" ON "HealthSnapshot" FOR DELETE
  USING (app_sa());

-- AuditLog: append-only. Read SA/Auditor only (Admin removed); insert
-- only as oneself; no UPDATE/DELETE policy and grants already revoked.
CREATE POLICY "AuditLog_select" ON "AuditLog" FOR SELECT USING (
  app_sa() OR app_auditor()
  OR app_tenant_role("tenantId", 'SUPER_ADMIN', 'AUDITOR'));
CREATE POLICY "AuditLog_insert" ON "AuditLog" FOR INSERT WITH CHECK (
  "actorId" = app_user_id() AND app_role() IS NOT NULL);

-- BreakGlassGrant: explicit self-SELECT for holder (and approver) so
-- actor-scope use-check works; all writes SA agency-wide. Holder can no
-- longer DELETE/UPDATE own grant.
CREATE POLICY "BreakGlassGrant_select" ON "BreakGlassGrant" FOR SELECT USING (
  app_sa() OR "holderId" = app_user_id() OR "approverId" = app_user_id());
CREATE POLICY "BreakGlassGrant_insert" ON "BreakGlassGrant" FOR INSERT
  WITH CHECK (app_sa());
CREATE POLICY "BreakGlassGrant_update" ON "BreakGlassGrant" FOR UPDATE
  USING (app_sa()) WITH CHECK (app_sa());
CREATE POLICY "BreakGlassGrant_delete" ON "BreakGlassGrant" FOR DELETE
  USING (app_sa());

-- PowerGrant: self-read (scope resolution), agency SA/Admin/Auditor
-- read, AM tenant read; granting/revoking is SA only.
CREATE POLICY "PowerGrant_select" ON "PowerGrant" FOR SELECT USING (
  "userId" = app_user_id() OR app_agency_wide()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "PowerGrant_insert" ON "PowerGrant" FOR INSERT
  WITH CHECK (app_sa());
CREATE POLICY "PowerGrant_update" ON "PowerGrant" FOR UPDATE
  USING (app_sa()) WITH CHECK (app_sa());
CREATE POLICY "PowerGrant_delete" ON "PowerGrant" FOR DELETE USING (app_sa());

-- PreviewSession: SA, the previewing admin, or the target may read;
-- Admin may create/end only own previews; SA full write.
CREATE POLICY "PreviewSession_select" ON "PreviewSession" FOR SELECT USING (
  app_sa() OR "adminId" = app_user_id() OR "targetUserId" = app_user_id());
CREATE POLICY "PreviewSession_insert" ON "PreviewSession" FOR INSERT
  WITH CHECK (app_sa()
    OR (app_agency_wide() AND app_role() = 'ADMIN'
        AND "adminId" = app_user_id()));
CREATE POLICY "PreviewSession_update" ON "PreviewSession" FOR UPDATE
  USING (app_sa()
    OR (app_agency_wide() AND app_role() = 'ADMIN'
        AND "adminId" = app_user_id()))
  WITH CHECK (app_sa()
    OR (app_agency_wide() AND app_role() = 'ADMIN'
        AND "adminId" = app_user_id()));
CREATE POLICY "PreviewSession_delete" ON "PreviewSession" FOR DELETE USING (
  app_sa()
  OR (app_agency_wide() AND app_role() = 'ADMIN'
      AND "adminId" = app_user_id()));

-- ClientAssignment: self-read (scope resolution), agency read, tenant
-- staff+client read (client sees handlers); SA/Admin assign.
CREATE POLICY "ClientAssignment_select" ON "ClientAssignment" FOR SELECT USING (
  "userId" = app_user_id() OR app_agency_wide()
  OR app_tenant_role("tenantId", 'SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT'));
CREATE POLICY "ClientAssignment_insert" ON "ClientAssignment" FOR INSERT
  WITH CHECK (app_agency_admin());
CREATE POLICY "ClientAssignment_update" ON "ClientAssignment" FOR UPDATE
  USING (app_agency_admin()) WITH CHECK (app_agency_admin());
CREATE POLICY "ClientAssignment_delete" ON "ClientAssignment" FOR DELETE
  USING (app_agency_admin());

-- AssignmentEvent: append-only (UPDATE/DELETE grants already revoked).
CREATE POLICY "AssignmentEvent_select" ON "AssignmentEvent" FOR SELECT USING (
  app_agency_wide()
  OR app_tenant_role("tenantId", 'SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "AssignmentEvent_insert" ON "AssignmentEvent" FOR INSERT
  WITH CHECK ("actedById" = app_user_id()
    AND app_role() IN ('SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM'));

-- Thread: tenant staff+client; Client may start a thread in own tenant.
CREATE POLICY "Thread_select" ON "Thread" FOR SELECT USING (
  app_tenant_role("tenantId", 'SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT')
  OR app_agency_wide());
CREATE POLICY "Thread_insert" ON "Thread" FOR INSERT WITH CHECK (
  app_agency_admin()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT'));
CREATE POLICY "Thread_update" ON "Thread" FOR UPDATE
  USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'))
  WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "Thread_delete" ON "Thread" FOR DELETE USING (
  app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));

-- ThreadParticipant / ThreadMessage: visible iff parent Thread visible.
CREATE POLICY "ThreadParticipant_select" ON "ThreadParticipant" FOR SELECT USING (
  EXISTS (SELECT 1 FROM "Thread" p WHERE p.id = "threadId"));
CREATE POLICY "ThreadParticipant_insert" ON "ThreadParticipant" FOR INSERT
  WITH CHECK (app_role() IN ('SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM')
    AND EXISTS (SELECT 1 FROM "Thread" p WHERE p.id = "threadId"));
CREATE POLICY "ThreadParticipant_delete" ON "ThreadParticipant" FOR DELETE USING (
  app_role() IN ('SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM')
  AND EXISTS (SELECT 1 FROM "Thread" p WHERE p.id = "threadId"));

CREATE POLICY "ThreadMessage_select" ON "ThreadMessage" FOR SELECT USING (
  EXISTS (SELECT 1 FROM "Thread" p WHERE p.id = "threadId"));
CREATE POLICY "ThreadMessage_insert" ON "ThreadMessage" FOR INSERT WITH CHECK (
  "authorId" = app_user_id()
  AND EXISTS (SELECT 1 FROM "Thread" p WHERE p.id = "threadId"));
CREATE POLICY "ThreadMessage_update" ON "ThreadMessage" FOR UPDATE
  USING ("authorId" = app_user_id()
    AND EXISTS (SELECT 1 FROM "Thread" p WHERE p.id = "threadId"))
  WITH CHECK ("authorId" = app_user_id()
    AND EXISTS (SELECT 1 FROM "Thread" p WHERE p.id = "threadId"));
CREATE POLICY "ThreadMessage_delete" ON "ThreadMessage" FOR DELETE USING (
  "authorId" = app_user_id() OR app_sa());

-- Handoff: visible iff parent Task visible (Client never); staff write.
CREATE POLICY "Handoff_select" ON "Handoff" FOR SELECT USING (
  EXISTS (SELECT 1 FROM "Task" p WHERE p.id = "taskId"));
CREATE POLICY "Handoff_insert" ON "Handoff" FOR INSERT WITH CHECK (
  app_role() IN ('SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM')
  AND EXISTS (SELECT 1 FROM "Task" p WHERE p.id = "taskId"));
CREATE POLICY "Handoff_update" ON "Handoff" FOR UPDATE
  USING (app_role() IN ('SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM')
    AND EXISTS (SELECT 1 FROM "Task" p WHERE p.id = "taskId"))
  WITH CHECK (app_role() IN ('SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM')
    AND EXISTS (SELECT 1 FROM "Task" p WHERE p.id = "taskId"));
CREATE POLICY "Handoff_delete" ON "Handoff" FOR DELETE USING (
  app_role() IN ('SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER')
  AND EXISTS (SELECT 1 FROM "Task" p WHERE p.id = "taskId"));

-- Notification: recipient-only read/update/delete; SA agency sees only
-- unsent (PENDING/FAILED) for ops and may mark sent. Staff create in
-- agency (SA/Admin) or assigned-tenant (AM/Team) scope; Client cannot.
CREATE POLICY "Notification_select" ON "Notification" FOR SELECT USING (
  "userId" = app_user_id()
  OR (app_sa() AND status IN ('PENDING', 'FAILED')));
CREATE POLICY "Notification_insert" ON "Notification" FOR INSERT WITH CHECK (
  app_agency_admin()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "Notification_update" ON "Notification" FOR UPDATE
  USING ("userId" = app_user_id() OR app_sa())
  WITH CHECK ("userId" = app_user_id() OR app_sa());
CREATE POLICY "Notification_delete" ON "Notification" FOR DELETE USING (
  "userId" = app_user_id() OR app_sa());

-- NotificationPreference: strictly self (SA agency read for ops only).
CREATE POLICY "NotificationPreference_select" ON "NotificationPreference"
  FOR SELECT USING ("userId" = app_user_id() OR app_sa());
CREATE POLICY "NotificationPreference_insert" ON "NotificationPreference"
  FOR INSERT WITH CHECK ("userId" = app_user_id());
CREATE POLICY "NotificationPreference_update" ON "NotificationPreference"
  FOR UPDATE USING ("userId" = app_user_id())
  WITH CHECK ("userId" = app_user_id());
CREATE POLICY "NotificationPreference_delete" ON "NotificationPreference"
  FOR DELETE USING ("userId" = app_user_id());

-- VaultDocument: SA/Auditor agency, assigned AM, or a live per-document
-- VaultAccess grant (Team/Client/Vendor in that tenant). Admin: none.
CREATE POLICY "VaultDocument_select" ON "VaultDocument" FOR SELECT USING (
  app_sa() OR app_auditor()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
  OR (app_tenant_role("tenantId", 'TEAM', 'CLIENT', 'VENDOR')
      AND app_has_vault_access(id)));
CREATE POLICY "VaultDocument_insert" ON "VaultDocument" FOR INSERT WITH CHECK (
  app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "VaultDocument_update" ON "VaultDocument" FOR UPDATE
  USING (app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'))
  WITH CHECK (app_sa() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "VaultDocument_delete" ON "VaultDocument" FOR DELETE
  USING (app_sa());

-- VaultVersion: visible iff parent document visible; SA/AM add versions.
CREATE POLICY "VaultVersion_select" ON "VaultVersion" FOR SELECT USING (
  EXISTS (SELECT 1 FROM "VaultDocument" p WHERE p.id = "documentId"));
CREATE POLICY "VaultVersion_insert" ON "VaultVersion" FOR INSERT WITH CHECK (
  app_role() IN ('SUPER_ADMIN', 'ACCOUNT_MANAGER')
  AND EXISTS (SELECT 1 FROM "VaultDocument" p WHERE p.id = "documentId"));
CREATE POLICY "VaultVersion_update" ON "VaultVersion" FOR UPDATE
  USING (app_sa()) WITH CHECK (app_sa());
CREATE POLICY "VaultVersion_delete" ON "VaultVersion" FOR DELETE USING (app_sa());

-- VaultAccess: self-read own grants; SA/Auditor agency read; SA grants.
-- Deliberately no VaultDocument reference (breaks policy recursion).
CREATE POLICY "VaultAccess_select" ON "VaultAccess" FOR SELECT USING (
  "userId" = app_user_id() OR app_sa() OR app_auditor());
CREATE POLICY "VaultAccess_insert" ON "VaultAccess" FOR INSERT
  WITH CHECK (app_sa());
CREATE POLICY "VaultAccess_update" ON "VaultAccess" FOR UPDATE
  USING (app_sa()) WITH CHECK (app_sa());
CREATE POLICY "VaultAccess_delete" ON "VaultAccess" FOR DELETE USING (app_sa());

-- ---------------------------------------------------------------------------
-- Composite (tenantId,id) FKs: a child row can no longer point at a
-- parent belonging to another tenant. Existing single-column FKs stay
-- (delete semantics); composite FKs add tenant consistency. Nullable
-- parent columns use SET NULL (<column>) (PostgreSQL 15+) so deleting a
-- parent nulls only the reference, never the child's tenantId.
-- Skipped, deliberately: AssignmentEvent (tenantId/taskId are mutually
-- exclusive by check constraint, composite FK could never bind),
-- Notification/ClientAssignment/PowerGrant user references (staff users
-- have tenantId NULL), polymorphic Thread.scopeId / BreakGlass scopeId.
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS "BusinessUnit_tenantId_id_key"
  ON "BusinessUnit"("tenantId", id);
CREATE UNIQUE INDEX IF NOT EXISTS "Project_tenantId_id_key"
  ON "Project"("tenantId", id);
CREATE UNIQUE INDEX IF NOT EXISTS "Task_tenantId_id_key"
  ON "Task"("tenantId", id);
CREATE UNIQUE INDEX IF NOT EXISTS "Invoice_tenantId_id_key"
  ON "Invoice"("tenantId", id);
CREATE UNIQUE INDEX IF NOT EXISTS "File_tenantId_id_key"
  ON "File"("tenantId", id);
CREATE UNIQUE INDEX IF NOT EXISTS "Connection_tenantId_id_key"
  ON "Connection"("tenantId", id);

ALTER TABLE "Project" ADD CONSTRAINT "Project_tenant_businessUnit_fkey"
  FOREIGN KEY ("tenantId", "businessUnitId")
  REFERENCES "BusinessUnit"("tenantId", id)
  ON DELETE SET NULL ("businessUnitId") ON UPDATE CASCADE;
ALTER TABLE "Task" ADD CONSTRAINT "Task_tenant_project_fkey"
  FOREIGN KEY ("tenantId", "projectId")
  REFERENCES "Project"("tenantId", id)
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DunningEvent" ADD CONSTRAINT "DunningEvent_tenant_invoice_fkey"
  FOREIGN KEY ("tenantId", "invoiceId")
  REFERENCES "Invoice"("tenantId", id)
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "File" ADD CONSTRAINT "File_tenant_task_fkey"
  FOREIGN KEY ("tenantId", "taskId")
  REFERENCES "Task"("tenantId", id)
  ON DELETE SET NULL ("taskId") ON UPDATE CASCADE;
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_tenant_file_fkey"
  FOREIGN KEY ("tenantId", "fileId")
  REFERENCES "File"("tenantId", id)
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Report" ADD CONSTRAINT "Report_tenant_businessUnit_fkey"
  FOREIGN KEY ("tenantId", "businessUnitId")
  REFERENCES "BusinessUnit"("tenantId", id)
  ON DELETE SET NULL ("businessUnitId") ON UPDATE CASCADE;
ALTER TABLE "SyncRun" ADD CONSTRAINT "SyncRun_tenant_connection_fkey"
  FOREIGN KEY ("tenantId", "connectionId")
  REFERENCES "Connection"("tenantId", id)
  ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
