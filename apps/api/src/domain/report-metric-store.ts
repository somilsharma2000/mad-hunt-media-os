// R26 RETIRED AS RUNTIME TRUTH: pure logic / test fixture only.
// Canonical runtime path is the DB service named in run26/a-one-truth
// docs; nothing in app.module/domain.module wires this store.
// Run16 Worker E — report/metric store skeleton, LOCAL DUMMY in-memory only.
// OA6-01/02/04/06/12 fixes at logic level: metrics live in an immutable
// snapshot store (revision = new row, never overwrite), report sections carry
// enforced source/attribution/freshness labels, verdict+bad-news need
// substance, maker != approver, publish freezes a snapshot, client reads
// PUBLISHED own-tenant only. No sync engine, no PDF, no real metrics here.
import { createHash } from "node:crypto";
import {
  REPORT_TRANSITIONS, type ReportSectionKind, type ReportStatus, type Role,
} from "@agency-os/shared";
import { conflict, forbidden, notFoundOpaque, validation } from "./errors";

export interface ReportActor { id: string; role: Role; tenantId?: string | null; assignedTenantIds?: readonly string[] }
export interface MetricSnapshotRecord {
  id: string; tenantId: string; platform: string; metric: string; date: string;
  value: number; dimensions: Record<string, string>; dimensionsHash: string;
  attributionWindow?: string; sourceUpdatedAt?: string; ingestedAt: string;
  revisionOfId?: string; isCurrent: boolean;
}
export interface ReportSectionRecord {
  kind: ReportSectionKind; title: string; body: string; sortOrder: number;
  source?: string; attributionWindow?: string; lastSyncAt?: string;
}
export interface ReportRecord {
  id: string; tenantId: string; title: string; status: ReportStatus;
  periodStart: string; periodEnd: string; timezone: string; currency: string;
  sections: ReportSectionRecord[]; verdict?: string; badNews?: string;
  mismatchNote?: string; makerId: string; approvedById?: string;
  publishedAt?: string; publishedSnapshot?: Readonly<ReportRecord>;
  supersedesId?: string; revision: number;
}
const clone = <T>(v: T): T => structuredClone(v);
const stable = (v: Record<string, string>): string =>
  JSON.stringify(Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))));
export const dimensionsHash = (d: Record<string, string>): string =>
  createHash("sha256").update(stable(d)).digest("hex");

export class MetricStore {
  readonly kind = "LOCAL_DUMMY_IN_MEMORY" as const;
  private rows: MetricSnapshotRecord[] = [];
  private counter = 0;
  constructor(private readonly now: () => Date = () => new Date()) {}

  /** Ingest one normalised point. Same natural key + same value = idempotent
   *  duplicate; same key + revised value = new row superseding the old
   *  (platform revisions never overwrite history, OA6-12). */
  ingest(dto: {
    tenantId: string; platform: string; metric: string; date: string; value: number;
    dimensions?: Record<string, string>; attributionWindow?: string; sourceUpdatedAt?: string;
  }): { row: MetricSnapshotRecord; duplicate: boolean; revised: boolean } {
    if (!Number.isFinite(dto.value)) throw validation("Metric value must be a finite number", "METRIC");
    if (Number.isNaN(Date.parse(dto.date))) throw validation("Metric date must be ISO", "DATE");
    const dimensions = dto.dimensions ?? {};
    const hash = dimensionsHash(dimensions);
    const current = this.rows.find((r) => r.isCurrent && r.tenantId === dto.tenantId &&
      r.platform === dto.platform && r.metric === dto.metric && r.date === dto.date && r.dimensionsHash === hash);
    if (current && current.value === dto.value) return { row: clone(current), duplicate: true, revised: false };
    this.counter += 1;
    const row: MetricSnapshotRecord = {
      id: `metric-local-${this.counter}`, tenantId: dto.tenantId, platform: dto.platform,
      metric: dto.metric, date: dto.date, value: dto.value, dimensions,
      dimensionsHash: hash, attributionWindow: dto.attributionWindow,
      sourceUpdatedAt: dto.sourceUpdatedAt, ingestedAt: this.now().toISOString(),
      revisionOfId: current?.id, isCurrent: true,
    };
    if (current) current.isCurrent = false;
    this.rows.push(row);
    return { row: clone(row), duplicate: false, revised: !!current };
  }

