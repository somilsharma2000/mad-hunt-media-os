// Run17 Track D — DB-backed approvals, reports/metrics, notification
// outbox and F-120 tracker. Business law mirrors the in-memory
// ApprovalSequenceStore / ReportStore / MetricStore / NotificationOutbox /
// F120Tracker; persistence via WorkflowRepository in tenant-scoped txs,
// AuditLog + OutboxEvent in the same tx as each mutation.
//
// Honest schema limits (run17 persistence report): Approval has ONE
// assignedApproverId (no internal->client step table, no delegation
// columns), Report freeze landed Run18 (publishedSnapshot + hash set in
// the publish tx; supersedesId column exists, no supersede workflow
// yet), MetricSnapshot's
// unique natural key forbids revision-as-new-row (revised value =
// conflict, never silent overwrite), OutboxStatus has no CANCELLED
// (send-time suppression parks the event DEAD_LETTER with lastError).
import { createHash } from "node:crypto";
import { REPORT_TRANSITIONS, type F120ItemStatus, type ReportSectionKind, type ReportStatus } from "@agency-os/shared";
import type { Approval, F120Item, MetricSnapshot, OutboxEvent, Report } from "@agency-os/db";
import { recordDeliveryFailure } from "../notifications/routing";
import { conflict, forbidden, notFoundOpaque, validation } from "./errors";
import { dimensionsHash } from "./report-metric-store";
import { F120_DEADLINE } from "./f120-tracker";
import { canClientDecide, canReadMakerOutcome, makerOutcome, type MakerOutcome } from "../work/approval-outcome";
import {
  optDate, req, reqDate, requireReportStaff, requireSA, requireTenantVisible,
  isReportStaff, type WorkflowActor,
} from "./db-workflow-common";
import { WorkflowRepository, type WorkflowTx } from "./db-workflow-repository";
import { identifiableDataProblems } from "../craft/identifiable-data";
import { NICHE_KPI_TEMPLATES, type KpiNiche } from "../craft/niche-kpi";
import { assertClientNotFrozen } from "./client-offboarding";
import { decideAuthz } from "./authz";

/** R37-C (C-16 remainder): report free text is aggregate-only, same
 *  guard as metric ingest/craft. Rejects, never redacts-and-keeps. */
const guardFreeText = (payload: Record<string, unknown>): void => {
  const problems = identifiableDataProblems(payload);
  if (problems.length) throw validation(problems.join("; "), "IDENTIFIABLE_DATA");
};

/** R37-C (C-19): a figure in a report section ties to exactly one
 *  MetricSnapshot row of the same tenant. R38-B: persisted as
 *  ReportSectionFigure FK rows (composite tenant FKs) AND in the
 *  section body Json {text,figures} snapshot copy; re-validated
 *  against the live metric at IN_REVIEW/PUBLISHED, body/row
 *  divergence refused. */
export interface ReportFigureRef { metricSnapshotId: string; displayedValue: number }
export interface TiedFigure extends ReportFigureRef {
  platform: string; metric: string; date: string;
  kpiSlot: string | null; sourceLabel: string | null; cohortLabel: string | null;
}
const SHA256 = /^[0-9a-f]{64}$/i;
const stale = (): never => { throw conflict("Stale version: row changed concurrently, reload and retry", "STALE_VERSION"); };
const substance = (v: string | null | undefined, field: string): string => {
  if (!v || v.trim().length < 20)
    throw validation(`${field} needs substance (>=20 chars), not a placeholder`, "SUBSTANCE");
  return v.trim();
};
const F120_FLOW: Record<F120ItemStatus, readonly F120ItemStatus[]> = {
  NOT_STARTED: ["INVENTORIED", "BLOCKED", "NOT_APPLICABLE"],
  INVENTORIED: ["IN_PROGRESS", "BLOCKED", "NOT_APPLICABLE"],
  IN_PROGRESS: ["VERIFIED", "BLOCKED", "NOT_APPLICABLE"],
  BLOCKED: ["IN_PROGRESS", "NOT_APPLICABLE"],
  VERIFIED: [], NOT_APPLICABLE: [],
};

export type OutboxSender = (event: Readonly<OutboxEvent>) =>
  | { ok: true; providerRef: string }
  | { ok: false; error: string };

/** Canonical JSON (sorted keys, Dates as ISO) so the snapshot hash is
 *  stable regardless of key order from the DB driver. */
