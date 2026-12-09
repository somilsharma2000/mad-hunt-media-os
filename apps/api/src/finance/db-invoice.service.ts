// R27-D (C-01 P0) — GST snapshot into the DB invoice path.
//
// The legacy DB path (domain/db-lifecycle-finance.service.ts, NOT owned
// by this team) takes a caller-supplied `interState` boolean, computes
// at the default rate, and persists no lines / SAC / place-of-supply /
// tax snapshot. This service is the finance-owned replacement for
// invoice create / retainer-generate / issue / read:
//
//  - Place of supply is DERIVED from agency + client TaxProfile rows
//    (GSTIN prefix / state), never trusted from a caller boolean.
//    Caller `interState`, `number`, or tax totals are REJECTED.
//  - Rate + SAC come from TaxProfile data (rate-as-data, D-16).
//  - The frozen InvoiceTaxSnapshot is persisted at CREATE into the
//    existing columns (lineItems Json + placeOfSupply + sacCode +
//    base/cgst/sgst/igst/total paise) — no schema change needed.
//  - ISSUE never recomputes an existing snapshot: a TaxProfile edit
//    after create cannot rewrite what the invoice charges. A legacy
//    DRAFT with no snapshot gets one derived + persisted in the same
//    version-guarded update that flips it to ISSUED.
//  - Money law (single decision point, domain/authz money:read):
//    SUPER_ADMIN, assigned ACCOUNT_MANAGER, client OWNER/BILLING only.
//    Writes are SUPER_ADMIN only (existing law). Admin/Team/unassigned
//    AM/other client contacts get opaque not_found — zero money.
//  - Invoice numbers are allocated from InvoiceSequence inside the
//    creation transaction (gap-free, F-362); idempotency keys replay.
//
// NOT wired into routes yet: app.module.ts + domain controller are
// outside finance ownership. Coordinator must register/swap this
// service in and retire the caller-boolean path (see run27-d report).
// Production / real-money remains BLOCK: no agency GSTIN/TaxProfile,
// no CA sign-off (C-02), no PDF/delivery/payment provider connected.
import type { Invoice, Prisma, Retainer, TaxProfile, Tenant } from "@agency-os/db";
import { decideAuthz, type CanonicalActor } from "../domain/authz";
import {
  financialYearOf, formatInvoiceNumber,
} from "../domain/db-lifecycle-finance.service";
import {
  WorkflowRepository, type WorkflowTx,
} from "../domain/db-workflow-repository";
import { conflict, forbidden, notFoundOpaque, unavailable, validation } from "../domain/errors";
import { advanceBillingDate, type BillingCycle } from "./operable-finance";
import {
  assertInvoiceMath, assertPaise, buildInvoiceTaxSnapshot,
  type InvoiceLineInput, type InvoiceTaxSnapshot, type TaxPartyInput,
} from "./gst";

export type MoneyActor = CanonicalActor;

/** Money visibility law, delegated to the single authz decision point
 *  so finance can never diverge: SA + assigned AM + client
 *  OWNER/BILLING only; everyone else opaque not_found. */
export function requireMoneyVisible(actor: MoneyActor, tenantId: string): void {
  if (!actor?.id?.trim() || !decideAuthz(actor, "money:read", tenantId).allow)
    throw notFoundOpaque();
}
export function requireMoneyWriter(actor: MoneyActor): void {
  if (actor?.role !== "SUPER_ADMIN")
    throw forbidden("Money writes are Super Admin only");
}

/** Narrow DB port so tests drive a fake and the real adapter stays a
 *  thin wrapper over WorkflowRepository (tenant-scoped tx, audit
 *  chain, gap-free sequence — all reused, none re-implemented). */
