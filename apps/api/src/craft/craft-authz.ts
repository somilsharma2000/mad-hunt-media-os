// R27-C: craft authorization law, following existing authz (auth/policy.ts
// + domain/authz.ts), deny by default:
//  - Tenant scope first; out-of-scope = opaque not_found (no existence leak).
//  - SA/Admin agency-wide, but Admin zero money (budget field included).
//  - AM: assigned/accessible tenants, all crafts (operations role).
//  - TEAM specialist: accessible tenants AND own craft only
//    (specialistTypes multi-hat set; legacy single type merged by caller).
//  - CLIENT: own tenant only, read-only, client-visible projection only.
//  - AUDITOR read-only staff view; VENDOR none; preview read-only;
//    inactive none.
//  - R40-A E2 allowlist: craft is scoped work — break-glass
//    (merged accessible scope) confers craft read/write here.
//  - Break-glass confers scoped WORK, never money: budget read/write needs
//    assignedTenantIds scope (assignment rows only). When the guard has
//    not supplied assignedTenantIds, AM budget access fails closed —
//    accessibleTenantIds may contain break-glass tenants and cannot
//    prove assignment. SA and client OWNER/BILLING (own tenant) excepted.
import { forbidden, notFoundOpaque } from "../domain/errors";
import type { SpecialistType } from "@agency-os/shared";

export interface CraftActor {
  id: string;
  role: string;
  tenantId: string | null;
  accessibleTenantIds: string[] | null; // null = agency-wide (SA/Admin/Auditor)
  assignedTenantIds?: string[] | null; // assignment rows only, excl. break-glass
  specialistTypes?: readonly string[];
  contactType?: string | null;
  isActive?: boolean;
  isPreview?: boolean;
}

export function inCraftScope(actor: CraftActor, tenantId: string): boolean {
  if (!tenantId || !actor.id?.trim() || actor.isActive === false) return false;
  if (["SUPER_ADMIN", "ADMIN", "AUDITOR"].includes(actor.role)) return true;
  if (actor.role === "CLIENT") return actor.tenantId === tenantId;
  if (actor.role === "ACCOUNT_MANAGER" || actor.role === "TEAM")
    return (actor.accessibleTenantIds ?? []).includes(tenantId);
  return false;
}

/** Scope gate: opaque denial so cross-client existence never leaks. */
export function assertCraftScope(actor: CraftActor, tenantId: string): void {
  if (!actor.id?.trim() || actor.isActive === false)
    throw forbidden("Inactive or unidentified actor has no access", "AUTHZ");
  if (!inCraftScope(actor, tenantId)) throw notFoundOpaque();
}

export function assertCraftRead(actor: CraftActor, tenantId: string, craft: SpecialistType): void {
  assertCraftScope(actor, tenantId);
  if (actor.role === "TEAM" && !(actor.specialistTypes ?? []).includes(craft))
    throw forbidden(`Specialists may only access their own craft (${craft} is not theirs)`, "AUTHZ");
  if (actor.role === "VENDOR") throw forbidden("Vendors have no craft access", "AUTHZ");
}

export function assertCraftWrite(actor: CraftActor, tenantId: string, craft: SpecialistType): void {
  assertCraftScope(actor, tenantId);
  if (actor.isPreview) throw forbidden("Preview sessions are read-only", "AUTHZ");
  if (["SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER"].includes(actor.role)) return;
  if (actor.role === "TEAM") {
    if (!(actor.specialistTypes ?? []).includes(craft))
      throw forbidden(`Specialists may only write their own craft (${craft} is not theirs)`, "AUTHZ");
    return;
  }
  throw forbidden(`${actor.role} may not write craft records`, "AUTHZ");
}

/** Staff-only surfaces (competitor intel, claims, KPI apply). TEAM may
 *  read competitor/claim records in scope and make claims; writes that
 *  publish intel/compliance state are SA/Admin/AM. */
export function assertStaffWrite(actor: CraftActor, tenantId: string): void {
  assertCraftScope(actor, tenantId);
  if (actor.isPreview) throw forbidden("Preview sessions are read-only", "AUTHZ");
  if (!["SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER"].includes(actor.role))
    throw forbidden("This action is Super Admin / Admin / assigned AM only", "AUTHZ");
}
export function assertStaffRead(actor: CraftActor, tenantId: string): void {
  assertCraftScope(actor, tenantId);
  if (actor.role === "CLIENT" || actor.role === "VENDOR")
    throw forbidden("Staff-only record", "AUTHZ");
}

/** Money law for budget fields. Write: SA, or AM in ASSIGNED scope.
 *  Read: same, plus client OWNER/BILLING on own tenant. Admin/Team/
 *  Auditor/break-glass-only scope: never. */
export function canSeeBudget(actor: CraftActor, tenantId: string): boolean {
  if (actor.role === "SUPER_ADMIN") return true;
  if (actor.role === "ACCOUNT_MANAGER")
    return actor.assignedTenantIds != null && actor.assignedTenantIds.includes(tenantId);
  if (actor.role === "CLIENT")
    return actor.tenantId === tenantId &&
      (actor.contactType === "OWNER" || actor.contactType === "BILLING");
  return false;
}
export function assertCanWriteBudget(actor: CraftActor, tenantId: string): void {
  const ok = actor.role === "SUPER_ADMIN" ||
    (actor.role === "ACCOUNT_MANAGER" && actor.assignedTenantIds != null &&
      actor.assignedTenantIds.includes(tenantId));
  if (!ok)
    throw forbidden(
      "Budget is money: Super Admin / assigned AM only (break-glass and Admin never confer money)",
      "AUTHZ",
    );
}
