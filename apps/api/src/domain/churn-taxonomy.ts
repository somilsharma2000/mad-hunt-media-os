// R37-C (C-11): churn reason taxonomy. R38-B: persisted in Tenant
// churnReason/churnNote columns (ChurnReason enum mirrors
// CHURN_REASONS below) in the same OCC update as the CHURNED
// transition; audit detail + outbox payload keep their copies.
// A CHURNED transition without a taxonomy reason is refused: free-text
// "client left" cannot be aggregated, and an unreasoned churn row is
// indistinguishable from a data-entry error.
import { validation } from "./errors";
import { identifiableDataProblems } from "../craft/identifiable-data";

export const CHURN_REASONS = [
  "PRICE", "RESULTS", "SERVICE_QUALITY", "BUSINESS_CLOSED",
  "MOVED_IN_HOUSE", "COMPETITOR", "BUDGET_CUT", "NON_PAYMENT",
  "CONTRACT_END_NO_RENEW", "OTHER",
] as const;
export type ChurnReason = (typeof CHURN_REASONS)[number];

export interface ChurnRecord { churnReason: ChurnReason; churnNote: string | null }

/** Validate the churn payload for a CHURNED transition. OTHER needs a
 *  substantive note (else OTHER becomes the unreasoned bucket). */
export function requireChurnRecord(dto: {
  churnReason?: string; churnNote?: string;
}): ChurnRecord {
  if (!dto.churnReason || !(CHURN_REASONS as readonly string[]).includes(dto.churnReason))
    throw validation(
      `CHURNED requires churnReason, one of ${CHURN_REASONS.join("/")}`, "CHURN_TAXONOMY");
  const note = dto.churnNote?.trim() || null;
  if (dto.churnReason === "OTHER" && (!note || note.length < 20))
    throw validation("churnReason OTHER requires a substantive churnNote (>=20 chars)", "CHURN_TAXONOMY");
  if (note) {
    const problems = identifiableDataProblems({ churnNote: note });
    if (problems.length) throw validation(problems.join("; "), "IDENTIFIABLE_DATA");
  }
  return { churnReason: dto.churnReason as ChurnReason, churnNote: note };
}

/** Non-churn transitions must not carry a churn payload (a reason
 *  recorded against PAUSED would pollute churn reporting). */
export function rejectChurnPayload(dto: { churnReason?: string; churnNote?: string }): void {
  if (dto.churnReason !== undefined || dto.churnNote !== undefined)
    throw validation("churnReason/churnNote are only accepted on a CHURNED transition", "CHURN_TAXONOMY");
}
