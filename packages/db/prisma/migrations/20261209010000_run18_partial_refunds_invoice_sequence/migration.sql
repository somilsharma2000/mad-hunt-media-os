-- Run 18 Worker C — schema gaps F-362: partial refunds, gap-free invoice
-- sequence, report published-snapshot freeze.
-- Hand-written to match schema.prisma (prisma validate/generate still
-- ECONNRESET-blocked in this environment; regenerate the client and run
-- `prisma migrate diff` against this file before any real deploy — do
-- NOT accept a generated diff that drops the composite tenant FKs at
-- the bottom, Prisma cannot express them, same rule as Run 16).
-- Money law unchanged: Admin/Team zero money, Client own-tenant billing
-- only, Auditor SELECT-only, writes SA-only (PaymentRefund also allows
-- the HMAC-bound webhook for its ONE invoice, mirroring Payment).
-- Backfill honesty: existing REFUNDED rows get refundedPaise =
-- amountPaise (fully refunded is the only truth that state carried);
-- existing PARTIALLY_REFUNDED rows keep refundedPaise = 0 = UNKNOWN
-- prior refund amount. The service refuses further refunds on those
-- rows (REFUND_STATE_UNKNOWN) until manually reconciled — the amount
-- is never guessed by a migration.
BEGIN;

-- ---------------------------------------------------------------------------
-- Payment.refundedPaise + bounds. Integer paise only, never negative,
-- never more than was captured.
-- ---------------------------------------------------------------------------
ALTER TABLE "Payment" ADD COLUMN "refundedPaise" INTEGER NOT NULL DEFAULT 0;
UPDATE "Payment" SET "refundedPaise" = "amountPaise" WHERE status = 'REFUNDED';
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_refunded_bounds"
  CHECK ("refundedPaise" >= 0 AND "refundedPaise" <= "amountPaise");
CREATE UNIQUE INDEX "Payment_tenantId_id_key" ON "Payment"("tenantId", "id");

-- ---------------------------------------------------------------------------
-- PaymentRefund: append-only refund allocation / idempotency record.
-- ---------------------------------------------------------------------------
CREATE TABLE "PaymentRefund" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "providerRefundId" TEXT,
    "idempotencyKey" TEXT,
    "reason" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PaymentRefund_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PaymentRefund_amount_positive" CHECK ("amountPaise" > 0)
);
CREATE UNIQUE INDEX "PaymentRefund_providerRefundId_key" ON "PaymentRefund"("providerRefundId");
CREATE UNIQUE INDEX "PaymentRefund_idempotencyKey_key" ON "PaymentRefund"("idempotencyKey");
CREATE UNIQUE INDEX "PaymentRefund_tenantId_id_key" ON "PaymentRefund"("tenantId", "id");
CREATE INDEX "PaymentRefund_tenantId_createdAt_idx" ON "PaymentRefund"("tenantId", "createdAt");
CREATE INDEX "PaymentRefund_paymentId_idx" ON "PaymentRefund"("paymentId");
CREATE INDEX "PaymentRefund_invoiceId_idx" ON "PaymentRefund"("invoiceId");
ALTER TABLE "PaymentRefund" ADD CONSTRAINT "PaymentRefund_tenantId_fkey"
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PaymentRefund" ADD CONSTRAINT "PaymentRefund_paymentId_fkey"
  FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentRefund" ADD CONSTRAINT "PaymentRefund_invoiceId_fkey"
  FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- InvoiceSequence: gap-free counter. Allocation increments this row in
-- the SAME transaction that inserts the Invoice, so an aborted creation
-- consumes no number (a Postgres SEQUENCE would gap on abort).
-- ---------------------------------------------------------------------------
CREATE TABLE "InvoiceSequence" (
    "id" TEXT NOT NULL,
    "agencyKey" TEXT NOT NULL DEFAULT 'agency',
    "agencyId" TEXT,
    "series" TEXT NOT NULL DEFAULT 'INV',
    "financialYear" TEXT NOT NULL,
    "lastValue" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "InvoiceSequence_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InvoiceSequence_lastValue_nonnegative" CHECK ("lastValue" >= 0)
);
CREATE UNIQUE INDEX "InvoiceSequence_agencyKey_series_financialYear_key"
  ON "InvoiceSequence"("agencyKey", "series", "financialYear");
