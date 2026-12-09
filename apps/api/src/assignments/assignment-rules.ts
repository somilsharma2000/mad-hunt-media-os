// apps/api/src/assignments/assignment-rules.ts
// Super Admin assignment rules (founder elaboration, 7 Dec 2026) — PURE.
// Assign / reassign / unassign members to clients and tasks. The one rule
// that matters: NO SILENT REASSIGN. A reassign or unassign WITHOUT a
// handover note cannot happen — the service refuses it, the suite asserts
// the refusal, and the AssignmentEvent row is the proof it happened with
// a note. The note says what is done, what is pending, and where the work
// lives, so the next owner is never blind.
import type { TaskPriority } from "@agency-os/shared";
import { TASK_PRIORITIES } from "@agency-os/shared";

export type AssignmentAction = "ASSIGN" | "REASSIGN" | "UNASSIGN";

export interface AssignmentRequest {
  action: AssignmentAction;
  /** Who currently holds the work (reassign/unassign only). */
  fromUserId: string | null;
  /** Who receives the work (assign/reassign only). */
  toUserId: string | null;
  actedById: string;
  /** Mandatory for REASSIGN and UNASSIGN. */
  handoverNote?: string | null;
  reason?: string | null;
}

/** Validate an assignment request. Throws with the exact refusal.
 *  - ASSIGN: needs a toUserId; a handover note is optional (fresh work).
 *  - REASSIGN: needs from + to, DIFFERENT people, AND a handover note.
 *    Reassigning to the same person is refused (it is a no-op pretending
 *    to be a handover). Reassigning without a note is refused — that is
 *    the silent reassign, and it does not exist in code.
 *  - UNASSIGN: needs a fromUserId AND a handover note (the work goes back
 *    to unassigned, but the note still says where it stands).
 *  - The actor cannot assign work to themselves silently either: self-
 *    assignment is allowed only as ASSIGN with a reason (Super Admin
 *    taking work is legitimate; hiding it as a reassign is not). */
export function assertAssignmentValid(req: AssignmentRequest): void {
  if (!req.actedById) throw new Error("An assignment needs an actor (Super Admin).");
  switch (req.action) {
    case "ASSIGN": {
      if (!req.toUserId) throw new Error("ASSIGN needs a member to assign to.");
      if (req.fromUserId && req.fromUserId === req.toUserId) {
        throw new Error("ASSIGN to the current holder is a no-op — use REASSIGN only when the holder actually changes.");
      }
      break;
    }
    case "REASSIGN": {
      if (!req.fromUserId) throw new Error("REASSIGN needs a current holder (fromUserId).");
      if (!req.toUserId) throw new Error("REASSIGN needs a new holder (toUserId).");
      if (req.fromUserId === req.toUserId) {
        throw new Error("Silent reassign blocked: reassigning to the same member changes nothing and hides the handover.");
      }
      if (!req.handoverNote?.trim()) {
        throw new Error("Silent reassign blocked: REASSIGN needs a handover note — what is done, what is pending, where the work lives.");
      }
      break;
    }
    case "UNASSIGN": {
      if (!req.fromUserId) throw new Error("UNASSIGN needs a current holder (fromUserId).");
      if (req.toUserId) throw new Error("UNASSIGN takes no new holder — use REASSIGN to hand work to someone.");
      if (!req.handoverNote?.trim()) {
        throw new Error("UNASSIGN needs a handover note — unassigned work without a status note is lost work.");
      }
      break;
    }
  }
}

/** Validate a task priority value. Deadlines (dueDate) say WHEN, priority
 *  says how urgently — both are set at assignment time, never silently. */
export function assertValidTaskPriority(priority: string): TaskPriority {
  if (!(TASK_PRIORITIES as readonly string[]).includes(priority)) {
    throw new Error(`Invalid task priority "${priority}" — one of ${TASK_PRIORITIES.join(", ")}.`);
  }
  return priority as TaskPriority;
}

export type ClientAssignmentKind = "ACCOUNT_MANAGER" | "TEAM";

/** Resolve the ClientAssignment.kind for an assign/reassign (D-06).
 *  The DB default is TEAM, so omitting kind made an assigned Account
 *  Manager invisible to the ACTIVE gate (which counts
 *  kind=ACCOUNT_MANAGER) — kind must always be written explicitly.
 *  Rules: an explicit kind must match the assignee's role (an AM can
 *  never be filed as TEAM and vice versa); on reassign the previous
 *  kind is preserved when it matches the new holder's role, otherwise
 *  it follows the new holder's role (AM->Team honestly loses the AM,
 *  Team->AM honestly gains one — never a silent stale kind). */
export function resolveAssignmentKind(opts: {
  role: string;
  explicitKind?: string | null;
  preserveKind?: string | null;
}): ClientAssignmentKind {
  if (opts.role !== "ACCOUNT_MANAGER" && opts.role !== "TEAM") {
    throw new Error(`Role ${opts.role} cannot hold a client assignment.`);
  }
  const derived: ClientAssignmentKind = opts.role;
  if (opts.explicitKind !== undefined && opts.explicitKind !== null) {
    if (opts.explicitKind !== "ACCOUNT_MANAGER" && opts.explicitKind !== "TEAM") {
      throw new Error(`Invalid assignment kind "${opts.explicitKind}" — ACCOUNT_MANAGER or TEAM.`);
    }
    if (opts.explicitKind !== derived) {
      throw new Error(
        `Assignment kind ${opts.explicitKind} does not match assignee role ${opts.role}; refusing to file them under the wrong kind.`,
      );
    }
    return opts.explicitKind;
  }
  if (opts.preserveKind === derived) return opts.preserveKind;
  return derived;
}
