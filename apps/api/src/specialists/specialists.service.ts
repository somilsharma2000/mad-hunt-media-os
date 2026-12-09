// apps/api/src/specialists/specialists.service.ts
// Specialist portals + Super Admin member management (D-12–D-17).
// Every query runs in an explicit RLS scope (agency for Super-Admin
// member/preview work, tenant/actor for handoffs/dashboards via
// withScopedTx); raw prisma calls with no GUCs are banned here.
// Per-person powers delegate to auth/grants.service (PowerGrantsService)
// and suspension delegates to auth/offboarding.service
// (OffboardingService) — the duplicate raw-prisma grant/suspend paths
// that used to live here are gone. The RULES they
// enforce live in the pure modules (power-grants, handoff-machine,
// preview, dashboard-filter) and are tested there — the service is a
// thin, audited shell around them. Every mutation here:
//  - requires SUPER_ADMIN (enforced by @Roles on the controller AND
//    re-checked here — defence in depth, the service never trusts the route),
//  - refuses inside a preview (assertNotPreviewMutation),
//  - writes an AuditLog entry with who/when/why.
//
// What propagates instantly, and what does not (D-14):
//  - SUSPEND (isActive=false): takes effect on the member's NEXT request —
//    the Keycloak guard loads the user row and rejects inactive users.
//    The Keycloak session itself is NOT revoked (G-3 open): the token stays
//    cryptographically valid at Keycloak, but the OS guard blocks it.
//  - REVOKE power: takes effect on the next power check (hasPower reads
//    the grant row live; there is no power cache to invalidate).
//  - GRANT power: effective immediately, same reason.
//  - Keycloak user creation is EXTERNAL: creating the OS User row here
//    does NOT create the Keycloak account. The member is INACTIVE with a
//    `pending:<email>` subject until linkMemberIdentity atomically swaps
//    in the real Keycloak subject (provisioned/invited outside this code)
//    and activates — inactive-until-linked (audit D-03).
import { Injectable, ForbiddenException } from "@nestjs/common";
import { withAgencyScope, withScopedTx, withTenant } from "../tenancy/tenant.prisma";
import type { Prisma } from "@agency-os/db";
import { assertNotPreviewMutation, assertTenantAccess, getTenantContext } from "../tenancy/tenant-context";
import { AuditService } from "../audit/audit.service";
import { PowerGrantsService } from "../auth/grants.service";
import { OffboardingService } from "../auth/offboarding.service";
import { isValidPower } from "@agency-os/shared";
import type { ClientContactType, PowerAction, PowerModule, SpecialistType } from "@agency-os/shared";
import { hasPower } from "./power-grants";
import type { PowerGrantLike } from "./power-grants";
import { assertTransition, decideHandoff, assertHandoffShape } from "./handoff-machine";
import { assertPreviewCanStart, isPreviewActive } from "./preview";
import { filterSpecialistDashboard } from "./dashboard-filter";
import type { DashboardTaskLike } from "./dashboard-filter";

function requireSuperAdmin(): void {
  const ctx = getTenantContext();
  if (ctx.role !== "SUPER_ADMIN") throw new ForbiddenException("Super Admin only.");
}

@Injectable()
export class SpecialistsService {
  // PowerGrants/Offboarding are constructor-injected (providers in
  // app.module; neither imports specialists, so no circular import). The
  // defaults keep direct one-arg construction compile-safe and fail-closed:
  // delegation happens even without Nest DI, never a silent local copy.
  constructor(
    private readonly audit: AuditService,
    private readonly grants: PowerGrantsService = new PowerGrantsService(),
    private readonly offboarding: OffboardingService = new OffboardingService(),
  ) {}

  // --- Member management (Super Admin only) -------------------------------

