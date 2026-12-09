// R25 One Truth — THE authorization decision point for the
// domain / workflows / ops HTTP surfaces (audit D-08). Before this,
// scope/money/contact rules were re-implemented (and diverged) in
// domain.service, db-workflow-common and finance/invoice canViewMoney:
// AM money without assignment checks in one path, Team-with-grant
// blocked in another, client contactType ignored everywhere.
//
// Unified law (deny by default):
//  - Inactive / VENDOR / AUDITOR: no domain-surface access at all.
//  - client:read — SA/Admin agency-wide; AM/Team ASSIGNED tenants
//    only (assignedTenantIds, excl. break-glass; absent fails
//    closed); CLIENT own tenant only. R40-A (R39-E2 ruling):
//    break-glass confers ONLY scoped work — task/project/ticket
//    (incl. tenant:read thread-create gate), thread and craft
//    surfaces. Client record, file, agreement, approval and report
//    reads are assigned-only for staff, never break-glass.
//  - money:read — SA; AM for an ASSIGNED tenant; CLIENT own tenant
//    AND contactType OWNER/BILLING only. Admin/Team NEVER, and a
//    per-person grant never widens money (Admin zero-money law).
//  - client:create / client:transition — SA/Admin.
//  - ticket:create/message — anyone who can read the client, except
//    CLIENT contactType VIEWER (read-only contact) may not create;
//    internal messages are staff-only; client ticket transition is
//    close-only (RESOLVED -> CLOSED enforced by the service).
//  - report:staff — SA or assigned AM (Admin has no reports surface).
//  - onboarding:staff — SA/Admin/assigned AM.
// Denials on tenant-scoped reads are OPAQUE (not_found) so cross-client
// existence never leaks; role-only denials are forbidden.
import { forbidden, notFoundOpaque } from "./errors";

export interface PowerGrantLike {
  module: string; action: string; tenantId?: string | null;
  expiresAt?: Date | string | null; revokedAt?: Date | string | null;
}
export interface CanonicalActor {
  id: string;
  role: string; // DB Role enum value, guard-derived only
  tenantId: string | null;
  accessibleTenantIds: string[] | null; // null = agency-wide (SA/Admin)
  contactType?: string | null;
  isActive?: boolean;
  /** R26: tenant ids from live ClientAssignment rows ONLY, when the
   *  guard supplies them separately. Money/report-staff law reads
   *  THIS list, so a break-glass-conferred tenant (merged into
   *  accessibleTenantIds by the guard, D-09) confers scoped work
   *  access but never money. R36-D: absent FAILS CLOSED for AM
   *  money/report-staff (craft-authz precedent) — the merged list
   *  cannot distinguish assignment from break-glass, so trusting it
   *  let break-glass confer money. Guard plumbing must supply it. */
  assignedTenantIds?: string[] | null;
  /** R26: live PowerGrant rows for this actor (guard-loaded). Grants
   *  may allow a named action inside already-accessible scope; they
   *  NEVER widen tenant scope and NEVER widen money. */
  powerGrants?: readonly PowerGrantLike[];
}

export type AuthzAction =
  | "client:read" | "money:read" | "client:create" | "client:transition"
  | "ticket:read" | "ticket:create" | "ticket:transition"
  | "ticket:message" | "ticket:message:internal"
  | "report:staff" | "onboarding:staff" | "tenant:read"
  | "lead:staff" | "project:read" | "project:write"
  | "task:read" | "task:write" | "task:assign"
  | "approval:read" | "approval:decide" | "report:read" | "report:publish"
  | "file:read" | "agreement:read" | "agreement:write"
  | "settings:read" | "settings:write" | "audit:read" | "user:list";

export interface AuthzDecision { allow: boolean; reason: string; opaque: boolean }

const allow = (reason: string): AuthzDecision => ({ allow: true, reason, opaque: false });
const deny = (reason: string, opaque = true): AuthzDecision => ({ allow: false, reason, opaque });

export function isAgencyWide(actor: CanonicalActor): boolean {
  return actor.role === "SUPER_ADMIN" || actor.role === "ADMIN";
}
/** Assignment/ownership scope for one tenant (not money law). */
export function inTenantScope(actor: CanonicalActor, tenantId: string): boolean {
  if (!tenantId) return false;
  if (isAgencyWide(actor)) return true;
  if (actor.role === "CLIENT") return actor.tenantId === tenantId;
  if (actor.role === "ACCOUNT_MANAGER" || actor.role === "TEAM")
    return (actor.accessibleTenantIds ?? []).includes(tenantId);
  return false;
}

