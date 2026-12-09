// apps/api/src/auth/policy.ts
// Pure, enforceable authorization policy (no DB, no NestJS). Services and
// controllers MUST call decide()/assertAllowed() before touching data;
// tenant scope alone (assertTenantAccess) is NOT authorization — e.g. an
// ADMIN may reach every tenant for operations yet must see ZERO money.
//
// Role rules encoded here (deny by default; anything unlisted is denied):
//  - SUPER_ADMIN: ultimate authority (preview read-only still binds).
//  - ADMIN: agency-wide operations, ZERO money (FINANCE denied even with a
//    grant), no Integrations, no user/role administration.
//  - ACCOUNT_MANAGER: assigned clients only (accessibleTenantIds is the
//    assignment authority — a grant for an unassigned client does NOT widen
//    it). Role floor = VIEW on client-work modules; writes need a live
//    per-person grant.
//  - TEAM (incl. specialists): assigned clients only; needs a live grant or
//    ownership. Finance is view-only: FINANCE_VIEW with a live grant, never
//    any other finance action (invalid pairs are dead on arrival).
//  - CLIENT: own tenant only; drafts/internal states are invisible; contact
//    type gates money (OWNER/BILLING only) and approvals.
//  - VENDOR: per-task only (must be an assignee), never tenant-wide, no money.
//  - AUDITOR: read-only everywhere, no mutations.
// Per-person grants: expiry and revocation are checked on every decision;
// an expired/revoked grant is dead even if no cleanup job ever ran.
// Offboarding: isActive=false denies everything, and applyOffboarding()
// revokes grants + assignments + sessions as one immutable transformation.
import { BREAK_GLASS, isValidPower } from "@agency-os/shared";
import type { PowerAction, PowerModule, Role } from "@agency-os/shared";
import type { TenantContext } from "../tenancy/tenant-context";

export type PolicyModule = PowerModule | "INTEGRATIONS" | "USERS" | "AUDIT";
export type PolicyAction = PowerAction;

export interface GrantLike {
  userId: string;
  module: PowerModule;
  action: PowerAction;
  tenantId: string | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
}

export interface Actor {
  userId: string;
  role: Role;
  tenantId: string | null;
  /** null = agency-wide (SUPER_ADMIN / ADMIN / AUDITOR). For AM/TEAM this is
   *  the assigned-client list; for CLIENT exactly [ownTenant]; VENDOR []. */
  accessibleTenantIds: string[] | null;
  /** Assignment-row tenants ONLY (excl. break-glass conferral merged into
   *  accessibleTenantIds). R43-C: when supplied, a tenant reachable only
   *  via break-glass gets scoped work modules only (PROJECTS/TICKETS) —
   *  never CRM/APPROVALS/REPORTS/FINANCE/specialist modules (R40-A E2
   *  ruling; this surface previously dropped the list in
   *  actorFromContext, so break-glass silently widened every module).
   *  Absent = legacy pure fixture; actorFromContext always supplies it
   *  ([] when the context lacks it, fail closed). */
  assignedTenantIds?: string[] | null;
  isActive: boolean;
  contactType?: string | null;
  specialistType?: string | null;
  grants?: readonly GrantLike[];
  isPreview?: boolean;
  previewExpiresAt?: Date | null;
}

export interface PolicyRequest {
  module: PolicyModule;
  action: PolicyAction;
  tenantId?: string | null;
  /** Resource lifecycle state, e.g. DRAFT / PUBLISHED / DELIVERED_TO_CLIENT. */
  status?: string | null;
  ownerId?: string | null;
  assigneeIds?: readonly string[];
}

export interface Decision {
  allow: boolean;
  reason: string;
}

const allow = (reason: string): Decision => ({ allow: true, reason });
const deny = (reason: string): Decision => ({ allow: false, reason });

const READ_ACTIONS: ReadonlySet<string> = new Set(["VIEW", "FINANCE_VIEW"]);
/** States a client may ever see. Everything else (DRAFT, IN_REVIEW,
 *  CHANGES_REQUESTED, APPROVED-but-not-delivered, ...) is invisible. */
