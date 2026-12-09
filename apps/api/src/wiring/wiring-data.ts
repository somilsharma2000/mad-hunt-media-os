// R27-B data port for wiring R26 pure logic. The Prisma implementation is
// the ONLY runtime data source (DB truth, scoped tx, fail-closed when
// DATABASE_URL is absent). Tests inject a fake port; no seed/demo rows are
// ever served from here. Read-mostly: the two creates (competitor
// observation, claim draft) persist only after the pure gate passes in
// pure-logic.service.ts. Nothing here settles money, sends messages, or
// transitions invoice/claim state.
import type { Prisma } from "@agency-os/db";
import type { NotificationCategory } from "@agency-os/shared";
import { AuditService } from "../audit/audit.service";
import { hasTenantContext } from "../tenancy/tenant-context";
// STALE_CLIENT_ADAPTER (F-368): WiringTx is the schema-true delegate
// surface the stale generated client cannot type yet; see adapter.
import { wiringTx, type ClaimWiringRow, type WiringTx } from "../domain/stale-client-adapter";
import { withScopedTx, withSystemScope } from "../tenancy/tenant.prisma";
import type { RecordedPayment } from "../finance/reconciliation";
import type { CostLike, RetainerInvoiceLike, RetainerLike } from "../finance/retainer-economics";
import type { DunningInvoice } from "../jobs/dunning-runner";
import { COMPETITOR_SOURCES, type CompetitorLike, type CompetitorSource, type ObservationLike } from "../craft/competitor";
import type { ClaimInput } from "../craft/claims";

export interface RecipientRow {
  id: string; role: string; tenantId: string | null;
  isActive: boolean; suspendedAt: Date | null; offboardedAt: Date | null;
  deactivatedAt: Date | null;
  assignedTenantIds: string[];
  preferences: { category: string; channel: string; enabled: boolean }[];
  /** Taxonomy dedupe keys already recorded today (IST) for this subject. */
  existingDedupeKeys: string[];
}
export interface ClaimRow extends ClaimInput { id: string; status: string }
export interface ConnectionRow { type: string; state: string; lastSyncAt: Date | null }
export interface ReconciliationRunRow {
  kind: string; leftValuePaise: bigint | null; rightValuePaise: bigint | null;
  thresholdPct: number; status: string;
}

export interface WiringDataPort {
  recordedPayments(windowFrom: string, windowTo: string): Promise<RecordedPayment[]>;
  retainer(retainerId: string): Promise<{ retainer: RetainerLike; invoices: RetainerInvoiceLike[] } | null>;
  /** R28-B: every ACTIVE retainer + its invoices, for the catch-up scan job. */
  activeRetainers(): Promise<{ retainer: RetainerLike; invoices: RetainerInvoiceLike[] }[]>;
  costs(tenantId: string, from: string, to: string): Promise<CostLike[]>;
  dunningInvoices(now: Date): Promise<DunningInvoice[]>;
  recipient(recipientId: string, category: NotificationCategory, subjectId: string, now: Date): Promise<RecipientRow | null>;
  competitors(tenantId: string): Promise<{ competitor: CompetitorLike; observations: ObservationLike[] }[]>;
  createCompetitorObservation(input: {
    tenantId: string; competitorId: string; source: string; sourceLabel: string;
    observedAt: Date; summary: string; pricePaise: number | null;
    offerText: string | null; clientVisible: boolean; expiresAt: Date | null;
    observedById: string;
  }): Promise<{ id: string } | null>; // null = competitor not in tenant (opaque)
  claims(tenantId: string): Promise<ClaimRow[]>;
  claim(tenantId: string, claimId: string): Promise<ClaimRow | null>;
  createClaim(input: ClaimInput & { makerId: string }): Promise<{ id: string; status: string }>;
  userExists(userId: string): Promise<boolean>;
  connections(tenantId: string): Promise<ConnectionRow[]>;
  latestReconciliationRun(tenantId: string, kind: string): Promise<ReconciliationRunRow | null>;
}

const PAGE = 500;
/** Cursor-page ALL rows; no silent first-N cap on money/recipient reads. */
async function pageAll<T extends { id: string }>(
  fetchPage: (cursorId: string | undefined, take: number) => Promise<T[]>,
): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  for (;;) {
    const rows = await fetchPage(cursor, PAGE);
    out.push(...rows);
    if (rows.length < PAGE) return out;
    cursor = rows[rows.length - 1].id;
  }
}
const pageArgs = (cursor: string | undefined) => ({
  orderBy: { id: "asc" as const }, take: PAGE,
  ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
});

/** Request path => scoped tx (tenant asserted); cron/no-context => system
 *  scope, which itself refuses while a request context is installed. */
