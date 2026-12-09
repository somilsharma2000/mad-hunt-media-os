// apps/api/src/specialists/handoff-machine.ts
// Handoff state machine (D-16) — PURE, no DB. Task → review → approval →
// client, with exactly ONE owner, ONE deadline, ONE approval gate, and NO
// self-approval in code.
//
// Stages: DRAFT → IN_REVIEW → APPROVED → DELIVERED_TO_CLIENT, with
// CHANGES_REQUESTED looping back to IN_REVIEW. DELIVERED_TO_CLIENT is
// terminal. Any transition not in HANDOFF_TRANSITIONS throws — there is no
// "skip review" or "reopen a delivered handoff" path.
//
// Self-approval rule: the decider must differ from BOTH the owner AND the
// user who submitted the handoff for review. (Owner and submitter are
// usually the same person; the rule names both so a delegated submission
// cannot be approved by the submitter either.) The decider must ALSO hold
// the APPROVE power for the task's module + tenant — the service checks
// that via hasPower and passes approverHasApprovePower in; the machine
// refuses to decide without it.
import { HANDOFF_TRANSITIONS } from "@agency-os/shared";
import type { HandoffStage } from "@agency-os/shared";

export type HandoffEvent = "SUBMIT" | "APPROVE" | "REQUEST_CHANGES" | "RESUBMIT" | "DELIVER";

/** The stage an event moves a handoff to, or null if the event is illegal
 *  from that stage. SUBMIT/RESUBMIT: DRAFT|CHANGES_REQUESTED → IN_REVIEW.
 *  APPROVE: IN_REVIEW → APPROVED. REQUEST_CHANGES: IN_REVIEW →
 *  CHANGES_REQUESTED. DELIVER: APPROVED → DELIVERED_TO_CLIENT. */
export function nextStage(stage: HandoffStage, event: HandoffEvent): HandoffStage | null {
  switch (event) {
    case "SUBMIT":
      return stage === "DRAFT" ? "IN_REVIEW" : null;
    case "RESUBMIT":
      return stage === "CHANGES_REQUESTED" ? "IN_REVIEW" : null;
    case "APPROVE":
      return stage === "IN_REVIEW" ? "APPROVED" : null;
    case "REQUEST_CHANGES":
      return stage === "IN_REVIEW" ? "CHANGES_REQUESTED" : null;
    case "DELIVER":
      return stage === "APPROVED" ? "DELIVERED_TO_CLIENT" : null;
  }
}

/** Assert a transition is legal. Throws with the illegal pair named. */
export function assertTransition(stage: HandoffStage, event: HandoffEvent): HandoffStage {
  const next = nextStage(stage, event);
  if (!next) {
    throw new Error(`Illegal handoff transition: ${event} from ${stage}. Allowed from ${stage}: ${HANDOFF_TRANSITIONS[stage].join(", ") || "none (terminal)"}.`);
  }
  return next;
}

export interface HandoffDecisionInput {
  stage: HandoffStage;
  ownerId: string;
  submittedById: string | null;
  deciderId: string;
  /** The service resolved this via hasPower(APPROVE, module, tenant). */
  deciderHasApprovePower: boolean;
  /** The single approval gate: an Approval row id, or null if none bound yet. */
  approvalId: string | null;
  /** Approving binds the gate; the gate must exist before APPROVE. */
  approvalIdToBind?: string | null;
}

/** Decide a handoff (APPROVE or REQUEST_CHANGES). Enforces, in order:
 *  1. The stage must be IN_REVIEW (no approving a draft, no re-deciding).
 *  2. The decider is not the owner and not the submitter (no self-approval).
 *  3. The decider holds the APPROVE power (service-resolved).
 *  4. APPROVE needs exactly one approval gate: either one is already bound
 *     or one is bound by this decision. A second, different gate is refused
 *     — one handoff, one gate, ever. */
export function decideHandoff(
  input: HandoffDecisionInput,
  decision: "APPROVE" | "REQUEST_CHANGES",
): { stage: HandoffStage; decidedById: string; approvalId: string | null } {
  if (input.stage !== "IN_REVIEW") {
    throw new Error(`Cannot decide a handoff in ${input.stage} — only IN_REVIEW can be decided.`);
  }
  if (input.deciderId === input.ownerId) {
    throw new Error("Self-approval blocked: the handoff owner cannot approve their own handoff.");
  }
  if (input.submittedById && input.deciderId === input.submittedById) {
    throw new Error("Self-approval blocked: the user who submitted the handoff cannot approve it.");
  }
  if (!input.deciderHasApprovePower) {
    throw new Error("Decider does not hold the APPROVE power for this module and client.");
  }
  if (decision === "APPROVE") {
    const gate = input.approvalIdToBind ?? input.approvalId;
    if (!gate) throw new Error("Cannot approve without an approval gate: bind one Approval first (one gate per handoff).");
    if (input.approvalId && input.approvalIdToBind && input.approvalId !== input.approvalIdToBind) {
      throw new Error("One handoff, one approval gate: a different gate is already bound and cannot be replaced.");
    }
    return { stage: "APPROVED", decidedById: input.deciderId, approvalId: gate };
  }
  return { stage: "CHANGES_REQUESTED", decidedById: input.deciderId, approvalId: input.approvalId };
}

/** A handoff's shape invariants: exactly one owner, one deadline, one gate.
 *  Checked at creation and on every read that builds a handoff payload. */
export function assertHandoffShape(h: { ownerId: string; deadline: Date | null; approvalId?: string | null }): void {
  if (!h.ownerId) throw new Error("A handoff must have exactly one owner.");
  if (!h.deadline) throw new Error("A handoff must have exactly one deadline.");
}
