// R26 RETIRED AS RUNTIME TRUTH: pure logic / test fixture only.
// Canonical runtime path is the DB service named in run26/a-one-truth
// docs; nothing in app.module/domain.module wires this store.
// Run16 Worker E — approval sequencing, LOCAL DUMMY in-memory only.
// OA4-03/04/05 fixes at logic level: internal step MUST approve before the
// client step exists, exactly one named decider per step (no four simultaneous
// deciders), decisions bind to a sha256 of the submitted version, delegation
// expires, due/escalation is derived. No file bytes, no persistence.
import type { Role } from "@agency-os/shared";
import { conflict, forbidden, notFoundOpaque, validation } from "../domain/errors";

export interface ApprovalActor { id: string; role: Role; tenantId?: string | null }
export type ApprovalStepKind = "INTERNAL" | "CLIENT";
export type StepStatus = "WAITING" | "PENDING" | "APPROVED" | "CHANGES_REQUESTED" | "REJECTED" | "SUPERSEDED";
export interface ApprovalStep {
  kind: ApprovalStepKind; assignedApproverId: string;
  delegateId?: string; delegateExpiresAt?: string;
  status: StepStatus; decidedById?: string; decidedAt?: string; comment?: string; dueAt?: string;
}
export interface ApprovalVersionRecord {
  version: number; sha256: string; submittedById: string; submittedAt: string;
  status: "PENDING" | "APPROVED" | "CHANGES_REQUESTED" | "REJECTED" | "SUPERSEDED";
  steps: ApprovalStep[];
}
export interface SequencedApproval {
  id: string; tenantId: string; title: string; makerId: string;
  status: "PENDING" | "APPROVED" | "CHANGES_REQUESTED" | "REJECTED" | "CANCELLED";
  currentVersion: number; revision: number; versions: ApprovalVersionRecord[];
}
const SHA256 = /^[0-9a-f]{64}$/i;
const clone = <T>(v: T): T => structuredClone(v);

export class ApprovalSequenceStore {
  readonly kind = "LOCAL_DUMMY_IN_MEMORY" as const;
  private approvals = new Map<string, SequencedApproval>();
  private counter = 0;
  constructor(private readonly now: () => Date = () => new Date()) {}

  create(actor: ApprovalActor, dto: {
    tenantId: string; title: string; sha256: string;
    internalApproverId: string; clientApproverId: string;
    internalDueAt?: string; clientDueAt?: string;
  }): SequencedApproval {
    if (actor.role === "CLIENT") throw forbidden("Clients do not create approvals");
    if (!SHA256.test(dto.sha256 ?? "")) throw validation("sha256 must be 64 hex chars binding the exact submitted bytes", "HASH");
    if (dto.internalApproverId === actor.id) throw forbidden("Internal approver cannot be the maker", "SELF_APPROVAL");
    if (!dto.clientApproverId?.trim()) throw validation("A designated client approver is required", "REQUIRED");
    this.counter += 1;
    const approval: SequencedApproval = {
      id: `approval-local-${this.counter}`, tenantId: dto.tenantId, title: dto.title,
      makerId: actor.id, status: "PENDING", currentVersion: 1, revision: 1,
      versions: [{
        version: 1, sha256: dto.sha256.toLowerCase(), submittedById: actor.id,
        submittedAt: this.now().toISOString(), status: "PENDING",
        steps: [
          { kind: "INTERNAL", assignedApproverId: dto.internalApproverId, status: "PENDING", dueAt: dto.internalDueAt },
          // Client step is WAITING: invisible/undecidable until internal approves.
          { kind: "CLIENT", assignedApproverId: dto.clientApproverId, status: "WAITING", dueAt: dto.clientDueAt },
        ],
      }],
    };
    this.approvals.set(approval.id, approval);
    return clone(approval);
  }

  private record(actor: ApprovalActor, id: string): SequencedApproval {
    const a = this.approvals.get(id);
    if (!a) throw notFoundOpaque();
    if (actor.role === "CLIENT") {
      const current = a.versions[a.versions.length - 1];
      const clientStep = current.steps.find((s) => s.kind === "CLIENT");
      // Client sees nothing before internal approval, and only own tenant.
      if (actor.tenantId !== a.tenantId || clientStep?.status === "WAITING") throw notFoundOpaque();
    }
    return a;
  }
  get(actor: ApprovalActor, id: string): SequencedApproval { return clone(this.record(actor, id)); }
  listForClient(actor: ApprovalActor): SequencedApproval[] {
    if (actor.role !== "CLIENT" || !actor.tenantId) throw forbidden("Client queue needs a client actor");
    return clone([...this.approvals.values()].filter((a) => {
      if (a.tenantId !== actor.tenantId) return false;
      const step = a.versions[a.versions.length - 1].steps.find((s) => s.kind === "CLIENT");
      return step?.status !== "WAITING";
    }));
  }

  delegate(actor: ApprovalActor, id: string, kind: ApprovalStepKind, delegateId: string, expiresAt: string): SequencedApproval {
    const a = this.record(actor, id);
    const step = a.versions[a.versions.length - 1].steps.find((s) => s.kind === kind);
    if (!step || step.status !== "PENDING") throw conflict("Only the pending step can be delegated", "INVALID_TRANSITION");
    if (actor.id !== step.assignedApproverId && actor.role !== "SUPER_ADMIN")
      throw forbidden("Only the assigned approver (or SA) can delegate");
    if (delegateId === a.makerId) throw forbidden("Delegate cannot be the maker", "SELF_APPROVAL");
    if (Number.isNaN(Date.parse(expiresAt)) || new Date(expiresAt).getTime() <= this.now().getTime())
      throw validation("Delegation expiry must be in the future", "DATE");
    step.delegateId = delegateId; step.delegateExpiresAt = expiresAt; a.revision += 1;
    return clone(a);
  }

