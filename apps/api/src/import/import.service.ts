// R30-B data import service: clients / contacts / tasks / invoices,
// CSV or JSON, dry-run + commit. D-25 closure candidate (production
// still BLOCK — see run30-b-import report; real-PG/RLS proof NOT-RUN).
//
// Laws:
//  - SA/Admin only; invoices SA only (Admin zero-money, dry-run too —
//    a dry-run reveals totals/duplicates). Preview sessions: no.
//  - Tenant-scoped entities import into ONE named tenant. The file
//    cannot choose or change the destination: a row naming another
//    tenant is rejected, project ids must belong to the target, and
//    every repository query/create is pinned to the target tenantId.
//  - Create-only + idempotent: natural-key match with identical
//    content = skip; same key, different content = conflict (never a
//    silent overwrite); batch idempotencyKey + contentHash make a
//    retried commit replay the original report instead of re-creating.
//  - Commit is all-or-nothing and bound to the dry-run by
//    expectedContentHash; it re-plans inside the transaction, so
//    state changed since dry-run is re-judged, never trusted stale.
//  - Audit: dry-run, rejected commit and committed batch are all
//    appended (hash-chained, in-tx); detail carries counts/hash/ids
//    only — never row PII or money rows.
import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { conflict, forbidden, notFoundOpaque, validation } from "../domain/errors";
import {
  IMPORT_TEMPLATES, parseImportPayload, type ImportEntity,
} from "./import-parse";
import {
  importContentHash, naturalKeyOf, normKeyPart, validateRows,
  type NormalizedRow, type RowError, type ValidatedRow,
} from "./import-validate";
import {
  type ExistingClient, type ExistingContact,
  type ExistingInvoice, type ExistingTask, type ImportRepository, type ImportTx,
} from "./import-repository";

export interface ImportActor {
  id: string; role: string; isActive?: boolean; isPreview?: boolean;
}
export interface ImportInput {
  format?: unknown; content?: unknown; rows?: unknown;
  idempotencyKey?: unknown; expectedContentHash?: unknown;
}
export type RowAction = "create" | "skip" | "conflict" | "error";
export interface ImportRowOutcome {
  row: number; action: RowAction;
  existingId?: string; createdId?: string;
  errors: RowError[]; note?: string;
}
export interface ImportReport {
  entity: ImportEntity; tenantId: string | null;
  mode: "dry-run" | "commit"; format: "csv" | "json";
  contentHash: string; committed: boolean; replayed: boolean;
  counts: { total: number; create: number; skip: number; conflict: number; error: number };
  rows: ImportRowOutcome[];
  reconciliation: {
    invoiceTotalsPaise?: { base: number; tax: number; total: number };
    invoicesByStatus?: Record<string, { count: number; totalPaise: number }>;
  };
}

const isoDay = (v: Date | string | null): string | null =>
  v === null ? null : new Date(v).toISOString();
const differs = (
  pairs: [string, unknown, unknown][],
): string[] => pairs.filter(([, a, b]) => a !== b).map(([f]) => f);

@Injectable()
export class ImportService {
  constructor(private readonly repo: ImportRepository) {}

  template(entity: ImportEntity) { return IMPORT_TEMPLATES[entity]; }

  private assertActor(actor: ImportActor, entity: ImportEntity): void {
    if (!actor?.id?.trim()) throw forbidden("Import needs an authenticated actor", "AUTHZ");
    if (actor.isActive === false) throw forbidden("Inactive actor cannot import", "AUTHZ");
    if (actor.isPreview) throw forbidden("Preview sessions are read-only", "AUTHZ");
    if (entity === "invoices") {
      if (actor.role !== "SUPER_ADMIN")
        throw forbidden("Invoice import is Super Admin only (Admin zero-money law)", "AUTHZ");
    } else if (actor.role !== "SUPER_ADMIN" && actor.role !== "ADMIN") {
      throw forbidden("Data import is Super Admin / Admin only", "AUTHZ");
    }
  }

  private prepare(
    actor: ImportActor, entity: ImportEntity, tenantId: string | null, input: ImportInput,
  ) {
    this.assertActor(actor, entity);
    const scoped = IMPORT_TEMPLATES[entity].tenantScoped;
    if (scoped && !tenantId?.trim())
      throw validation(`${entity} import must name a target tenant`, "IMPORT_TENANT");
    if (!scoped && tenantId !== null)
      throw validation("clients import is agency-wide and takes no tenant", "IMPORT_TENANT");
    const parsed = parseImportPayload(entity, input);
    const contentHash = importContentHash(entity, tenantId, parsed.rows);
    const validated = validateRows(entity, parsed.rows, tenantId);
    return { parsed, contentHash, validated };
  }