export const CLIENT_VISIBLE_STATUSES: ReadonlySet<string> = new Set([
  "PUBLISHED",
  "DELIVERED_TO_CLIENT",
  "SENT",
  "OPEN",
  "IN_PROGRESS",
  "WAITING_ON_CLIENT",
  "RESOLVED",
  "CLOSED",
  "PAID",
  "UNPAID",
  "OVERDUE",
  "ACTIVE",
  "COMPLETED",
]);
const AM_VIEW_FLOOR: ReadonlySet<string> = new Set([
  "CRM", "PROJECTS", "APPROVALS", "REPORTS", "TICKETS",
]);
/** R43-C / R40-A E2: modules break-glass may confer on an unassigned
 *  tenant — scoped work only (task/project/ticket). Thread/craft have
 *  their own authz surfaces; everything else is assigned-only. */
const BREAK_GLASS_MODULES: ReadonlySet<string> = new Set(["PROJECTS", "TICKETS"]);

export function isGrantLive(grant: GrantLike, now: Date): boolean {
  if (grant.revokedAt) return false;
  // Invalid dates fail closed: NaN comparisons are always false, so an
  // unparseable expiry would otherwise read as "never expires".
  if (grant.expiresAt && (!Number.isFinite(grant.expiresAt.getTime()) || grant.expiresAt.getTime() <= now.getTime())) return false;
  return true;
}

function hasLiveGrant(actor: Actor, req: PolicyRequest, now: Date): boolean {
  if (req.module === "INTEGRATIONS" || req.module === "USERS" || req.module === "AUDIT") return false;
  return (actor.grants ?? []).some(
    (g) =>
      g.userId === actor.userId &&
      g.module === req.module &&
      g.action === req.action &&
      isGrantLive(g, now) &&
      // R43-C / R40-A E1 exact-tenant law on this surface too: decision /
      // publish powers (APPROVALS/APPROVE, REPORTS/PUBLISH) honour ONLY a
      // grant pinned to this tenant; a null-tenant row is not a wildcard.
      ((req.module === "APPROVALS" && req.action === "APPROVE") ||
       (req.module === "REPORTS" && req.action === "PUBLISH")
        ? g.tenantId !== null && g.tenantId === req.tenantId
        // A null-tenant grant covers assigned tenants only (assignment
        // scope is checked separately); a tenant grant covers exactly
        // that tenant. An agency-wide request (tenantId null) needs a
        // null-tenant grant.
        : req.tenantId == null ? g.tenantId === null : g.tenantId === null || g.tenantId === req.tenantId),
  );
}

