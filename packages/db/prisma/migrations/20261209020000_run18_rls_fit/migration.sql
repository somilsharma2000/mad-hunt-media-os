-- Run18 Worker G (loop-2) — RLS fit fixes measured by Worker D on PGlite
-- (10/20 gated tests; failures 1-3). No schema/table change, policies +
-- one boolean helper only.
--
-- 1. Lead/Proposal: pre-tenant pipeline rows have tenantId NULL, so the
--    tenant-role policies could never match an ACCOUNT_MANAGER in actor
--    scope (agency_wide=false, no tenant): AM createLead was 42501 and
--    AM lead list was blind even for leads the AM owns. Fix is
--    owner-scoped: an AM may select/insert/update/delete only leads
--    where ownerId = app_user_id(), insert only pre-tenant
--    (tenantId IS NULL), update may not attach the lead to a tenant
--    (conversion to a Tenant stays SA/Admin, whose Tenant_insert /
--    ClientAssignment_insert policies already require agency_admin).
--    Proposals mirror this via their parent lead (owner AM, pre-tenant
--    only); Admin/Team still get nothing on Proposal (money), Client
--    billing-contact rule unchanged. Note: owner-AM visibility includes
--    Lead.estimatedValuePaise / Proposal.amountPaise for their OWN
--    pipeline, matching the service layer, which already returns those
--    rows to the owning AM.
-- 2. OutboxEvent insert: policy allowed SA + tenant AM/Team, but
--    (a) Admin agency-scope flows (client ACTIVE transition, approval
--    decide) and Client approval-decide enqueue in the same tx and were
--    denied, and (b) Prisma INSERT ... RETURNING also needs SELECT
--    visibility, which is SA-only (payloads may carry money/PII), so
--    Team approval-create died 42501 on the outbox row. Insert policy
--    now admits agency_admin + tenant AM/Team/Client; SELECT stays
--    SA-only and the repository inserts without RETURNING (raw path).
--    Bounded risk, stated: a tenant actor with raw SQL access could
--    forge an outbox row for their OWN tenant only; the worker's
--    send-time re-check (stillValid) remains mandatory.
-- 3. TaxProfile / ACTIVE gate: Admin agency scope could not see the
--    tenant TaxProfile row, so transitionClient(ACTIVE) as Admin was
--    stuck at "missing: taxProfile" forever. Admin must NOT get money
--    or GSTIN visibility (Run16 R16-18 asserts Admin zero TaxProfile),
--    so instead of a SELECT policy this adds a boolean existence
--    helper for the onboarding gate: agency_admin / auditor / tenant
--    AM / client-billing of THAT tenant get true/false, everyone else
--    false, no column ever leaves the function.
--    CAVEAT: SECURITY DEFINER + FORCE RLS means the inner EXISTS only
--    bypasses RLS if the migration/function owner is superuser or
--    BYPASSRLS (true for the PGlite/postgres harness owner). If the
--    production migration owner is NOBYPASSRLS, the function fails
--    closed (false) and Admin activation stays blocked while SA
--    activation still works; the fix then is a trigger-maintained
--    boolean on Tenant. Verify owner bypass before claiming Admin
--    activation on a real deployment.
BEGIN;

-- ---------------------------------------------------------------------------
-- Lead: owner-AM pipeline clause added to every verb.
-- ---------------------------------------------------------------------------
DROP POLICY "Lead_select" ON "Lead";
DROP POLICY "Lead_insert" ON "Lead";
DROP POLICY "Lead_update" ON "Lead";
DROP POLICY "Lead_delete" ON "Lead";
CREATE POLICY "Lead_select" ON "Lead" FOR SELECT USING (
  app_agency_wide()
  OR app_tenant_role("tenantId", 'SUPER_ADMIN', 'ADMIN', 'ACCOUNT_MANAGER', 'TEAM')
  OR (app_role() = 'ACCOUNT_MANAGER' AND "ownerId" = app_user_id()));