  private requireRead(actor: ReportActor, tenantId: string): void {
    const ok = actor.role === "SUPER_ADMIN" ||
      (actor.role === "ACCOUNT_MANAGER" && (actor.assignedTenantIds ?? []).includes(tenantId));
    // Client reads metrics only inside a published report; Admin: no reports.
    if (!ok) throw notFoundOpaque();
  }
  query(actor: ReportActor, tenantId: string, opts: { metric?: string; from?: string; to?: string; includeRevisions?: boolean } = {}): MetricSnapshotRecord[] {
    this.requireRead(actor, tenantId);
    return clone(this.rows.filter((r) => r.tenantId === tenantId &&
      (opts.includeRevisions || r.isCurrent) &&
      (!opts.metric || r.metric === opts.metric) &&
      (!opts.from || r.date >= opts.from) && (!opts.to || r.date <= opts.to)));
  }
  /** Freshness is derived from sourceUpdatedAt, never presented as live. */
  freshness(actor: ReportActor, tenantId: string, platform: string, staleAfterMinutes: number): {
    platform: string; lastSourceUpdateAt: string | null; stale: boolean; label: string;
  } {
    this.requireRead(actor, tenantId);
    const stamps = this.rows.filter((r) => r.tenantId === tenantId && r.platform === platform && r.sourceUpdatedAt)
      .map((r) => r.sourceUpdatedAt as string).sort();
    const last = stamps[stamps.length - 1] ?? null;
    const stale = !last || this.now().getTime() - new Date(last).getTime() > staleAfterMinutes * 60_000;
    return { platform, lastSourceUpdateAt: last, stale, label: last ? `Source data as of ${last}${stale ? " (stale)" : ""}` : "No source data yet" };
  }
}

const LABELLED_KINDS: ReportSectionKind[] = ["KPI", "CHART"];
const substance = (v: string | undefined, field: string): string => {
  // Presence-only gate was OA6-06: require a sentence, not a token word.
  if (!v || v.trim().length < 20) throw validation(`${field} needs substance (>=20 chars), not a placeholder`, "SUBSTANCE");
  return v.trim();
};

export class ReportStore {
  readonly kind = "LOCAL_DUMMY_IN_MEMORY" as const;
  private reports = new Map<string, ReportRecord>();
  private counter = 0;
  constructor(private readonly now: () => Date = () => new Date()) {}