export function decide(actor: Actor, req: PolicyRequest, now: Date = new Date()): Decision {
  if (!actor.userId?.trim()) return deny("no actor identity");
  if (!actor.isActive) return deny("inactive/offboarded user has no access");
  if (actor.isPreview) {
    // A preview with no (or an invalid) expiry is not a bounded session.
    if (!actor.previewExpiresAt || !Number.isFinite(actor.previewExpiresAt.getTime()) || actor.previewExpiresAt.getTime() <= now.getTime()) {
      return deny("preview session expired");
    }
    if (!READ_ACTIONS.has(req.action)) return deny("preview sessions are read-only");
  }
  const isMoney = req.module === "FINANCE";
  if (!isMoney && req.module !== "INTEGRATIONS" && req.module !== "USERS" && req.module !== "AUDIT") {
    if (!isValidPower(req.module, req.action)) return deny(`invalid power ${req.module}/${req.action}`);
  }
  if (isMoney && req.action !== "FINANCE_VIEW" && actor.role !== "SUPER_ADMIN") {
    // Finance writes are Super-Admin-only by construction (D-13).
    return deny("finance is view-only for every non-Super-Admin role");
  }

  switch (actor.role) {
    case "SUPER_ADMIN":
      return allow("super admin");
    case "AUDITOR":
      if (req.module === "INTEGRATIONS" || req.module === "USERS") return deny("auditor: no integrations/user admin");
      return READ_ACTIONS.has(req.action) ? allow("auditor read-only") : deny("auditor is read-only");
    case "ADMIN": {
      if (isMoney) return deny("admin has zero money access");
      if (req.module === "INTEGRATIONS") return deny("integrations are Super-Admin only");
      if (req.module === "USERS") return deny("user/role administration is Super-Admin only");
      if (req.module === "AUDIT") return req.action === "VIEW" ? allow("admin audit view") : deny("audit log is append-only");
      return allow("admin agency-wide operations (non-money)");
    }
    case "CLIENT": {
      if (!actor.tenantId || req.tenantId !== actor.tenantId) return deny("client: own tenant only");
      if (req.status != null && !CLIENT_VISIBLE_STATUSES.has(req.status)) {
        return deny(`client cannot see ${req.status} resources`);
      }
      if (isMoney) {
        if (actor.contactType !== "OWNER" && actor.contactType !== "BILLING") {
          return deny("client money is OWNER/BILLING contact only");
        }
        return allow("client billing contact, own tenant");
      }
      if (req.module === "INTEGRATIONS" || req.module === "USERS" || req.module === "AUDIT") {
        return deny("client: module not available");
      }
      if (req.action === "VIEW") return allow("client view, own tenant");
      if (req.action === "APPROVE" && req.module === "APPROVALS" && (actor.contactType === "OWNER" || actor.contactType === "APPROVER")) {
        return allow("client approver, own tenant");
      }
      // R44-C fail closed: only a KNOWN non-viewer contact may raise a
      // ticket. Null/unknown contactType (corrupt or unprovisioned
      // identity) previously passed the `!== "VIEWER"` test.
      if (req.action === "CREATE" && req.module === "TICKETS" &&
          (actor.contactType === "OWNER" || actor.contactType === "APPROVER" ||
           actor.contactType === "BILLING" || actor.contactType === "STAFF")) {
        return allow("client may raise a ticket");
      }
      return deny("client action not permitted");
    }
    case "VENDOR": {
      if (isMoney || req.module === "INTEGRATIONS" || req.module === "USERS" || req.module === "AUDIT") {
        return deny("vendor: module not available");
      }
      // R43-C: a vendor identity is tenant-bound; being named assignee on
      // another tenant's task (data-mix / stray assignment) confers nothing.
      // R44-C: the request must NAME that tenant — omitting tenantId
      // previously skipped the binding entirely, so an assignee check
      // alone authorised a task from any tenant.
      if (!actor.tenantId || req.tenantId !== actor.tenantId) {
        return deny("vendor: own tenant only (request must name it)");
      }
      const assigned = (req.assigneeIds ?? []).includes(actor.userId) || req.ownerId === actor.userId;
      if (!assigned) return deny("vendor: assigned tasks only");
      return req.action === "VIEW" || req.action === "EDIT"
        ? allow("vendor assigned task")
        : deny("vendor action not permitted");
    }
    case "ACCOUNT_MANAGER":
    case "TEAM": {
      if (req.module === "INTEGRATIONS" || req.module === "USERS" || req.module === "AUDIT") {
        return deny("integrations/user-admin/audit are not AM/TEAM modules");
      }
      // Assignment scope is the hard boundary: partial assignment means the
      // unassigned client is invisible even if a stray grant names it.
      if (req.tenantId == null) return deny("AM/TEAM requests must name an assigned tenant");
      if (!actor.accessibleTenantIds || !actor.accessibleTenantIds.includes(req.tenantId)) {
        return deny("tenant is not assigned to this member");
      }
      // R43-C: reachable-but-not-assigned = break-glass conferral (or an
      // unsupplied assignment list from actorFromContext). Scoped work
      // modules only; money/CRM/approval/report/specialist reads stay
      // assigned-only even with a live grant or AM view floor.
      if (actor.assignedTenantIds !== undefined &&
          !(actor.assignedTenantIds ?? []).includes(req.tenantId) &&
          !BREAK_GLASS_MODULES.has(req.module)) {
        return deny("break-glass confers scoped work only; this module is assigned-only");
      }
      if (isMoney) {
        return hasLiveGrant(actor, req, now)
          ? allow("specialist/AM finance view-only via live grant")
          : deny("finance view requires a live FINANCE_VIEW grant");
      }
      if (actor.role === "ACCOUNT_MANAGER" && req.action === "VIEW" && AM_VIEW_FLOOR.has(req.module)) {
        return allow("AM view floor on assigned client");
      }
      if (req.action === "VIEW" && req.ownerId === actor.userId) return allow("owner view");
      if (hasLiveGrant(actor, req, now)) return allow("live per-person grant on assigned client");
      return deny("no live grant for this module/action/tenant");
    }
    default:
      return deny("unknown role");
  }
}

export function assertAllowed(actor: Actor, req: PolicyRequest, now: Date = new Date()): void {
  const d = decide(actor, req, now);
  if (!d.allow) throw new Error(`DENIED — ${d.reason}.`);
}

/** Offboarding transformation (pure): deactivate + revoke every live grant +
 *  unassign every live assignment + revoke sessions before `now`. The caller
 *  persists the result and writes the audit entry; nothing is deleted. */