  decide(actor: ApprovalActor, id: string, dto: {
    decision: "APPROVED" | "CHANGES_REQUESTED" | "REJECTED";
    expectedVersion: number; expectedRevision: number; comment?: string;
  }): SequencedApproval {
    const a = this.record(actor, id);
    if (a.status !== "PENDING") throw conflict(`Approval is ${a.status}, not PENDING`, "INVALID_TRANSITION");
    if (dto.expectedVersion !== a.currentVersion || dto.expectedRevision !== a.revision)
      throw conflict(`Stale version/revision: expected v${dto.expectedVersion}/r${dto.expectedRevision}, current v${a.currentVersion}/r${a.revision}`, "STALE_VERSION");
    if (actor.id === a.makerId) throw forbidden("Maker cannot decide their own approval", "SELF_APPROVAL");
    const version = a.versions[a.versions.length - 1];
    const step = version.steps.find((s) => s.status === "PENDING");
    if (!step) throw conflict("No pending step", "INVALID_TRANSITION");
    const delegateLive = step.delegateId === actor.id && step.delegateExpiresAt !== undefined &&
      new Date(step.delegateExpiresAt).getTime() > this.now().getTime();
    if (actor.id !== step.assignedApproverId && !delegateLive)
      throw forbidden(`Step ${step.kind} is assigned to one named approver; you are not it`, "NOT_ASSIGNEE");
    if (step.kind === "CLIENT" && (actor.role !== "CLIENT" || actor.tenantId !== a.tenantId))
      throw forbidden("Client step needs the designated client approver of this tenant");
    if (step.kind === "INTERNAL" && actor.role === "CLIENT")
      throw forbidden("Internal step is staff-only");
    if (dto.decision !== "APPROVED" && !dto.comment?.trim())
      throw validation("Changes/rejection needs a comment the maker can act on", "REQUIRED");

    step.status = dto.decision; step.decidedById = actor.id;
    step.decidedAt = this.now().toISOString(); step.comment = dto.comment;
    if (dto.decision === "APPROVED") {
      const next = version.steps.find((s) => s.status === "WAITING");
      if (next) next.status = "PENDING"; // sequence advances only here
      else { version.status = "APPROVED"; a.status = "APPROVED"; }
    } else {
      version.status = dto.decision; a.status = dto.decision;
      for (const s of version.steps) if (s.status === "WAITING") s.status = "SUPERSEDED";
    }
    a.revision += 1;
    return clone(a);
  }

  /** New bytes = new version: old version superseded, sequence restarts at
   *  internal. An approved artefact can never silently change under its hash. */
  submitNewVersion(actor: ApprovalActor, id: string, dto: { sha256: string }): SequencedApproval {
    const a = this.record(actor, id);
    if (actor.id !== a.makerId && actor.role !== "SUPER_ADMIN") throw forbidden("Only the maker submits a new version");
    if (a.status === "CANCELLED" || a.status === "REJECTED") throw conflict(`Cannot resubmit a ${a.status} approval`, "INVALID_TRANSITION");
    if (!SHA256.test(dto.sha256 ?? "")) throw validation("sha256 must be 64 hex chars", "HASH");
    const old = a.versions[a.versions.length - 1];
    if (old.sha256 === dto.sha256.toLowerCase()) throw conflict("Identical hash: nothing new to approve", "SAME_VERSION");
    old.status = "SUPERSEDED";
    for (const s of old.steps) if (s.status === "PENDING" || s.status === "WAITING") s.status = "SUPERSEDED";
    a.currentVersion += 1; a.status = "PENDING"; a.revision += 1;
    a.versions.push({
      version: a.currentVersion, sha256: dto.sha256.toLowerCase(), submittedById: actor.id,
      submittedAt: this.now().toISOString(), status: "PENDING",
      steps: old.steps.map((s, i) => ({
        kind: s.kind, assignedApproverId: s.assignedApproverId,
        status: i === 0 ? "PENDING" as const : "WAITING" as const, dueAt: s.dueAt,
      })),
    });
    return clone(a);
  }

  /** Derived escalation: pending step past due (never a stored stale flag). */
  escalations(actor: ApprovalActor): { approvalId: string; step: ApprovalStepKind; assignedApproverId: string; dueAt: string }[] {
    if (actor.role === "CLIENT") throw forbidden("Escalations are staff-only");
    const out: { approvalId: string; step: ApprovalStepKind; assignedApproverId: string; dueAt: string }[] = [];
    for (const a of this.approvals.values()) {
      if (a.status !== "PENDING") continue;
      const step = a.versions[a.versions.length - 1].steps.find((s) => s.status === "PENDING");
      if (step?.dueAt && new Date(step.dueAt).getTime() < this.now().getTime())
        out.push({ approvalId: a.id, step: step.kind, assignedApproverId: step.assignedApproverId, dueAt: step.dueAt });
    }
    return out;
  }
}
