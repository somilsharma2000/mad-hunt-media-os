// apps/api/src/auth/grants.service.ts
// Per-person power grants API/logic (Run16 Worker C). Super-Admin only.
// Specialists grantPower/revokePower/listMemberPowers delegate here
// (Run16 Loop3 X2); every mutation + its audit entry commit in ONE
// agency-scope transaction.
//
// Rules: valid (module, action) only (FINANCE = FINANCE_VIEW only); target
// must be an active ACCOUNT_MANAGER/TEAM member; a named tenant must exist;
// reason mandatory; expiry must be future; no live duplicate (incl. the
// NULL-tenant case the DB unique cannot catch). A grant NEVER widens
// tenant scope — assignment scope is checked first in policy.ts.
import { BadRequestException, ForbiddenException, Injectable } from "@nestjs/common";
import { isValidPower, POWER_ACTIONS, POWER_MODULES } from "@agency-os/shared";
import type { PowerAction, PowerModule } from "@agency-os/shared";
import { withAgencyScope } from "../tenancy/tenant.prisma";
import { assertNotPreviewMutation, getTenantContext } from "../tenancy/tenant-context";
import { buildAuditEntry } from "../audit/audit";
import { appendAuditChain } from "../domain/stale-client-adapter";
import { isGrantLive } from "./policy";

export interface GrantPowerInput {
  userId: string;
  module: string;
  action: string;
  tenantId?: string | null;
  reason: string;
  expiresAt?: Date | null;
}

function requireSuperAdmin(): string {
  assertNotPreviewMutation();
  const ctx = getTenantContext();
  if (ctx.role !== "SUPER_ADMIN") throw new ForbiddenException("Super Admin only.");
  return ctx.userId;
}

@Injectable()
export class PowerGrantsService {
  async grantPower(input: GrantPowerInput) {
    const actorId = requireSuperAdmin();
    const powerModule = (POWER_MODULES as readonly string[]).includes(input.module)
      ? (input.module as PowerModule) : null;
    const powerAction = (POWER_ACTIONS as readonly string[]).includes(input.action)
      ? (input.action as PowerAction) : null;
    if (!powerModule || !powerAction || !isValidPower(powerModule, powerAction)) {
      throw new BadRequestException(`Invalid power: ${input.action} cannot be granted on ${input.module} (finance is FINANCE_VIEW only).`);
    }
    if (!input.reason?.trim()) throw new BadRequestException("A grant reason is required.");
    if (input.expiresAt && (!Number.isFinite(input.expiresAt.getTime()) || input.expiresAt.getTime() <= Date.now())) {
      throw new BadRequestException("A power grant expiry must be in the future.");
    }
    const tenantId = input.tenantId ?? null;
    return withAgencyScope(async (tx) => {
      const target = await tx.user.findUnique({ where: { id: input.userId } });
      if (!target || !target.isActive) throw new BadRequestException("Power grant target is unknown or inactive.");
      if (target.role !== "TEAM" && target.role !== "ACCOUNT_MANAGER") {
        throw new BadRequestException("Per-person powers are for Team / Account Manager members only.");
      }
      if (tenantId !== null) {
        const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
        if (!tenant) throw new BadRequestException("Power grant tenant does not exist.");
      }
      const existing = await tx.powerGrant.findMany({ where: { userId: input.userId } });
      const now = new Date();
      const duplicate = existing.some((g) =>
        g.module === input.module && g.action === input.action &&
        (g.tenantId ?? null) === tenantId &&
        isGrantLive({ ...g, expiresAt: g.expiresAt ?? null, revokedAt: g.revokedAt ?? null }, now));
      if (duplicate) throw new BadRequestException("This member already holds that live power — grant once, revoke to change.");
      const grant = await tx.powerGrant.create({
        data: {
          userId: input.userId, module: powerModule, action: powerAction,
          tenantId, grantedById: actorId, reason: input.reason.trim(),
          expiresAt: input.expiresAt ?? null,
        },
      });
      await appendAuditChain(
        tx,
        (prevHash) => buildAuditEntry({
          actorId, action: "POWER_GRANTED", tenantId,
          targetType: "PowerGrant", targetId: grant.id,
          eventId: `power-granted:${grant.id}`,
          detail: {
            userId: input.userId, module: powerModule, action: powerAction,
            reason: input.reason.trim(),
            expiresAt: input.expiresAt ? input.expiresAt.toISOString() : null,
          },
        }, prevHash),
        async (entry) => { await tx.auditLog.create({ data: entry }); },
        { eventId: `power-granted:${grant.id}` },
      );
      return grant;
    });
  }

  /** Revoke one grant. Idempotent: revoking a dead grant returns it. */
  async revokePower(grantId: string, revokeReason: string, expectedMemberId?: string) {
    const actorId = requireSuperAdmin();
    if (!revokeReason?.trim()) throw new BadRequestException("A revoke reason is required.");
    return withAgencyScope(async (tx) => {
      const grant = await tx.powerGrant.findUnique({ where: { id: grantId } });
      if (!grant) throw new BadRequestException("Unknown power grant.");
      if (expectedMemberId && grant.userId !== expectedMemberId) {
        throw new BadRequestException("Power grant does not belong to that member.");
      }
      if (grant.revokedAt) return grant;
      const now = new Date();
      const updated = await tx.powerGrant.update({
        where: { id: grantId },
        data: { revokedAt: now, revokedById: actorId, revokeReason: revokeReason.trim() },
      });
      await appendAuditChain(
        tx,
        (prevHash) => buildAuditEntry({
          actorId, action: "POWER_REVOKED", tenantId: grant.tenantId ?? null,
          targetType: "PowerGrant", targetId: grantId,
          eventId: `power-revoked:${grantId}`,
          detail: { userId: grant.userId, module: grant.module, action: grant.action, revokeReason: revokeReason.trim() },
        }, prevHash),
        async (entry) => { await tx.auditLog.create({ data: entry }); },
        { eventId: `power-revoked:${grantId}` },
      );
      return updated;
    });
  }

  /** Every grant for a member — live, expired, revoked — nothing hidden. */
  async listMemberPowers(memberId: string) {
    requireSuperAdmin();
    const grants = await withAgencyScope((tx) =>
      tx.powerGrant.findMany({ where: { userId: memberId }, orderBy: { grantedAt: "desc" } }));
    const now = new Date();
    return grants.map((g) => ({
      ...g,
      active: isGrantLive({ ...g, expiresAt: g.expiresAt ?? null, revokedAt: g.revokedAt ?? null }, now),
    }));
  }

  /** Offboarding: kill every live grant a member holds, audited as one
   *  entry with the count. Returns the number revoked. */
  async revokeAllForUser(userId: string, reason: string): Promise<number> {
    const actorId = requireSuperAdmin();
    if (!reason?.trim()) throw new BadRequestException("A revoke reason is required.");
    const now = new Date();
    return withAgencyScope(async (tx) => {
      const result = await tx.powerGrant.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now, revokedById: actorId, revokeReason: reason.trim() },
      });
      const count = typeof result.count === "number" ? result.count : 0;
      if (count > 0) {
        await appendAuditChain(
          tx,
          (prevHash) => buildAuditEntry({
            actorId, action: "POWER_REVOKED_ALL",
            targetType: "User", targetId: userId,
            eventId: `power-revoked-all:${userId}:${now.getTime()}`,
            detail: { count, reason: reason.trim() },
          }, prevHash),
          async (entry) => { await tx.auditLog.create({ data: entry }); },
        );
      }
      return count;
    });
  }
}