ALTER TABLE "InvoiceSequence" ADD CONSTRAINT "InvoiceSequence_agencyId_fkey"
  FOREIGN KEY ("agencyId") REFERENCES "Agency"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Invoice: record which sequence slot produced the number. Nullable so
-- pre-existing/demo invoices (DEMO-INV-...) stay valid; the unique index
-- treats NULLs as distinct, real allocations can never collide.
ALTER TABLE "Invoice" ADD COLUMN "series" TEXT;
ALTER TABLE "Invoice" ADD COLUMN "financialYear" TEXT;
ALTER TABLE "Invoice" ADD COLUMN "sequenceValue" INTEGER;
CREATE UNIQUE INDEX "Invoice_series_financialYear_sequenceValue_key"
  ON "Invoice"("series", "financialYear", "sequenceValue");

-- ---------------------------------------------------------------------------
-- Report published-snapshot freeze + supersedes link.
-- ---------------------------------------------------------------------------
ALTER TABLE "Report" ADD COLUMN "publishedSnapshot" JSONB;
ALTER TABLE "Report" ADD COLUMN "publishedSnapshotHash" TEXT;
ALTER TABLE "Report" ADD COLUMN "supersedesId" TEXT;
ALTER TABLE "Report" ADD CONSTRAINT "Report_supersedesId_fkey"
  FOREIGN KEY ("supersedesId") REFERENCES "Report"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- No CHECK that PUBLISHED implies a snapshot hash yet: pre-existing /
-- fixture PUBLISHED rows have no freeze to backfill honestly. The
-- service sets snapshot+hash in the publish transaction; add the CHECK
-- only after auditing/backfilling published rows.

-- ---------------------------------------------------------------------------
-- RLS + grants for the new tables (verb-split, agency_app only).
-- PaymentRefund is append-only: SELECT + INSERT grants, no UPDATE/DELETE
-- grant or policy at all (deny by default), mirroring AuditLog.
-- InvoiceSequence: SA allocates (SELECT/INSERT/UPDATE), Auditor reads,
-- nobody deletes a counter row.
-- ---------------------------------------------------------------------------
ALTER TABLE "PaymentRefund" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PaymentRefund" FORCE ROW LEVEL SECURITY;
ALTER TABLE "InvoiceSequence" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InvoiceSequence" FORCE ROW LEVEL SECURITY;

REVOKE ALL ON "PaymentRefund", "InvoiceSequence" FROM PUBLIC;
GRANT SELECT, INSERT ON "PaymentRefund" TO agency_app;
GRANT SELECT, INSERT, UPDATE ON "InvoiceSequence" TO agency_app;

CREATE POLICY "PaymentRefund_select" ON "PaymentRefund" FOR SELECT USING (
  app_sa() OR app_auditor()
  OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER')
  OR app_client_billing("tenantId"));
CREATE POLICY "PaymentRefund_insert" ON "PaymentRefund" FOR INSERT WITH CHECK (
  app_sa() OR app_webhook_bound("invoiceId"));

CREATE POLICY "InvoiceSequence_select" ON "InvoiceSequence" FOR SELECT USING (
  app_sa() OR app_auditor());
CREATE POLICY "InvoiceSequence_insert" ON "InvoiceSequence" FOR INSERT
  WITH CHECK (app_sa());
CREATE POLICY "InvoiceSequence_update" ON "InvoiceSequence" FOR UPDATE
  USING (app_sa()) WITH CHECK (app_sa());

-- ---------------------------------------------------------------------------
-- Composite tenant FKs (hand-added, Prisma cannot express; a future
-- migrate diff proposing their removal must never be accepted).
-- A refund can only point at a payment/invoice of its OWN tenant, and a
-- report can only supersede a report of its own tenant.
-- ---------------------------------------------------------------------------
ALTER TABLE "PaymentRefund" ADD CONSTRAINT "PaymentRefund_tenant_payment_fkey"
  FOREIGN KEY ("tenantId", "paymentId")
  REFERENCES "Payment"("tenantId", id)
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentRefund" ADD CONSTRAINT "PaymentRefund_tenant_invoice_fkey"
  FOREIGN KEY ("tenantId", "invoiceId")
  REFERENCES "Invoice"("tenantId", id)
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Report" ADD CONSTRAINT "Report_tenant_supersedes_fkey"
  FOREIGN KEY ("tenantId", "supersedesId")
  REFERENCES "Report"("tenantId", id)
  ON DELETE SET NULL ("supersedesId") ON UPDATE CASCADE;

COMMIT;
