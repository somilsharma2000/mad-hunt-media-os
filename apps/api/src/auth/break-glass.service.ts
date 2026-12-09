// apps/api/src/auth/break-glass.service.ts
// Break-glass grants (D-01: 24h auto-expiry, hardware MFA, second approver,
// 72h post-use review). Run16: the second approver is an AUTHENTICATED
// action, not a body id —
//   1. createGrant (Super Admin, fresh hwk) → status REQUESTED, unusable.
//   2. approveGrant by the named approver personally (Admin/SA, fresh hwk,
//      ctx.userId === approverId) → status ACTIVE, approvedAt set.
//   3. assertGrantAllows requires ACTIVE + holder + exact scope + audit row
//      per use (no silent use; repeat-use is queryable from the audit log).
//   4. reviewGrant after expiry/revocation → REVIEWED (72h D-01 loop).
// Every transition + audit + alerts commit in ONE transaction.
// Alerting is in-app SECURITY_ALERT rows only; no email/WhatsApp is sent
// or claimed. Schema note: no creatorId/usedAt columns exist — creator is
// in the audit detail, use is in audit rows (handoff in run16 report).
import { randomUUID } from "node:crypto";
import { Injectable, ForbiddenException, BadRequestException } from "@nestjs/common";
import { BREAK_GLASS } from "@agency-os/shared";
import { withActorScope, withAgencyScope } from "../tenancy/tenant.prisma";
import type { Prisma } from "@agency-os/db";
import { assertNotPreviewMutation, getTenantContext } from "../tenancy/tenant-context";
import { assertBreakGlassAllows, validateBreakGlassApproval, validateBreakGlassCreation } from "./policy";
import { authExtrasOf } from "./identity";
import { buildAuditEntry } from "../audit/audit";
import { appendAuditChain } from "../domain/stale-client-adapter";

export interface CreateGrantInput {
  holderId: string;
  approverId: string;
  scopeType: "INTEGRATION" | "CLIENT";
  scopeId: string;
  reason: string;
  incidentId: string;
  requestedHours?: number;
}

async function alertUsers(tx: Prisma.TransactionClient, userIds: string[], tenantId: string | null, title: string, body: string, dedupePrefix: string) {
  for (const userId of [...new Set(userIds)]) {
    await tx.notification.create({
      data: {
        userId, tenantId, category: "SECURITY_ALERT", channel: "IN_APP",
        title, body, status: "PENDING", scheduledFor: new Date(),
        dedupeKey: `${dedupePrefix}:${userId}:IN_APP`,
      },
    });
  }
}

async function activeSuperAdminIds(tx: Prisma.TransactionClient): Promise<string[]> {
  const admins = await tx.user.findMany({
    where: { role: "SUPER_ADMIN", isActive: true }, select: { id: true },
  });
  return admins.map((a) => a.id);
}

/** R43-B shared per-use assertion core: validate the grant (ACTIVE +
 *  holder + exact scope + expiry/lifetime + forbidden actions, via
 *  policy.assertBreakGlassAllows) and write the BREAK_GLASS_USED audit
 *  row (+ repeat-use tripwire) in the CALLER's transaction. Used by
 *  BreakGlassService.assertGrantAllows (explicit use route, own tx)
 *  and by KeycloakGuard.resolveScope (CLIENT path access, guard tx —
 *  no TenantContext exists yet there, so the actor is explicit).
 *  Fail-closed: a missing audit delegate denies the use; there is no
 *  unaudited break-glass path. */
