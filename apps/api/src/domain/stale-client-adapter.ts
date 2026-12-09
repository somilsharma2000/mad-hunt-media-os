// R32-C — F-368 RETIRED. This file was the stale-generated-client
// adapter: raw SQL emulating PaymentRefund / InvoiceSequence /
// Payment.refundedPaise / Report.publishedSnapshot* because the
// generated client predated those models. Removal gate, all steps now
// met: (1) prisma validate+generate pass (R30, re-proven R32-C) and the
// client exposes paymentRefund + invoiceSequence; (2) migrate-diff
// migrations->schema is EMPTY on a PGlite shadow (R32-C composite-FK
// schema encoding — it no longer proposes dropping the 24 composite
// tenant FKs); (3) every staleness raw path replaced by tenant-pinned
// delegate calls in db-workflow-repository.ts; (4) gated/fake suites
// re-run (see run32-c report). Deleted raw helpers:
// refundedPaiseByPaymentId, updatePaymentRefundedOcc,
// allocateInvoiceSequenceRaw, findPaymentRefundRaw,
// insertPaymentRefundRaw, updateReportPublishedOcc.
//
// What remains here is NOT staleness: the three RLS-shape raw calls
// below (advisory audit lock, SECURITY DEFINER chain head, SECURITY
// DEFINER tax-profile existence) have no delegate equivalent and stay
// by design, plus the shared audit-chain append path (F-371), the
// real-DB-vs-fake tx detector those paths need, and the wiring
// structural types (retire with wiring-data.ts, outside R32-C scope).
// Filename kept: auth/audit/wiring import appendAuditChain/WiringTx
// from here; renaming is a coordinated follow-up, not a silent break.
import type { InvoiceSequence, PaymentRefund, Prisma } from "@agency-os/db";
import type { ClaimType } from "../craft/claims";
import { conflict } from "./errors";

/** Generated row types (were structural copies under F-368). */
export type PaymentRefundRow = PaymentRefund;
export type InvoiceSequenceRow = InvoiceSequence;

/** Raw-SQL surface of a real Prisma transaction client. Fake txs in
 *  unit tests do not expose it, which is exactly how real-DB-only
 *  RLS-shape paths are gated. All values are bound parameters, never
 *  interpolated. */
export interface RawTx {
  $queryRawUnsafe(sql: string, ...params: unknown[]): Promise<unknown>;
  $executeRawUnsafe(sql: string, ...params: unknown[]): Promise<number>;
}

export interface ClientDetection {
  /** "real-db" = raw SQL available (real Prisma tx); "fake" = unit-test
   *  delegate double with no raw surface. */
  kind: "real-db" | "fake";
  raw: RawTx | null;
}

export function detectClient(tx: object): ClientDetection {
  const t = tx as Record<string, unknown>;
  const raw: RawTx | null =
    typeof t.$queryRawUnsafe === "function" && typeof t.$executeRawUnsafe === "function"
      ? (tx as unknown as RawTx)
      : null;
  return { kind: raw ? "real-db" : "fake", raw };
}

/** True when tx carries a usable delegate (real client or complete
 *  fake). Money paths check this BEFORE mutating so an incomplete
 *  fake fails closed instead of half-applying (no rollback there). */
export function delegatePresent(tx: object, name: string): boolean {
  const d = (tx as Record<string, unknown>)[name];
  return d !== null && typeof d === "object";
}

/** Fail-closed error for a path that cannot run correctly on this tx
 *  (incomplete fake missing a delegate). Never silently degrade
 *  money/audit correctness. Code kept as STALE_CLIENT_UNAVAILABLE for
 *  API compatibility; the client is no longer stale (F-368 retired). */
export function staleClientUnavailable(what: string): never {
  throw conflict(
    `${what} is unavailable: transaction is missing the required Prisma delegate; refusing to degrade silently`,
    "STALE_CLIENT_UNAVAILABLE",
  );
}

/** Unique-violation detection across Prisma (P2002), raw pg (23505)
 *  and fake doubles. `needle`, when given, must also appear in the
 *  error code/message/meta so unrelated unique failures still throw. */
export function isUniqueConflict(err: unknown, needle?: string): boolean {
  if (err === null || typeof err !== "object") return false;
  const e = err as { code?: unknown; message?: unknown; meta?: unknown };
  const code = typeof e.code === "string" ? e.code : "";
  const haystack = `${code} ${typeof e.message === "string" ? e.message : ""} ${
    e.meta !== undefined ? JSON.stringify(e.meta) : ""
  }`;
  const unique = code === "P2002" || code === "23505" || /unique/i.test(haystack);
  if (!unique) return false;
  return needle === undefined || haystack.includes(needle);
}

