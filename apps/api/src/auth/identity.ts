// apps/api/src/auth/identity.ts
// Identity mapping + scope resolution (Run16 Worker C), pure and testable.
// Mapping rule: verified token `sub` → User.keycloakId, nothing else. Role,
// tenant and contact type come from the OS user record, NEVER from token
// claims (realm_access etc. are ignored) or request body — a Keycloak role
// change alone can neither grant nor widen OS access, and an email match
// can never auto-link an account (takeover vector).
import { ROLES } from "@agency-os/shared";
import type { PowerAction, PowerModule, Role } from "@agency-os/shared";
import type { TenantContext } from "../tenancy/tenant-context";

export interface StoredIdentity {
  id: string;
  keycloakId: string;
  role: string;
  tenantId: string | null;
  isActive: boolean;
  contactType?: string | null;
  specialistType?: string | null;
  sessionsRevokedBefore?: Date | null;
}

export class IdentityShapeError extends Error {}

/** A corrupt identity record fails closed, never guessed. */
export function assertIdentityShape(user: { role: string; tenantId: string | null }): void {
  if (!(ROLES as readonly string[]).includes(user.role)) {
    throw new IdentityShapeError("Unknown role on identity record — denied.");
  }
  // R44-C: a whitespace-only / padded tenant id is corrupt, not a
  // tenant — it previously satisfied the CLIENT/VENDOR tenant check
  // and then matched no real tenant scope (or a padded lookup).
  if (user.tenantId !== null && user.tenantId !== undefined &&
      (typeof user.tenantId !== "string" || !user.tenantId || user.tenantId !== user.tenantId.trim())) {
    throw new IdentityShapeError("Tenant id on identity record is malformed — denied.");
  }
  const agencyWide = user.role === "SUPER_ADMIN" || user.role === "ADMIN" || user.role === "AUDITOR";
  if (agencyWide && user.tenantId) throw new IdentityShapeError("Agency-wide role must not carry a tenant.");
  if ((user.role === "ACCOUNT_MANAGER" || user.role === "TEAM") && user.tenantId) {
    throw new IdentityShapeError("Staff identity must not carry a tenant — scope is assignments.");
  }
  if ((user.role === "CLIENT" || user.role === "VENDOR") && !user.tenantId) {
    throw new IdentityShapeError("Client/vendor identity has no tenant — denied.");
  }
}

export interface AssignmentLike { tenantId: string }
export interface ScopeGrantLike {
  userId: string;
  module: PowerModule;
  action: PowerAction;
  tenantId: string | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
}

/** Accessible-tenant scope per role. AM/TEAM scope comes from live
 *  ClientAssignment rows ONLY: power grants are returned for policy checks
 *  on assigned tenants but NEVER widen scope (Run15 fix, regression-tested
 *  in run16-auth.spec.ts). */
export function resolveAccessibleScope(
  user: { id: string; role: string; tenantId: string | null },
  clientAssignments: readonly AssignmentLike[],
  powerGrants: readonly ScopeGrantLike[],
  /** Tenant ids from ACTIVE, unexpired, unrevoked CLIENT-scope
   *  break-glass grants held by this user (D-09 conferral). AM/TEAM
   *  only — never widens CLIENT/VENDOR/agency-wide scope, and the guard
   *  never passes these for a preview session. */
  breakGlassTenantIds: readonly string[] = [],
): { accessibleTenantIds: string[] | null; assignedTenantIds: string[] | null; grants: NonNullable<TenantContext["grants"]> } {
  if (user.role === "SUPER_ADMIN" || user.role === "ADMIN" || user.role === "AUDITOR") {
    return { accessibleTenantIds: null, assignedTenantIds: null, grants: [] };
  }
  if (user.role === "CLIENT") return { accessibleTenantIds: user.tenantId ? [user.tenantId] : [], assignedTenantIds: [], grants: [] };
  if (user.role === "VENDOR") return { accessibleTenantIds: [], assignedTenantIds: [], grants: [] };
  // R43-C fail closed: an unknown/corrupt role must not fall through to
  // the AM/TEAM assignment branch and inherit assigned+break-glass scope
  // (guard assertIdentityShape is the first line; this is the second).
  if (user.role !== "ACCOUNT_MANAGER" && user.role !== "TEAM") {
    return { accessibleTenantIds: [], assignedTenantIds: [], grants: [] };
  }
  const ids = new Set<string>();
  // R44-C: only exact, non-blank tenant ids enter scope; padded ids
  // are dropped (fail closed) rather than carried as phantom scope.
  const clean = (t: string) => typeof t === "string" && t.length > 0 && t === t.trim();
  for (const a of clientAssignments) if (clean(a.tenantId)) ids.add(a.tenantId);
  const assignedTenantIds = [...ids]; // R36-D: excl. break-glass
  if (user.role === "ACCOUNT_MANAGER" || user.role === "TEAM") {
    for (const t of breakGlassTenantIds) if (clean(t)) ids.add(t);
  }
  return {
    accessibleTenantIds: [...ids],
    assignedTenantIds,
    grants: powerGrants
      .filter((g) => g.userId === user.id)
      .map((g) => ({
        userId: g.userId, module: g.module, action: g.action,
        tenantId: g.tenantId, expiresAt: g.expiresAt, revokedAt: g.revokedAt,
      })),
  };
}

/** Extra auth facts the guard attaches to the tenant context. These are
 *  first-class TenantContext fields (authTimeSec/acr); this pair is the
 *  single read/write point so callers never touch them ad hoc. */
export type AuthContextExtras = Pick<TenantContext, "authTimeSec" | "acr">;

export function withAuthExtras<T extends TenantContext>(ctx: T, extras: AuthContextExtras): T {
  ctx.authTimeSec = extras.authTimeSec;
  ctx.acr = extras.acr;
  return ctx;
}

export function authExtrasOf(ctx: TenantContext): AuthContextExtras {
  return { authTimeSec: ctx.authTimeSec ?? null, acr: ctx.acr ?? null };
}

export type { Role };