  private staffScope(actor: ReportActor, tenantId: string): boolean {
    return actor.role === "SUPER_ADMIN" ||
      (actor.role === "ACCOUNT_MANAGER" && (actor.assignedTenantIds ?? []).includes(tenantId));
  }
  create(actor: ReportActor, dto: {
    tenantId: string; title: string; periodStart: string; periodEnd: string;
    timezone?: string; currency?: string; supersedesId?: string;
  }): ReportRecord {
    if (!this.staffScope(actor, dto.tenantId)) throw notFoundOpaque();
    if (dto.periodEnd < dto.periodStart) throw validation("periodEnd before periodStart", "DATE");
    this.counter += 1;
    const report: ReportRecord = {
      id: `report-local-${this.counter}`, tenantId: dto.tenantId, title: dto.title,
      status: "DRAFT", periodStart: dto.periodStart, periodEnd: dto.periodEnd,
      timezone: dto.timezone ?? "Asia/Kolkata", currency: dto.currency ?? "INR",
      sections: [], makerId: actor.id, supersedesId: dto.supersedesId, revision: 1,
    };
    this.reports.set(report.id, report);
    return clone(report);
  }
  private record(actor: ReportActor, id: string): ReportRecord {
    const r = this.reports.get(id);
    if (!r) throw notFoundOpaque();
    if (actor.role === "CLIENT") {
      if (actor.tenantId !== r.tenantId || r.status !== "PUBLISHED") throw notFoundOpaque();
    } else if (!this.staffScope(actor, r.tenantId)) throw notFoundOpaque();
    return r;
  }
  get(actor: ReportActor, id: string): ReportRecord { return clone(this.record(actor, id)); }
  list(actor: ReportActor, tenantId: string): ReportRecord[] {
    if (actor.role === "CLIENT") {
      if (actor.tenantId !== tenantId) throw notFoundOpaque();
      return clone([...this.reports.values()].filter((r) => r.tenantId === tenantId && r.status === "PUBLISHED"));
    }
    if (!this.staffScope(actor, tenantId)) throw notFoundOpaque();
    return clone([...this.reports.values()].filter((r) => r.tenantId === tenantId));
  }
  upsertSection(actor: ReportActor, id: string, section: ReportSectionRecord): ReportRecord {
    const r = this.record(actor, id);
    if (r.status !== "DRAFT") throw conflict(`Sections are editable in DRAFT only, report is ${r.status}`, "INVALID_TRANSITION");
    if (LABELLED_KINDS.includes(section.kind) && (!section.source?.trim() || !section.attributionWindow?.trim() || !section.lastSyncAt))
      throw validation(`${section.kind} section needs source, attributionWindow and lastSyncAt labels`, "LABELS");
    const existing = r.sections.findIndex((s) => s.sortOrder === section.sortOrder);
    if (existing >= 0) r.sections[existing] = clone(section); else r.sections.push(clone(section));
    r.sections.sort((a, b) => a.sortOrder - b.sortOrder);
    r.revision += 1;
    return clone(r);
  }
  setVerdict(actor: ReportActor, id: string, dto: { verdict: string; badNews: string; mismatchVariancePct?: number; mismatchNote?: string }): ReportRecord {
    const r = this.record(actor, id);
    if (r.status !== "DRAFT" && r.status !== "IN_REVIEW") throw conflict(`Verdict locked in ${r.status}`, "INVALID_TRANSITION");
    r.verdict = substance(dto.verdict, "verdict");
    r.badNews = substance(dto.badNews, "badNews");
    if ((dto.mismatchVariancePct ?? 0) > 10) {
      if (!dto.mismatchNote?.trim()) throw validation("Variance >10% needs a mismatchNote (send labelled, D-03b)", "MISMATCH");
      r.mismatchNote = dto.mismatchNote.trim();
    }
    r.revision += 1;
    return clone(r);
  }
  transition(actor: ReportActor, id: string, to: ReportStatus): ReportRecord {
    const r = this.record(actor, id);
    if (!REPORT_TRANSITIONS[r.status].includes(to))
      throw conflict(`Report cannot move ${r.status} -> ${to}`, "INVALID_TRANSITION");
    if (to === "IN_REVIEW") {
      if (r.sections.length === 0) throw validation("Report has no sections", "EMPTY");
      substance(r.verdict, "verdict"); substance(r.badNews, "badNews");
    }
    if (to === "APPROVED") {
      if (actor.id === r.makerId) throw forbidden("Report approver cannot be the maker", "SELF_APPROVAL");
      r.approvedById = actor.id;
    }
    if (to === "PUBLISHED") {
      if (!r.approvedById) throw conflict("Publish requires an approved report", "GATE_APPROVAL");
      r.publishedAt = this.now().toISOString();
      const snapshot = clone(r); delete snapshot.publishedSnapshot;
      r.publishedSnapshot = Object.freeze(snapshot);
      if (r.supersedesId) {
        const old = this.reports.get(r.supersedesId);
        if (old && old.status === "PUBLISHED") { old.status = "SUPERSEDED"; old.revision += 1; }
      }
    }
    r.status = to; r.revision += 1;
    return clone(r);
  }
}