export interface InvoiceDbPort {
  runner: { scoped<T>(tenantId: string | null, fn: (tx: WorkflowTx) => Promise<T>): Promise<T> };
  findTenant(tx: WorkflowTx, tenantId: string): Promise<Tenant | null>;
  listTaxProfiles(tx: WorkflowTx, tenantId: string): Promise<TaxProfile[]>;
  listAgencyTaxProfiles(tx: WorkflowTx): Promise<TaxProfile[]>;
  findInvoice(tx: WorkflowTx, tenantId: string, id: string): Promise<Invoice | null>;
  findInvoiceByIdempotencyKey(tx: WorkflowTx, tenantId: string, key: string): Promise<Invoice | null>;
  createInvoice(tx: WorkflowTx, data: Prisma.InvoiceUncheckedCreateInput): Promise<Invoice>;
  updateInvoice(tx: WorkflowTx, tenantId: string, id: string, expectedVersion: number, data: Prisma.InvoiceUncheckedUpdateInput): Promise<boolean>;
  allocateInvoiceSequence(tx: WorkflowTx, agencyKey: string, series: string, fy: string): Promise<{ value: number; mode: "delegate" | "raw-counter" }>;
  findRetainer(tx: WorkflowTx, tenantId: string, id: string): Promise<Retainer | null>;
  updateRetainer(tx: WorkflowTx, tenantId: string, id: string, expectedVersion: number, data: Prisma.RetainerUncheckedUpdateInput): Promise<boolean>;
  appendAudit(tx: WorkflowTx, actor: MoneyActor, action: string, opts: { tenantId?: string | null; targetType: string; targetId: string; detail?: Record<string, unknown> }): Promise<void>;
}

class WorkflowInvoiceDbPort implements InvoiceDbPort {
  constructor(private readonly repo = new WorkflowRepository()) {}
  get runner() { return this.repo.runner; }
  findTenant(tx: WorkflowTx, tenantId: string) { return this.repo.findTenant(tx, tenantId); }
  listTaxProfiles(tx: WorkflowTx, tenantId: string) { return this.repo.listTaxProfiles(tx, tenantId); }
  async listAgencyTaxProfiles(tx: WorkflowTx): Promise<TaxProfile[]> {
    const delegate = (tx as { taxProfile?: { findMany?: unknown } }).taxProfile;
    if (!delegate || typeof delegate.findMany !== "function")
      throw unavailable("TaxProfile delegate unavailable on this DB client; refusing to guess GST jurisdiction", "STALE_CLIENT_UNAVAILABLE");
    return tx.taxProfile.findMany({ where: { ownerType: "AGENCY" }, take: 50 });
  }
  findInvoice(tx: WorkflowTx, tenantId: string, id: string) { return this.repo.findInvoice(tx, tenantId, id); }
  findInvoiceByIdempotencyKey(tx: WorkflowTx, tenantId: string, key: string) { return this.repo.findInvoiceByIdempotencyKey(tx, tenantId, key); }
  createInvoice(tx: WorkflowTx, data: Prisma.InvoiceUncheckedCreateInput) { return this.repo.createInvoice(tx, data); }
  updateInvoice(tx: WorkflowTx, tenantId: string, id: string, v: number, data: Prisma.InvoiceUncheckedUpdateInput) { return this.repo.updateInvoice(tx, tenantId, id, v, data); }
  allocateInvoiceSequence(tx: WorkflowTx, a: string, s: string, fy: string) { return this.repo.allocateInvoiceSequence(tx, a, s, fy); }
  findRetainer(tx: WorkflowTx, tenantId: string, id: string) { return this.repo.findRetainer(tx, tenantId, id); }
  updateRetainer(tx: WorkflowTx, tenantId: string, id: string, v: number, data: Prisma.RetainerUncheckedUpdateInput) { return this.repo.updateRetainer(tx, tenantId, id, v, data); }
  appendAudit(tx: WorkflowTx, actor: MoneyActor, action: string, opts: { tenantId?: string | null; targetType: string; targetId: string; detail?: Record<string, unknown> }) {
    return this.repo.appendAudit(tx, actor as never, action, opts);
  }
}

// --- Frozen snapshot persistence shape (existing Invoice.lineItems) ---
export const TAX_SNAPSHOT_KIND = "GST_TAX_SNAPSHOT_V1" as const;
export interface PersistedTaxSnapshot { kind: typeof TAX_SNAPSHOT_KIND; snapshot: InvoiceTaxSnapshot }