function run<T>(tenantId: string | null, fn: (tx: WiringTx) => Promise<T>): Promise<T> {
  return hasTenantContext()
    ? withScopedTx(tenantId, (tx) => fn(wiringTx(tx)))
    : withSystemScope((tx) => fn(wiringTx(tx)));
}

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
/** periodKey is not a column; it is recoverable only from the creation
 *  idempotency key the catch-up plan itself mints. Anything else = null
 *  (cannot prove the period is billed — pure logic then re-plans it and
 *  the finance service's idempotency key makes creation a no-op). */
const periodKeyOf = (idempotencyKey: string | null): string | null => {
  if (!idempotencyKey) return null;
  if (idempotencyKey.startsWith("retainer-invoice:"))
    return idempotencyKey.slice("retainer-invoice:".length);
  // Legacy generator format "retainer:<id>:<periodKey>" (pre R37-C):
  // periodKey may itself carry the "<id>:" prefix.
  if (idempotencyKey.startsWith("retainer:")) {
    const rest = idempotencyKey.slice("retainer:".length);
    const sep = rest.indexOf(":");
    if (sep > 0) {
      const id = rest.slice(0, sep), period = rest.slice(sep + 1);
      return period.startsWith(`${id}:`) ? period : `${id}:${period}`;
    }
  }
  return null;
};

export class PrismaWiringData implements WiringDataPort {
  // R37-B (R36-D F-D5): the two creates below append audit in the same
  // tx. They are request-actor mutations; with no tenant context
  // logInTx throws and the create rolls back (fail-closed — no
  // unaudited claim/observation rows, no fake system actor).
  constructor(
    private readonly audit: Pick<AuditService, "logInTx"> = new AuditService(),
  ) {}

  async recordedPayments(windowFrom: string, windowTo: string): Promise<RecordedPayment[]> {
    return run(null, async (tx) => {
      const rows = await pageAll((cursor) => tx.payment.findMany({
        where: { capturedAt: { gte: new Date(windowFrom), lte: new Date(windowTo) } },
        select: { id: true, providerPaymentId: true, invoiceId: true, tenantId: true,
          amountPaise: true, currency: true, status: true, refundedPaise: true },
        ...pageArgs(cursor),
      }));
      return rows.map((r) => ({
        providerPaymentId: r.providerPaymentId, invoiceId: r.invoiceId,
        tenantId: r.tenantId, amountPaise: r.amountPaise, currency: r.currency,
        status: r.status, refundedPaise: r.refundedPaise,
      }));
    });
  }

  async retainer(retainerId: string) {
    return run(null, async (tx) => {
      const r = await tx.retainer.findUnique({ where: { id: retainerId } });
      if (!r) return null;
      const invoices = await pageAll((cursor) => tx.invoice.findMany({
        where: { retainerId },
        select: { id: true, retainerId: true, idempotencyKey: true, status: true,
          totalPaise: true, dueDate: true },
        ...pageArgs(cursor),
      }));
      return {
        retainer: {
          id: r.id, tenantId: r.tenantId, amountPaise: r.amountPaise,
          billingCycle: r.billingCycle, status: r.status,
          startDate: r.startDate.toISOString(), endDate: iso(r.endDate),
          nextInvoiceAt: iso(r.nextInvoiceAt),
          // R38-B persisted terms (cast until prisma regen in-tree).
          contractedHoursPerCycle: (r as { contractedHoursPerCycle?: number | null }).contractedHoursPerCycle ?? null,
          rolloverCarryUnused: (r as { rolloverCarryUnused?: boolean | null }).rolloverCarryUnused ?? null,
          rolloverCapPaise: (r as { rolloverCapPaise?: number | null }).rolloverCapPaise ?? null,
          rolloverExpiresAfterCycles: (r as { rolloverExpiresAfterCycles?: number | null }).rolloverExpiresAfterCycles ?? null,
        } as RetainerLike,
        invoices: invoices.map((i) => ({
          retainerId: i.retainerId, periodKey: periodKeyOf(i.idempotencyKey),
          status: i.status, totalPaise: i.totalPaise, dueDate: i.dueDate.toISOString(),
        })),
      };
    });
  }