  async dryRun(
    actor: ImportActor, entity: ImportEntity, tenantId: string | null, input: ImportInput,
  ): Promise<ImportReport> {
    const { parsed, contentHash, validated } = this.prepare(actor, entity, tenantId, input);
    return this.repo.run(async (tx) => {
      await tx.lockImport(`import:${entity}:${tenantId ?? "agency"}`);
      await this.assertTenant(tx, tenantId);
      const outcomes = await this.plan(tx, entity, tenantId, validated);
      const report = this.report(entity, tenantId, "dry-run", parsed.format,
        contentHash, false, false, validated, outcomes);
      await tx.appendAudit("IMPORT_DRY_RUN", {
        tenantId, targetType: "ImportBatch", targetId: contentHash,
        detail: { entity, contentHash, counts: report.counts,
          reconciliation: report.reconciliation },
      });
      return report;
    });
  }

  async commit(
    actor: ImportActor, entity: ImportEntity, tenantId: string | null, input: ImportInput,
  ): Promise<ImportReport> {
    const key = typeof input.idempotencyKey === "string" ? input.idempotencyKey.trim() : "";
    if (key.length < 8 || key.length > 128)
      throw validation("commit requires an idempotencyKey (8-128 chars)", "IDEMPOTENCY_KEY");
    const { parsed, contentHash, validated } = this.prepare(actor, entity, tenantId, input);
    if (input.expectedContentHash !== contentHash)
      throw conflict(
        "Content does not match the dry-run hash — re-run dry-run on this exact file before committing",
        "CONTENT_CHANGED",
      );
    const batchEventId = `import:batch:${createHash("sha256").update(key).digest("hex")}`;
    try {
      return await this.repo.run(async (tx) => {
        await tx.lockImport(`import:${entity}:${tenantId ?? "agency"}`);
        await this.assertTenant(tx, tenantId);
        const prior = await tx.findBatchAudit(batchEventId);
        if (prior) return this.replay(prior.detail, entity, tenantId, contentHash);
        const outcomes = await this.plan(tx, entity, tenantId, validated);
        const blocked = outcomes.some((o) => o.action === "error" || o.action === "conflict");
        if (blocked) {
          const report = this.report(entity, tenantId, "commit", parsed.format,
            contentHash, false, false, validated, outcomes);
          await tx.appendAudit("IMPORT_COMMIT_REJECTED", {
            tenantId, targetType: "ImportBatch", targetId: contentHash,
            detail: { entity, contentHash, counts: report.counts },
          });
          return report;
        }
        for (const outcome of outcomes) {
          if (outcome.action !== "create") continue;
          const row = validated[outcome.row - 1].row!;
          outcome.createdId = await this.createRow(tx, tenantId, row);
        }
        const report = this.report(entity, tenantId, "commit", parsed.format,
          contentHash, true, false, validated, outcomes);
        await tx.appendAudit("IMPORT_COMMITTED", {
          tenantId, targetType: "ImportBatch", targetId: contentHash,
          eventId: batchEventId,
          detail: { entity, tenantId, contentHash, counts: report.counts,
            reconciliation: report.reconciliation, report },
        });
        return report;
      });
    } catch (e) {
      // Unique-key race (gstin / invoice number / batch eventId) from a
      // writer outside the import lock: the tx rolled back whole, so
      // nothing partial exists. If the winner was this same batch,
      // replay it; otherwise tell the operator to re-run dry-run.
      if ((e as { code?: string })?.code === "P2002") {
        const prior = await this.repo.run((tx) => tx.findBatchAudit(batchEventId));
        if (prior) return this.replay(prior.detail, entity, tenantId, contentHash);
        throw conflict(
          "A concurrent write claimed one of these records — re-run dry-run to see the new state",
          "IMPORT_RACE",
        );
      }
      throw e;
    }
  }

  private replay(
    detail: unknown, entity: ImportEntity, tenantId: string | null, contentHash: string,
  ): ImportReport {
    const d = (detail ?? {}) as Record<string, unknown>;
    if (d.entity !== entity || (d.tenantId ?? null) !== tenantId || d.contentHash !== contentHash)
      throw conflict(
        "idempotencyKey was already used for a different import",
        "IDEMPOTENCY_CONFLICT",
      );
    return { ...(d.report as ImportReport), replayed: true };
  }