/** Assignment-only scope (excludes break-glass conferral).
 *  R36-D fail-closed: when assignedTenantIds was never supplied, an
 *  AM's merged accessibleTenantIds may contain break-glass tenants,
 *  so it must not prove assignment. SA/Admin (agency-wide) and
 *  CLIENT (own tenant) do not depend on the list. */
export function inAssignedScope(actor: CanonicalActor, tenantId: string): boolean {
  if (isAgencyWide(actor)) return true;
  if (actor.assignedTenantIds === undefined)
    return actor.role === "CLIENT" && actor.tenantId === tenantId;
  if (actor.role === "CLIENT") return actor.tenantId === tenantId;
  return (actor.assignedTenantIds ?? []).includes(tenantId);
}
export function hasPowerGrant(
  actor: CanonicalActor, module: string, action: string, tenantId?: string,
  now: Date = new Date(),
): boolean {
  return (actor.powerGrants ?? []).some((g) =>
    g.module === module && g.action === action && !g.revokedAt &&
    (!g.expiresAt || new Date(g.expiresAt).getTime() > now.getTime()) &&
    (!g.tenantId || g.tenantId === tenantId));
}

/** R40-A (R39-E1) exact-tenant grant law: decision/publish grants
 *  (approval:decide, report:publish) honour ONLY a grant pinned to
 *  this tenant. A null-tenant grant is NOT a wildcard here — one
 *  law for both actions, so bulk-created null-tenant rows can never
 *  widen a decision surface. (hasPowerGrant's null-tenant meaning
 *  survives only where the caller also requires assigned scope and
 *  the action is not a decision, e.g. task:assign.) */
export function hasExactTenantPowerGrant(
  actor: CanonicalActor, module: string, action: string, tenantId: string,
  now: Date = new Date(),
): boolean {
  return (actor.powerGrants ?? []).some((g) =>
    g.module === module && g.action === action && g.tenantId === tenantId &&
    !g.revokedAt &&
    (!g.expiresAt || new Date(g.expiresAt).getTime() > now.getTime()));
}

/** R40-A (R39-E3): agency Setting values are SA-written arbitrary
 *  JSON — they may hold secrets, so non-SA readers see ONLY this
 *  explicit allowlist (fail-closed: a new key is invisible to
 *  Admin/AM until reviewed and added here). SA reads all. */
export const STAFF_READABLE_SETTING_KEYS: readonly string[] = ["agency.name"];

