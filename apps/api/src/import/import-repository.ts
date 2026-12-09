// R30-B data import: persistence boundary.
// Scope law (verified against RLS migrations): Tenant/ClientContact/
// Task inserts require app_agency_admin() and Invoice insert requires
// app_sa() — both need agency-wide GUCs, so a tenant-scoped tx would
// be denied at the DB. Import therefore runs in agency scope for
// SA/Admin and the NO-DATA-MIX guarantee is enforced here + in the
// service: every tenant-owned query below carries the target tenantId
// in its WHERE, creates stamp that same tenantId (never a value from
// the file), and row-level tenantId claims are rejected in validation
// if they name anyone else. Tests assert the tenant pinning on a fake.
// One transaction per batch: rows + batch audit commit or roll back
// together. An advisory xact lock serialises imports per
// (entity, tenant) so the check-then-create dedupe cannot race itself
// (contacts/tasks have no DB unique key to fall back on).
import { Injectable } from "@nestjs/common";
import type {
  ClientContactType, ClientEvidenceKind, ClientRelationshipKind,
  ClientStatus, InvoiceStatus, Prisma, TaskPriority, TaskStatus,
} from "@agency-os/db";
import { AuditService, type AuditLogOptions } from "../audit/audit.service";
import { withAgencyScope } from "../tenancy/tenant.prisma";
import type {
  ClientImportRow, ContactImportRow, InvoiceImportRow, TaskImportRow,
} from "./import-validate";

export interface ExistingClient {
  id: string; legalName: string; brandName: string; gstin: string | null;
  placeOfSupply: string | null; timezone: string; currency: string;
  status: string; relationshipKind: string; evidenceKind: string;
  evidenceNote: string | null;
}
export interface ExistingContact {
  id: string; tenantId: string; name: string; email: string | null;
  phone: string | null; contactType: string; isPrimary: boolean; isActive: boolean;
}
export interface ExistingTask {
  id: string; tenantId: string; projectId: string; title: string;
  briefInternal: string; briefVendor: string | null; status: string;
  priority: string; dueDate: Date | string | null; estimateHours: number | null;
  outOfScope: boolean; blockedReason: string | null;
  completedAt: Date | string | null;
}
export interface ExistingInvoice {
  id: string; tenantId: string; number: string; idempotencyKey: string | null;
  baseAmountPaise: number; cgstPaise: number; sgstPaise: number;
  igstPaise: number; totalPaise: number; status: string; currency: string;
  dueDate: Date | string; issuedAt: Date | string | null;
  sacCode: string | null; placeOfSupply: string | null;
}
export interface BatchAuditRecord { eventId: string; detail: unknown }

export const invoiceImportIdempotencyKey = (externalNumber: string): string =>
  `import-invoice:${externalNumber}`;
export const invoiceImportNumber = (externalNumber: string): string =>
  `IMPORT-${externalNumber}`;

export interface ImportTx {
  /** Serialise imports for one (entity, tenant) inside this tx. */
  lockImport(scopeKey: string): Promise<void>;
  findTenant(tenantId: string): Promise<{ id: string; status: string } | null>;
  findClients(gstins: string[], brandNames: string[]): Promise<ExistingClient[]>;
  findContacts(tenantId: string, emails: string[], names: string[]): Promise<ExistingContact[]>;
  findPrimaryContact(tenantId: string): Promise<ExistingContact | null>;
  findProjects(tenantId: string, projectIds: string[]): Promise<{ id: string; tenantId: string }[]>;
  findTasks(tenantId: string, projectIds: string[], titles: string[]): Promise<ExistingTask[]>;
  /** Across tenants ON PURPOSE: a historical number already imported
   *  for another client is a duplicate. The service reports it
   *  opaquely — the other tenant's id never reaches the report. */
  findInvoicesByExternal(externalNumbers: string[]): Promise<ExistingInvoice[]>;
  createClient(row: ClientImportRow): Promise<{ id: string }>;
  createContact(tenantId: string, row: ContactImportRow): Promise<{ id: string }>;
  createTask(tenantId: string, row: TaskImportRow): Promise<{ id: string }>;
  createInvoice(tenantId: string, row: InvoiceImportRow): Promise<{ id: string }>;
  findBatchAudit(eventId: string): Promise<BatchAuditRecord | null>;
  appendAudit(action: string, opts: AuditLogOptions): Promise<void>;
}

export interface ImportRepository {
  run<T>(fn: (tx: ImportTx) => Promise<T>): Promise<T>;
}

const CLIENT_SELECT = {
  id: true, legalName: true, brandName: true, gstin: true,
  placeOfSupply: true, timezone: true, currency: true, status: true,
  relationshipKind: true, evidenceKind: true, evidenceNote: true,
} satisfies Prisma.TenantSelect;
const CONTACT_SELECT = {
  id: true, tenantId: true, name: true, email: true, phone: true,
  contactType: true, isPrimary: true, isActive: true,
} satisfies Prisma.ClientContactSelect;
const TASK_SELECT = {
  id: true, tenantId: true, projectId: true, title: true,
  briefInternal: true, briefVendor: true, status: true, priority: true,
  dueDate: true, estimateHours: true, outOfScope: true,
  blockedReason: true, completedAt: true,
} satisfies Prisma.TaskSelect;
const INVOICE_SELECT = {
  id: true, tenantId: true, number: true, idempotencyKey: true,
  baseAmountPaise: true, cgstPaise: true, sgstPaise: true,
  igstPaise: true, totalPaise: true, status: true, currency: true,
  dueDate: true, issuedAt: true, sacCode: true, placeOfSupply: true,
} satisfies Prisma.InvoiceSelect;