  private async assertTenant(tx: ImportTx, tenantId: string | null): Promise<void> {
    if (tenantId === null) return;
    if (!(await tx.findTenant(tenantId))) throw notFoundOpaque();
  }

  private async createRow(
    tx: ImportTx, tenantId: string | null, row: NormalizedRow,
  ): Promise<string> {
    switch (row.kind) {
      case "clients": return (await tx.createClient(row)).id;
      case "contacts": return (await tx.createContact(tenantId!, row)).id;
      case "tasks": return (await tx.createTask(tenantId!, row)).id;
      case "invoices": return (await tx.createInvoice(tenantId!, row)).id;
    }
  }

  /** Judge every validated row against in-file duplicates + DB state. */
  private async plan(
    tx: ImportTx, entity: ImportEntity, tenantId: string | null,
    validated: ValidatedRow[],
  ): Promise<ImportRowOutcome[]> {
    const outcomes: ImportRowOutcome[] = validated.map((v) => ({
      row: v.rowNumber,
      action: v.errors.length ? "error" : "create",
      errors: [...v.errors],
    }));
    // In-file duplicates: identical repeat skips, differing repeat conflicts.
    const firstByKey = new Map<string, ValidatedRow>();
    for (const v of validated) {
      if (!v.row || !v.naturalKey) continue;
      const first = firstByKey.get(v.naturalKey);
      if (!first) { firstByKey.set(v.naturalKey, v); continue; }
      const out = outcomes[v.rowNumber - 1];
      if (JSON.stringify(first.row) === JSON.stringify(v.row)) {
        out.action = "skip"; out.note = `duplicate of row ${first.rowNumber} in this file`;
      } else {
        out.action = "conflict";
        out.errors.push({ field: "", code: "DUPLICATE_IN_FILE",
          message: `same natural key as row ${first.rowNumber} but different content` });
      }
    }
    const candidates = validated.filter(
      (v) => v.row && outcomes[v.rowNumber - 1].action === "create",
    );
    if (entity === "clients") await this.planClients(tx, candidates, outcomes);
    else if (entity === "contacts") await this.planContacts(tx, tenantId!, candidates, outcomes);
    else if (entity === "tasks") await this.planTasks(tx, tenantId!, candidates, outcomes);
    else await this.planInvoices(tx, tenantId!, candidates, outcomes);
    return outcomes;
  }

  private markExisting(
    out: ImportRowOutcome, existingId: string, differingFields: string[],
  ): void {
    if (differingFields.length === 0) {
      out.action = "skip"; out.existingId = existingId;
      out.note = "already exists with identical content";
    } else {
      out.action = "conflict"; out.existingId = existingId;
      out.errors.push({ field: differingFields[0], code: "EXISTING_DIFFERS",
        message: `existing record differs in ${differingFields.join(", ")} — import is create-only; fix the source or edit in the OS` });
    }
  }

  private async planClients(
    tx: ImportTx, candidates: ValidatedRow[], outcomes: ImportRowOutcome[],
  ): Promise<void> {
    if (!candidates.length) return;
    const rows = candidates.map((v) => v.row as Extract<NormalizedRow, { kind: "clients" }>);
    const existing = await tx.findClients(
      rows.flatMap((r) => (r.gstin ? [r.gstin] : [])),
      rows.map((r) => r.brandName),
    );
    const byGstin = new Map(existing.flatMap((e) => (e.gstin ? [[e.gstin, e] as const] : [])));
    const byName = new Map(existing.map((e) => [
      `name:${normKeyPart(e.brandName)}|${normKeyPart(e.legalName)}`, e,
    ]));
    candidates.forEach((v, i) => {
      const row = rows[i];
      const found = new Map<string, ExistingClient>();
      if (row.gstin && byGstin.has(row.gstin)) found.set(byGstin.get(row.gstin)!.id, byGstin.get(row.gstin)!);
      const nameKey = `name:${normKeyPart(row.brandName)}|${normKeyPart(row.legalName)}`;
      if (byName.has(nameKey)) found.set(byName.get(nameKey)!.id, byName.get(nameKey)!);
      if (found.size === 0) return;
      const out = outcomes[v.rowNumber - 1];
      if (found.size > 1) {
        out.action = "conflict";
        out.errors.push({ field: "gstin", code: "AMBIGUOUS_EXISTING",
          message: "gstin and name match two different existing clients — resolve manually, import will not guess" });
        return;
      }
      const e = [...found.values()][0];
      // Lifecycle/evidence fields excluded: a client who has since
      // gone ACTIVE must re-import as skip, not conflict.
      this.markExisting(out, e.id, differs([
        ["legalName", row.legalName, e.legalName],
        ["brandName", row.brandName, e.brandName],
        ["gstin", row.gstin, e.gstin],
        ["placeOfSupply", row.placeOfSupply, e.placeOfSupply],
        ["timezone", row.timezone, e.timezone],
        ["currency", row.currency, e.currency],
      ]));
    });
  }