export function applyOffboarding<
  G extends GrantLike & { revokedAt: Date | null },
  A extends { userId: string; unassignedAt: Date | null },
>(input: {
  userId: string;
  grants: readonly G[];
  assignments: readonly A[];
  /** Break-glass grants the user HOLDS — offboarding must kill these too,
   *  or a departed holder keeps emergency access until expiry. */
  breakGlassGrants?: readonly (BreakGlassGrantLike & { revokedAt: Date | null })[];
}, now: Date = new Date()) {
  return {
    userId: input.userId,
    isActive: false as const,
    sessionsRevokedBefore: now,
    grants: input.grants.map((g) =>
      g.userId === input.userId && !g.revokedAt ? { ...g, revokedAt: now } : g,
    ),
    assignments: input.assignments.map((a) =>
      a.userId === input.userId && !a.unassignedAt ? { ...a, unassignedAt: now } : a,
    ),
    breakGlassGrants: (input.breakGlassGrants ?? []).map((g) =>
      g.holderId === input.userId && !g.revokedAt ? { ...g, revokedAt: now } : g,
    ),
  };
}

// ---------------------------------------------------------------------------
// Break-glass (D-01): pure validation + use check. The service persists; these
// functions are the enforcement so they can be tested without a DB.
// ---------------------------------------------------------------------------
export interface BreakGlassGrantLike {
  /** Canonical lifecycle: REQUESTED → ACTIVE → EXPIRED/REVOKED → REVIEWED.
   *  Only ACTIVE may be used. Absent only in pre-Run16 fixtures. */
  status?: string | null;
  holderId: string;
  approverId: string;
  scopeType: "INTEGRATION" | "CLIENT";
  scopeId: string;
  reason: string;
  incidentId: string;
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  /** Approval instant (D-09): the usable clock starts HERE, not at
   *  request. Null/absent = never approved (legacy fixtures only). */
  approvedAt?: Date | null;
}

export function validateBreakGlassCreation(
  input: {
    creatorId: string;
    creatorRole: Role;
    holderId: string;
    holderActive: boolean;
    approverId: string;
    approverActive: boolean;
    scopeType: "INTEGRATION" | "CLIENT";
    scopeId: string;
    reason: string;
    incidentId: string;
    requestedHours?: number;
    /** DB roles, REQUIRED (Run16: no conditional enforcement — a caller
     *  that cannot supply them cannot create a grant). Holder must be staff
     *  (ADMIN/AM/TEAM), approver ADMIN/SUPER_ADMIN. */
    holderRole: string;
    approverRole: string;
    /** Creator's verified amr claims, REQUIRED; must contain "hwk"
     *  (hardware key, RFC 8176) per D-01. */
    creatorAuthMethods: readonly string[];
    /** Creator auth_time (sec). When supplied must be fresh (≤10 min);
     *  the service requires its presence. */
    creatorAuthTimeSec?: number | null;
  },
  now: Date = new Date(),
): { expiresAt: Date } {
  if (input.creatorRole !== "SUPER_ADMIN") throw new Error("DENIED — only Super Admin creates break-glass grants.");
  // R44-C runtime shape (TS types do not bind JSON/direct callers):
  // blank or whitespace-padded ids and an unknown scopeType must not
  // reach persistence, where a padded scopeId would silently never
  // match (or, worse, match a different lookup path).
  const cleanId = (v: string) => typeof v === "string" && v.length > 0 && v === v.trim();
  if (!cleanId(input.creatorId) || !cleanId(input.holderId) || !cleanId(input.approverId)) {
    throw new Error("DENIED — break-glass creator/holder/approver ids must be exact non-blank ids.");
  }
  if (input.scopeType !== "CLIENT" && input.scopeType !== "INTEGRATION") {
    throw new Error("DENIED — break-glass scopeType must be CLIENT or INTEGRATION.");
  }
  if (!input.holderActive) throw new Error("DENIED — break-glass holder is inactive/offboarded.");
  if (!input.approverActive) throw new Error("DENIED — break-glass approver is inactive/offboarded.");
  if (input.holderId === input.approverId) throw new Error("DENIED — second approver must differ from holder (no self-approval).");
  if (input.approverId === input.creatorId) throw new Error("DENIED — second approver must differ from the creating Super Admin.");
  if (input.holderId === input.creatorId) throw new Error("DENIED — Super Admin does not need break-glass for themselves.");
  if (!["ADMIN", "ACCOUNT_MANAGER", "TEAM"].includes(input.holderRole)) {
    throw new Error("DENIED — break-glass holder must be a staff member (Admin/AM/Team).");
  }
  if (!["ADMIN", "SUPER_ADMIN"].includes(input.approverRole)) {
    throw new Error("DENIED — second approver must be an Admin or Super Admin.");
  }
  if (!input.creatorAuthMethods?.includes("hwk")) {
    throw new Error("DENIED — break-glass requires a hardware-MFA (hwk) authentication claim.");
  }
  if (input.creatorAuthTimeSec !== undefined) {
    const ageSec = now.getTime() / 1000 - (input.creatorAuthTimeSec ?? NaN);
    if (!Number.isFinite(ageSec) || ageSec < -60 || ageSec > 600) {
      throw new Error("DENIED — break-glass requires a fresh hardware-MFA authentication (auth_time within 10 minutes).");
    }
  }
  if (!cleanId(input.scopeId) || input.scopeId === "*") throw new Error("DENIED — scope must name exactly one integration or client.");
  if (!input.reason?.trim()) throw new Error("DENIED — break-glass reason is required.");
  if (!input.incidentId?.trim()) throw new Error("DENIED — break-glass incident id is required.");
  const hours = input.requestedHours ?? BREAK_GLASS.maxHours;
  if (!Number.isFinite(hours) || hours <= 0 || hours > BREAK_GLASS.maxHours) {
    throw new Error(`DENIED — break-glass lifetime must be within (0, ${BREAK_GLASS.maxHours}] hours (D-01).`);
  }
  return { expiresAt: new Date(now.getTime() + hours * 60 * 60 * 1000) };
}

