// R26-B (R25F-04): claims/compliance gate. Clinic treatment, gym
// transformation, education results/placement and e-commerce/local
// price claims may not publish on a generic approval: each needs an
// evidence link/note, an expiry, a disclaimer, and a second reviewer
// who is neither the maker nor the client owner/approver.
import { identifiableDataProblems } from "./identifiable-data";

export const CLAIM_TYPES = [
  "TREATMENT", "TRANSFORMATION", "RESULTS_PLACEMENT",
  "PRICE_OFFER", "STARTING_PRICE", "GENERAL",
] as const;
export type ClaimType = (typeof CLAIM_TYPES)[number];

/** Claim types that always need the full gate (evidence+expiry+disclaimer+2nd reviewer). */
export const REGULATED_CLAIM_TYPES: readonly ClaimType[] = [
  "TREATMENT", "TRANSFORMATION", "RESULTS_PLACEMENT", "PRICE_OFFER", "STARTING_PRICE",
];

export interface ClaimInput {
  tenantId: string;
  claimType: ClaimType;
  claimText: string;
  evidenceUrl?: string | null;
  evidenceNote?: string | null;
  disclaimer?: string | null;
  validFrom?: Date | null;
  expiresAt: Date;
  makerId: string;
  ownerId?: string | null;
  secondReviewerId?: string | null;
  status?: string;
}

/** Problems blocking APPROVED/publish (empty = gate passes). */
export function claimGateProblems(claim: ClaimInput, now: Date): string[] {
  const problems: string[] = [];
  if (!claim.tenantId?.trim()) problems.push("tenantId is required");
  if (!claim.claimText?.trim()) problems.push("claimText is required");
  if (!claim.makerId?.trim()) problems.push("makerId is required");
  if (!(claim.expiresAt instanceof Date) || Number.isNaN(claim.expiresAt.getTime())) {
    problems.push("expiresAt is required — a claim without expiry never publishes");
  } else if (claim.expiresAt.getTime() <= now.getTime()) {
    problems.push("claim is expired — renew evidence and expiry before use");
  }
  if (claim.validFrom && claim.expiresAt && claim.validFrom.getTime() >= claim.expiresAt.getTime()) {
    problems.push("validFrom must be before expiresAt");
  }
  const regulated = REGULATED_CLAIM_TYPES.includes(claim.claimType);
  if (regulated) {
    const hasEvidence = Boolean(claim.evidenceUrl?.trim() || claim.evidenceNote?.trim());
    if (!hasEvidence) problems.push(`${claim.claimType} claim needs an evidence link or evidence note`);
    if (claim.evidenceUrl?.trim() && !/^https:\/\//.test(claim.evidenceUrl.trim())) {
      problems.push("evidenceUrl must be an https link");
    }
    if (!claim.disclaimer?.trim()) problems.push(`${claim.claimType} claim needs a disclaimer`);
    if (!claim.secondReviewerId?.trim()) {
      problems.push(`${claim.claimType} claim needs a second reviewer`);
    } else {
      if (claim.secondReviewerId === claim.makerId) {
        problems.push("second reviewer must differ from the maker");
      }
      if (claim.ownerId && claim.secondReviewerId === claim.ownerId) {
        problems.push("second reviewer must differ from the owner/approver");
      }
    }
  }
  problems.push(...identifiableDataProblems({
    claimText: claim.claimText, evidenceNote: claim.evidenceNote ?? "",
    disclaimer: claim.disclaimer ?? "",
  }));
  return problems;
}

export function canApproveClaim(claim: ClaimInput, now: Date): boolean {
  return claimGateProblems(claim, now).length === 0;
}

/** Effective status at read time: an APPROVED claim past expiry reads EXPIRED. */
export function effectiveClaimStatus(claim: ClaimInput, now: Date): string {
  if (claim.status === "APPROVED" && claim.expiresAt.getTime() <= now.getTime()) return "EXPIRED";
  return claim.status ?? "DRAFT";
}