export function snapshotLineItems(snapshot: InvoiceTaxSnapshot): PersistedTaxSnapshot {
  // Plain JSON copy: the frozen object itself is never handed to Prisma.
  return { kind: TAX_SNAPSHOT_KIND, snapshot: JSON.parse(JSON.stringify(snapshot)) as InvoiceTaxSnapshot };
}

/** Read + verify a persisted snapshot. Absent = legacy row (null).
 *  Present but malformed, or disagreeing with the money columns =
 *  conflict — a tampered/drifted snapshot is never silently trusted. */
export function readTaxSnapshot(invoice: Pick<Invoice, "lineItems" | "baseAmountPaise" | "cgstPaise" | "sgstPaise" | "igstPaise" | "totalPaise" | "placeOfSupply" | "sacCode">): InvoiceTaxSnapshot | null {
  const raw = invoice.lineItems as PersistedTaxSnapshot | null;
  if (!raw || typeof raw !== "object" || raw.kind !== TAX_SNAPSHOT_KIND) return null;
  const s = raw.snapshot;
  if (!s || typeof s !== "object") throw conflict("Persisted tax snapshot is malformed; refusing to use this invoice", "TAX_SNAPSHOT_MALFORMED");
  try {
    assertInvoiceMath({
      basePaise: s.basePaise, cgstPaise: s.cgstPaise, sgstPaise: s.sgstPaise,
      igstPaise: s.igstPaise, totalPaise: s.totalPaise,
    });
  } catch (e) {
    throw conflict(`Persisted tax snapshot fails invoice math: ${(e as Error).message}`, "TAX_SNAPSHOT_MALFORMED");
  }
  if (s.basePaise !== invoice.baseAmountPaise || s.cgstPaise !== invoice.cgstPaise
    || s.sgstPaise !== invoice.sgstPaise || s.igstPaise !== invoice.igstPaise
    || s.totalPaise !== invoice.totalPaise
    || s.placeOfSupply !== invoice.placeOfSupply
    || (s.sacCode ?? null) !== (invoice.sacCode ?? null))
    throw conflict("Persisted tax snapshot disagrees with invoice money columns; reconcile before issue/delivery/payment", "TAX_SNAPSHOT_DRIFT");
  return s;
}

function pickProfile(profiles: TaxProfile[], label: string): TaxProfile | null {
  if (profiles.length === 0) return null;
  const defaults = profiles.filter((p) => p.isDefault);
  if (defaults.length === 1) return defaults[0];
  if (defaults.length > 1)
    throw conflict(`Multiple default ${label} TaxProfiles; refusing to guess GST inputs`, "TAX_PROFILE_AMBIGUOUS");
  if (profiles.length === 1) return profiles[0];
  throw conflict(`Multiple ${label} TaxProfiles and none is default; refusing to guess GST inputs`, "TAX_PROFILE_AMBIGUOUS");
}

const paise = (v: number, field: string): number => {
  try { return assertPaise(v, field); } catch (e) { throw validation((e as Error).message, "MONEY"); }
};
const reqDate = (v: unknown, field: string): Date => {
  const d = typeof v === "string" ? new Date(v) : v instanceof Date ? v : new Date(NaN);
  if (Number.isNaN(d.getTime())) throw validation(`${field} must be an ISO date`, "DATE");
  return d;
};

export interface CreateDbInvoiceDto {
  /** Exactly one of lines / basePaise (single-line convenience). */
  lines?: InvoiceLineInput[];
  basePaise?: number;
  dueDate: string;
  idempotencyKey?: string;
  retainerId?: string;
  // Rejected if present (runtime guard, C-01): jurisdiction, number and
  // tax totals are derived/allocated by the system, never the caller.
  interState?: unknown; number?: unknown;
  cgstPaise?: unknown; sgstPaise?: unknown; igstPaise?: unknown; totalPaise?: unknown;
}