/** Second-approver action (Run16): the approver is the AUTHENTICATED
 *  caller, not a body id. The named approver must personally approve with
 *  fresh hardware MFA while the request is still REQUESTED and unexpired;
 *  holder and creator can never be that approver (enforced at request). */
export function validateBreakGlassApproval(
  grant: BreakGlassGrantLike & { status?: string | null },
  approver: { userId: string; role: string; isActive: boolean; authMethods: readonly string[]; authTimeSec?: number | null },
  now: Date = new Date(),
): void {
  if (grant.status !== "REQUESTED") throw new Error("DENIED — break-glass grant is not awaiting approval.");
  if (grant.revokedAt) throw new Error("DENIED — break-glass grant was revoked.");
  // R44-C: a corrupt REQUESTED row (unknown scope, blank/padded ids,
  // future/invalid createdAt, expiry not after creation) must not be
  // approvable into an ACTIVE grant.
  if ((grant.scopeType !== "CLIENT" && grant.scopeType !== "INTEGRATION") ||
      !grant.scopeId || grant.scopeId !== grant.scopeId.trim() || grant.scopeId === "*" ||
      !grant.holderId || grant.holderId !== grant.holderId.trim() ||
      !grant.approverId || grant.approverId !== grant.approverId.trim() ||
      grant.holderId === grant.approverId) {
    throw new Error("DENIED — break-glass grant has an invalid scope or parties.");
  }
  if (!Number.isFinite(grant.createdAt.getTime()) || grant.createdAt.getTime() > now.getTime() ||
      !Number.isFinite(grant.expiresAt.getTime()) || grant.expiresAt.getTime() <= grant.createdAt.getTime()) {
    throw new Error("DENIED — break-glass grant has invalid timestamps.");
  }
  if (grant.expiresAt.getTime() <= now.getTime()) {
    throw new Error("DENIED — break-glass request expired before approval.");
  }
  if (approver.userId !== grant.approverId) {
    throw new Error("DENIED — only the named second approver may approve this grant.");
  }
  if (approver.userId === grant.holderId) throw new Error("DENIED — holder cannot approve their own break-glass grant.");
  if (!approver.isActive) throw new Error("DENIED — approver is inactive/offboarded.");
  if (!["ADMIN", "SUPER_ADMIN"].includes(approver.role)) {
    throw new Error("DENIED — second approver must be an Admin or Super Admin.");
  }
  if (!approver.authMethods?.includes("hwk")) {
    throw new Error("DENIED — break-glass approval requires a hardware-MFA (hwk) authentication claim.");
  }
  const ageSec = now.getTime() / 1000 - (approver.authTimeSec ?? NaN);
  if (!Number.isFinite(ageSec) || ageSec < -60 || ageSec > 600) {
    throw new Error("DENIED — break-glass approval requires a fresh hardware-MFA authentication (auth_time within 10 minutes).");
  }
}