  async activeRetainers() {
    return run(null, async (tx) => {
      const retainers = await pageAll((cursor) => tx.retainer.findMany({
        where: { status: "ACTIVE" }, ...pageArgs(cursor),
      }));
      const out: { retainer: RetainerLike; invoices: RetainerInvoiceLike[] }[] = [];
      for (const r of retainers) {
        const invoices = await pageAll((cursor) => tx.invoice.findMany({
          where: { retainerId: r.id },
          select: { id: true, retainerId: true, idempotencyKey: true, status: true,
            totalPaise: true, dueDate: true },
          ...pageArgs(cursor),
        }));
        out.push({
          retainer: {
            id: r.id, tenantId: r.tenantId, amountPaise: r.amountPaise,
            billingCycle: r.billingCycle, status: r.status,
            startDate: r.startDate.toISOString(), endDate: iso(r.endDate),
            nextInvoiceAt: iso(r.nextInvoiceAt),
            contractedHoursPerCycle: (r as { contractedHoursPerCycle?: number | null }).contractedHoursPerCycle ?? null,
            rolloverCarryUnused: (r as { rolloverCarryUnused?: boolean | null }).rolloverCarryUnused ?? null,
            rolloverCapPaise: (r as { rolloverCapPaise?: number | null }).rolloverCapPaise ?? null,
            rolloverExpiresAfterCycles: (r as { rolloverExpiresAfterCycles?: number | null }).rolloverExpiresAfterCycles ?? null,
          } as RetainerLike,
          invoices: invoices.map((i) => ({
            retainerId: i.retainerId, periodKey: periodKeyOf(i.idempotencyKey),
            status: i.status, totalPaise: i.totalPaise, dueDate: i.dueDate.toISOString(),
          })),
        });
      }
      return out;
    });
  }

  async costs(tenantId: string, from: string, to: string): Promise<CostLike[]> {
    return run(tenantId, async (tx) => {
      const rows = await pageAll((cursor) => tx.costEntry.findMany({
        where: { tenantId, incurredAt: { gte: new Date(from), lte: new Date(to) } },
        select: { id: true, tenantId: true, amountPaise: true, incurredAt: true },
        ...pageArgs(cursor),
      }));
      return rows.map((c) => ({
        tenantId: c.tenantId, amountPaise: c.amountPaise,
        incurredAt: c.incurredAt.toISOString(),
      }));
    });
  }

  async dunningInvoices(now: Date): Promise<DunningInvoice[]> {
    return run(null, async (tx) => {
      const invoices = await pageAll((cursor) => tx.invoice.findMany({
        where: { status: { notIn: ["PAID", "VOID", "DRAFT"] }, dueDate: { lte: now } },
        select: { id: true, tenantId: true, status: true, dueDate: true, totalPaise: true,
          payments: { select: { amountPaise: true, refundedPaise: true, status: true } },
          dunningEvents: { select: { day: true } } },
        ...pageArgs(cursor),
      }));
      // Balance convention matches db-lifecycle-finance financeSummary:
      // total - net captured (REFUNDED nets 0). Credit notes are not
      // subtracted there either; changing that is a finance-core decision.
      return invoices.map((inv) => {
        const netPaid = inv.payments.reduce((s, p) =>
          s + (p.status === "CAPTURED" || p.status === "PARTIALLY_REFUNDED"
            ? p.amountPaise - (p.refundedPaise ?? 0) : 0), 0);
        return {
          id: inv.id, tenantId: inv.tenantId, status: inv.status,
          dueDate: inv.dueDate.toISOString(),
          balancePaise: Math.max(0, inv.totalPaise - netPaid),
          sentDunningDays: inv.dunningEvents.map((d) => d.day),
        };
      });
    });
  }