  private async planContacts(
    tx: ImportTx, tenantId: string, candidates: ValidatedRow[],
    outcomes: ImportRowOutcome[],
  ): Promise<void> {
    const rows = candidates.map((v) => v.row as Extract<NormalizedRow, { kind: "contacts" }>);
    const existing = candidates.length
      ? await tx.findContacts(tenantId,
        rows.flatMap((r) => (r.email ? [r.email] : [])),
        rows.map((r) => r.name))
      : [];
    const byEmail = new Map(existing.flatMap((e) => (e.email ? [[e.email, e] as const] : [])));
    const byNamePhone = new Map(existing.map((e) => [
      `namephone:${normKeyPart(e.name)}|${e.phone ?? ""}`, e,
    ]));
    const primary = await tx.findPrimaryContact(tenantId);
    let filePrimaryRow: number | null = null;
    candidates.forEach((v, i) => {
      const row = rows[i];
      const out = outcomes[v.rowNumber - 1];
      const found = new Map<string, ExistingContact>();
      if (row.email && byEmail.has(row.email)) found.set(byEmail.get(row.email)!.id, byEmail.get(row.email)!);
      const npKey = `namephone:${normKeyPart(row.name)}|${row.phone ?? ""}`;
      if (row.phone && byNamePhone.has(npKey)) found.set(byNamePhone.get(npKey)!.id, byNamePhone.get(npKey)!);
      let matchedId: string | null = null;
      if (found.size > 1) {
        out.action = "conflict";
        out.errors.push({ field: "email", code: "AMBIGUOUS_EXISTING",
          message: "email and name+phone match two different existing contacts — resolve manually" });
        return;
      }
      if (found.size === 1) {
        const e = [...found.values()][0];
        matchedId = e.id;
        this.markExisting(out, e.id, differs([
          ["name", row.name, e.name], ["email", row.email, e.email],
          ["phone", row.phone, e.phone], ["contactType", row.contactType, e.contactType],
          ["isPrimary", row.isPrimary, e.isPrimary], ["isActive", row.isActive, e.isActive],
        ]));
        if (out.action === "conflict") return;
      }
      if (row.isPrimary && out.action === "create") {
        if (primary && primary.id !== matchedId) {
          out.action = "conflict";
          out.errors.push({ field: "isPrimary", code: "PRIMARY_EXISTS",
            message: "tenant already has a different primary contact; import never demotes silently" });
        } else if (filePrimaryRow !== null) {
          out.action = "conflict";
          out.errors.push({ field: "isPrimary", code: "PRIMARY_EXISTS",
            message: `row ${filePrimaryRow} in this file is also marked primary` });
        } else filePrimaryRow = v.rowNumber;
      }
    });
  }

  private async planTasks(
    tx: ImportTx, tenantId: string, candidates: ValidatedRow[],
    outcomes: ImportRowOutcome[],
  ): Promise<void> {
    if (!candidates.length) return;
    const rows = candidates.map((v) => v.row as Extract<NormalizedRow, { kind: "tasks" }>);
    const projectIds = [...new Set(rows.map((r) => r.projectId))];
    const projects = await tx.findProjects(tenantId, projectIds);
    const ownProjects = new Set(projects.filter((p) => p.tenantId === tenantId).map((p) => p.id));
    const existing = await tx.findTasks(tenantId, projectIds, rows.map((r) => r.title));
    const byKey = new Map(existing.map((e) => [
      naturalKeyOf({
        kind: "tasks", projectId: e.projectId, title: e.title,
        briefInternal: e.briefInternal, briefVendor: e.briefVendor,
        status: e.status, priority: e.priority,
        dueDate: isoDay(e.dueDate), estimateHours: e.estimateHours,
        outOfScope: e.outOfScope, blockedReason: e.blockedReason,
        completedAt: isoDay(e.completedAt),
      }), e,
    ]));
    candidates.forEach((v, i) => {
      const row = rows[i];
      const out = outcomes[v.rowNumber - 1];
      if (!ownProjects.has(row.projectId)) {
        out.action = "error";
        out.errors.push({ field: "projectId", code: "PROJECT_NOT_IN_TENANT",
          message: "projectId does not belong to the target tenant" });
        return;
      }
      const e: ExistingTask | undefined = byKey.get(v.naturalKey!);
      if (!e) return;
      // Workflow state (status/completedAt/blockedReason) excluded:
      // progress made in the OS must re-import as skip, not conflict.
      this.markExisting(out, e.id, differs([
        ["briefInternal", row.briefInternal, e.briefInternal],
        ["briefVendor", row.briefVendor, e.briefVendor],
        ["priority", row.priority, e.priority],
        ["estimateHours", row.estimateHours, e.estimateHours],
        ["outOfScope", row.outOfScope, e.outOfScope],
      ]));
    });
  }