export function assertBreakGlassAllows(
  grant: BreakGlassGrantLike,
  use: { userId: string; action: string; scopeType: "INTEGRATION" | "CLIENT"; scopeId: string },
  now: Date = new Date(),
): void {
  // R44-C: forbidden-action match is normalised — "change-roles" /
  // "change roles" / lowercase spellings of a forbidden action are
  // still that action, not a loophole in the audit declaration.
  const normalisedAction = typeof use.action === "string"
    ? use.action.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "")
    : "";
  if (!normalisedAction || (BREAK_GLASS.forbidden as readonly string[]).includes(normalisedAction)) {
    throw new Error(`DENIED — break-glass can never do ${use.action}.`);
  }
  // R44-C: explicit null status is a corrupt row, not a legacy
  // fixture (absent/undefined only). An ACTIVE grant must carry a
  // real approval instant — schema default status=ACTIVE plus
  // approvedAt=null (never approved) was previously usable.
  if (grant.status === null || (grant.status !== undefined && grant.status !== "ACTIVE")) {
    throw new Error("DENIED — break-glass grant is not active (awaiting approval, expired, revoked or reviewed).");
  }
  if (grant.status === "ACTIVE" && !grant.approvedAt) {
    throw new Error("DENIED — break-glass grant was never approved.");
  }
  if (!grant.holderId || grant.holderId !== grant.holderId.trim() ||
      !use.userId || use.userId !== use.userId.trim() || grant.holderId !== use.userId) {
    throw new Error("DENIED — break-glass grant belongs to another holder.");
  }
  if ((grant.scopeType !== "CLIENT" && grant.scopeType !== "INTEGRATION") ||
      (use.scopeType !== "CLIENT" && use.scopeType !== "INTEGRATION") ||
      !grant.scopeId || grant.scopeId !== grant.scopeId.trim() || grant.scopeId === "*" ||
      grant.scopeType !== use.scopeType || grant.scopeId !== use.scopeId) {
    throw new Error("DENIED — action is outside the break-glass scope.");
  }
  if (grant.revokedAt) throw new Error("DENIED — break-glass grant was revoked.");
  if (!Number.isFinite(grant.expiresAt.getTime()) || !Number.isFinite(grant.createdAt.getTime())) {
    throw new Error("DENIED — break-glass grant has invalid timestamps.");
  }
  if (grant.createdAt.getTime() > now.getTime()) throw new Error("DENIED — break-glass grant is not yet valid.");
  if (grant.approvedAt && (!Number.isFinite(grant.approvedAt.getTime()) || grant.approvedAt.getTime() > now.getTime())) {
    throw new Error("DENIED — break-glass grant is not yet valid.");
  }
  if (grant.expiresAt.getTime() <= now.getTime()) throw new Error("DENIED — break-glass grant expired.");
  // D-09: lifetime is measured from APPROVAL (the service re-pins
  // expiresAt = approvedAt + requested duration); request-to-approval
  // delay must not eat the usable window nor extend it past 24h.
  const lifetimeMs = grant.expiresAt.getTime() - (grant.approvedAt ?? grant.createdAt).getTime();
  if (lifetimeMs <= 0 || lifetimeMs > BREAK_GLASS.maxHours * 60 * 60 * 1000) {
    throw new Error("DENIED — break-glass grant lifetime exceeds D-01 maximum.");
  }
}

/** Bridge: build the policy Actor from the guard-installed tenant context.
 *  Services call assertAllowed(actorFromContext(ctx), {...}) — this is the
 *  one sanctioned conversion, so policy checks cannot drift per service. */
export function actorFromContext(ctx: TenantContext): Actor {
  return {
    userId: ctx.userId,
    role: ctx.role,
    tenantId: ctx.tenantId,
    accessibleTenantIds: ctx.accessibleTenantIds,
    // R43-C: never drop the assignment list; absent on the context means
    // assignment is unproven, so [] (break-glass-only restrictions apply)
    // rather than trusting the merged accessible list.
    assignedTenantIds: ctx.assignedTenantIds ?? [],
    isActive: ctx.isActive === true, // strict (Run16): undefined is not active
    contactType: ctx.contactType ?? null,
    specialistType: ctx.specialistType ?? null,
    grants: ctx.grants ?? [],
    isPreview: ctx.isPreview === true,
    previewExpiresAt: ctx.previewExpiresAt ?? null,
  };
}