// ---- RLS-shape raw SQL (kept by design, not staleness) ----
// The only $queryRawUnsafe call sites in apps/api/src/domain.
// Callers get typed inputs/outputs and cannot open-code new raw SQL.
// All values are bound parameters; no identifier interpolation.

/** Audit chain serialisation lock (F-371): transaction-scoped, held
 *  to commit/rollback, so a concurrent appender re-reads the tip only
 *  after this tx lands. MUST run in the same tx as the tip read +
 *  insert (appendAuditChain below is the only caller).
 *  ::text cast is load-bearing: pg_advisory_xact_lock returns void,
 *  which Prisma $queryRawUnsafe cannot deserialize ("Failed to
 *  deserialize column of type 'void'") — the Run19 lock had never
 *  run through Prisma and failed every append on a real DB until
 *  the Run20 gated PGlite run caught it. */
export async function lockAuditChain(raw: RawTx): Promise<void> {
  await raw.$queryRawUnsafe(
    "SELECT pg_advisory_xact_lock(hashtext($1))::text AS locked",
    "agency-os:audit-chain");
}

/** GLOBAL chain tip via SECURITY DEFINER app_audit_chain_head()
 *  (Run21 migration 20261209030000, F-371). Pre-Run21 this was the
 *  tip anti-join over RLS-VISIBLE rows: SA/Auditor saw the global
 *  tip, Admin/non-SA saw only own-authored rows and forked the
 *  chain per actor. The function returns only the tip hash, gates
 *  on the same GUC actor AuditLog_insert requires, and RAISES if
 *  its owner cannot bypass RLS (a NOBYPASSRLS owner would silently
 *  return the visible tip and re-fork). No fallback to the old
 *  anti-join: if the migration is not applied, appends fail closed
 *  (undefined function) instead of forking — apply the migration
 *  before deploying code that calls this. Pre-existing fork rows
 *  are NOT repaired (see migration header); the function picks the
 *  deterministic latest tip and orphans stay orphaned. A malformed
 *  result (non-string head, missing row) also fails closed rather
 *  than resetting to genesis. */
export async function auditChainTipRaw(raw: RawTx): Promise<string | null> {
  const rows = await raw.$queryRawUnsafe(
    "SELECT app_audit_chain_head() AS head",
  ) as Array<{ head: string | null }>;
  const head = rows[0]?.head;
  if (head === null) return null;
  if (typeof head !== "string" || head === "")
    throw new Error("app_audit_chain_head returned a malformed head; refusing to append audit entry");
  return head;
}

/** Boolean existence helper (RLS-shape): Admin cannot SELECT
 *  TaxProfile (zero-money law); the SECURITY DEFINER function returns
 *  only true/false to legitimate gate actors. */
export async function taxProfilePresent(raw: RawTx, tenantId: string): Promise<boolean> {
  const rows = await raw.$queryRawUnsafe(
    "SELECT app_tax_profile_present($1) AS present", tenantId,
  ) as Array<{ present: boolean }>;
  return rows[0]?.present === true;
}

// ---- audit hash-chain serialisation (F-371) ----

/** In-process mutex for the FAKE audit path only. Real-DB appends
 *  serialise on pg_advisory_xact_lock inside the transaction (cross-
 *  process, released at commit/rollback); holding this mutex across a
 *  real tx would deadlock against that lock when one tx appends twice
 *  while another waits, so the two mechanisms never mix. Module-level
 *  on purpose: services may hold different repository instances over
 *  the same fake tables. */