CREATE POLICY "Lead_insert" ON "Lead" FOR INSERT WITH CHECK (
  app_agency_admin()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM')
  OR (app_role() = 'ACCOUNT_MANAGER' AND "ownerId" = app_user_id()
      AND "tenantId" IS NULL));
CREATE POLICY "Lead_update" ON "Lead" FOR UPDATE
  USING (app_agency_admin()
         OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM')
         OR (app_role() = 'ACCOUNT_MANAGER' AND "ownerId" = app_user_id()))
  WITH CHECK (app_agency_admin()
         OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM')
         OR (app_role() = 'ACCOUNT_MANAGER' AND "ownerId" = app_user_id()
             AND "tenantId" IS NULL));
CREATE POLICY "Lead_delete" ON "Lead" FOR DELETE USING (
  app_agency_admin()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
  OR (app_role() = 'ACCOUNT_MANAGER' AND "ownerId" = app_user_id()));

-- ---------------------------------------------------------------------------
-- Proposal: owner-AM via parent lead, pre-tenant only. Delete stays SA.
-- The Lead subquery is itself RLS-filtered; the owner-AM Lead_select
-- clause above is what admits exactly the AM's own leads here.
-- ---------------------------------------------------------------------------
DROP POLICY "Proposal_select" ON "Proposal";
DROP POLICY "Proposal_insert" ON "Proposal";
DROP POLICY "Proposal_update" ON "Proposal";
CREATE POLICY "Proposal_select" ON "Proposal" FOR SELECT USING (
  app_sa() OR app_auditor()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
  OR (app_client_billing("tenantId") AND status <> 'DRAFT')
  OR (app_role() = 'ACCOUNT_MANAGER' AND "tenantId" IS NULL
      AND EXISTS (SELECT 1 FROM "Lead" l
                   WHERE l.id = "leadId" AND l."ownerId" = app_user_id())));
CREATE POLICY "Proposal_insert" ON "Proposal" FOR INSERT WITH CHECK (
  app_sa()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
  OR (app_role() = 'ACCOUNT_MANAGER' AND "tenantId" IS NULL
      AND EXISTS (SELECT 1 FROM "Lead" l
                   WHERE l.id = "leadId" AND l."ownerId" = app_user_id())));
CREATE POLICY "Proposal_update" ON "Proposal" FOR UPDATE
  USING (app_sa()
         OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
         OR (app_role() = 'ACCOUNT_MANAGER' AND "tenantId" IS NULL
             AND EXISTS (SELECT 1 FROM "Lead" l
                          WHERE l.id = "leadId"
                            AND l."ownerId" = app_user_id())))
  WITH CHECK (app_sa()
         OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
         OR (app_role() = 'ACCOUNT_MANAGER' AND "tenantId" IS NULL
             AND EXISTS (SELECT 1 FROM "Lead" l
                          WHERE l.id = "leadId"
                            AND l."ownerId" = app_user_id())));

-- ---------------------------------------------------------------------------
-- OutboxEvent insert: legitimate same-tx enqueuers only. SELECT/UPDATE/
-- DELETE unchanged (SA-only; worker runs system scope = SA GUCs).
-- ---------------------------------------------------------------------------
DROP POLICY "OutboxEvent_insert" ON "OutboxEvent";
CREATE POLICY "OutboxEvent_insert" ON "OutboxEvent" FOR INSERT
  WITH CHECK (app_agency_admin()
    OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT'));

-- ---------------------------------------------------------------------------
-- TaxProfile existence for the onboarding ACTIVE gate (boolean only).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_tax_profile_present(t text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT (app_agency_admin() OR app_auditor()
            OR app_tenant_role(t, 'ACCOUNT_MANAGER')
            OR app_client_billing(t))
       AND EXISTS (SELECT 1 FROM "TaxProfile" WHERE "tenantId" = t) $$;
REVOKE EXECUTE ON FUNCTION app_tax_profile_present(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_tax_profile_present(text) TO agency_app;

COMMIT;