export async function assertGrantAllowsTx(
  tx: Prisma.TransactionClient,
  actor: { userId: string; role: string },
  grantId: string,
  action: string,
  scope: { scopeType: "INTEGRATION" | "CLIENT"; scopeId: string },
): Promise<void> {
  const grant = await tx.breakGlassGrant.findUnique({ where: { id: grantId } });
  if (!grant) throw new ForbiddenException("Unknown break-glass grant.");
  try {
    assertBreakGlassAllows(grant, { userId: actor.userId, action, ...scope });
  } catch (err) {
    throw new ForbiddenException((err as Error).message);
  }
  if (typeof tx.auditLog?.create !== "function") {
    throw new ForbiddenException("Break-glass use denied: audit store unavailable (no silent break-glass).");
  }
  await appendAuditChain(
    tx,
    (prevHash) => buildAuditEntry({
      actorId: actor.userId, action: "BREAK_GLASS_USED",
      tenantId: scope.scopeType === "CLIENT" ? scope.scopeId : null,
      targetType: "BreakGlassGrant", targetId: grantId, grantId,
      eventId: `break-glass-used:${grantId}:${randomUUID()}`,
      detail: { action, scopeType: scope.scopeType, scopeId: scope.scopeId, incidentId: grant.incidentId },
    }, prevHash),
    async (entry) => { await tx.auditLog.create({ data: entry }); },
  );
  // D-09 repeat-use tripwire: >=10 audited uses of one grant alerts
  // every active Super Admin (in-app only, deduped daily).
  // Delegate-guarded for fake-DB fixtures; real client has both.
  const audit = tx.auditLog as unknown as { count?: (a: unknown) => Promise<number> };
  if (typeof audit.count === "function" && typeof tx.notification?.create === "function"
    && typeof tx.user?.findMany === "function") {
    const uses = await audit.count({ where: { action: "BREAK_GLASS_USED", grantId } });
    if (uses >= 10) {
      const day = new Date().toISOString().slice(0, 10);
      await alertUsers(tx, await activeSuperAdminIds(tx),
        scope.scopeType === "CLIENT" ? scope.scopeId : null,
        "Break-glass repeat-use tripwire",
        `Grant ${grantId} has ${uses} audited uses (incident ${grant.incidentId}). Review now.`,
        `SECURITY_ALERT:break-glass-tripwire:${grantId}:${day}`);
    }
  }
}