  async recipient(recipientId: string, category: NotificationCategory, subjectId: string, now: Date) {
    return run(null, async (tx) => {
      const u = await tx.user.findUnique({
        where: { id: recipientId },
        include: {
          notificationPreferences: true,
          clientAssignments: { where: { unassignedAt: null }, select: { tenantId: true } },
        },
      });
      if (!u) return null;
      // IST day start in UTC (IST = UTC+5:30, no DST).
      const ist = new Date(now.getTime() + 5.5 * 3_600_000);
      const dayStartUtc = new Date(Date.UTC(
        ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - 5.5 * 3_600_000);
      const todays = await tx.notification.findMany({
        where: { userId: recipientId, category, subjectId, createdAt: { gte: dayStartUtc } },
        select: { channel: true },
      });
      const istDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
      return {
        id: u.id, role: u.role, tenantId: u.tenantId, isActive: u.isActive,
        suspendedAt: u.suspendedAt, offboardedAt: u.offboardedAt,
        deactivatedAt: u.deactivatedAt,
        assignedTenantIds: u.clientAssignments.map((a) => a.tenantId),
        preferences: u.notificationPreferences.map((p) => ({
          category: p.category, channel: p.channel, enabled: p.enabled,
        })),
        existingDedupeKeys: todays.map(
          (n) => `${category}:${subjectId}:${recipientId}:${n.channel}:${istDay}`),
      } as RecipientRow;
    });
  }

  async competitors(tenantId: string) {
    return run(tenantId, async (tx) => {
      const rows = await pageAll((cursor) => tx.competitor.findMany({
        where: { tenantId }, include: { observations: true }, ...pageArgs(cursor),
      }));
      return rows.map((c) => ({
        competitor: {
          id: c.id, name: c.name, websiteUrl: c.websiteUrl,
          locationLabel: c.locationLabel, internalNotes: c.internalNotes,
          clientVisible: c.clientVisible,
        } as CompetitorLike,
        observations: c.observations.map((o) => ({
          id: o.id, source: o.source, sourceLabel: o.sourceLabel,
          observedAt: o.observedAt, summary: o.summary, pricePaise: o.pricePaise,
          offerText: o.offerText, clientVisible: o.clientVisible,
          expiresAt: o.expiresAt, observedById: o.observedById,
        })) as ObservationLike[],
      }));
    });
  }

  async createCompetitorObservation(input: Parameters<WiringDataPort["createCompetitorObservation"]>[0]) {
    // Port input is unvalidated string; the pure gate checks it, and
    // this layer refuses anything else instead of casting to the enum.
    if (!(COMPETITOR_SOURCES as readonly string[]).includes(input.source))
      throw new Error(`DENIED — competitor observation source "${input.source}" is not a manual source.`);
    const source = input.source as CompetitorSource;
    return run(input.tenantId, async (tx) => {
      const parent = await tx.competitor.findFirst({
        where: { id: input.competitorId, tenantId: input.tenantId }, select: { id: true },
      });
      if (!parent) return null;
      const row = await tx.competitorObservation.create({ data: { ...input, source } });
      await this.audit.logInTx(
        tx as unknown as Prisma.TransactionClient,
        "craft.competitor-observations.create", {
          tenantId: input.tenantId, targetType: "competitor-observations",
          targetId: row.id, detail: { competitorId: input.competitorId, source },
        });
      return { id: row.id };
    });
  }

  private claimRow(c: ClaimWiringRow): ClaimRow {
    return {
      id: c.id, tenantId: c.tenantId, claimType: c.claimType, claimText: c.claimText,
      evidenceUrl: c.evidenceUrl, evidenceNote: c.evidenceNote,
      disclaimer: c.disclaimer, validFrom: c.validFrom, expiresAt: c.expiresAt,
      makerId: c.makerId, ownerId: c.ownerId, secondReviewerId: c.secondReviewerId,
      status: c.status,
    };
  }
  async claims(tenantId: string): Promise<ClaimRow[]> {
    return run(tenantId, async (tx) => {
      const rows = await pageAll((cursor) => tx.claim.findMany({
        where: { tenantId }, ...pageArgs(cursor),
      }));
      return rows.map((c) => this.claimRow(c));
    });
  }
  async claim(tenantId: string, claimId: string): Promise<ClaimRow | null> {
    return run(tenantId, async (tx) => {
      const c = await tx.claim.findFirst({ where: { id: claimId, tenantId } });
      return c ? this.claimRow(c) : null;
    });
  }
  async createClaim(input: ClaimInput & { makerId: string }) {
    return run(input.tenantId, async (tx) => {
      const row = await tx.claim.create({
        data: {
          tenantId: input.tenantId, claimType: input.claimType,
          claimText: input.claimText, evidenceUrl: input.evidenceUrl ?? null,
          evidenceNote: input.evidenceNote ?? null,
          disclaimer: input.disclaimer ?? null, validFrom: input.validFrom ?? null,
          expiresAt: input.expiresAt, makerId: input.makerId,
          ownerId: input.ownerId ?? null,
          secondReviewerId: input.secondReviewerId ?? null,
          status: "DRAFT", // creation NEVER approves; gate is checked separately
        },
      });
      await this.audit.logInTx(
        tx as unknown as Prisma.TransactionClient, "craft.claims.create", {
          tenantId: input.tenantId, targetType: "claims", targetId: row.id,
          detail: { claimType: input.claimType, status: "DRAFT" },
        });
      return { id: row.id, status: row.status as string };
    });
  }
  async userExists(userId: string): Promise<boolean> {
    return run(null, async (tx) =>
      Boolean(await tx.user.findUnique({ where: { id: userId }, select: { id: true } })));
  }
  async connections(tenantId: string): Promise<ConnectionRow[]> {
    return run(tenantId, async (tx) => {
      const rows = await pageAll((cursor) => tx.connection.findMany({
        where: { tenantId },
        select: { id: true, type: true, state: true, lastSyncAt: true },
        ...pageArgs(cursor),
      }));
      return rows.map((r) => ({ type: r.type, state: r.state, lastSyncAt: r.lastSyncAt }));
    });
  }
  async latestReconciliationRun(tenantId: string, kind: string) {
    return run(tenantId, async (tx) => {
      const r = await tx.reconciliationRun.findFirst({
        where: { tenantId, kind: kind as never },
        orderBy: { periodStart: "desc" },
      });
      if (!r) return null;
      return {
        kind: r.kind, leftValuePaise: r.leftValuePaise,
        rightValuePaise: r.rightValuePaise,
        thresholdPct: Number(r.thresholdPct), status: r.status,
      } as ReconciliationRunRow;
    });
  }
}