function canonicalJson(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export class DbContentWorkflowService {
  constructor(
    private readonly repo: WorkflowRepository = new WorkflowRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async enqueueOutbox(
    tx: WorkflowTx, tenantId: string | null, aggregateType: string, aggregateId: string,
    eventType: string, dedupeKey: string, payload: Record<string, unknown>,
  ): Promise<void> {
    // Blind-dedupe safe (F-370): see WorkflowRepository.enqueueOutboxDeduped.
    await this.repo.enqueueOutboxDeduped(tx, {
      tenantId, aggregateType, aggregateId, eventType, dedupeKey,
      payload: payload as never, status: "PENDING", availableAt: this.now(),
    });
  }

  // ---------- approvals: version-lock decisions ----------
  /** Create approval + immutable ApprovalVersion v1 (sha256-bound) +
   *  audit + outbox, one tx. Maker can never be the assigned approver. */
  async createApproval(actor: WorkflowActor, tenantId: string, dto: {
    fileId: string; fileVersion: number; sha256: string; title?: string;
    subjectType?: string; subjectId?: string; assignedApproverId: string; dueAt?: string;
    idempotencyKey?: string;
  }): Promise<Approval> {
    if (actor.role === "CLIENT" || actor.role === "VENDOR" || actor.role === "AUDITOR")
      throw forbidden("Clients/vendors/auditors do not create approvals");
    requireTenantVisible(actor, tenantId);
    // R40-A E2: approvals are not break-glass scoped work.
    if (!decideAuthz(actor, "approval:read", tenantId).allow) throw notFoundOpaque();
    if (!SHA256.test(dto.sha256 ?? ""))
      throw validation("sha256 must be 64 hex chars binding the exact submitted bytes", "HASH");
    req(dto.fileId, "fileId"); req(dto.assignedApproverId, "assignedApproverId");
    if (dto.assignedApproverId === actor.id)
      throw forbidden("Assigned approver cannot be the maker", "SELF_APPROVAL");
    if (!Number.isSafeInteger(dto.fileVersion) || dto.fileVersion < 1)
      throw validation("fileVersion must be a positive integer", "VERSION");
    const dedupeKey = dto.idempotencyKey
      ? `domain:approval:create:${actor.id}:${dto.idempotencyKey}` : null;
    return this.repo.runner.scoped(tenantId, async (tx) => {
      if (dedupeKey) {
        // Replay of the same user intent returns the original row —
        // a retry after a timeout must not mint a second approval.
        const prior = await this.repo.findOutboxByDedupe(tx, dedupeKey);
        const priorId = (prior?.payload as { approvalId?: string } | null)?.approvalId;
        if (priorId) {
          const existing = await this.repo.findApproval(tx, tenantId, priorId);
          if (existing) {
            if (existing.fileId !== dto.fileId ||
                existing.assignedApproverId !== dto.assignedApproverId)
              throw conflict("Idempotency key reused with different payload", "IDEMPOTENCY_MISMATCH");
            return existing;
          }
        }
      }
      // R30-C freeze (after idempotent replay: returning the prior
      // row creates no new work).
      const tenant = await this.repo.findTenant(tx, tenantId);
      if (!tenant) throw notFoundOpaque();
      assertClientNotFrozen(tenant.status, "approval");
      const approval = await this.repo.createApproval(tx, {
        tenantId, fileId: dto.fileId, fileVersion: dto.fileVersion, status: "PENDING",
        requestedById: actor.id, assignedApproverId: dto.assignedApproverId,
        subjectType: dto.subjectType ?? null, subjectId: dto.subjectId ?? null,
        title: dto.title ?? null, dueAt: optDate(dto.dueAt, "dueAt") ?? null,
      });
      await this.repo.createApprovalVersion(tx, {
        tenantId, approvalId: approval.id, version: 1, fileId: dto.fileId,
        sha256: dto.sha256.toLowerCase(), submittedById: actor.id, status: "PENDING",
      });
      await this.repo.appendAudit(tx, actor, "approval.create", { tenantId, targetType: "Approval", targetId: approval.id });
      await this.enqueueOutbox(tx, tenantId, "Approval", approval.id, "APPROVAL_REQUESTED",
        `approval:${approval.id}:v1:requested`, { assignedApproverId: dto.assignedApproverId });
      if (dedupeKey)
        await this.enqueueOutbox(tx, tenantId, "Approval", approval.id,
          "DOMAIN_APPROVAL_CREATED", dedupeKey, { approvalId: approval.id });
      return approval;
    });
  }

  async getApproval(actor: WorkflowActor, tenantId: string, id: string): Promise<Approval> {
    requireTenantVisible(actor, tenantId);
    if (!decideAuthz(actor, "approval:read", tenantId).allow) throw notFoundOpaque(); // R40-A E2
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const a = await this.repo.findApproval(tx, tenantId, id);
      if (!a) throw notFoundOpaque();
      return a;
    });
  }

  /** Maker outcome (B-03): maker/decider/SA/Admin only, opaque otherwise. */
  async getApprovalOutcome(actor: WorkflowActor, tenantId: string, id: string): Promise<MakerOutcome> {
    requireTenantVisible(actor, tenantId);
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const a = await this.repo.findApproval(tx, tenantId, id);
      const like = a && {
        id: a.id, status: a.status, version: a.fileVersion,
        makerId: a.requestedById ?? "", decidedBy: a.decidedById,
        decidedAt: a.decidedAt?.toISOString() ?? null, decisionNote: a.comment,
      };
      if (!a || !like || !canReadMakerOutcome({ id: actor.id, role: actor.role }, like)) {
        throw notFoundOpaque();
      }
      const latest = await this.repo.latestApprovalVersion(tx, tenantId, id);
      return makerOutcome({ ...like, version: latest?.version ?? a.fileVersion });
    });
  }

  /** Decide the current version. Version lock: expectedVersion must be
   *  the latest ApprovalVersion.version AND expectedRevision the
   *  Approval row version; both updates are guarded, one tx.
   *  Maker != decider; named approver only when assigned. */
  async decideApproval(actor: WorkflowActor, tenantId: string, id: string, dto: {
    decision: "APPROVED" | "CHANGES_REQUESTED" | "REJECTED";
    expectedVersion: number; expectedRevision: number; comment?: string;
  }): Promise<Approval> {
    requireTenantVisible(actor, tenantId);
    // R40-A E1: workflow surface applies the same approval:decide
    // law as canonical (assigned scope; exact-tenant grant only —
    // null-tenant wildcard never decides). Opaque denial.
    if (!decideAuthz(actor, "approval:decide", tenantId).allow) throw notFoundOpaque();
    if (dto.decision !== "APPROVED" && !dto.comment?.trim())
      throw validation("Changes/rejection needs a comment the maker can act on", "REQUIRED");
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const a = await this.repo.findApproval(tx, tenantId, id);
      if (!a) throw notFoundOpaque();
      if (a.status !== "PENDING") throw conflict(`Approval is ${a.status}, not PENDING`, "INVALID_TRANSITION");
      const latest = await this.repo.latestApprovalVersion(tx, tenantId, id);
      if (!latest) throw conflict("Approval has no submitted version", "INVALID_TRANSITION");
      if (dto.expectedVersion !== latest.version || dto.expectedRevision !== a.version)
        throw conflict(
          `Stale version/revision: expected v${dto.expectedVersion}/r${dto.expectedRevision}, current v${latest.version}/r${a.version}`,
          "STALE_VERSION");
      if (actor.id === a.requestedById)
        throw forbidden("Maker cannot decide their own approval", "SELF_APPROVAL");
      if (a.assignedApproverId && actor.id !== a.assignedApproverId)
        throw forbidden("Approval is assigned to one named approver; you are not it", "NOT_ASSIGNEE");
      if (actor.role === "VENDOR" || actor.role === "AUDITOR")
        throw forbidden("Vendors/auditors do not decide approvals");
      if (actor.role === "CLIENT" && !canClientDecide(actor.contactType))
        throw forbidden("Only OWNER/APPROVER client contacts may decide approvals", "CONTACT_TYPE");
      const versionOk = await this.repo.updateApprovalVersionDecision(tx, tenantId, id, latest.version, {
        status: dto.decision, decidedById: actor.id, decidedAt: this.now(), comment: dto.comment ?? null,
      });
      if (!versionOk) stale();
      const ok = await this.repo.updateApproval(tx, tenantId, id, a.version, {
        status: dto.decision, decidedById: actor.id, decidedAt: this.now(), comment: dto.comment ?? null,
      });
      if (!ok) stale();
      await this.repo.appendAudit(tx, actor, `approval.${dto.decision.toLowerCase()}`, {
        tenantId, targetType: "Approval", targetId: id, detail: { version: latest.version },
      });
      await this.enqueueOutbox(tx, tenantId, "Approval", id, "APPROVAL_DECIDED",
        `approval:${id}:v${latest.version}:decided`,
        { decision: dto.decision, makerId: a.requestedById, decisionNote: dto.comment ?? null });
      const decided = (await this.repo.findApproval(tx, tenantId, id))!;
      // Maker outcome return (B-03) rides the decision response so the
      // outcome + change note reach the maker, not just the decider.
      return Object.assign(decided, {
        makerOutcome: makerOutcome({
          id: decided.id, status: decided.status, version: latest.version,
          makerId: decided.requestedById ?? "", decidedBy: decided.decidedById,
          decidedAt: decided.decidedAt?.toISOString() ?? null,
          decisionNote: decided.comment,
        }),
      });
    });
  }

  /** New bytes = new version: pending version superseded, sequence
   *  restarts PENDING. Identical hash is refused (nothing new to approve). */
  async submitApprovalVersion(actor: WorkflowActor, tenantId: string, id: string, dto: {
    sha256: string; fileId?: string; fileVersion: number; expectedRevision: number;
  }): Promise<Approval> {
    requireTenantVisible(actor, tenantId);
    if (!SHA256.test(dto.sha256 ?? "")) throw validation("sha256 must be 64 hex chars", "HASH");
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const a = await this.repo.findApproval(tx, tenantId, id);
      if (!a) throw notFoundOpaque();
      if (actor.id !== a.requestedById && actor.role !== "SUPER_ADMIN")
        throw forbidden("Only the maker submits a new version");
      if (a.status === "CANCELLED" || a.status === "REJECTED")
        throw conflict(`Cannot resubmit a ${a.status} approval`, "INVALID_TRANSITION");
      if (dto.expectedRevision !== a.version) stale();
      const latest = await this.repo.latestApprovalVersion(tx, tenantId, id);
      if (latest?.sha256 === dto.sha256.toLowerCase())
        throw conflict("Identical hash: nothing new to approve", "SAME_VERSION");
      await this.repo.supersedeApprovalVersions(tx, tenantId, id);
      const nextVersion = (latest?.version ?? 0) + 1;
      await this.repo.createApprovalVersion(tx, {
        tenantId, approvalId: id, version: nextVersion,
        fileId: dto.fileId ?? a.fileId, sha256: dto.sha256.toLowerCase(),
        submittedById: actor.id, status: "PENDING",
      });
      const ok = await this.repo.updateApproval(tx, tenantId, id, a.version, {
        status: "PENDING", fileId: dto.fileId ?? a.fileId, fileVersion: dto.fileVersion,
        decidedById: null, decidedAt: null,
      });
      if (!ok) stale();
      await this.repo.appendAudit(tx, actor, "approval.version.submit", {
        tenantId, targetType: "Approval", targetId: id, detail: { version: nextVersion },
      });
      await this.enqueueOutbox(tx, tenantId, "Approval", id, "APPROVAL_REQUESTED",
        `approval:${id}:v${nextVersion}:requested`, { assignedApproverId: a.assignedApproverId });
      return (await this.repo.findApproval(tx, tenantId, id))!;
    });
  }

  // ---------- reports: publish gate ----------
  async createReport(actor: WorkflowActor, tenantId: string, dto: {
    title: string; periodStart: string; periodEnd: string; source: string;
    lastSyncAt: string; timezone?: string; currency?: string; attributionWindow?: string;
  }): Promise<Report> {
    requireReportStaff(actor, tenantId);
    guardFreeText({ title: dto.title ?? "", source: dto.source ?? "" });
    const periodStart = reqDate(dto.periodStart, "periodStart");
    const periodEnd = reqDate(dto.periodEnd, "periodEnd");
    if (periodEnd < periodStart) throw validation("periodEnd before periodStart", "DATE");
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const tenant = await this.repo.findTenant(tx, tenantId);
      if (!tenant) throw notFoundOpaque();
      assertClientNotFrozen(tenant.status, "report");
      const report = await this.repo.createReport(tx, {
        tenantId, title: req(dto.title, "title"), status: "DRAFT",
        periodStart, periodEnd, source: req(dto.source, "source"),
        lastSyncAt: reqDate(dto.lastSyncAt, "lastSyncAt"),
        timezone: dto.timezone ?? "Asia/Kolkata", currency: dto.currency ?? "INR",
        attributionWindow: dto.attributionWindow ?? null, createdById: actor.id,
      });
      await this.repo.appendAudit(tx, actor, "report.create", { tenantId, targetType: "Report", targetId: report.id });
      return report;
    });
  }

  private assertReportVisible(actor: WorkflowActor, tenantId: string, report: Report | null): Report {
    if (!report) throw notFoundOpaque();
    if (actor.role === "CLIENT") {
      if (actor.tenantId !== tenantId || report.status !== "PUBLISHED") throw notFoundOpaque();
    } else if (!isReportStaff(actor, tenantId)) throw notFoundOpaque();
    return report;
  }

  async getReport(actor: WorkflowActor, tenantId: string, id: string): Promise<Report> {
    requireTenantVisible(actor, tenantId);
    return this.repo.runner.scoped(tenantId, async (tx) =>
      this.assertReportVisible(actor, tenantId, await this.repo.findReport(tx, tenantId, id)));
  }

  async listReports(actor: WorkflowActor, tenantId: string): Promise<Report[]> {
    requireTenantVisible(actor, tenantId);
    if (actor.role !== "CLIENT" && !isReportStaff(actor, tenantId)) throw notFoundOpaque();
    return this.repo.runner.scoped(tenantId, (tx) =>
      this.repo.listReports(tx, tenantId, actor.role === "CLIENT"));
  }

  /** Validate figure refs against live MetricSnapshot rows (C-19):
   *  same tenant, displayed value equals the stored value, date inside
   *  the report period (cohort-labelled lagged figures excepted), and
   *  section labels agree with the metric's own provenance/freshness. */
  private async tieFigures(
    tx: WorkflowTx, tenantId: string,
    report: Pick<Report, "periodStart" | "periodEnd">,
    section: { source?: string | null; attributionWindow?: string | null; lastSyncAt?: string | Date | null },
    figures: ReportFigureRef[],
  ): Promise<TiedFigure[]> {
    if (!Array.isArray(figures) || figures.length === 0 || figures.length > 50)
      throw validation("figures must be a non-empty array of at most 50 refs", "FIGURE_TYING");
    const seen = new Set<string>();
    const tied: TiedFigure[] = [];
    for (const f of figures) {
      if (!f || typeof f.metricSnapshotId !== "string" || !f.metricSnapshotId.trim()
        || typeof f.displayedValue !== "number" || !Number.isFinite(f.displayedValue))
        throw validation("each figure needs metricSnapshotId and a finite displayedValue", "FIGURE_TYING");
      if (seen.has(f.metricSnapshotId))
        throw validation(`figure ${f.metricSnapshotId} is tied twice in one section`, "FIGURE_TYING");
      seen.add(f.metricSnapshotId);
      const m = await this.repo.findMetric(tx, tenantId, f.metricSnapshotId);
      if (!m) throw validation(
        `figure metricSnapshotId ${f.metricSnapshotId} is not a metric of this client`, "FIGURE_TYING");
      if (Number(m.value) !== f.displayedValue) throw validation(
        `displayedValue ${f.displayedValue} does not equal metric ${m.metric} value ${Number(m.value)} — figures are tied, not typed`, "FIGURE_TYING");
      const date = m.date instanceof Date ? m.date : new Date(m.date as never);
      if (!m.cohortLabel && (date < new Date(report.periodStart) || date > new Date(report.periodEnd)))
        throw validation(
          `metric ${m.metric} date ${date.toISOString()} is outside the report period and carries no cohortLabel`, "FIGURE_TYING");
      if (m.sourceLabel && section.source && section.source.trim() !== m.sourceLabel)
        throw validation(
          `section source "${section.source}" disagrees with metric sourceLabel "${m.sourceLabel}"`, "FIGURE_TYING");
      if (m.attributionWindow && section.attributionWindow
        && section.attributionWindow.trim() !== m.attributionWindow)
        throw validation(
          `section attributionWindow disagrees with metric attributionWindow "${m.attributionWindow}"`, "FIGURE_TYING");
      if (!m.sourceUpdatedAt) throw validation(
        `metric ${m.metric} has no sourceUpdatedAt — freshness cannot be claimed for an untimestamped figure`, "FIGURE_TYING");
      if (section.lastSyncAt && new Date(section.lastSyncAt) < new Date(m.sourceUpdatedAt))
        throw validation("section lastSyncAt predates the metric sourceUpdatedAt", "FIGURE_TYING");
      tied.push({
        metricSnapshotId: m.id, displayedValue: f.displayedValue,
        platform: m.platform, metric: m.metric, date: date.toISOString(),
        kpiSlot: m.kpiSlot ?? null, sourceLabel: m.sourceLabel ?? null,
        cohortLabel: m.cohortLabel ?? null,
      });
    }
    return tied;
  }

  async upsertReportSection(actor: WorkflowActor, tenantId: string, id: string, section: {
    kind: ReportSectionKind; title: string; body?: string; sortOrder: number;
    source?: string; attributionWindow?: string; lastSyncAt?: string;
    figures?: ReportFigureRef[];
  }): Promise<Report> {
    requireReportStaff(actor, tenantId);
    guardFreeText({ title: section.title ?? "", body: section.body ?? "", source: section.source ?? "" });
    if ((section.kind === "KPI" || section.kind === "CHART") &&
        (!section.source?.trim() || !section.attributionWindow?.trim() || !section.lastSyncAt))
      throw validation(`${section.kind} section needs source, attributionWindow and lastSyncAt labels`, "LABELS");
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const report = this.assertReportVisible(actor, tenantId, await this.repo.findReport(tx, tenantId, id));
      if (report.status !== "DRAFT")
        throw conflict(`Sections are editable in DRAFT only, report is ${report.status}`, "INVALID_TRANSITION");
      // Figures validated at write when present; KPI/CHART sections
      // must carry tied figures before IN_REVIEW (transition gate).
      const tied = section.figures === undefined ? null
        : await this.tieFigures(tx, tenantId, report, section, section.figures);
      const saved = await this.repo.upsertReportSection(tx, {
        tenantId, reportId: id, kind: section.kind, title: req(section.title, "title"),
        body: (tied
          ? { text: section.body ?? "", figures: tied }
          : section.body === undefined ? undefined : section.body) as never,
        sortOrder: section.sortOrder, source: section.source ?? null,
        attributionWindow: section.attributionWindow ?? null,
        lastSyncAt: optDate(section.lastSyncAt, "lastSyncAt") ?? null,
      });
      // R38-B: FK rows are the queryable truth; an upsert without
      // figures clears them (section is untied until re-tied).
      await this.repo.replaceReportSectionFigures(tx, tenantId, saved.id,
        (tied ?? []).map((f) => ({
          metricSnapshotId: f.metricSnapshotId, displayedValue: f.displayedValue,
        })));
      await this.repo.appendAudit(tx, actor, "report.section.upsert", {
        tenantId, targetType: "Report", targetId: id,
        detail: { sectionId: saved.id, figures: tied?.length ?? 0 },
      });
      return report;
    });
  }

  async setReportVerdict(actor: WorkflowActor, tenantId: string, id: string, dto: {
    verdict: string; badNews: string; mismatchVariancePct?: number; mismatchNote?: string;
  }): Promise<Report> {
    requireReportStaff(actor, tenantId);
    guardFreeText({ verdict: dto.verdict ?? "", badNews: dto.badNews ?? "", mismatchNote: dto.mismatchNote ?? "" });
    const verdict = substance(dto.verdict, "verdict");
    const badNews = substance(dto.badNews, "badNews");
    if ((dto.mismatchVariancePct ?? 0) > 10 && !dto.mismatchNote?.trim())
      throw validation("Variance >10% needs a mismatchNote (send labelled, D-03b)", "MISMATCH");
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const report = this.assertReportVisible(actor, tenantId, await this.repo.findReport(tx, tenantId, id));
      if (report.status !== "DRAFT" && report.status !== "IN_REVIEW")
        throw conflict(`Verdict locked in ${report.status}`, "INVALID_TRANSITION");
      const ok = await this.repo.updateReport(tx, tenantId, id, report.version, {
        verdict, badNews, verdictById: actor.id,
        ...(dto.mismatchNote ? { mismatchNote: dto.mismatchNote.trim() } : {}),
      });
      if (!ok) stale();
      await this.repo.appendAudit(tx, actor, "report.verdict", { tenantId, targetType: "Report", targetId: id });
      return (await this.repo.findReport(tx, tenantId, id))!;
    });
  }

  /** Report state machine with gates: IN_REVIEW needs sections +
   *  substantive verdict/bad-news; APPROVED needs approver != maker;
   *  PUBLISHED needs approvedBy + labelled KPI/CHART sections. */
  async transitionReport(actor: WorkflowActor, tenantId: string, id: string, to: ReportStatus): Promise<Report> {
    requireReportStaff(actor, tenantId);
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const report = this.assertReportVisible(actor, tenantId, await this.repo.findReport(tx, tenantId, id));
      if (!REPORT_TRANSITIONS[report.status].includes(to))
        throw conflict(`Report cannot move ${report.status} -> ${to}`, "INVALID_TRANSITION");
      const patch: Record<string, unknown> = { status: to };
      let publishSections: Awaited<ReturnType<typeof this.repo.listReportSections>> = [];
      let publishFigures: Awaited<ReturnType<typeof this.repo.listReportSectionFigures>> = [];
      if (to === "IN_REVIEW" || to === "PUBLISHED") {
        const sections = await this.repo.listReportSections(tx, tenantId, id);
        publishSections = sections;
        if (sections.length === 0) throw validation("Report has no sections", "EMPTY");
        substance(report.verdict, "verdict"); substance(report.badNews, "badNews");
        // C-19 gate: every KPI/CHART figure must tie to a live metric
        // row before review/publish — a typed number with labels is
        // not provenance. Re-tied here so a section written before
        // this gate (or edited around it) cannot slip through.
        const figureRows = await this.repo.listReportSectionFigures(
          tx, tenantId, sections.map((s) => s.id));
        publishFigures = figureRows;
        for (const s of sections) {
          if (s.kind !== "KPI" && s.kind !== "CHART") continue;
          const body = s.body as { figures?: ReportFigureRef[] } | string | null;
          const bodyFigures = body && typeof body === "object" ? body.figures : undefined;
          const rows = figureRows.filter((f) => f.reportSectionId === s.id)
            .map((f) => ({ metricSnapshotId: f.metricSnapshotId,
              displayedValue: Number(f.displayedValue) }));
          // R38-B: FK rows win; body copy must agree exactly. Rows
          // absent = legacy pre-backfill section, body still gated.
          if (rows.length && bodyFigures?.length) {
            const key = (f: ReportFigureRef) => `${f.metricSnapshotId}=${f.displayedValue}`;
            if (rows.map(key).sort().join() !== bodyFigures.map(key).sort().join())
              throw validation(
                `${s.kind} section "${s.title}" figure rows diverge from section body — re-tie figures before ${to}`, "FIGURE_TYING");
          }
          const figures = rows.length ? rows : bodyFigures;
          if (!figures?.length) throw validation(
            `${s.kind} section "${s.title}" has no tied figures — tie each figure to a MetricSnapshot before ${to}`, "FIGURE_TYING");
          await this.tieFigures(tx, tenantId, report, s, figures);
        }
        if (to === "PUBLISHED") {
          for (const s of sections) {
            if ((s.kind === "KPI" || s.kind === "CHART") && (!s.source || !s.attributionWindow || !s.lastSyncAt))
              throw validation(`${s.kind} section "${s.title}" is missing source/attribution/freshness labels`, "LABELS");
          }
        }
      }
      if (to === "APPROVED") {
        if (actor.id === report.createdById)
          throw forbidden("Report approver cannot be the maker", "SELF_APPROVAL");
        patch.approvedById = actor.id;
      }
      if (to === "PUBLISHED") {
        if (!report.approvedById) throw conflict("Publish requires an approved report", "GATE_APPROVAL");
        if (report.approvedById === report.createdById)
          throw conflict("Publish blocked: approver was the maker", "SELF_APPROVAL");
        patch.publishedAt = this.now(); patch.publishedById = actor.id;
        // Freeze exactly what the client will see (Run18, F-362):
        // header + ordered sections, hash-bound, same tx as publish.
        const snapshot = {
          report: {
            id: report.id, tenantId: report.tenantId, title: report.title,
            periodStart: report.periodStart, periodEnd: report.periodEnd,
            source: report.source, attributionWindow: report.attributionWindow,
            lastSyncAt: report.lastSyncAt, timezone: report.timezone,
            currency: report.currency, mismatchNote: report.mismatchNote,
            verdict: report.verdict, badNews: report.badNews,
            approvedById: report.approvedById,
            publishedAt: patch.publishedAt, publishedById: actor.id,
          },
          sections: publishSections.map((sec) => ({
            kind: sec.kind, title: sec.title, body: sec.body,
            sortOrder: sec.sortOrder, source: sec.source,
            attributionWindow: sec.attributionWindow, lastSyncAt: sec.lastSyncAt,
            // R38-B: FK figure rows frozen alongside the body copy.
            figures: publishFigures.filter((f) => f.reportSectionId === sec.id)
              .map((f) => ({ metricSnapshotId: f.metricSnapshotId,
                displayedValue: Number(f.displayedValue) })),
          })),
        };
        patch.publishedSnapshot = JSON.parse(canonicalJson(snapshot)) as unknown;
        patch.publishedSnapshotHash = createHash("sha256").update(canonicalJson(snapshot)).digest("hex");
      }
      if (!(await this.repo.updateReport(tx, tenantId, id, report.version, patch))) stale();
      await this.repo.appendAudit(tx, actor, `report.${to.toLowerCase()}`, {
        tenantId, targetType: "Report", targetId: id, detail: { from: report.status, to },
      });
      if (to === "PUBLISHED") {
        await this.enqueueOutbox(tx, tenantId, "Report", id, "REPORT_PUBLISHED",
          `report:${id}:published:v${report.version + 1}`, { title: report.title });
      }
      return (await this.repo.findReport(tx, tenantId, id))!;
    });
  }

  // ---------- metrics ----------
  /** Ingest one normalised point. Same natural key + same value =
   *  idempotent duplicate; revised value = conflict (unique key forbids
   *  revision rows — never silently overwrite history). */
  async ingestMetric(actor: WorkflowActor, tenantId: string, dto: {
    platform: string; metric: string; date: string; value: number;
    dimensions?: Record<string, string>; attributionWindow?: string; sourceUpdatedAt?: string;
    /** R36-C (C-13d): provenance columns existed but ingest dropped them.
     *  kpiSlot is "NICHE:slot" (slot names repeat across niches, e.g.
     *  "calls"); sourceKind has no column yet — sourceLabel must name it. */
    kpiSlot?: string; sourceLabel?: string; cohortLabel?: string;
  }): Promise<{ row: MetricSnapshot; duplicate: boolean }> {
    requireSA(actor, "Metric ingest");
    if (!Number.isFinite(dto.value)) throw validation("Metric value must be a finite number", "METRIC");
    const date = reqDate(dto.date, "date");
    const dimensions = dto.dimensions ?? {};
    // C-16: aggregate only — no identifiable data via dimensions/labels.
    const idProblems = identifiableDataProblems({
      dimensions, sourceLabel: dto.sourceLabel ?? "", cohortLabel: dto.cohortLabel ?? "",
    });
    if (idProblems.length) throw validation(idProblems.join("; "), "IDENTIFIABLE_DATA");
    const kpiSlot = dto.kpiSlot?.trim() || null;
    const sourceLabel = dto.sourceLabel?.trim() || null;
    const cohortLabel = dto.cohortLabel?.trim() || null;
    if (kpiSlot) {
      const [niche, slotName] = kpiSlot.split(":");
      const slot = NICHE_KPI_TEMPLATES[niche as KpiNiche]?.find((t) => t.slot === slotName);
      if (!slot) throw validation(
        `kpiSlot must be "NICHE:slot" from the niche-KPI registry, got "${kpiSlot}"`, "KPI_PROVENANCE");
      if (!sourceLabel) throw validation(
        `${kpiSlot}: sourceLabel is required — unlabelled figures must not enter a report`, "KPI_PROVENANCE");
      if (slot.lagged && !cohortLabel) throw validation(
        `${kpiSlot}: cohortLabel is required (outcome lags the period)`, "KPI_PROVENANCE");
      if (slot.derived && !dto.attributionWindow?.trim()) throw validation(
        `${kpiSlot}: attributionWindow is required for a derived ratio`, "KPI_PROVENANCE");
    } else if (sourceLabel || cohortLabel) {
      throw validation("sourceLabel/cohortLabel without kpiSlot is orphan provenance; send kpiSlot or neither",
        "KPI_PROVENANCE");
    }
    const hash = dimensionsHash(dimensions);
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const existing = await this.repo.findMetricNatural(tx, tenantId, dto.platform, dto.metric, date, hash);
      if (existing) {
        if (Number(existing.value) !== dto.value) throw conflict(
          "Metric revision cannot be persisted: unique natural key has no revision row; refusing to overwrite history",
          "METRIC_REVISION_UNSUPPORTED");
        if ((existing.kpiSlot ?? null) !== kpiSlot
          || (existing.sourceLabel ?? null) !== sourceLabel
          || (existing.cohortLabel ?? null) !== cohortLabel) throw conflict(
          "Same metric point re-ingested with different KPI provenance; refusing to silently relabel history",
          "METRIC_PROVENANCE_CONFLICT");
        return { row: existing, duplicate: true };
      }
      const row = await this.repo.createMetric(tx, {
        tenantId, platform: req(dto.platform, "platform"), metric: req(dto.metric, "metric"),
        date, value: dto.value, dimensions: dimensions as never, dimensionsHash: hash,
        attributionWindow: dto.attributionWindow ?? null,
        sourceUpdatedAt: optDate(dto.sourceUpdatedAt, "sourceUpdatedAt") ?? null,
        kpiSlot, sourceLabel, cohortLabel,
      });
      return { row, duplicate: false };
    });
  }

  async queryMetrics(actor: WorkflowActor, tenantId: string, metric?: string): Promise<MetricSnapshot[]> {
    requireReportStaff(actor, tenantId); // client reads metrics only inside a published report
    return this.repo.runner.scoped(tenantId, (tx) => this.repo.listMetrics(tx, tenantId, metric));
  }

  // ---------- notification outbox ----------
  /** Enqueue with dedupe. Cross-tenant client addressing is refused;
   *  same dedupeKey + same payload/recipient = duplicate no-op, same key
   *  + different payload = conflict. SA-only via API; internal workflows
   *  enqueue inside their own tx through the repository. */
  async enqueueNotification(actor: WorkflowActor, dto: {
    tenantId: string | null; aggregateType: string; aggregateId: string; eventType: string;
    dedupeKey: string; recipientId: string; recipientTenantId: string | null;
    audience: string; channel: string; payload?: Record<string, unknown>; availableAt?: string;
  }): Promise<{ event: OutboxEvent; duplicate: boolean }> {
    requireSA(actor, "Outbox enqueue");
    if (dto.tenantId !== null && dto.audience === "CLIENT" && dto.recipientTenantId !== dto.tenantId)
      throw forbidden("Cross-tenant notification refused: recipient tenant != event tenant", "TENANT_SCOPE");
    req(dto.dedupeKey, "dedupeKey"); req(dto.recipientId, "recipientId");
    const payload = {
      ...(dto.payload ?? {}), recipientId: dto.recipientId,
      recipientTenantId: dto.recipientTenantId, audience: dto.audience, channel: dto.channel,
    };
    return this.repo.runner.scoped(dto.tenantId, async (tx) => {
      const existing = await this.repo.findOutboxByDedupe(tx, dto.dedupeKey);
      if (existing) {
        // Canonical compare (Run18 G): Postgres jsonb reorders keys, so
        // JSON.stringify(existing) !== JSON.stringify(fresh) false-conflicted
        // on identical payloads on a real DB (fake Prisma kept order).
        if (canonicalJson(existing.payload) !== canonicalJson(payload))
          throw conflict("dedupeKey already used with a different payload/recipient", "DEDUPE_CONFLICT");
        return { event: existing, duplicate: true };
      }
      const event = await this.repo.createOutbox(tx, {
        tenantId: dto.tenantId, aggregateType: req(dto.aggregateType, "aggregateType"),
        aggregateId: req(dto.aggregateId, "aggregateId"), eventType: req(dto.eventType, "eventType"),
        dedupeKey: dto.dedupeKey, payload: payload as never, status: "PENDING",
        availableAt: optDate(dto.availableAt, "availableAt") ?? this.now(),
      });
      await this.repo.appendAudit(tx, actor, "outbox.enqueue", {
        tenantId: dto.tenantId, targetType: "OutboxEvent", targetId: event.id,
      });
      return { event, duplicate: false };
    });
  }

  async listOutbox(actor: WorkflowActor, status?: OutboxEvent["status"]): Promise<OutboxEvent[]> {
    requireSA(actor, "Outbox / dead-letter view");
    return this.repo.runner.agency((tx) => this.repo.listOutbox(tx, status));
  }

  /** One worker pass (system scope, no request actor): claim due events
   *  atomically, send-time re-check, injected sender, retry/backoff,
   *  dead-letter. No provider is connected here — sender is injected. */
  async processOutbox(sender: OutboxSender, opts: {
    stillValid?: (event: Readonly<OutboxEvent>) => boolean; limit?: number;
  } = {}): Promise<{ delivered: string[]; retried: string[]; deadLettered: string[]; suppressed: string[] }> {
    const now = this.now();
    const due = await this.repo.runner.system((tx) => this.repo.listDueOutbox(tx, now, opts.limit ?? 100));
    const result = { delivered: [] as string[], retried: [] as string[], deadLettered: [] as string[], suppressed: [] as string[] };
    for (const candidate of due) {
      const claimed = await this.repo.runner.system((tx) => this.repo.claimOutbox(tx, candidate.id, now));
      if (!claimed) continue; // another worker won
      const event = { ...candidate, status: "PROCESSING" as const, attempts: candidate.attempts + 1 };
      if (opts.stillValid && !opts.stillValid(event)) {
        // No CANCELLED in canonical OutboxStatus: park as DEAD_LETTER
        // with the suppression reason; SA replay remains possible.
        await this.repo.runner.system((tx) => this.repo.updateOutbox(tx, event.id, {
          status: "DEAD_LETTER", processedAt: now,
          lastError: "Suppressed at send-time re-check: subject no longer needs this notification",
        }));
        result.suppressed.push(event.id); continue;
      }
      let outcome: ReturnType<OutboxSender>;
      try { outcome = sender(event); }
      catch (err) { outcome = { ok: false, error: err instanceof Error ? err.message : String(err) }; }
      if (outcome.ok) {
        await this.repo.runner.system((tx) => this.repo.updateOutbox(tx, event.id, {
          status: "DELIVERED", processedAt: now, lastError: null,
        }));
        result.delivered.push(event.id);
      } else {
        const failure = recordDeliveryFailure(event.attempts, now);
        if (failure.status === "DEAD_LETTER") {
          await this.repo.runner.system((tx) => this.repo.updateOutbox(tx, event.id, {
            status: "DEAD_LETTER", processedAt: now, lastError: outcome.error,
          }));
          result.deadLettered.push(event.id);
        } else {
          await this.repo.runner.system((tx) => this.repo.updateOutbox(tx, event.id, {
            status: "FAILED", availableAt: failure.nextAttemptAt ?? now, lastError: outcome.error,
          }));
          result.retried.push(event.id);
        }
      }
    }
    return result;
  }

  async replayDeadLetter(actor: WorkflowActor, id: string, reason: string): Promise<OutboxEvent> {
    requireSA(actor, "Dead-letter replay");
    req(reason, "reason");
    return this.repo.runner.agency(async (tx) => {
      const event = await this.repo.findOutboxById(tx, id);
      if (!event) throw notFoundOpaque();
      if (event.status !== "DEAD_LETTER")
        throw conflict(`Only DEAD_LETTER can be replayed, event is ${event.status}`, "INVALID_TRANSITION");
      await this.repo.updateOutbox(tx, id, {
        status: "PENDING", attempts: 0, availableAt: this.now(), lastError: null, processedAt: null,
      });
      await this.repo.appendAudit(tx, actor, "outbox.replay", {
        tenantId: event.tenantId, targetType: "OutboxEvent", targetId: id, detail: { reason: reason.trim() },
      });
      return (await this.repo.findOutboxById(tx, id))!;
    });
  }

  // ---------- F-120 tracker ----------
  async addF120Item(actor: WorkflowActor, dto: {
    surface: string; accountLabel?: string; tenantId?: string | null; ownerId?: string; dueDate?: string;
  }): Promise<F120Item> {
    requireSA(actor, "F-120 / integrations");
    return this.repo.runner.agency(async (tx) => {
      const item = await this.repo.createF120Item(tx, {
        surface: req(dto.surface, "surface"), accountLabel: dto.accountLabel ?? null,
        tenantId: dto.tenantId ?? null, status: "NOT_STARTED", ownerId: dto.ownerId ?? null,
        dueDate: optDate(dto.dueDate, "dueDate") ?? new Date(F120_DEADLINE),
      });
      await this.repo.appendAudit(tx, actor, "f120.create", {
        tenantId: item.tenantId, targetType: "F120Item", targetId: item.id,
      });
      return item;
    });
  }

  async listF120Items(actor: WorkflowActor): Promise<F120Item[]> {
    requireSA(actor, "F-120 / integrations");
    return this.repo.runner.agency((tx) => this.repo.listF120Items(tx));
  }

  async transitionF120Item(actor: WorkflowActor, id: string, to: F120ItemStatus, opts: {
    evidenceNote?: string; blockedReason?: string; ownerId?: string; expectedVersion?: number;
  } = {}): Promise<F120Item> {
    requireSA(actor, "F-120 / integrations");
    return this.repo.runner.agency(async (tx) => {
      const item = await this.repo.findF120Item(tx, id);
      if (!item) throw notFoundOpaque();
      if (opts.expectedVersion !== undefined && opts.expectedVersion !== item.version) stale();
      if (!F120_FLOW[item.status].includes(to))
        throw conflict(`F-120 item cannot move ${item.status} -> ${to}`, "INVALID_TRANSITION");
      const ownerId = opts.ownerId ?? item.ownerId;
      if (to === "IN_PROGRESS" && !ownerId)
        throw validation("An owner is required before work starts", "GATE_OWNER");
      if (to === "BLOCKED") req(opts.blockedReason, "blockedReason");
      if (to === "NOT_APPLICABLE") req(opts.evidenceNote, "evidenceNote (why N/A)");
      if (to === "VERIFIED") {
        req(opts.evidenceNote, "evidenceNote (what was verified)");
        if (ownerId === actor.id)
          throw forbidden("Verifier cannot be the item owner (maker != checker)", "SELF_VERIFY");
      }
      const ok = await this.repo.updateF120Item(tx, id, item.version, {
        status: to, ownerId: ownerId ?? null,
        ...(opts.evidenceNote ? { evidenceNote: opts.evidenceNote.trim() } : {}),
        ...(to === "VERIFIED" ? { verifiedAt: this.now() } : {}),
      });
      if (!ok) stale();
      await this.repo.appendAudit(tx, actor, `f120.${to.toLowerCase()}`, {
        tenantId: item.tenantId, targetType: "F120Item", targetId: id,
        // blockedReason / verifiedBy have no columns; audit detail is
        // their persisted home until the schema gains them.
        detail: { blockedReason: opts.blockedReason, verifiedById: to === "VERIFIED" ? actor.id : undefined },
      });
      return (await this.repo.findF120Item(tx, id))!;
    });
  }

  async f120Summary(actor: WorkflowActor) {
    const items = await this.listF120Items(actor);
    const now = this.now();
    const byStatus = { NOT_STARTED: 0, INVENTORIED: 0, IN_PROGRESS: 0, VERIFIED: 0, BLOCKED: 0, NOT_APPLICABLE: 0 } as Record<F120ItemStatus, number>;
    const overdueIds: string[] = [], blockedIds: string[] = [], atRiskIds: string[] = [], unownedIds: string[] = [];
    for (const item of items) {
      byStatus[item.status] += 1;
      if (item.status === "VERIFIED" || item.status === "NOT_APPLICABLE") continue;
      const due = item.dueDate?.getTime();
      if (due !== undefined && due < now.getTime()) overdueIds.push(item.id);
      else if (due !== undefined && due - now.getTime() <= 30 * 86_400_000) atRiskIds.push(item.id);
      if (item.status === "BLOCKED") blockedIds.push(item.id);
      if (!item.ownerId) unownedIds.push(item.id);
    }
    const total = items.length;
    const done = byStatus.VERIFIED + byStatus.NOT_APPLICABLE;
    return {
      total, byStatus,
      readiness: total === 0 ? "UNKNOWN" as const : done === total ? "READY" as const : "IN_PROGRESS" as const,
      readyPct: total === 0 ? null : Math.floor((done * 100) / total),
      overdueIds, blockedIds, atRiskIds, unownedIds,
      deadline: F120_DEADLINE,
      daysToDeadline: Math.ceil((new Date(F120_DEADLINE).getTime() - now.getTime()) / 86_400_000),
    };
  }
}