  private async planInvoices(
    tx: ImportTx, tenantId: string, candidates: ValidatedRow[],
    outcomes: ImportRowOutcome[],
  ): Promise<void> {
    if (!candidates.length) return;
    const rows = candidates.map((v) => v.row as Extract<NormalizedRow, { kind: "invoices" }>);
    const existing = await tx.findInvoicesByExternal(rows.map((r) => r.externalNumber));
    const byExternal = new Map(existing.map((e) => [
      e.idempotencyKey?.startsWith("import-invoice:")
        ? e.idempotencyKey.slice("import-invoice:".length)
        : e.number.replace(/^IMPORT-/, ""), e,
    ]));
    candidates.forEach((v, i) => {
      const row = rows[i];
      const e: ExistingInvoice | undefined = byExternal.get(row.externalNumber);
      if (!e) return;
      const out = outcomes[v.rowNumber - 1];
      if (e.tenantId !== tenantId) {
        // Opaque: never reveal which client holds this number.
        out.action = "conflict";
        out.errors.push({ field: "externalNumber", code: "DUPLICATE_EXTERNAL_NUMBER",
          message: "this externalNumber was already imported elsewhere; invoice numbers are agency-unique" });
        return;
      }
      // Status excluded (UNPAID may since have been PAID via webhook);
      // money fields must match to the paise.
      this.markExisting(out, e.id, differs([
        ["baseAmountPaise", row.baseAmountPaise, e.baseAmountPaise],
        ["cgstPaise", row.cgstPaise, e.cgstPaise],
        ["sgstPaise", row.sgstPaise, e.sgstPaise],
        ["igstPaise", row.igstPaise, e.igstPaise],
        ["totalPaise", row.totalPaise, e.totalPaise],
        ["currency", row.currency, e.currency],
        ["dueDate", row.dueDate, isoDay(e.dueDate)],
        ["issuedAt", row.issuedAt, isoDay(e.issuedAt)],
        ["sacCode", row.sacCode, e.sacCode],
        ["placeOfSupply", row.placeOfSupply, e.placeOfSupply],
      ]));
    });
  }

  private report(
    entity: ImportEntity, tenantId: string | null, mode: "dry-run" | "commit",
    format: "csv" | "json", contentHash: string, committed: boolean,
    replayed: boolean, validated: ValidatedRow[], outcomes: ImportRowOutcome[],
  ): ImportReport {
    const counts = { total: outcomes.length, create: 0, skip: 0, conflict: 0, error: 0 };
    for (const o of outcomes) counts[o.action]++;
    const reconciliation: ImportReport["reconciliation"] = {};
    if (entity === "invoices") {
      // D-25 reconciliation: totals the operator signs off against the
      // source system before go-live (create+skip = will-exist set).
      const totals = { base: 0, tax: 0, total: 0 };
      const byStatus: Record<string, { count: number; totalPaise: number }> = {};
      outcomes.forEach((o) => {
        if (o.action !== "create" && o.action !== "skip") return;
        const row = validated[o.row - 1].row as Extract<NormalizedRow, { kind: "invoices" }> | null;
        if (!row) return;
        totals.base += row.baseAmountPaise;
        totals.tax += row.cgstPaise + row.sgstPaise + row.igstPaise;
        totals.total += row.totalPaise;
        const bucket = byStatus[row.status] ?? { count: 0, totalPaise: 0 };
        bucket.count++; bucket.totalPaise += row.totalPaise;
        byStatus[row.status] = bucket;
      });
      reconciliation.invoiceTotalsPaise = totals;
      reconciliation.invoicesByStatus = byStatus;
    }
    return {
      entity, tenantId, mode, format, contentHash, committed, replayed,
      counts, rows: outcomes, reconciliation,
    };
  }
}