@Injectable()
export class BreakGlassService {
  /** Step 1: request. Grant is REQUESTED and cannot be used until the
   *  named approver personally approves (approveGrant). */
  async createGrant(input: CreateGrantInput) {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    if (ctx.role !== "SUPER_ADMIN") {
      throw new ForbiddenException("Only Super Admin can create a break-glass grant.");
    }
    const configured = Number(process.env.BREAK_GLASS_MAX_HOURS ?? BREAK_GLASS.maxHours);
    if (!Number.isFinite(configured) || configured <= 0 || configured > BREAK_GLASS.maxHours) {
      throw new BadRequestException("BREAK_GLASS_MAX_HOURS config is invalid or exceeds D-01 maximum.");
    }
    // R44-C: a non-finite requested lifetime must not be Math.min-ed
    // down to the configured maximum (Infinity previously became a
    // full-length grant instead of a rejection).
    if (input.requestedHours !== undefined &&
        (!Number.isFinite(input.requestedHours) || input.requestedHours <= 0)) {
      throw new BadRequestException("requestedHours must be a positive finite number.");
    }
    const [holder, approver] = await withAgencyScope((tx) => Promise.all([
      tx.user.findUnique({ where: { id: input.holderId } }),
      tx.user.findUnique({ where: { id: input.approverId } }),
    ]));
    if (!holder) throw new BadRequestException("Unknown holder.");
    if (!approver) throw new BadRequestException("Unknown approver.");
    let expiresAt: Date;
    try {
      ({ expiresAt } = validateBreakGlassCreation({
        creatorId: ctx.userId,
        creatorRole: ctx.role,
        holderId: input.holderId,
        holderActive: !!holder.isActive,
        approverId: input.approverId,
        approverActive: !!approver.isActive,
        scopeType: input.scopeType,
        scopeId: input.scopeId,
        reason: input.reason,
        incidentId: input.incidentId,
        requestedHours: Math.min(input.requestedHours ?? configured, configured),
        holderRole: holder.role,
        approverRole: approver.role,
        creatorAuthMethods: ctx.authMethods ?? [],
        creatorAuthTimeSec: authExtrasOf(ctx).authTimeSec ?? null,
      }));
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
    // Scope must name a REAL client/integration, not an arbitrary string.
    // (Delegate guard: fake-DB unit fixtures omit tenant/connection; the
    // real Prisma client always has them, so production checks run.)
    const scopeRow = await withAgencyScope(async (tx) => {
      const delegate = input.scopeType === "CLIENT" ? tx.tenant : tx.connection;
      if (typeof delegate?.findUnique !== "function") return undefined;
      return input.scopeType === "CLIENT"
        ? tx.tenant.findUnique({ where: { id: input.scopeId }, select: { id: true } })
        : tx.connection.findUnique({ where: { id: input.scopeId }, select: { id: true } });
    });
    if (scopeRow === null) throw new BadRequestException("Break-glass scope does not exist.");
    // R44-C: delegate absence is a fake-DB fixture allowance only;
    // in production a missing delegate means scope existence was
    // never proven, so creation fails closed.
    if (scopeRow === undefined && process.env.NODE_ENV === "production") {
      throw new BadRequestException("Break-glass scope could not be verified.");
    }
    const tenantId = input.scopeType === "CLIENT" ? input.scopeId : null;
    return withAgencyScope(async (tx) => {
      const created = await tx.breakGlassGrant.create({
        data: {
          holderId: input.holderId, approverId: input.approverId,
          scopeType: input.scopeType, scopeId: input.scopeId,
          reason: input.reason, incidentId: input.incidentId,
          expiresAt, status: "REQUESTED", approvedAt: null,
        },
      });
      await appendAuditChain(
        tx,
        (prevHash) => buildAuditEntry({
          actorId: ctx.userId, action: "BREAK_GLASS_REQUESTED", tenantId,
          targetType: "BreakGlassGrant", targetId: created.id, grantId: created.id,
          eventId: `break-glass-requested:${created.id}`,
          detail: {
            creatorId: ctx.userId, holderId: input.holderId, approverId: input.approverId,
            scopeType: input.scopeType, scopeId: input.scopeId,
            reason: input.reason, incidentId: input.incidentId,
            expiresAt: expiresAt.toISOString(),
          },
        }, prevHash),
        async (entry) => { await tx.auditLog.create({ data: entry }); },
        { eventId: `break-glass-requested:${created.id}` },
      );
      const alertIds = [...(await activeSuperAdminIds(tx)), input.approverId];
      await alertUsers(tx, alertIds, tenantId,
        "Break-glass approval requested",
        `Scope ${input.scopeType}:${input.scopeId} for incident ${input.incidentId}; expires ${expiresAt.toISOString()}. Reason: ${input.reason}. Awaiting named approver.`,
        `SECURITY_ALERT:break-glass-requested:${created.id}`);
      return created;
    });
  }

  /** Step 2: the named approver personally approves, authenticated with
   *  fresh hardware MFA. Conditional update prevents double-approval races. */
  async approveGrant(grantId: string) {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    if (ctx.role !== "ADMIN" && ctx.role !== "SUPER_ADMIN") {
      throw new ForbiddenException("Second approver must be an Admin or Super Admin.");
    }
    const now = new Date();
    return withAgencyScope(async (tx) => {
      const grant = await tx.breakGlassGrant.findUnique({ where: { id: grantId } });
      if (!grant) throw new BadRequestException("Unknown break-glass grant.");
      const [holder, approver] = await Promise.all([
        tx.user.findUnique({ where: { id: grant.holderId } }),
        tx.user.findUnique({ where: { id: ctx.userId } }),
      ]);
      if (!holder?.isActive || !["ADMIN", "ACCOUNT_MANAGER", "TEAM"].includes(holder.role)) {
        throw new ForbiddenException("Break-glass holder is no longer an active staff member.");
      }
      try {
        validateBreakGlassApproval(grant, {
          userId: ctx.userId, role: ctx.role, isActive: !!approver?.isActive,
          authMethods: ctx.authMethods ?? [],
          authTimeSec: authExtrasOf(ctx).authTimeSec ?? null,
        }, now);
      } catch (err) {
        throw new ForbiddenException((err as Error).message);
      }
      // Scope must still exist at approval time.
      const delegate = grant.scopeType === "CLIENT" ? tx.tenant : tx.connection;
      if (typeof delegate?.findUnique === "function") {
        const row = grant.scopeType === "CLIENT"
          ? await tx.tenant.findUnique({ where: { id: grant.scopeId }, select: { id: true } })
          : await tx.connection.findUnique({ where: { id: grant.scopeId }, select: { id: true } });
        if (!row) throw new BadRequestException("Break-glass scope does not exist.");
      } else if (process.env.NODE_ENV === "production") {
        // R44-C: as at creation, unverifiable scope fails closed in prod.
        throw new BadRequestException("Break-glass scope could not be verified.");
      }
      // D-09: usable clock starts at APPROVAL. Requested duration is
      // expiresAt-createdAt (validated <=24h at creation); re-pin expiry
      // to now+duration, hard-capped at the D-01 maximum.
      const requestedMs = Math.min(
        new Date(grant.expiresAt).getTime() - new Date(grant.createdAt).getTime(),
        BREAK_GLASS.maxHours * 60 * 60 * 1000,
      );
      if (!Number.isFinite(requestedMs) || requestedMs <= 0) {
        throw new BadRequestException("Break-glass grant has an invalid requested duration.");
      }
      const expiresAt = new Date(now.getTime() + requestedMs);
      const updated = await tx.breakGlassGrant.updateMany({
        where: { id: grantId, status: "REQUESTED", revokedAt: null },
        data: { status: "ACTIVE", approvedAt: now, expiresAt },
      });
      if (updated.count !== 1) throw new ForbiddenException("Break-glass grant is no longer awaiting approval.");
      const tenantId = grant.scopeType === "CLIENT" ? grant.scopeId : null;
      await appendAuditChain(
        tx,
        (prevHash) => buildAuditEntry({
          actorId: ctx.userId, action: "BREAK_GLASS_APPROVED", tenantId,
          targetType: "BreakGlassGrant", targetId: grantId, grantId,
          eventId: `break-glass-approved:${grantId}`,
          detail: { holderId: grant.holderId, approverId: ctx.userId, incidentId: grant.incidentId },
        }, prevHash),
        async (entry) => { await tx.auditLog.create({ data: entry }); },
        { eventId: `break-glass-approved:${grantId}` },
      );
      const alertIds = [...(await activeSuperAdminIds(tx)), grant.holderId];
      await alertUsers(tx, alertIds, tenantId,
        "Break-glass grant approved",
        `Scope ${grant.scopeType}:${grant.scopeId} for incident ${grant.incidentId} is now active until ${expiresAt.toISOString()}.`,
        `SECURITY_ALERT:break-glass-approved:${grantId}`);
      return { ...grant, status: "ACTIVE", approvedAt: now, expiresAt };
    });
  }

  /** Named approver (or Super Admin) rejects a pending request. */
  async rejectGrant(grantId: string, reason: string) {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    if (!reason?.trim()) throw new BadRequestException("A rejection reason is required.");
    const now = new Date();
    return withAgencyScope(async (tx) => {
      const grant = await tx.breakGlassGrant.findUnique({ where: { id: grantId } });
      if (!grant) throw new BadRequestException("Unknown break-glass grant.");
      if (ctx.userId !== grant.approverId && ctx.role !== "SUPER_ADMIN") {
        throw new ForbiddenException("Only the named approver or Super Admin may reject this grant.");
      }
      if (grant.status !== "REQUESTED" || grant.revokedAt) {
        throw new ForbiddenException("Break-glass grant is not awaiting approval.");
      }
      const updated = await tx.breakGlassGrant.updateMany({
        where: { id: grantId, status: "REQUESTED", revokedAt: null },
        data: { status: "REVOKED", revokedAt: now },
      });
      if (updated.count !== 1) throw new ForbiddenException("Break-glass grant is no longer awaiting approval.");
      await appendAuditChain(
        tx,
        (prevHash) => buildAuditEntry({
          actorId: ctx.userId, action: "BREAK_GLASS_REJECTED",
          tenantId: grant.scopeType === "CLIENT" ? grant.scopeId : null,
          targetType: "BreakGlassGrant", targetId: grantId, grantId,
          eventId: `break-glass-rejected:${grantId}`,
          detail: { reason: reason.trim(), holderId: grant.holderId },
        }, prevHash),
        async (entry) => { await tx.auditLog.create({ data: entry }); },
        { eventId: `break-glass-rejected:${grantId}` },
      );
      return { ...grant, status: "REVOKED", revokedAt: now };
    });
  }

  /** Use check: ACTIVE status, holder identity, exact scope, expiry,
   *  revocation, forbidden list — plus an audit row per use, written in
   *  the same actor-scope transaction; if the audit write fails the use
   *  is denied (no silent break-glass). RLS handoff: BreakGlassGrant
   *  self-SELECT + AuditLog INSERT for holder scope (run16 report). */
  async assertGrantAllows(
    grantId: string,
    action: string,
    scope: { scopeType: "INTEGRATION" | "CLIENT"; scopeId: string },
  ): Promise<void> {
    // R44-C: a use writes a BREAK_GLASS_USED audit row — that is a
    // mutation, so preview-as-member must refuse it at the service
    // layer too, not only via the guard's read-only method check.
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    await withActorScope({ userId: ctx.userId, role: ctx.role }, (tx) =>
      assertGrantAllowsTx(tx, { userId: ctx.userId, role: ctx.role }, grantId, action, scope));
  }

  /** Post-use review (D-01, within 72h of expiry/revocation): Super Admin
   *  records the review; grant becomes REVIEWED and can never be reused. */
  async reviewGrant(grantId: string, reviewNote: string) {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    if (ctx.role !== "SUPER_ADMIN") throw new ForbiddenException("Only Super Admin can review a break-glass grant.");
    if (!reviewNote?.trim()) throw new BadRequestException("A review note is required.");
    const now = new Date();
    return withAgencyScope(async (tx) => {
      const grant = await tx.breakGlassGrant.findUnique({ where: { id: grantId } });
      if (!grant) throw new BadRequestException("Unknown break-glass grant.");
      // D-09: no self-review — holder/approver can never close their own
      // grant's review. (Creator is the requesting SA, recorded only in
      // audit detail — creator-review residual until a creatorId column.)
      if (ctx.userId === grant.holderId || ctx.userId === grant.approverId) {
        throw new ForbiddenException("Break-glass holder/approver cannot review their own grant.");
      }
      // Never-approved grants (rejected/expired REQUESTED) conferred
      // nothing and need no post-use review.
      if (!grant.approvedAt) {
        throw new ForbiddenException("Grant was never approved; no post-use review is due.");
      }
      const dead = grant.revokedAt || new Date(grant.expiresAt).getTime() <= now.getTime();
      if (!dead || grant.status === "REVIEWED") {
        throw new ForbiddenException("Only an expired or revoked, unreviewed grant can be reviewed.");
      }
      const updated = await tx.breakGlassGrant.update({
        where: { id: grantId },
        data: { status: "REVIEWED", reviewedAt: now, reviewNote: reviewNote.trim() },
      });
      await appendAuditChain(
        tx,
        (prevHash) => buildAuditEntry({
          actorId: ctx.userId, action: "BREAK_GLASS_REVIEWED",
          tenantId: grant.scopeType === "CLIENT" ? grant.scopeId : null,
          targetType: "BreakGlassGrant", targetId: grantId, grantId,
          eventId: `break-glass-reviewed:${grantId}`,
          detail: { holderId: grant.holderId, approverId: grant.approverId, incidentId: grant.incidentId },
        }, prevHash),
        async (entry) => { await tx.auditLog.create({ data: entry }); },
        { eventId: `break-glass-reviewed:${grantId}` },
      );
      return updated;
    });
  }

  /** Grants past expiry/revocation still awaiting the 72h review, with an
   *  overdue flag. Super Admin only. */
  async listPendingReviews(now: Date = new Date()) {
    const ctx = getTenantContext();
    if (ctx.role !== "SUPER_ADMIN") throw new ForbiddenException("Super Admin only.");
    const grants = await withAgencyScope((tx) => tx.breakGlassGrant.findMany({
      // approvedAt required: rejected/expired never-approved requests
      // are not pending post-use reviews (D-09).
      where: { reviewedAt: null, approvedAt: { not: null }, OR: [{ revokedAt: { not: null } }, { expiresAt: { lte: now } }] },
      orderBy: { expiresAt: "asc" },
    }));
    const reviewMs = BREAK_GLASS.postUseReviewHours * 60 * 60 * 1000;
    return grants.map((g) => {
      const deadAt = g.revokedAt ? new Date(g.revokedAt) : new Date(g.expiresAt);
      return { ...g, reviewDueAt: new Date(deadAt.getTime() + reviewMs), reviewOverdue: now.getTime() > deadAt.getTime() + reviewMs };
    });
  }

  /** Revoke one grant early (Super Admin only, audited, idempotent). */
  async revokeGrant(grantId: string, reason: string) {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    if (ctx.role !== "SUPER_ADMIN") throw new ForbiddenException("Only Super Admin can revoke a break-glass grant.");
    if (!reason?.trim()) throw new ForbiddenException("A revocation reason is required.");
    const now = new Date();
    return withAgencyScope(async (tx) => {
      const grant = await tx.breakGlassGrant.findUnique({ where: { id: grantId } });
      if (!grant) throw new ForbiddenException("Unknown break-glass grant.");
      if (grant.revokedAt) return grant;
      const updated = await tx.breakGlassGrant.update({
        where: { id: grantId },
        data: { revokedAt: now, ...(grant.status === "REVIEWED" ? {} : { status: "REVOKED" }) },
      });
      await appendAuditChain(
        tx,
        (prevHash) => buildAuditEntry({
          actorId: ctx.userId, action: "BREAK_GLASS_REVOKED",
          tenantId: grant.scopeType === "CLIENT" ? grant.scopeId : null,
          targetType: "BreakGlassGrant", targetId: grantId, grantId,
          eventId: `break-glass-revoked:${grantId}`,
          detail: { reason, holderId: grant.holderId },
        }, prevHash),
        async (entry) => { await tx.auditLog.create({ data: entry }); },
        { eventId: `break-glass-revoked:${grantId}` },
      );
      return updated;
    });
  }

  /** Offboarding hook: kill every live grant a departing holder holds.
   *  Super Admin only, audited per grant. */
  async revokeAllForHolder(holderId: string, reason: string): Promise<number> {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    if (ctx.role !== "SUPER_ADMIN") throw new ForbiddenException("Only Super Admin can revoke break-glass grants.");
    if (!reason?.trim()) throw new ForbiddenException("A revocation reason is required.");
    const now = new Date();
    return withAgencyScope(async (tx) => {
      const live = await tx.breakGlassGrant.findMany({
        where: { holderId, revokedAt: null, expiresAt: { gt: now } },
      });
      for (const grant of live) {
        await tx.breakGlassGrant.update({
          where: { id: grant.id }, data: { revokedAt: now, status: "REVOKED" },
        });
        await appendAuditChain(
          tx,
          (prevHash) => buildAuditEntry({
            actorId: ctx.userId, action: "BREAK_GLASS_REVOKED",
            tenantId: grant.scopeType === "CLIENT" ? grant.scopeId : null,
            targetType: "BreakGlassGrant", targetId: grant.id, grantId: grant.id,
            eventId: `break-glass-revoked:${grant.id}`,
            detail: { reason, holderId },
          }, prevHash),
          async (entry) => { await tx.auditLog.create({ data: entry }); },
          { eventId: `break-glass-revoked:${grant.id}` },
        );
      }
      return live.length;
    });
  }
}
