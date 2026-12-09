// R40-C: sanctioned per-use audit caller for break-glass grants.
//
// BreakGlassService.assertGrantAllows (auth/break-glass.service.ts)
// validates ACTIVE + holder + exact scope + forbidden actions and
// writes the BREAK_GLASS_USED audit row per use. R40-C added this
// wrapper; R43-B adopted it in the use route and unified guard
// CLIENT path access on the same assertion core.
//
// This wrapper is the caller contract for any code path that acts
// under a grant: the audit assertion runs FIRST and the action runs
// only after it succeeds. If the grant is invalid or the audit write
// fails, the action never runs (no silent break-glass). There is
// deliberately no retry: a retry after a partial failure would
// double-audit one use. Conferring access itself (guard scope
// resolution, connection routes) stays with the authz owner — this
// module grants nothing, it only refuses to act unaudited.
//
// Adoption (R43-B): POST admin/break-glass/:id/use
// (auth/auth.controller.ts) is the production caller of this wrapper
// for declared use, and KeycloakGuard CLIENT path access runs the
// same assertion core (auth/break-glass.service.ts
// assertGrantAllowsTx) in the guard transaction. Conferral honesty:
// CLIENT scope is conferred only on path-named audited requests;
// INTEGRATION conferral remains NOT_CONNECTED (connections stay
// Super-Admin-only) — the use route grants no access by itself.

export interface BreakGlassUseAuditor {
  assertGrantAllows: (
    grantId: string,
    action: string,
    scope: { scopeType: "INTEGRATION" | "CLIENT"; scopeId: string },
  ) => Promise<void>;
}

export interface BreakGlassUse {
  grantId: string;
  /** What the holder is about to do under the grant. Recorded in the
   *  audit detail by the service; forbidden actions are refused
   *  there (auth/policy.ts), never filtered here. */
  action: string;
  scopeType: "INTEGRATION" | "CLIENT";
  scopeId: string;
}

const MAX_ACTION_LENGTH = 200;
const MAX_ID_LENGTH = 200;

function requireBounded(value: string, field: string, max: number): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > max) {
    throw new Error(`Break-glass use refused: ${field} must be a non-empty string up to ${max} chars.`);
  }
  return value;
}

/** Run `fn` under a break-glass grant, audit-first. Validation or
 *  audit failure throws before `fn` is invoked. */
export async function auditedBreakGlassUse<T>(
  auditor: BreakGlassUseAuditor,
  use: BreakGlassUse,
  fn: () => Promise<T>,
): Promise<T> {
  const grantId = requireBounded(use?.grantId, "grantId", MAX_ID_LENGTH);
  const action = requireBounded(use?.action, "action", MAX_ACTION_LENGTH);
  const scopeId = requireBounded(use?.scopeId, "scopeId", MAX_ID_LENGTH);
  if (use.scopeType !== "INTEGRATION" && use.scopeType !== "CLIENT") {
    throw new Error("Break-glass use refused: scopeType must be INTEGRATION or CLIENT.");
  }
  await auditor.assertGrantAllows(grantId, action, { scopeType: use.scopeType, scopeId });
  return fn();
}