let fakeAuditChain: Promise<unknown> = Promise.resolve();
export function withFakeAuditMutex<T>(fn: () => Promise<T>): Promise<T> {
  const run = fakeAuditChain.then(fn, fn);
  fakeAuditChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export interface AuditChainRow {
  entryHash: string | null;
  prevHash: string | null;
  createdAt?: Date | string | null;
}

/** Chain tip = a visible entry whose entryHash no visible entry
 *  points back to as prevHash. This replaces ORDER BY createdAt DESC
 *  head selection, which reused prevHash in sequential traffic
 *  (F-371): Postgres now() is transaction-start time, so rows from
 *  one tx tie on createdAt and the "latest" pick was arbitrary.
 *  With a pre-existing fork (multiple tips) the latest-created tip
 *  wins deterministically (entryHash tie-break); orphaned tips are
 *  NOT repaired here — that needs a migration/backfill decision. */
export function auditChainTip(rows: readonly AuditChainRow[]): string | null {
  const referenced = new Set<string>();
  for (const r of rows) if (r.prevHash) referenced.add(r.prevHash);
  const tips = rows.filter(
    (r): r is AuditChainRow & { entryHash: string } =>
      typeof r.entryHash === "string" && r.entryHash !== "" && !referenced.has(r.entryHash),
  );
  if (tips.length === 0) return null;
  const stamp = (r: AuditChainRow): number => {
    const t = r.createdAt instanceof Date ? r.createdAt.getTime()
      : typeof r.createdAt === "string" ? Date.parse(r.createdAt) : NaN;
    return Number.isNaN(t) ? 0 : t;
  };
  tips.sort((a, b) => stamp(b) - stamp(a) || b.entryHash.localeCompare(a.entryHash));
  return tips[0].entryHash;
}

/** Structural auditLog delegate surface used by appendAuditChain.
 *  findMany is the tip source on fakes; findFirst serves the eventId
 *  pre-check and, on incomplete fakes without findMany, a chain-walk
 *  tip (follow prevHash links from genesis — never ORDER BY
 *  createdAt head selection, which reused prevHash on timestamp ties). */
interface AuditLogDelegate {
  findMany?: (args: {
    orderBy: { createdAt: "asc" };
    select: { entryHash: true; prevHash: true; createdAt: true };
  }) => Promise<AuditChainRow[]>;
  findFirst?: (args: {
    where: Record<string, unknown>;
    orderBy?: { createdAt: "asc" };
    select?: { entryHash: true };
  }) => Promise<{ entryHash: string | null } | null>;
}

async function fakeChainTip(delegate: AuditLogDelegate): Promise<string | null> {
  if (typeof delegate.findMany === "function") {
    const rows = await delegate.findMany({
      orderBy: { createdAt: "asc" },
      select: { entryHash: true, prevHash: true, createdAt: true },
    });
    return auditChainTip(rows);
  }
  if (typeof delegate.findFirst !== "function")
    return staleClientUnavailable("Audit chain tip read");
  // Incomplete fake (no findMany): walk prevHash links. A where-blind
  // fake returns null/genesis exactly as the pre-Run20 head read did;
  // a real tx never reaches here (raw surface always present).
  let tip: string | null = null;
  const seen = new Set<string>();
  for (;;) {
    const child: { entryHash: string | null } | null = await delegate.findFirst({
      where: { prevHash: tip }, orderBy: { createdAt: "asc" },
      select: { entryHash: true },
    });
    if (!child?.entryHash || seen.has(child.entryHash)) return tip;
    seen.add(child.entryHash);
    tip = child.entryHash;
  }
}

/** THE audit append path (F-371, Run20): repository appendAudit and
 *  AuditService both route here so no writer open-codes its own head
 *  selection. Lock + tip + insert run in the CALLER's transaction —
 *  pass the mutation's tx for same-tx audit; a standalone caller must
 *  open one tx around this call (AuditService.log does).
 *  Real DB: advisory xact lock, then tip anti-join, fail-closed reads
 *  (a failed head read throws — it NEVER resets to genesis; the
 *  pre-Run20 AuditService .catch(() => null) did exactly that).
 *  Fake: module mutex + tip selection + ≤3 retry on entryHash unique
 *  conflict (a unique violation aborts a real PG tx, so retry inside
 *  one is impossible there; the advisory lock is the fix).
 *  eventId: pre-checked under the lock/mutex so a visible replay is
 *  a no-op duplicate instead of a tx-aborting unique violation. An
 *  invisible replay (different actor, RLS) or a writer that bypasses
 *  this helper can still hit the eventId unique constraint — that
 *  error propagates and aborts the caller's tx; standalone callers
 *  catch it OUTSIDE their tx (AuditService.log does).
 *  Real DB tip is the GLOBAL head for every role (Run21
 *  app_audit_chain_head — see auditChainTipRaw); the FAKE path still
 *  selects over delegate-visible rows, so fake tests model RLS
 *  visibility, not the definer function. */
export async function appendAuditChain<E>(
  tx: object,
  build: (prevHash: string | null) => E,
  create: (entry: E) => Promise<void>,
  opts: { eventId?: string | null } = {},
): Promise<{ duplicate: boolean; prevHash: string | null }> {
  const delegate = (tx as { auditLog?: AuditLogDelegate }).auditLog;
  const alreadyAppended = async (): Promise<boolean> => {
    if (!opts.eventId || typeof delegate?.findFirst !== "function") return false;
    const existing = await delegate.findFirst({
      where: { eventId: opts.eventId }, select: { entryHash: true },
    });
    return existing !== null;
  };
  const { raw } = detectClient(tx);
  if (raw) {
    await lockAuditChain(raw);
    if (await alreadyAppended()) return { duplicate: true, prevHash: null };
    const prevHash = await auditChainTipRaw(raw);
    await create(build(prevHash));
    return { duplicate: false, prevHash };
  }
  if (!delegate) return staleClientUnavailable("Audit append");
  return withFakeAuditMutex(async () => {
    for (let attempt = 1; ; attempt += 1) {
      if (await alreadyAppended()) return { duplicate: true, prevHash: null };
      const prevHash = await fakeChainTip(delegate);
      try {
        await create(build(prevHash));
        return { duplicate: false, prevHash };
      } catch (err) {
        if (attempt >= 3 || !isUniqueConflict(err, "entryHash")) throw err;
      }
    }
  });
}

// ---- wiring data-port delegate surface (R29-B lint) ----
// PrismaWiringData (src/wiring/wiring-data.ts) was typed `tx: any`
// because the then-stale generated client had no competitor /
// competitorObservation / claim / reconciliationRun delegates.
// F-368 is retired and the regenerated client has them, so this
// structural surface is now redundant — but wiring-data.ts is
// outside R32-C ownership, so it stays until that file switches
// back to plain Prisma.TransactionClient (coordinated follow-up).
export interface PaymentWiringRow {
  id: string; providerPaymentId: string | null; invoiceId: string;
  tenantId: string; amountPaise: number; currency: string;
  status: string; refundedPaise: number;
}
export interface RetainerInvoiceWiringRow {
  id: string; retainerId: string | null; idempotencyKey: string | null;
  status: string; totalPaise: number; dueDate: Date;
}
export interface DunningInvoiceWiringRow {
  id: string; tenantId: string; status: string; dueDate: Date;
  totalPaise: number;
  payments: { amountPaise: number; refundedPaise: number; status: string }[];
  dunningEvents: { day: number }[];
}
export interface CompetitorWiringRow {
  id: string; name: string; websiteUrl: string | null;
  locationLabel: string | null; internalNotes: string | null;
  clientVisible: boolean;
  observations: {
    id: string; source: string; sourceLabel: string; observedAt: Date;
    summary: string; pricePaise: number | null; offerText: string | null;
    clientVisible: boolean; expiresAt: Date | null;
    observedById: string | null;
  }[];
}
export interface ClaimWiringRow {
  id: string; tenantId: string; claimType: ClaimType; claimText: string;
  evidenceUrl: string | null; evidenceNote: string | null;
  disclaimer: string | null; validFrom: Date | null; expiresAt: Date;
  makerId: string; ownerId: string | null;
  secondReviewerId: string | null; status: string;
}
export interface ReconciliationRunWiringRow {
  kind: string; leftValuePaise: bigint | null;
  rightValuePaise: bigint | null; thresholdPct: unknown; status: string;
}

/** Transaction client with the wiring delegates
 *  replaced by their schema-true structural surface. Every other
 *  delegate keeps its generated type. */
export type WiringTx = Omit<
  Prisma.TransactionClient,
  "payment" | "invoice" | "competitor" | "competitorObservation"
  | "claim" | "reconciliationRun"
> & {
  payment: {
    findMany(args: Record<string, unknown>): Promise<PaymentWiringRow[]>;
  };
  invoice: {
    findMany(args: {
      where: { retainerId: string };
      select: Record<string, unknown>;
      orderBy: { id: "asc" }; take: number;
      cursor?: { id: string }; skip?: number;
    }): Promise<RetainerInvoiceWiringRow[]>;
    findMany(args: {
      where: { status: { notIn: string[] }; dueDate: { lte: Date } };
      select: Record<string, unknown>;
      orderBy: { id: "asc" }; take: number;
      cursor?: { id: string }; skip?: number;
    }): Promise<DunningInvoiceWiringRow[]>;
  };
  competitor: {
    findMany(args: Record<string, unknown>): Promise<CompetitorWiringRow[]>;
    findFirst(args: {
      where: { id: string; tenantId: string }; select: { id: true };
    }): Promise<{ id: string } | null>;
  };
  competitorObservation: {
    create(args: { data: Record<string, unknown> }): Promise<{ id: string }>;
  };
  claim: {
    findMany(args: Record<string, unknown>): Promise<ClaimWiringRow[]>;
    findFirst(args: {
      where: { id: string; tenantId: string };
    }): Promise<ClaimWiringRow | null>;
    create(args: {
      data: Record<string, unknown>;
    }): Promise<{ id: string; status: string }>;
  };
  reconciliationRun: {
    findFirst(args: {
      where: { tenantId: string; kind: string };
      orderBy: { periodStart: "desc" };
    }): Promise<ReconciliationRunWiringRow | null>;
  };
};

/** The one cast from generated tx to WiringTx. */
export function wiringTx(tx: Prisma.TransactionClient): WiringTx {
  return tx as unknown as WiringTx;
}