export function decideAuthz(
  actor: CanonicalActor, action: AuthzAction, tenantId?: string,
): AuthzDecision {
  if (!actor?.id?.trim()) return deny("no actor identity", false);
  if (actor.isActive === false) return deny("inactive actor", false);
  if (actor.role === "VENDOR" || actor.role === "AUDITOR")
    return deny(`${actor.role} has no domain-surface access`, false);

  switch (action) {
    case "client:create":
    case "client:transition":
      return isAgencyWide(actor)
        ? allow("SA/Admin client lifecycle")
        : deny("client lifecycle is Super Admin / Admin only", false);
    case "money:read": {
      if (!tenantId) return deny("money read must name a tenant");
      if (actor.role === "SUPER_ADMIN") return allow("super admin money");
      if (actor.role === "ACCOUNT_MANAGER")
        return inAssignedScope(actor, tenantId)
          ? allow("assigned AM money")
          : deny("AM money is assigned-client only (break-glass never confers money)");
      if (actor.role === "CLIENT") {
        if (actor.tenantId !== tenantId) return deny("client money is own tenant only");
        return actor.contactType === "OWNER" || actor.contactType === "BILLING"
          ? allow("client billing contact money")
          : deny("client money is OWNER/BILLING contact only");
      }
      // ADMIN / TEAM: zero money, grants never widen.
      return deny("money is Super Admin / assigned AM / client billing contact only", false);
    }
    case "report:staff":
      if (!tenantId) return deny("report staff must name a tenant");
      return actor.role === "SUPER_ADMIN" ||
        (actor.role === "ACCOUNT_MANAGER" && inAssignedScope(actor, tenantId))
        ? allow("report staff")
        : deny("reports are Super Admin / assigned AM only");
    case "onboarding:staff":
      if (!tenantId) return deny("onboarding staff must name a tenant");
      return isAgencyWide(actor) ||
        (actor.role === "ACCOUNT_MANAGER" && inAssignedScope(actor, tenantId))
        ? allow("onboarding staff (assigned only; break-glass never confers PII)")
        : deny("onboarding is SA/Admin/assigned AM only");
    case "ticket:create":
      if (!tenantId || !inTenantScope(actor, tenantId)) return deny("ticket outside actor scope");
      if (actor.role === "CLIENT" && actor.contactType === "VIEWER")
        return deny("VIEWER contact cannot raise tickets", false);
      return allow("ticket create in scope");
    case "ticket:message:internal":
      if (!tenantId || !inTenantScope(actor, tenantId)) return deny("ticket outside actor scope");
      return actor.role === "CLIENT"
        ? deny("clients cannot post internal messages", false)
        : allow("staff internal message");
    case "ticket:transition":
      if (!tenantId || !inTenantScope(actor, tenantId)) return deny("ticket outside actor scope");
      return allow(actor.role === "CLIENT" ? "client close-only (service-enforced)" : "staff ticket workflow");
    case "client:read":
      // R40-A E2: client RECORD assigned-only for staff; break-glass
      // scoped work does not include the client record.
      if (!tenantId) return deny("read must name a tenant");
      if (actor.role === "CLIENT")
        return actor.tenantId === tenantId ? allow("client own record") : deny("outside actor scope");
      return isAgencyWide(actor) ||
        ((actor.role === "ACCOUNT_MANAGER" || actor.role === "TEAM") && inAssignedScope(actor, tenantId))
        ? allow("client record in assigned scope") : deny("outside actor scope");
    case "tenant:read":
    case "ticket:read":
    case "ticket:message":
      // Scoped-work gate (thread create / tickets): merged scope,
      // i.e. break-glass conferred — R40-A allowlist, see header.
      if (!tenantId) return deny("read must name a tenant");
      return inTenantScope(actor, tenantId)
        ? allow("in tenant scope")
        : deny("outside actor scope");
    case "lead:staff":
      // Canonical DB lead law (DbLifecycleFinanceService): SA/Admin/AM.
      // R40-A E3: role gate only — the service owner-scopes AM to
      // own pipeline (list/move/proposal opaque for others' leads)
      // and redacts estimatedValuePaise for non-SA, so no
      // cross-client PII/money rides this gate. A lead:manage-style
      // grant does not widen this (CRM grants stay policy-surface).
      return ["SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER"].includes(actor.role)
        ? allow("lead staff") : deny("lead pipeline is SA/Admin/AM only", false);
    case "user:list":
      return actor.role === "CLIENT"
        ? deny("clients cannot list users", false) : allow("staff user list (service-scoped)");
    case "audit:read":
      return actor.role === "SUPER_ADMIN"
        ? allow("super admin audit") : deny("audit log is Super Admin only", false);
    case "settings:read":
      // R40-A E3: SA reads all; Admin/AM pass this gate but the
      // service filters to STAFF_READABLE_SETTING_KEYS (above).
      return ["SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER"].includes(actor.role)
        ? allow("settings read (non-SA allowlist-filtered)") : deny("settings are SA/Admin/AM only", false);
    case "settings:write":
      // No PowerModule maps to settings; a grant never widens this.
      return actor.role === "SUPER_ADMIN"
        ? allow("super admin settings") : deny("settings write is Super Admin only", false);
    case "project:write":
      if (!tenantId || !inTenantScope(actor, tenantId)) return deny("outside actor scope");
      return ["SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER"].includes(actor.role)
        ? allow("SA/Admin/assigned-AM write") : deny("write is SA/Admin/AM only", false);
    case "agreement:write":
      // R39-C: contracts are decision/legal state (create/VOID/
      // TERMINATE), not break-glass scoped work — assigned AM only,
      // same class as approval:decide/onboarding PII (F-E1 sibling).
      if (!tenantId || !inTenantScope(actor, tenantId)) return deny("outside actor scope");
      return isAgencyWide(actor) ||
        (actor.role === "ACCOUNT_MANAGER" && inAssignedScope(actor, tenantId))
        ? allow("SA/Admin/assigned-AM agreement write")
        : deny("agreement write is SA/Admin/assigned-AM only (break-glass confers work, not contracts)", false);
    case "task:write":
      if (!tenantId || !inTenantScope(actor, tenantId)) return deny("outside actor scope");
      return actor.role === "CLIENT"
        ? deny("clients cannot write tasks", false) : allow("staff task write in scope");
    case "task:assign":
      if (!tenantId || !inTenantScope(actor, tenantId)) return deny("outside actor scope");
      // R39-C: a null-tenant grant covers ASSIGNED tenants only
      // (auth/policy.ts); merged accessible scope would let it ride
      // break-glass into another client's roster decisions.
      return isAgencyWide(actor) ||
        (hasPowerGrant(actor, "PROJECTS", "EDIT", tenantId) && inAssignedScope(actor, tenantId))
        ? allow("SA/Admin or PROJECTS/EDIT grant in assigned scope")
        : deny("task assignment is SA/Admin or PROJECTS/EDIT grant in assigned scope only", false);
    case "approval:decide":
      if (!tenantId || !inTenantScope(actor, tenantId)) return deny("outside actor scope");
      if (actor.role === "CLIENT")
        return actor.contactType === "OWNER" || actor.contactType === "APPROVER"
          ? allow("client OWNER/APPROVER decide") : deny("client decide is OWNER/APPROVER only", false);
      return isAgencyWide(actor) ||
        ((actor.role === "ACCOUNT_MANAGER" || hasExactTenantPowerGrant(actor, "APPROVALS", "APPROVE", tenantId)) && inAssignedScope(actor, tenantId))
        ? allow("approver in assigned scope") : deny("staff decide is assigned-scope only (break-glass confers work, not decisions)", false);
    case "report:publish":
      if (!tenantId) return deny("report publish must name a tenant");
      return actor.role === "SUPER_ADMIN" ||
        (actor.role === "ACCOUNT_MANAGER" && inAssignedScope(actor, tenantId)) ||
        (inAssignedScope(actor, tenantId) && hasExactTenantPowerGrant(actor, "REPORTS", "PUBLISH", tenantId))
        ? allow("report publisher") : deny("report publish is SA/assigned-AM/REPORTS-PUBLISH grant only");
    case "agreement:read":
      // R39-C: staff contract visibility is assigned-only (above);
      // CLIENT keeps own-tenant read.
      if (!tenantId) return deny("read must name a tenant");
      if (actor.role === "CLIENT")
        return actor.tenantId === tenantId ? allow("client own agreements") : deny("outside actor scope");
      return isAgencyWide(actor) ||
        ((actor.role === "ACCOUNT_MANAGER" || actor.role === "TEAM") && inAssignedScope(actor, tenantId))
        ? allow("agreement reader in assigned scope") : deny("outside actor scope");
    case "project:read":
    case "task:read":
      // R40-A E2 scoped-work allowlist: merged (break-glass) scope.
      if (!tenantId) return deny("read must name a tenant");
      if (action === "task:read" && actor.role === "CLIENT")
        return deny("internal tasks are never client-visible", false);
      return inTenantScope(actor, tenantId)
        ? allow("in tenant scope") : deny("outside actor scope");
    case "approval:read":
    case "file:read":
      // R40-A E2: assigned-only for staff (absent list fails
      // closed); CLIENT own tenant; SA/Admin agency-wide.
      if (!tenantId) return deny("read must name a tenant");
      if (actor.role === "CLIENT")
        return actor.tenantId === tenantId ? allow("client own tenant") : deny("outside actor scope");
      return isAgencyWide(actor) ||
        ((actor.role === "ACCOUNT_MANAGER" || actor.role === "TEAM") && inAssignedScope(actor, tenantId))
        ? allow("assigned-scope read") : deny("outside actor scope");
    case "report:read":
      if (!tenantId) return deny("read must name a tenant");
      if (actor.role === "CLIENT")
        return actor.tenantId === tenantId ? allow("client published reports (service-filtered)") : deny("outside actor scope");
      return actor.role === "SUPER_ADMIN" ||
        (actor.role === "ACCOUNT_MANAGER" && inAssignedScope(actor, tenantId)) ||
        (actor.role === "TEAM" && inAssignedScope(actor, tenantId))
        ? allow("report reader") : deny("reports are SA/assigned-AM/assigned-Team/client-published only");
    default:
      return deny("unknown action", false);
  }
}

/** Throwing form: opaque denials become identical not_found; role-only
 *  denials become forbidden with the reason. */
export function assertAuthz(
  actor: CanonicalActor, action: AuthzAction, tenantId?: string,
): void {
  const d = decideAuthz(actor, action, tenantId);
  if (d.allow) return;
  if (d.opaque) throw notFoundOpaque();
  throw forbidden(d.reason, "AUTHZ");
}
