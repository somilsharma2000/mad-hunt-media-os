-- Run24 F1 (D-04/D-06) — Razorpay settlement RLS fit + assignment-kind backfill.
--
-- D-04: the webhook settle path (razorpay-settlement.ts) settles every
-- payable invoice status, but Invoice_update only admitted the webhook
-- for UNPAID/OVERDUE, Payment_select did not admit the bound webhook at
-- all (so the outstanding balance of a PARTIALLY_PAID invoice was
-- unreadable), and OutboxEvent_insert did not admit it (so the
-- PAYMENT_CAPTURED outbox row could not be written in the webhook tx).
-- Each widening stays bound to the ONE invoice in
-- app.webhook_invoice_id (set only after HMAC verification):
--   * Invoice_update: webhook may settle ISSUED/SENT/PARTIALLY_PAID/
--     UNPAID/OVERDUE -> PAID (target status still pinned to PAID; the
--     app_guard_webhook_invoice_update trigger still pins every
--     non-settlement field).
--   * Payment_select: webhook may read payments of its bound invoice
--     only (balance derivation + providerPaymentId dedupe check).
--   * OutboxEvent_insert: webhook may insert only the PAYMENT_CAPTURED
--     event for its bound invoice aggregate.
-- WebhookEvent_insert already admitted provider='razorpay' (Run16);
-- the receiver inserts via createMany (no RETURNING, SELECT stays
-- SA-only). AuditLog is deliberately NOT widened: actorId is a required
-- User FK and no system actor exists; inventing one is a separate
-- governed decision, not a migration side effect.
--
-- D-06: backfill ClientAssignment.kind from the assignee's role for
-- live assignments filed under the TEAM default (AM assignments the
-- ACTIVE gate could not see), and the reverse fake-AM case. Closed
-- assignments are history and are not rewritten.
BEGIN;

DROP POLICY "Invoice_update" ON "Invoice";
CREATE POLICY "Invoice_update" ON "Invoice" FOR UPDATE
  USING (app_sa()
    OR (app_webhook_bound(id)
        AND status IN ('ISSUED', 'SENT', 'PARTIALLY_PAID', 'UNPAID', 'OVERDUE')))
  WITH CHECK (app_sa()
    OR (app_webhook_bound(id) AND status = 'PAID'));

DROP POLICY "Payment_select" ON "Payment";
CREATE POLICY "Payment_select" ON "Payment" FOR SELECT USING (
  app_sa() OR app_auditor()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
  OR app_client_billing("tenantId")
  OR app_webhook_bound("invoiceId"));

DROP POLICY "OutboxEvent_insert" ON "OutboxEvent";
CREATE POLICY "OutboxEvent_insert" ON "OutboxEvent" FOR INSERT
  WITH CHECK (app_agency_admin()
    OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT')
    OR (app_webhook_bound("aggregateId")
        AND "aggregateType" = 'Invoice'
        AND "eventType" = 'PAYMENT_CAPTURED'));

UPDATE "ClientAssignment" ca
SET kind = 'ACCOUNT_MANAGER'
FROM "User" u
WHERE u.id = ca."userId"
  AND ca."unassignedAt" IS NULL
  AND ca.kind = 'TEAM'
  AND u.role = 'ACCOUNT_MANAGER';

UPDATE "ClientAssignment" ca
SET kind = 'TEAM'
FROM "User" u
WHERE u.id = ca."userId"
  AND ca."unassignedAt" IS NULL
  AND ca.kind = 'ACCOUNT_MANAGER'
  AND u.role = 'TEAM';

COMMIT;
