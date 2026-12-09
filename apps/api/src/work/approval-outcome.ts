// Run25-D (audit B-03/B-04/B-18, D-08/D-15): approval loop law — who on
// the client side may decide, decision-note requirement, and the maker
// outcome return (maker sees outcome + change note for their exact
// version; nobody else's queue leaks through it).

/** Client-side deciders: OWNER/APPROVER contact types only. BILLING/STAFF/
 *  VIEWER and unknown/absent contact types fail closed (D-08: contactType
 *  was ignored, so any client login could approve). */
export function canClientDecide(contactType: string | null | undefined): boolean {
  return contactType === "OWNER" || contactType === "APPROVER";
}

/** Changes/rejection without an actionable note strands the maker (B-03). */
export function validateDecisionNote(decision: string, note?: string | null): string[] {
  if (decision !== "APPROVED" && (!note?.trim() || note.trim().length < 5)) {
    return [`${decision} requires a decision note (>=5 chars) the maker can act on`];
  }
  return [];
}

export interface ApprovalLike {
  id: string;
  status: string;
  version: number;
  makerId: string;
  decidedBy?: string | null;
  decidedAt?: string | null;
  decisionNote?: string | null;
}

export interface MakerOutcome {
  approvalId: string;
  /** Exact content version the decision binds to (version lock, B-18). */
  version: number;
  status: string;
  decidedBy: string | null;
  decidedAt: string | null;
  /** Change/rejection note returned to the maker; null while pending. */
  decisionNote: string | null;
  /** Next maker action, stated plainly. */
  nextAction: "WAIT_FOR_DECISION" | "SUBMIT_NEW_VERSION" | "NONE_APPROVED" | "NONE_CLOSED";
}

export function makerOutcome(a: ApprovalLike): MakerOutcome {
  const nextAction =
    a.status === "PENDING" ? "WAIT_FOR_DECISION"
    : a.status === "CHANGES_REQUESTED" ? "SUBMIT_NEW_VERSION"
    : a.status === "APPROVED" ? "NONE_APPROVED"
    : "NONE_CLOSED";
  return {
    approvalId: a.id,
    version: a.version,
    status: a.status,
    decidedBy: a.decidedBy ?? null,
    decidedAt: a.decidedAt ?? null,
    decisionNote: a.status === "PENDING" ? null : (a.decisionNote ?? null),
    nextAction,
  };
}

/** Who may read the outcome: the maker (their work), the decider, SA/Admin.
 *  Other team members learn nothing — not even that it exists (caller
 *  maps false → opaque not_found). */
export function canReadMakerOutcome(
  viewer: { id: string; role: string }, a: ApprovalLike,
): boolean {
  return viewer.id === a.makerId || viewer.id === a.decidedBy ||
    viewer.role === "SA" || viewer.role === "SUPER_ADMIN" || viewer.role === "ADMIN";
}