export class DbInvoiceService {
  constructor(
    private readonly db: InvoiceDbPort = new WorkflowInvoiceDbPort(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  private rejectCallerTax(dto: CreateDbInvoiceDto): void {
    for (const field of ["interState", "number", "cgstPaise", "sgstPaise", "igstPaise", "totalPaise"] as const) {
      if (dto[field] !== undefined)
        throw validation(
          `dto.${field} is not accepted: place of supply, GST split, total and invoice number are derived/allocated by the system (C-01)`,
          "CALLER_TAX_FIELD");
    }
  }

  /** Derive agency/client tax inputs from TaxProfile rows. Agency
   *  profile is REQUIRED (no agency GSTIN on file = setup-pending,
   *  refuse rather than guess). Client: TaxProfile, else the tenant's
   *  own gstin/placeOfSupply; rate/SAC from client profile, else agency. */
  private async deriveSnapshot(
    tx: WorkflowTx, tenant: Tenant, lines: InvoiceLineInput[],
  ): Promise<InvoiceTaxSnapshot> {
    const agencyProfile = pickProfile(await this.db.listAgencyTaxProfiles(tx), "agency");
    if (!agencyProfile)
      throw unavailable(
        "Agency TaxProfile (GSTIN/place of supply) is not set up; invoice creation is setup-pending, GST jurisdiction will not be guessed",
        "AGENCY_TAX_PROFILE_MISSING");
    const clientProfile = pickProfile(await this.db.listTaxProfiles(tx, tenant.id), "client");
    const agency: TaxPartyInput = { gstin: agencyProfile.gstin, placeOfSupply: agencyProfile.placeOfSupply };
    const client: TaxPartyInput = clientProfile
      ? { gstin: clientProfile.gstin, placeOfSupply: clientProfile.placeOfSupply }
      : { gstin: tenant.gstin, placeOfSupply: tenant.placeOfSupply };
    try {
      return buildInvoiceTaxSnapshot({
        agency, client, lines, now: this.now(),
        sacCode: clientProfile?.sacCode ?? agencyProfile.sacCode,
        gstRateBps: clientProfile?.gstRateBps ?? agencyProfile.gstRateBps,
      });
    } catch (e) {
      // Missing/conflicting/invalid GSTIN or state: a setup/data error,
      // surfaced as validation — never a silently guessed jurisdiction.
      throw validation((e as Error).message, "PLACE_OF_SUPPLY");
    }
  }

  private linesOf(dto: CreateDbInvoiceDto): InvoiceLineInput[] {
    if (dto.lines !== undefined && dto.basePaise !== undefined)
      throw validation("Supply lines OR basePaise, not both", "INVOICE_LINES");
    if (dto.lines !== undefined) {
      if (!Array.isArray(dto.lines) || dto.lines.length === 0)
        throw validation("Invoice needs at least one line", "INVOICE_LINES");
      return dto.lines;
    }
    if (dto.basePaise === undefined)
      throw validation("Invoice needs lines or basePaise", "INVOICE_LINES");
    if (paise(dto.basePaise, "basePaise") === 0)
      throw validation("Invoice base must be > 0 paise", "MONEY");
    return [{ description: "Services", quantity: 1, unitPaise: dto.basePaise }];
  }

  async createInvoice(actor: MoneyActor, tenantId: string, dto: CreateDbInvoiceDto): Promise<Invoice> {
    requireMoneyWriter(actor);
    this.rejectCallerTax(dto);
    const lines = this.linesOf(dto);
    const dueDate = reqDate(dto.dueDate, "dueDate");
    return this.db.runner.scoped(tenantId, (tx) =>
      this.createInvoiceInTx(tx, actor, tenantId, dto, lines, dueDate));
  }

  private async createInvoiceInTx(
    tx: WorkflowTx, actor: MoneyActor, tenantId: string,
    dto: CreateDbInvoiceDto, lines: InvoiceLineInput[], dueDate: Date,
  ): Promise<Invoice> {
    if (dto.idempotencyKey) {
      const existing = await this.db.findInvoiceByIdempotencyKey(tx, tenantId, dto.idempotencyKey);
      if (existing) {
        const snap = readTaxSnapshot(existing);
        const base = lines.reduce((s, l) => s + l.quantity * l.unitPaise - (l.discountPaise ?? 0), 0);
        if (!snap || snap.basePaise !== base || existing.dueDate.getTime() !== dueDate.getTime())
          throw conflict("idempotencyKey already used with a different invoice", "IDEMPOTENCY_CONFLICT");
        return existing; // retried create is a no-op, consumes no number
      }
    }
    const tenant = await this.db.findTenant(tx, tenantId);
    if (!tenant) throw notFoundOpaque();
    const snapshot = await this.deriveSnapshot(tx, tenant, lines);
    if (snapshot.basePaise === 0) throw validation("Invoice base must be > 0 paise", "MONEY");
    const financialYear = financialYearOf(this.now());
    const alloc = await this.db.allocateInvoiceSequence(tx, "agency", "INV", financialYear);
    const invoice = await this.db.createInvoice(tx, {
      tenantId, number: formatInvoiceNumber(financialYear, alloc.value),
      baseAmountPaise: snapshot.basePaise, cgstPaise: snapshot.cgstPaise,
      sgstPaise: snapshot.sgstPaise, igstPaise: snapshot.igstPaise,
      totalPaise: snapshot.totalPaise, status: "DRAFT", dueDate,
      currency: "INR", retainerId: dto.retainerId ?? null,
      idempotencyKey: dto.idempotencyKey ?? null,
      // Frozen tax snapshot persisted at create (C-01).
      lineItems: snapshotLineItems(snapshot) as never,
      placeOfSupply: snapshot.placeOfSupply, sacCode: snapshot.sacCode,
      ...(alloc.mode === "delegate"
        ? { series: "INV", financialYear, sequenceValue: alloc.value } : {}),
    } as never);
    await this.db.appendAudit(tx, actor, "invoice.create", {
      tenantId, targetType: "Invoice", targetId: invoice.id,
      detail: {
        number: invoice.number, interState: snapshot.interState,
        placeOfSupply: snapshot.placeOfSupply, sacCode: snapshot.sacCode,
        gstRateBps: snapshot.gstRateBps, taxSnapshot: TAX_SNAPSHOT_KIND,
        ...(alloc.mode === "raw-counter" ? { sequenceAllocation: "raw_counter_stale_client" } : {}),
      },
    });
    return invoice;
  }

  /** One invoice per (retainer, periodKey) via idempotencyKey, in ONE
   *  transaction: replay check + retainer check + snapshot invoice +
   *  nextInvoiceAt advance commit or roll back together. */
  async generateRetainerInvoice(actor: MoneyActor, tenantId: string, retainerId: string, dto: {
    periodKey: string; dueDate: string; interState?: unknown; number?: unknown;
  }): Promise<Invoice> {
    requireMoneyWriter(actor);
    this.rejectCallerTax(dto as CreateDbInvoiceDto);
    if (!dto.periodKey?.trim()) throw validation("periodKey is required", "REQUIRED");
    const periodKey = dto.periodKey.trim();
    // R37-C (C-09): ONE key format shared with the catch-up planner.
    // Planner periodKey is "<retainerId>:<yyyy-mm-dd>" and its
    // idempotencyKey "retainer-invoice:<periodKey>"; this generator
    // previously minted "retainer:<id>:<periodKey>", which the planner
    // could not recognise — every scan re-planned invoiced periods.
    // Accept periodKey with or without the retainer prefix; both mint
    // the planner's key, so plan -> generate -> re-plan is a no-op.
    const barePeriod = periodKey.startsWith(`${retainerId}:`)
      ? periodKey.slice(retainerId.length + 1) : periodKey;
    const idempotencyKey = `retainer-invoice:${retainerId}:${barePeriod}`;
    const dueDate = reqDate(dto.dueDate, "dueDate");
    return this.db.runner.scoped(tenantId, async (tx) => {
      const existing = await this.db.findInvoiceByIdempotencyKey(tx, tenantId, idempotencyKey);
      if (existing && existing.status !== "VOID") return existing;
      if (existing?.status === "VOID")
        throw conflict("Period invoice was voided; regeneration needs a new periodKey (voided number/key are never reused)", "VOID_PERIOD");
      const r = await this.db.findRetainer(tx, tenantId, retainerId);
      if (!r) throw notFoundOpaque();
      if (r.status !== "ACTIVE") throw conflict(`Cannot invoice a ${r.status} retainer`, "RETAINER_NOT_ACTIVE");
      const invoice = await this.createInvoiceInTx(tx, actor, tenantId, {
        dueDate: dto.dueDate, idempotencyKey, retainerId,
      }, [{ description: `Retainer ${periodKey}`, quantity: 1, unitPaise: r.amountPaise }], dueDate);
      // Advance past THIS period, never rewind: generating an older
      // catch-up period after a newer one must not move nextInvoiceAt
      // backwards, and a future period must not leave it behind.
      const periodDate = /^\d{4}-\d{2}-\d{2}$/.test(barePeriod)
        ? `${barePeriod}T00:00:00.000Z` : (r.nextInvoiceAt ?? r.startDate).toISOString();
      const next = advanceBillingDate(periodDate, r.billingCycle as BillingCycle);
      const currentNext = r.nextInvoiceAt ?? r.startDate;
      if (new Date(next) > currentNext
        && !(await this.db.updateRetainer(tx, tenantId, retainerId, r.version, { nextInvoiceAt: new Date(next) })))
        throw conflict("Stale version: retainer changed concurrently, reload and retry", "STALE_VERSION");
      return invoice;
    });
  }

  async getInvoice(actor: MoneyActor, tenantId: string, id: string): Promise<Invoice> {
    requireMoneyVisible(actor, tenantId);
    return this.db.runner.scoped(tenantId, async (tx) => {
      const inv = await this.db.findInvoice(tx, tenantId, id);
      if (!inv || (actor.role === "CLIENT" && inv.status === "DRAFT")) throw notFoundOpaque();
      readTaxSnapshot(inv); // drifted snapshot never served as truth
      return inv;
    });
  }

  /** Issue: existing snapshot is frozen (verified, never recomputed);
   *  legacy snapshot-less DRAFT derives + persists one atomically with
   *  the ISSUED flip. SA only. */
  async issueInvoice(actor: MoneyActor, tenantId: string, id: string): Promise<Invoice> {
    requireMoneyWriter(actor);
    return this.db.runner.scoped(tenantId, async (tx) => {
      const inv = await this.db.findInvoice(tx, tenantId, id);
      if (!inv) throw notFoundOpaque();
      if (inv.status !== "DRAFT")
        throw conflict(`Invoice cannot move ${inv.status} -> ISSUED`, "INVALID_TRANSITION");
      const existing = readTaxSnapshot(inv);
      let patch: Prisma.InvoiceUncheckedUpdateInput = { status: "ISSUED", issuedAt: this.now() };
      let snapshotFrozenAtCreate = true;
      if (!existing) {
        const tenant = await this.db.findTenant(tx, tenantId);
        if (!tenant) throw notFoundOpaque();
        const snapshot = await this.deriveSnapshot(tx, tenant, [
          { description: "Services", quantity: 1, unitPaise: inv.baseAmountPaise },
        ]);
        patch = {
          ...patch,
          baseAmountPaise: snapshot.basePaise, cgstPaise: snapshot.cgstPaise,
          sgstPaise: snapshot.sgstPaise, igstPaise: snapshot.igstPaise,
          totalPaise: snapshot.totalPaise,
          lineItems: snapshotLineItems(snapshot) as never,
          placeOfSupply: snapshot.placeOfSupply, sacCode: snapshot.sacCode,
        };
        snapshotFrozenAtCreate = false;
      }
      if (!(await this.db.updateInvoice(tx, tenantId, id, inv.version, patch)))
        throw conflict("Stale version: invoice changed concurrently, reload and retry", "STALE_VERSION");
      await this.db.appendAudit(tx, actor, "invoice.issued", {
        tenantId, targetType: "Invoice", targetId: id,
        detail: { taxSnapshot: TAX_SNAPSHOT_KIND, snapshotFrozenAtCreate },
      });
      return (await this.db.findInvoice(tx, tenantId, id))!;
    });
  }
}