@Injectable()
export class PrismaImportRepository implements ImportRepository {
  constructor(private readonly audit: AuditService) {}

  run<T>(fn: (tx: ImportTx) => Promise<T>): Promise<T> {
    // Agency scope: SA/Admin only (wrapper enforces), RLS insert
    // policies for Tenant/Contact/Task/Invoice require it (see header).
    return withAgencyScope((tx) => fn(this.wrap(tx)));
  }

  private wrap(tx: Prisma.TransactionClient): ImportTx {
    return {
      lockImport: async (scopeKey) => {
        await tx.$executeRawUnsafe(
          "SELECT pg_advisory_xact_lock(hashtext($1))", scopeKey,
        );
      },
      findTenant: (tenantId) =>
        tx.tenant.findFirst({ where: { id: tenantId }, select: { id: true, status: true } }),
      findClients: (gstins, brandNames) => tx.tenant.findMany({
        where: {
          OR: [
            ...(gstins.length ? [{ gstin: { in: gstins, mode: "insensitive" as const } }] : []),
            ...(brandNames.length
              ? [{ brandName: { in: brandNames, mode: "insensitive" as const } }]
              : []),
          ],
        },
        select: CLIENT_SELECT,
      }),
      findContacts: (tenantId, emails, names) => tx.clientContact.findMany({
        where: {
          tenantId,
          OR: [
            ...(emails.length ? [{ email: { in: emails, mode: "insensitive" as const } }] : []),
            ...(names.length
              ? [{ name: { in: names, mode: "insensitive" as const } }]
              : []),
          ],
        },
        select: CONTACT_SELECT,
      }),
      findPrimaryContact: (tenantId) => tx.clientContact.findFirst({
        where: { tenantId, isPrimary: true, isActive: true },
        select: CONTACT_SELECT,
      }),
      findProjects: (tenantId, projectIds) => tx.project.findMany({
        where: { tenantId, id: { in: projectIds } },
        select: { id: true, tenantId: true },
      }),
      findTasks: (tenantId, projectIds, titles) => tx.task.findMany({
        where: {
          tenantId, projectId: { in: projectIds },
          title: { in: titles, mode: "insensitive" },
        },
        select: TASK_SELECT,
      }),
      findInvoicesByExternal: (externalNumbers) => tx.invoice.findMany({
        where: {
          OR: [
            { idempotencyKey: { in: externalNumbers.map(invoiceImportIdempotencyKey) } },
            { number: { in: externalNumbers.map(invoiceImportNumber) } },
          ],
        },
        select: INVOICE_SELECT,
      }),
      createClient: (row) => tx.tenant.create({
        data: {
          legalName: row.legalName, brandName: row.brandName,
          gstin: row.gstin, placeOfSupply: row.placeOfSupply,
          timezone: row.timezone, currency: row.currency,
          status: row.status as ClientStatus,
          relationshipKind: row.relationshipKind as ClientRelationshipKind,
          evidenceKind: row.evidenceKind as ClientEvidenceKind,
          evidenceNote: row.evidenceNote,
        },
        select: { id: true },
      }),
      createContact: (tenantId, row) => tx.clientContact.create({
        data: {
          tenantId, name: row.name, email: row.email, phone: row.phone,
          contactType: row.contactType as ClientContactType,
          isPrimary: row.isPrimary, isActive: row.isActive,
        },
        select: { id: true },
      }),
      createTask: (tenantId, row) => tx.task.create({
        data: {
          tenantId, projectId: row.projectId, title: row.title,
          briefInternal: row.briefInternal, briefVendor: row.briefVendor,
          status: row.status as TaskStatus,
          priority: row.priority as TaskPriority,
          dueDate: row.dueDate ? new Date(row.dueDate) : null,
          estimateHours: row.estimateHours, outOfScope: row.outOfScope,
          blockedReason: row.blockedReason,
          completedAt: row.completedAt ? new Date(row.completedAt) : null,
        },
        select: { id: true },
      }),
      createInvoice: (tenantId, row) => tx.invoice.create({
        data: {
          tenantId,
          // Historical import: namespaced number, never the gap-free
          // InvoiceSequence series and never the bare caller number
          // (F-362). External number is preserved in idempotencyKey
          // + lineItems for reconciliation.
          number: invoiceImportNumber(row.externalNumber),
          idempotencyKey: invoiceImportIdempotencyKey(row.externalNumber),
          baseAmountPaise: row.baseAmountPaise, cgstPaise: row.cgstPaise,
          sgstPaise: row.sgstPaise, igstPaise: row.igstPaise,
          totalPaise: row.totalPaise, status: row.status as InvoiceStatus,
          currency: row.currency, dueDate: new Date(row.dueDate),
          issuedAt: row.issuedAt ? new Date(row.issuedAt) : null,
          sacCode: row.sacCode, placeOfSupply: row.placeOfSupply,
          lineItems: { source: "import", externalNumber: row.externalNumber },
        },
        select: { id: true },
      }),
      findBatchAudit: async (eventId) => {
        const found = await tx.auditLog.findFirst({
          where: { eventId }, select: { eventId: true, detail: true },
        });
        return found?.eventId ? { eventId: found.eventId, detail: found.detail } : null;
      },
      appendAudit: (action, opts) => this.audit.logInTx(tx, action, opts),
    };
  }
}
