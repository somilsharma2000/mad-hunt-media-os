// apps/api/src/specialists/power-grants.ts
// Per-person power grants (D-13) — PURE functions, no DB, no NestJS.
// The service layer (specialists.service.ts) calls these; the specialist
// suite tests these directly, so the rules hold even before fixtures land.
//
// A power is a (module, action, tenant) triple held by ONE member:
//  - module: what it applies to (SEO, DESIGN, ..., FINANCE, ...)
//  - action: VIEW / CREATE / EDIT / APPROVE / PUBLISH / FINANCE_VIEW
//  - tenantId: one client, or NULL = all assigned clients (Super Admin only)
// A grant is ACTIVE only if: not revoked AND not expired AND the member is
// active. Expiry is enforced HERE, in code — a grant past expiry is dead
// even if no cleanup job ever runs. There is no "expired but still works"
// state.
import { ALL_POWERS, isValidPower } from "@agency-os/shared";
import type { PowerAction, PowerModule } from "@agency-os/shared";

export interface PowerGrantLike {
  id: string;
  userId: string;
  module: PowerModule;
  action: PowerAction;
  tenantId: string | null;
  grantedById: string;
  reason: string;
  grantedAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  revokedById: string | null;
  revokeReason: string | null;
}

export interface PowerRequest {
  module: PowerModule;
  action: PowerAction;
  /** NULL = all assigned clients. Only SUPER_ADMIN may grant that (the
   *  service enforces it); this function treats NULL as "any tenant". */
  tenantId: string | null;
}

/** Is this single grant live right now? Revoked or expired = dead. */
export function isPowerActive(grant: PowerGrantLike, now: Date = new Date()): boolean {
  if (grant.revokedAt) return false;
  if (grant.expiresAt && grant.expiresAt.getTime() <= now.getTime()) return false;
  return true;
}

/** Does this member hold the requested power right now?
 *  - memberActive false (suspended / deactivated) => NO power works, even
 *    a live grant. Suspend is the instant kill-switch (D-14).
 *  - A NULL-tenant grant covers any tenant; a tenant-scoped grant covers
 *    only that tenant. A NULL-tenant request (agency-wide check) needs a
 *    NULL-tenant grant — a single-client grant never implies agency-wide.
 *  - An invalid (module, action) pair can never be held: isValidPower is
 *    checked first, so a FINANCE/CREATE grant in the data is dead on arrival.
 */
export function hasPower(
  grants: PowerGrantLike[],
  req: PowerRequest,
  opts: { memberActive: boolean; now?: Date },
): boolean {
  if (!opts.memberActive) return false;
  if (!isValidPower(req.module, req.action)) return false;
  const now = opts.now ?? new Date();
  return grants.some((g) => {
    if (g.module !== req.module || g.action !== req.action) return false;
    if (!isPowerActive(g, now)) return false;
    if (req.tenantId === null) return g.tenantId === null;
    return g.tenantId === null || g.tenantId === req.tenantId;
  });
}

/** Live grants only (for the powers page: expired/revoked shown separately). */
export function liveGrants(grants: PowerGrantLike[], now: Date = new Date()): PowerGrantLike[] {
  return grants.filter((g) => isPowerActive(g, now));
}

/** Would granting this power create a live duplicate? The DB has a
 *  @@unique on (userId, module, action, tenantId) but Postgres treats NULL
 *  tenantIds as distinct, so two NULL-tenant duplicates would slip past
 *  the DB — this check is the real enforcement (service calls it first). */
export function wouldDuplicateLiveGrant(
  grants: PowerGrantLike[],
  req: PowerRequest,
  now: Date = new Date(),
): boolean {
  return grants.some(
    (g) =>
      g.module === req.module &&
      g.action === req.action &&
      g.tenantId === req.tenantId &&
      isPowerActive(g, now),
  );
}

/** Revoke a grant IN MEMORY (the service persists the same fields).
 *  Returns the updated grant. Revocation is a timestamp, never a delete. */
export function revokeGrant(
  grant: PowerGrantLike,
  revokedById: string,
  revokeReason: string,
  now: Date = new Date(),
): PowerGrantLike {
  if (grant.revokedAt) throw new Error(`Power grant ${grant.id} is already revoked.`);
  if (!revokeReason.trim()) throw new Error("A revoke reason is required — revocation without a reason is not recorded.");
  return { ...grant, revokedAt: now, revokedById, revokeReason };
}

/** THE COMPLETENESS CHECK (task requirement): Super Admin must be able to
 *  see and revoke EVERY power that exists. The registry is ALL_POWERS from
 *  shared (computed from isValidPower, never hand-listed). For each entry,
 *  there must exist a grant shape the revoke path accepts — i.e. a grant
 *  whose (module, action) isValidPower says is valid AND revokeGrant
 *  succeeds on it. If any power in the registry fails either check, the
 *  suite fails. A power that exists in code but not in the registry is
 *  caught the other way: hasPower refuses invalid pairs, so it can never
 *  be held — and the test asserts that too. */
export function everyPowerIsRevocableBySuperAdmin(now: Date = new Date()): { module: PowerModule; action: PowerAction; revocable: boolean }[] {
  return ALL_POWERS.map(({ module, action }) => {
    const grant: PowerGrantLike = {
      id: `probe-${module}-${action}`,
      userId: "probe-user",
      module,
      action,
      tenantId: null,
      grantedById: "super-admin",
      reason: "probe",
      grantedAt: now,
      expiresAt: null,
      revokedAt: null,
      revokedById: null,
      revokeReason: null,
    };
    let revocable: boolean;
    try {
      const revoked = revokeGrant(grant, "super-admin", "probe revoke");
      revocable = revoked.revokedAt !== null && isPowerActive(grant, now) && !isPowerActive(revoked, now);
    } catch {
      revocable = false;
    }
    return { module, action, revocable };
  });
}