  /** Create a member record, INACTIVE until linked (D-03): the Keycloak
   *  account is NOT created here (external provisioning/invite); keycloakId
   *  is `pending:<email>` and isActive=false, so the row cannot log in, be
   *  previewed, hold powers, or be assigned as if live. Activation happens
   *  only in linkMemberIdentity. */
  async createMember(opts: {
    email: string;
    displayName: string;
    role: "ADMIN" | "ACCOUNT_MANAGER" | "TEAM" | "CLIENT" | "VENDOR";
    tenantId?: string | null;
    specialistType?: SpecialistType | null;
    contactType?: ClientContactType | null;
    reason: string;
  }) {
    requireSuperAdmin();
    assertNotPreviewMutation();
    if (!opts.reason.trim()) throw new ForbiddenException("A reason is required to create a member.");
    if (opts.specialistType && opts.role !== "TEAM") {
      throw new ForbiddenException("A specialist type can only be set on a TEAM member (D-12).");
    }
    const email = (opts.email ?? "").trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      throw new ForbiddenException("A valid member email is required.");
    }
    if (!opts.displayName?.trim()) {
      throw new ForbiddenException("A member display name is required.");
    }
    if ((opts.role === "CLIENT" || opts.role === "VENDOR") && !opts.tenantId) {
      throw new ForbiddenException("Client/vendor members must belong to exactly one client.");
    }
    if (opts.role !== "CLIENT" && opts.role !== "VENDOR" && opts.tenantId) {
      throw new ForbiddenException("Agency members do not carry a client tenant; use client assignment instead.");
    }
    if (opts.contactType && opts.role !== "CLIENT") {
      throw new ForbiddenException("A contact type can only be set on a CLIENT member.");
    }
    return withAgencyScope(async (tx) => {
      // Duplicate email = clear refusal, not a raw unique-index 500.
      // (Delegate-guarded for fake fixtures; unique index is backstop.)
      if (typeof tx.user.findUnique === "function") {
        const existing = await tx.user.findUnique({ where: { email } });
        if (existing) throw new ForbiddenException("A member with that email already exists.");
      }
      const member = await tx.user.create({
        data: {
          keycloakId: `pending:${email}`,
          email,
          displayName: opts.displayName.trim(),
          role: opts.role,
          tenantId: opts.tenantId ?? null,
          specialistType: (opts.specialistType ?? null) as never, // FINANCE_OPS in schema; client regen pending
          contactType: opts.contactType ?? null,
          isActive: false,
          invitedAt: new Date(),
        },
      });
      await this.audit.logInTx(tx, "MEMBER_CREATED", {
        tenantId: opts.tenantId ?? null,
        targetType: "User",
        targetId: member.id,
        detail: { role: opts.role, specialistType: opts.specialistType ?? null, reason: opts.reason, keycloak: "pending-provisioning" },
      });
      return member;
    });
  }


  /** Link a pending member to its provisioned Keycloak identity (D-03).
   *  The subject must come from the external Keycloak provisioning/invite
   *  step (Admin API / realm invite — NOT performed here; no live Keycloak
   *  in this code path). Atomic: one conditional updateMany guarded on the
   *  still-pending subject swaps subject + activates together, so a race
   *  or replay cannot double-link or activate an unlinked row. A subject
   *  already bound to another member is refused (unique index is backstop). */
  async linkMemberIdentity(memberId: string, keycloakSubject: string, reason: string) {
    requireSuperAdmin();
    assertNotPreviewMutation();
    const subject = keycloakSubject?.trim() ?? "";
    if (!reason?.trim()) throw new ForbiddenException("A reason is required to link a member identity.");
    if (!subject || subject.startsWith("pending:") || subject.length > 512 || /\s/.test(subject)) {
      throw new ForbiddenException("A real Keycloak subject is required to link a member.");
    }
    return withAgencyScope(async (tx) => {
      const member = await tx.user.findUnique({ where: { id: memberId } });
      if (!member) throw new ForbiddenException("Unknown member.");
      if (!member.keycloakId.startsWith("pending:")) {
        throw new ForbiddenException("Member identity is already linked; re-linking is not allowed.");
      }
      const clash = await tx.user.findUnique({ where: { keycloakId: subject } });
      if (clash && clash.id !== memberId) {
        throw new ForbiddenException("That Keycloak subject is already linked to another member.");
      }
      // Linking must not resurrect an offboarded/suspended member:
      // identity links, but activation then requires explicit reactivate.
      const wasDeactivated = Boolean(member.deactivatedAt);
      const swapped = await tx.user.updateMany({
        where: { id: memberId, keycloakId: member.keycloakId },
        data: {
          keycloakId: subject, isActive: !wasDeactivated,
          deactivatedAt: wasDeactivated ? member.deactivatedAt : null,
          version: { increment: 1 },
        },
      });
      if (swapped.count !== 1) throw new ForbiddenException("Member identity changed concurrently; reload and retry.");
      await this.audit.logInTx(tx, "MEMBER_IDENTITY_LINKED", {
        tenantId: member.tenantId ?? null, targetType: "User", targetId: memberId,
        detail: { reason, activated: !wasDeactivated },
      });
      return tx.user.findUnique({ where: { id: memberId } });
    });
  }

  /** Change a member's role / client contact type (D-03 route gap).
   *  SA-only, never self, never to/from SUPER_ADMIN (succession is a
   *  separate governed flow), tenant rules mirror createMember, and
   *  specialist/contact fields are cleared when they stop applying.
   *  A pending (unlinked) member stays inactive — role change never
   *  activates. Existing assignments/grants are NOT silently carried:
   *  caller must re-grant under the new role (audited from/to). */
  async changeMemberRole(memberId: string, opts: {
    role: "ADMIN" | "ACCOUNT_MANAGER" | "TEAM" | "CLIENT" | "VENDOR";
    tenantId?: string | null;
    contactType?: ClientContactType | null;
    reason: string;
  }) {
    requireSuperAdmin();
    assertNotPreviewMutation();
    if (!opts.reason?.trim()) throw new ForbiddenException("A reason is required to change a member role.");
    if (memberId === getTenantContext().userId) throw new ForbiddenException("You cannot change your own role.");
    const tenantId = opts.role === "CLIENT" || opts.role === "VENDOR" ? (opts.tenantId ?? null) : null;
    if ((opts.role === "CLIENT" || opts.role === "VENDOR") && !tenantId) {
      throw new ForbiddenException("Client/vendor members must belong to exactly one client.");
    }
    if (opts.contactType && opts.role !== "CLIENT") {
      throw new ForbiddenException("A contact type can only be set on a CLIENT member.");
    }
    return withAgencyScope(async (tx) => {
      const member = await tx.user.findUnique({ where: { id: memberId } });
      if (!member) throw new ForbiddenException("Unknown member.");
      if (member.role === "SUPER_ADMIN") throw new ForbiddenException("A Super Admin role cannot be changed through member management.");
      const updated = await tx.user.update({
        where: { id: memberId },
        data: {
          role: opts.role, tenantId,
          specialistType: opts.role === "TEAM" ? member.specialistType : null,
          contactType: opts.role === "CLIENT" ? (opts.contactType ?? member.contactType) : null,
          version: { increment: 1 },
        },
      });
      // Assignments/grants do NOT carry across a role change (an ex-AM
      // filed as kind=ACCOUNT_MANAGER would keep satisfying the ACTIVE
      // gate; ex-staff grants would widen a CLIENT). End/revoke in the
      // same tx; SA re-grants under the new role. Delegate-guarded for
      // fake fixtures only.
      const now = new Date();
      const assignmentsEnded = typeof tx.clientAssignment?.updateMany === "function"
        ? (await tx.clientAssignment.updateMany({
            where: { userId: memberId, unassignedAt: null },
            data: { unassignedAt: now, unassignedById: getTenantContext().userId, handoverNote: `Role changed ${member.role} -> ${opts.role}: ${opts.reason}` },
          })).count : 0;
      const grantsRevoked = typeof tx.powerGrant?.updateMany === "function"
        ? (await tx.powerGrant.updateMany({
            where: { userId: memberId, revokedAt: null },
            data: { revokedAt: now, revokedById: getTenantContext().userId, revokeReason: `Role changed ${member.role} -> ${opts.role}` },
          })).count : 0;
      await this.audit.logInTx(tx, "MEMBER_ROLE_CHANGED", {
        tenantId, targetType: "User", targetId: memberId,
        detail: { from: member.role, to: opts.role, contactType: updated.contactType ?? null, reason: opts.reason, assignmentsEnded, grantsRevoked },
      });
      return updated;
    });
  }

  /** Assign (or change) a TEAM member's specialist type. Audited. */
  async assignSpecialist(memberId: string, specialistType: SpecialistType, reason: string) {
    requireSuperAdmin();
    assertNotPreviewMutation();
    const { updated } = await withAgencyScope(async (tx) => {
      const memberRow = await tx.user.findUnique({ where: { id: memberId } });
      if (!memberRow) throw new ForbiddenException("Unknown member.");
      if (memberRow.role !== "TEAM") throw new ForbiddenException("Only a TEAM member can hold a specialist type (D-12).");
      const row = await tx.user.update({ where: { id: memberId }, data: { specialistType: specialistType as never } });
      await this.audit.logInTx(tx, "SPECIALIST_ASSIGNED", {
        targetType: "User",
        targetId: memberId,
        detail: { from: memberRow.specialistType ?? null, to: specialistType, reason },
      });
      return { member: memberRow, updated: row };
    });
    return updated;
  }

  /** Suspend a member (offboarding): delegates to OffboardingService —
   *  one agency-scope transaction (deactivate + watermark, revoke grants/
   *  assignments/vault/previews/break-glass, audit). Returns the
   *  OffboardingResult (counts + watermark), not the user row. */
  async suspendMember(memberId: string, reason: string) {
    requireSuperAdmin();
    assertNotPreviewMutation();
    if (!reason?.trim()) throw new ForbiddenException("A suspend reason is required.");
    const ctx = getTenantContext();
    if (memberId === ctx.userId) throw new ForbiddenException("You cannot suspend yourself.");
    const member = await withAgencyScope((tx) => tx.user.findUnique({ where: { id: memberId } }));
    if (!member) throw new ForbiddenException("Unknown member.");
    if (member.role === "SUPER_ADMIN") throw new ForbiddenException("A Super Admin cannot be suspended through member management.");
    return this.offboarding.offboardMember(memberId, reason);
  }

  async reactivateMember(memberId: string, reason: string) {
    requireSuperAdmin();
    assertNotPreviewMutation();
    if (!reason.trim()) throw new ForbiddenException("A reactivate reason is required.");
    // sessionsRevokedBefore is deliberately NOT cleared: tokens from before
    // suspension stay dead; the member signs in fresh. Revoked grants and
    // assignments are not silently restored either.
    return withAgencyScope(async (tx) => {
      const member = await tx.user.findUnique({ where: { id: memberId } });
      if (!member) throw new ForbiddenException("Unknown member.");
      // D-03: reactivation must never bypass identity linking.
      if (member.keycloakId.startsWith("pending:")) {
        throw new ForbiddenException("Member is not linked to a Keycloak identity yet; link the identity to activate.");
      }
      const updated = await tx.user.update({ where: { id: memberId }, data: { isActive: true, deactivatedAt: null } });
      await this.audit.logInTx(tx, "MEMBER_REACTIVATED", { targetType: "User", targetId: memberId, detail: { reason } });
      return updated;
    });
  }

  // --- Per-person powers (Super Admin only) -------------------------------

  /** Grant one power to one member. Delegates to PowerGrantsService
   *  (agency-scope tx, transactional audit, tenant-existence + duplicate
   *  checks). Reason mandatory; NULL tenantId = all assigned clients. */
  async grantPower(opts: {
    userId: string;
    module: PowerModule;
    action: PowerAction;
    tenantId?: string | null;
    reason: string;
    expiresAt?: Date | null;
  }) {
    return this.grants.grantPower(opts);
  }

  /** Revoke one power. Delegates to PowerGrantsService (idempotent:
   *  revoking a dead grant returns it; revocation is a timestamp). */
  async revokePower(grantId: string, revokeReason: string, expectedMemberId?: string) {
    return this.grants.revokePower(grantId, revokeReason, expectedMemberId);
  }

  /** The Super Admin powers page: EVERY grant for a member — live, expired,
   *  revoked — with who granted/revoked it and why. Delegates to
   *  PowerGrantsService. */
  async listMemberPowers(memberId: string) {
    return this.grants.listMemberPowers(memberId);
  }

  /** Does this member hold this power right now? (Used by the handoff
   *  service and any future service check — one choke point.) */
  async memberHasPower(userId: string, module: PowerModule, action: PowerAction, tenantId: string | null): Promise<boolean> {
    // Agency scope for SA/Admin/Auditor callers; actor-self scope for
    // everyone else (own User/PowerGrant rows only — asking about another
    // member fails closed to false, never a directory peek).
    return withScopedTx(null, async (tx) => {
      const member = await tx.user.findUnique({ where: { id: userId } });
      if (!member || !member.isActive) return false;
      if (member.role === "SUPER_ADMIN") return isValidPower(module, action);
      const grants: PowerGrantLike[] = await tx.powerGrant.findMany({ where: { userId } });
      return hasPower(grants, { module, action, tenantId }, { memberActive: member.isActive });
    });
  }

  // --- Preview-as-member (Super Admin only) -------------------------------

  async startPreview(targetUserId: string, minutes?: number) {
    requireSuperAdmin();
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    const { session } = await withAgencyScope(async (tx) => {
      const targetRow = await tx.user.findUnique({ where: { id: targetUserId } });
      if (!targetRow) throw new ForbiddenException("Unknown member.");
      const expiry = assertPreviewCanStart({
        adminRole: ctx.role,
        adminId: ctx.userId,
        targetUserId,
        targetRole: targetRow.role,
        targetIsActive: targetRow.isActive,
        minutesRequested: minutes,
      });
      const created = await tx.previewSession.create({
        data: { adminId: ctx.userId, targetUserId, readOnly: true, expiresAt: expiry },
      });
      await this.audit.logInTx(tx, "PREVIEW_STARTED", {
        targetType: "PreviewSession",
        targetId: created.id,
        detail: { targetUserId, targetRole: targetRow.role, expiresAt: expiry.toISOString(), readOnly: true },
      });
      return { target: targetRow, session: created, expiresAt: expiry };
    });
    return session;
  }

  async endPreview(sessionId: string) {
    // Ending a preview is an admin act, never a preview act: the guard
    // does not install the preview context on the start/end routes, and
    // this assert keeps direct service calls honest too.
    requireSuperAdmin();
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    const ended = await withAgencyScope(async (tx) => {
      const session = await tx.previewSession.findUnique({ where: { id: sessionId } });
      if (!session) throw new ForbiddenException("Unknown preview session.");
      if (session.adminId !== ctx.userId) {
        throw new ForbiddenException("Only the previewing Super Admin may end this preview.");
      }
      // Idempotent end still audits (pre-Run21 behaviour preserved),
      // now in the same tx as the (possible) update.
      const result = session.endedAt
        ? session
        : await tx.previewSession.update({ where: { id: sessionId }, data: { endedAt: new Date() } });
      await this.audit.logInTx(tx, "PREVIEW_ENDED", { targetType: "PreviewSession", targetId: sessionId, detail: {} });
      return result;
    });
    return ended;
  }

  // --- Handoff state machine ----------------------------------------------

  async createHandoff(opts: { taskId: string; reviewerId: string; deadline: Date }) {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    assertHandoffShape({ ownerId: ctx.userId, deadline: opts.deadline });
    if (opts.reviewerId === ctx.userId) throw new ForbiddenException("The handoff reviewer cannot be its owner.");
    const { handoff } = await this.withTaskScope(opts.taskId, async (tx, taskRow) => {
      assertTenantAccess(taskRow.tenantId);
      if (ctx.role !== "SUPER_ADMIN" && ctx.role !== "ADMIN") {
        const assigned = await tx.taskAssignee.findUnique({
          where: { taskId_userId: { taskId: opts.taskId, userId: ctx.userId } },
        });
        if (!assigned) throw new ForbiddenException("Only a task assignee can create its handoff.");
      }
      // NOTE (DB residual): User_select admits self/own-tenant/agency
      // only, so a staff creator cannot see a staff reviewer row in
      // tenant scope and this fails closed for them until a
      // staff-directory read policy lands (schema/RLS owned elsewhere).
      const reviewer = await tx.user.findUnique({ where: { id: opts.reviewerId } });
      if (!reviewer || !reviewer.isActive) throw new ForbiddenException("Handoff reviewer is unknown or inactive.");
      if (reviewer.role === "CLIENT" || reviewer.role === "VENDOR" || reviewer.role === "AUDITOR") {
        throw new ForbiddenException("This role cannot review handoffs.");
      }
      const created = await tx.handoff.create({
        data: { taskId: opts.taskId, ownerId: ctx.userId, reviewerId: opts.reviewerId, stage: "DRAFT", deadline: opts.deadline },
      });
      await this.audit.logInTx(tx, "HANDOFF_CREATED", { tenantId: taskRow.tenantId, targetType: "Handoff", targetId: created.id, detail: { taskId: opts.taskId, reviewerId: opts.reviewerId, deadline: opts.deadline.toISOString() } });
      return { task: taskRow, handoff: created };
    });
    return handoff;
  }

  async submitHandoff(handoffId: string) {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    const updated = await this.withHandoffScope(handoffId, async (tx, handoff) => {
      if (handoff.ownerId !== ctx.userId) throw new ForbiddenException("Only the handoff owner may submit it for review.");
      const stage = assertTransition(handoff.stage, "SUBMIT");
      const row = await tx.handoff.update({ where: { id: handoffId }, data: { stage, submittedById: ctx.userId } });
      await this.audit.logInTx(tx, "HANDOFF_SUBMITTED", { targetType: "Handoff", targetId: handoffId, detail: { stage } });
      return { row, stage };
    });
    return updated.row;
  }

  /** Decide a handoff: APPROVE (binds the single approval gate) or
   *  REQUEST_CHANGES. No self-approval, APPROVE power required. */
  async decideHandoff(handoffId: string, decision: "APPROVE" | "REQUEST_CHANGES", opts: { approvalId?: string | null; note?: string }) {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    const { updated } = await this.withHandoffScope(handoffId, async (tx, handoff) => {
      const taskRow = handoff.task;
      assertTenantAccess(taskRow.tenantId);
      if (ctx.role !== "SUPER_ADMIN" && handoff.reviewerId !== ctx.userId) {
        throw new ForbiddenException("Only the named handoff reviewer may decide it.");
      }
      const gateId = opts.approvalId ?? handoff.approvalId;
      if (decision === "APPROVE" && gateId) {
        const gate = await tx.approval.findUnique({ where: { id: gateId } });
        if (!gate || gate.tenantId !== taskRow.tenantId) {
          throw new ForbiddenException("The approval gate does not belong to this task's client.");
        }
        if (gate.status === "CHANGES_REQUESTED") {
          throw new ForbiddenException("The approval gate has changes requested and cannot gate delivery.");
        }
      }
      if (!taskRow.module) throw new ForbiddenException("This task has no specialist module — it cannot be approved through the handoff machine (D-17).");
      const deciderHasApprovePower = await this.memberHasPower(ctx.userId, taskRow.module, "APPROVE", taskRow.tenantId);
      const decided = decideHandoff(
        {
          stage: handoff.stage,
          ownerId: handoff.ownerId,
          submittedById: handoff.submittedById,
          deciderId: ctx.userId,
          deciderHasApprovePower,
          approvalId: handoff.approvalId,
          approvalIdToBind: opts.approvalId ?? null,
        },
        decision,
      );
      const row = await tx.handoff.update({
        where: { id: handoffId },
        data: { stage: decided.stage, decidedById: ctx.userId, decidedAt: new Date(), decisionNote: opts.note ?? null, approvalId: decided.approvalId },
      });
      await this.audit.logInTx(tx, decision === "APPROVE" ? "HANDOFF_APPROVED" : "HANDOFF_CHANGES_REQUESTED", {
        tenantId: taskRow.tenantId,
        targetType: "Handoff",
        targetId: handoffId,
        detail: { decidedById: ctx.userId, approvalId: decided.approvalId, note: opts.note ?? null },
      });
      return { task: taskRow, updated: row, result: decided };
    });
    return updated;
  }

  async deliverHandoff(handoffId: string) {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    const { updated } = await this.withHandoffScope(handoffId, async (tx, handoffRow) => {
      assertTenantAccess(handoffRow.task.tenantId);
      if (ctx.role !== "SUPER_ADMIN" && ctx.role !== "ADMIN" && handoffRow.ownerId !== ctx.userId && handoffRow.reviewerId !== ctx.userId) {
        throw new ForbiddenException("Only the handoff owner or reviewer may deliver it.");
      }
      const nextStage = assertTransition(handoffRow.stage, "DELIVER");
      const row = await tx.handoff.update({ where: { id: handoffId }, data: { stage: nextStage } });
      await this.audit.logInTx(tx, "HANDOFF_DELIVERED_TO_CLIENT", { targetType: "Handoff", targetId: handoffId, detail: { by: ctx.userId } });
      return { handoff: handoffRow, updated: row, stage: nextStage };
    });
    return updated;
  }

  // --- Specialist dashboards ----------------------------------------------

  /** One dashboard per specialist. Server-side filtered (D-17): only the
   *  member's assigned tasks, only their module, only their tenants, never
   *  finance. The caller is the member themself (or a Super Admin preview:
   *  the guard installs the TARGET member as the context, so ctx scope IS
   *  the target's scope — assignments only, grants never widen it). */
  async getSpecialistDashboard(specialistType: SpecialistType) {
    const ctx = getTenantContext();
    if (ctx.isPreview) {
      // Re-validate the session on this read too (expiry/ended/target/
      // admin binding), in actor scope as the target member.
      if (!ctx.previewSessionId) throw new ForbiddenException("Preview session is not active.");
      const session = await withScopedTx(null, (tx) =>
        tx.previewSession.findUnique({ where: { id: ctx.previewSessionId as string } }));
      if (!session || !isPreviewActive(session) || session.targetUserId !== ctx.userId || session.adminId !== ctx.previewedById) {
        throw new ForbiddenException("Preview session is not active.");
      }
    }
    const accessibleTenantIds = ctx.accessibleTenantIds;
    let tasks: ({ assignees: { userId: string }[] } & Record<string, unknown>)[];
    if (accessibleTenantIds === null) {
      tasks = await withAgencyScope((tx) => tx.task.findMany({
        include: { assignees: { select: { userId: true } } },
      })) as never;
    } else {
      // RLS tenant GUC is single-tenant: one tenant-scoped tx per
      // accessible tenant, never an unscoped cross-tenant query.
      tasks = [];
      for (const tenantId of accessibleTenantIds) {
        const rows = await withTenant(tenantId, (tx) => tx.task.findMany({
          where: { tenantId },
          include: { assignees: { select: { userId: true } } },
        }));
        tasks.push(...(rows as never[]));
      }
    }
    const shaped: DashboardTaskLike[] = tasks.map((t) => ({ ...t, assigneeUserIds: t.assignees.map((a) => a.userId) })) as never;
    return filterSpecialistDashboard(shaped, {
      memberId: ctx.userId,
      specialistType,
      accessibleTenantIds,
    });
  }

  /** Run fn in the scope that can see this task. A task id alone carries
   *  no tenant: agency roles use agency scope; staff probe ONLY their
   *  accessible tenants, one tenant-scoped tx each. */
  private async withTaskScope<T>(
    taskId: string,
    fn: (tx: Prisma.TransactionClient, task: { id: string; tenantId: string }) => Promise<T>,
  ): Promise<T> {
    const ctx = getTenantContext();
    const candidates: (string | null)[] = ctx.accessibleTenantIds === null ? [null] : ctx.accessibleTenantIds;
    for (const candidate of candidates) {
      const result = await withScopedTx(candidate, async (tx) => {
        const task = await tx.task.findUnique({ where: { id: taskId } });
        if (!task) return null;
        return { value: await fn(tx, task) };
      });
      if (result) return result.value;
    }
    throw new ForbiddenException("Unknown task.");
  }

  /** Same probing for a handoff id (visible iff its task is visible). */
  private async withHandoffScope<T>(
    handoffId: string,
    fn: (tx: Prisma.TransactionClient, handoff: {
      id: string; ownerId: string; reviewerId: string; stage: never;
      submittedById: string | null; approvalId: string | null;
      task: { id: string; tenantId: string; module: PowerModule | null };
    }) => Promise<T>,
  ): Promise<T> {
    const ctx = getTenantContext();
    const candidates: (string | null)[] = ctx.accessibleTenantIds === null ? [null] : ctx.accessibleTenantIds;
    for (const candidate of candidates) {
      const result = await withScopedTx(candidate, async (tx) => {
        const handoff = await tx.handoff.findUnique({ where: { id: handoffId }, include: { task: true } });
        if (!handoff) return null;
        return { value: await fn(tx, handoff as never) };
      });
      if (result) return result.value;
    }
    throw new ForbiddenException("Unknown handoff.");
  }
}
