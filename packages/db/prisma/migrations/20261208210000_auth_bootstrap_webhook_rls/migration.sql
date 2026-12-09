-- Run 13 (Worker E): auth-bootstrap + webhook RLS.
-- STATUS: written, NEVER APPLIED (no Postgres in the build environment).
-- The foundation migration's policies deny the guard's own auth queries:
-- loading the User by Keycloak subject, checking RevokedSession, and
-- resolving assignments/grants all happen BEFORE a tenant context exists.
-- This migration adds NARROW self/bootstrap policies instead of widening
-- to agency_wide. GUCs are set per-transaction by tenant.prisma.ts
-- (withAuthBootstrap / withActorScope / withWebhookScope). Caveat stands:
-- a compromised app role can set GUCs; RLS is the second line, app policy
-- checks remain mandatory.
BEGIN;

CREATE OR REPLACE FUNCTION app_auth_keycloak_id() RETURNS text
  LANGUAGE sql STABLE AS $$ SELECT app_guc('app.auth_keycloak_id') $$;
CREATE OR REPLACE FUNCTION app_webhook() RETURNS text
  LANGUAGE sql STABLE AS $$ SELECT app_guc('app.webhook') $$;

-- 1. Auth bootstrap: exactly the one User row whose keycloakId matches the
--    verified token subject GUC. SELECT only; no tenant/agency widening.
CREATE POLICY "User_auth_bootstrap" ON "User" FOR SELECT
  USING ("keycloakId" = app_auth_keycloak_id());

-- 2. Revocation: the actor may read ONLY their own revoked-session rows
--    during guard checks. Writes stay Super-Admin agency-wide (tightened
--    from the foundation policy, which allowed any agency-wide role).
DROP POLICY "RevokedSession_scope" ON "RevokedSession";
CREATE POLICY "RevokedSession_self_read" ON "RevokedSession" FOR SELECT
  USING ("userId" = app_user_id() OR (app_agency_wide() AND app_role() = 'SUPER_ADMIN'));
CREATE POLICY "RevokedSession_sa_write" ON "RevokedSession" FOR INSERT
  WITH CHECK (app_agency_wide() AND app_role() = 'SUPER_ADMIN');
CREATE POLICY "RevokedSession_sa_update" ON "RevokedSession" FOR UPDATE
  USING (app_agency_wide() AND app_role() = 'SUPER_ADMIN')
  WITH CHECK (app_agency_wide() AND app_role() = 'SUPER_ADMIN');
CREATE POLICY "RevokedSession_sa_delete" ON "RevokedSession" FOR DELETE
  USING (app_agency_wide() AND app_role() = 'SUPER_ADMIN');

-- 3. Scope resolution: AM/TEAM read ONLY their own assignment/grant rows
--    before accessible tenants are known. (TaskAssignee deliberately does
--    not widen tenant scope in the guard any more.)
CREATE POLICY "ClientAssignment_self_read" ON "ClientAssignment" FOR SELECT
  USING ("userId" = app_user_id());
CREATE POLICY "PowerGrant_self_read" ON "PowerGrant" FOR SELECT
  USING ("userId" = app_user_id());

-- 4. Break-glass alert notifications: SECURITY_ALERT category (schema enum
--    + shared NOTIFICATION_CATEGORIES updated in the same change).
ALTER TYPE "NotificationCategory" ADD VALUE IF NOT EXISTS 'SECURITY_ALERT';

-- 5. Razorpay webhook: after HMAC verification the receiver sets
--    app.webhook='razorpay' and may read/settle invoices. Amount, currency,
--    invoice identity and open-status matching are enforced in code
--    (razorpay.controller.ts) before any UPDATE; these policies only open
--    the door for that one verified path. No DELETE, no INSERT.
CREATE POLICY "Invoice_webhook_read" ON "Invoice" FOR SELECT
  USING (app_webhook() = 'razorpay');
CREATE POLICY "Invoice_webhook_settle" ON "Invoice" FOR UPDATE
  USING (app_webhook() = 'razorpay' AND status IN ('UNPAID', 'OVERDUE'))
  WITH CHECK (app_webhook() = 'razorpay' AND status = 'PAID');

COMMIT;
