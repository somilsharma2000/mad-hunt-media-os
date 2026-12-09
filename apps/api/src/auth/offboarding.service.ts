// apps/api/src/auth/offboarding.service.ts
// Atomic offboarding (Run16 Worker C). One agency-scope transaction:
// deactivate + session watermark, revoke power grants, unassign clients,
// revoke vault access, end previews (as target AND as admin), kill held
// break-glass grants and pending break-glass approvals naming this user,
// then the audit entry — all or nothing. specialists.suspendMember
// delegates here (Run16 Loop3 X2).
// Nothing is deleted; reactivation never restores grants/assignments.
import { BadRequestException, ForbiddenException, Injectable } from "@nestjs/common";
import { withAgencyScope } from "../tenancy/tenant.prisma";
import { assertNotPreviewMutation, getTenantContext } from "../tenancy/tenant-context";
import { buildAuditEntry } from "../audit/audit";
import { appendAuditChain } from "../domain/stale-client-adapter";
import {
  buildProviderRevokeOutboxEvent, planProviderRevocation,
} from "../connections/provider-revoke";

/** R36-B sweep-record outbox type. Inserted already DELIVERED (it is a
 *  record, not a job) so the notification processor — which only
 *  claims PENDING/FAILED — can never claim/retry/dead-letter it. */
export const MEMBER_OFFBOARDING_SWEEP_EVENT = "MEMBER_OFFBOARDING_SWEEP_RECORD";

export interface OffboardingSweepConnection {
  connectionId: string;
  tenantId: string | null;
  type: string;
  state: string;
  storedMaterialPresent: boolean;
  wasProviderVerified: boolean;
  /** Pending-manual only: dedupeKey of the R35-C manual-action record
   *  the SA closes via manual-revoke closure after rotating/revoking
   *  at the provider. providerRevoked is always false here. */
  manualActionDedupeKey: string | null;
  manualActionDuplicate: boolean | null;
  providerRevoked: false;
}

export interface OffboardingSweep {
  /** False only when the tx has no connection/outbox delegates
   *  (partial fake-DB fixtures); the real Prisma client always has
   *  them, so in production the record is written or the tx aborts. */
  recordPersisted: boolean;
  sweepDedupeKey: string | null;
  sessionsRevokedBefore: string;
  grantsRevoked: {
    powerGrants: number; vaultAccess: number; assignmentsEnded: number;
    previewsEnded: number; breakGlassHeld: number;
    breakGlassApprovals: number;
  };
  /** Slots this member connected (connectedById), reviewed in-tx. */
  connectionsReviewed: OffboardingSweepConnection[];
  connectionsTruncated: boolean;
  /** Subset with a stored credential: the member may know it, so
   *  provider-side rotation/revocation is pending-manual. The local
   *  credential is NOT deleted here (agency connection may be live
   *  for the client); providerRevoked stays false until closure. */
  pendingManual: OffboardingSweepConnection[];
  openHandoffsNeedingReassignment: number;
}

export interface OffboardingResult {
  userId: string;
  isActive: false;
  sessionsRevokedBefore: Date;
  powerGrantsRevoked: number;
  assignmentsEnded: number;
  vaultAccessRevoked: number;
  previewsEnded: number;
  breakGlassHeldRevoked: number;
  breakGlassApprovalsRevoked: number;
  /** D-10 completeness: open-work ownership cleared in the same tx so
   *  nothing stays assigned to a departed member. Historical rows
   *  (createdBy/decidedBy/authorship) are deliberately untouched. */
  taskAssignmentsRemoved: number;
  tasksUnowned: number;
  ticketsUnassigned: number;
  leadsUnowned: number;
  approvalsUnassigned: number;
  projectsUnowned: number;
  threadParticipationsRemoved: number;
  pendingNotificationsFailed: number;
  notificationPreferencesRemoved: number;
  /** Handoff owner/reviewer are required columns — cannot null; open
   *  handoffs are counted here as orphans needing SA reassignment
   *  (never silently dropped or auto-reassigned to a guessed person). */
  openHandoffsNeedingReassignment: number;
  /** R36-B: persisted sweep record (outbox DELIVERED record + audit
   *  detail, same tx) of grants/sessions revoked and connections
   *  pending manual provider rotation/revocation. */
  sweep: OffboardingSweep;
}

const countOf = (r: { count: number }): number => (typeof r?.count === "number" ? r.count : 0);

@Injectable()
export class OffboardingService {
  async offboardMember(memberId: string, reason: string): Promise<OffboardingResult> {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    if (ctx.role !== "SUPER_ADMIN") throw new ForbiddenException("Super Admin only.");
    if (!reason?.trim()) throw new BadRequestException("An offboarding reason is required.");
    if (memberId === ctx.userId) throw new ForbiddenException("You cannot offboard yourself.");
    const now = new Date();
    const why = `Offboarded: ${reason.trim()}`;
    return withAgencyScope(async (tx) => {
      const member = await tx.user.findUnique({ where: { id: memberId } });
      if (!member) throw new BadRequestException("Unknown member.");
      if (member.role === "SUPER_ADMIN") {
        throw new ForbiddenException("A Super Admin cannot be offboarded through member management.");
      }
      await tx.user.update({
        where: { id: memberId },
        data: { isActive: false, deactivatedAt: now, offboardedAt: now, sessionsRevokedBefore: now },
      });
      const powerGrantsRevoked = countOf(await tx.powerGrant.updateMany({
        where: { userId: memberId, revokedAt: null },
        data: { revokedAt: now, revokedById: ctx.userId, revokeReason: why },
      }));
      const assignmentsEnded = countOf(await tx.clientAssignment.updateMany({
        where: { userId: memberId, unassignedAt: null },
        data: { unassignedAt: now, unassignedById: ctx.userId, handoverNote: why },
      }));
      const vaultAccessRevoked = countOf(await tx.vaultAccess.updateMany({
        where: { userId: memberId, revokedAt: null },
        data: { revokedAt: now, revokedById: ctx.userId, revokeReason: why },
      }));
      const previewsAsTarget = countOf(await tx.previewSession.updateMany({
        where: { targetUserId: memberId, endedAt: null },
        data: { endedAt: now },
      }));
      const previewsAsAdmin = countOf(await tx.previewSession.updateMany({
        where: { adminId: memberId, endedAt: null },
        data: { endedAt: now },
      }));
      // Held break-glass (REQUESTED or ACTIVE) dies; pending approvals
      // naming this user as approver die too — a departed approver must
      // not leave an approvable request behind.
      const breakGlassHeldRevoked = countOf(await tx.breakGlassGrant.updateMany({
        where: { holderId: memberId, revokedAt: null },
        data: { revokedAt: now, status: "REVOKED" },
      }));
      const breakGlassApprovalsRevoked = countOf(await tx.breakGlassGrant.updateMany({
        where: { approverId: memberId, revokedAt: null, status: "REQUESTED" },
        data: { revokedAt: now, status: "REVOKED" },
      }));
      // D-10: clear open-work ownership/access in the same transaction.
      // Delegate-guarded only so fake-DB fixtures that omit a model do
      // not crash; the real Prisma client has every delegate, so in
      // production every line below runs or the whole tx rolls back.
      const opt = async (
        model: string, method: "updateMany" | "deleteMany" | "count", args: unknown,
      ): Promise<number> => {
        const delegate = (tx as unknown as Record<string, Record<string, unknown>>)[model];
        if (typeof delegate?.[method] !== "function") return 0;
        const r = await (delegate[method] as (a: unknown) => Promise<unknown>)(args);
        return method === "count" ? (typeof r === "number" ? r : 0) : countOf(r as { count: number });
      };
      const taskAssignmentsRemoved = await opt("taskAssignee", "deleteMany", { where: { userId: memberId } });
      const tasksUnowned = await opt("task", "updateMany", {
        where: { accountableOwnerId: memberId, status: { in: ["TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED"] } },
        data: { accountableOwnerId: null },
      });
      const ticketsUnassigned = await opt("ticket", "updateMany", {
        where: { assigneeId: memberId, status: { in: ["OPEN", "IN_PROGRESS", "WAITING_ON_CLIENT"] } },
        data: { assigneeId: null },
      });
      const leadsUnowned = await opt("lead", "updateMany", {
        where: { ownerId: memberId, stage: { notIn: ["LOST", "RENEW"] } },
        data: { ownerId: null },
      });
      const approvalsUnassigned = await opt("approval", "updateMany", {
        where: { assignedApproverId: memberId, status: "PENDING" },
        data: { assignedApproverId: null },
      });
      const projectsUnowned = await opt("project", "updateMany", {
        where: { ownerId: memberId, status: { in: ["ACTIVE", "PAUSED"] } },
        data: { ownerId: null },
      });
      const threadParticipationsRemoved = await opt("threadParticipant", "deleteMany", { where: { userId: memberId } });
      const pendingNotificationsFailed = await opt("notification", "updateMany", {
        where: { userId: memberId, status: "PENDING" },
        data: { status: "FAILED", failureReason: why },
      });
      const notificationPreferencesRemoved = await opt("notificationPreference", "deleteMany", { where: { userId: memberId } });
      const openHandoffsNeedingReassignment =
        (await opt("handoff", "count", {
          where: { ownerId: memberId, stage: { in: ["DRAFT", "IN_REVIEW", "CHANGES_REQUESTED", "APPROVED"] } },
        })) +
        (await opt("handoff", "count", {
          where: { reviewerId: memberId, stage: { in: ["DRAFT", "IN_REVIEW", "CHANGES_REQUESTED", "APPROVED"] } },
        }));
      // R36-B offboarding sweep record, same tx: connections this
      // member connected are reviewed; each with a stored credential
      // gets a PENDING provider-revoke manual-action record (R35-C
      // type, processor-excluded) for SA provider rotation/revocation
      // + manual-revoke closure. Local credentials are NOT deleted
      // here — the connection may be live for the client — and
      // providerRevoked stays false. The sweep itself is persisted as
      // an already-DELIVERED outbox record (never claimable as a
      // notification) plus the audit detail below. Delegate-guarded
      // like opt() for partial fakes; a HALF-present delegate set
      // fails closed (real Prisma has both, or the tx aborts).
      const delegates = tx as unknown as Record<string, Record<string, unknown>>;
      const connDelegate = delegates.connection;
      const outboxDelegate = delegates.outboxEvent;
      const hasConn = typeof connDelegate?.findMany === "function";
      const hasOutbox = typeof outboxDelegate?.findFirst === "function"
        && typeof outboxDelegate?.createMany === "function";
      if (hasConn !== hasOutbox)
        throw new Error(
          "Offboarding sweep store incomplete (connection/outbox delegate missing); offboarding aborted, nothing changed.",
        );
      const sweep: OffboardingSweep = {
        recordPersisted: false, sweepDedupeKey: null,
        sessionsRevokedBefore: now.toISOString(),
        grantsRevoked: {
          powerGrants: powerGrantsRevoked, vaultAccess: vaultAccessRevoked,
          assignmentsEnded, previewsEnded: previewsAsTarget + previewsAsAdmin,
          breakGlassHeld: breakGlassHeldRevoked,
          breakGlassApprovals: breakGlassApprovalsRevoked,
        },
        connectionsReviewed: [], connectionsTruncated: false,
        pendingManual: [], openHandoffsNeedingReassignment,
      };
      if (hasConn && hasOutbox) {
        const CAP = 500;
        const found = await (connDelegate.findMany as (a: unknown) => Promise<unknown[]> )({
          where: { connectedById: memberId },
          // Existence/verification flags only — externalAccountId is
          // selected solely to compute wasProviderVerified and is
          // never persisted in the sweep/audit/outbox payloads.
          select: {
            id: true, tenantId: true, type: true, state: true,
            version: true, externalAccountId: true,
            providerVerifiedAt: true, verifiedExternalAccountId: true,
            token: { select: { id: true } },
          },
          orderBy: [{ tenantId: "asc" }, { type: "asc" }, { id: "asc" }],
          take: CAP + 1,
        }) as {
          id: string; tenantId: string | null; type: string; state: string;
          version: number; externalAccountId: string | null;
          providerVerifiedAt: Date | string | null;
          verifiedExternalAccountId: string | null;
          token: { id: string } | null;
        }[];
        sweep.connectionsTruncated = found.length > CAP;
        for (const c of found.slice(0, CAP)) {
          const storedMaterialPresent = c.token !== null;
          const wasProviderVerified = storedMaterialPresent
            && Boolean(c.providerVerifiedAt)
            && Boolean(c.verifiedExternalAccountId)
            && c.verifiedExternalAccountId === c.externalAccountId;
          const entry: OffboardingSweepConnection = {
            connectionId: c.id, tenantId: c.tenantId, type: c.type,
            state: c.state, storedMaterialPresent, wasProviderVerified,
            manualActionDedupeKey: null, manualActionDuplicate: null,
            providerRevoked: false,
          };
          if (storedMaterialPresent) {
            const dedupeKey =
              `connection-provider-revoke:offboard:${memberId}:${c.id}:v${c.version}`;
            const event = buildProviderRevokeOutboxEvent({
              connectionId: c.id, tenantId: c.tenantId, slotVersion: c.version,
              plan: planProviderRevocation({
                type: c.type, hadCredential: true, wasProviderVerified,
              }),
              dedupeKeyOverride: dedupeKey,
              source: "member_offboarding", memberId,
            });
            const existing = await (outboxDelegate.findFirst as (a: unknown) => Promise<unknown>)({
              where: { dedupeKey }, select: { id: true },
            });
            entry.manualActionDedupeKey = dedupeKey;
            entry.manualActionDuplicate = Boolean(existing);
            if (!existing) {
              const inserted = await (outboxDelegate.createMany as (a: unknown) => Promise<{ count: number }>)({
                data: [{
                  tenantId: event.tenantId, aggregateType: event.aggregateType,
                  aggregateId: event.aggregateId, eventType: event.eventType,
                  payload: event.payload, dedupeKey: event.dedupeKey,
                }],
              });
              if (inserted.count !== 1)
                throw new Error(
                  `Offboarding pending-manual insert wrote ${inserted.count} rows, expected 1; offboarding aborted.`,
                );
            }
            sweep.pendingManual.push(entry);
          }
          sweep.connectionsReviewed.push(entry);
        }
        const sweepDedupeKey = `member-offboarding-sweep:${memberId}:${now.getTime()}`;
        const sweepInserted = await (outboxDelegate.createMany as (a: unknown) => Promise<{ count: number }>)({
          data: [{
            tenantId: null, aggregateType: "User", aggregateId: memberId,
            eventType: MEMBER_OFFBOARDING_SWEEP_EVENT,
            // Record, not a job: DELIVERED + processedAt so the
            // notification processor can never claim it.
            status: "DELIVERED", processedAt: now,
            dedupeKey: sweepDedupeKey,
            payload: {
              memberId, offboardedById: ctx.userId,
              sessionsRevokedBefore: sweep.sessionsRevokedBefore,
              grantsRevoked: sweep.grantsRevoked,
              connectionsReviewed: sweep.connectionsReviewed,
              connectionsTruncated: sweep.connectionsTruncated,
              pendingManualCount: sweep.pendingManual.length,
              openHandoffsNeedingReassignment,
              providerRevoked: false,
            },
          }],
        });
        if (sweepInserted.count !== 1)
          throw new Error(
            `Offboarding sweep insert wrote ${sweepInserted.count} rows, expected 1; offboarding aborted.`,
          );
        sweep.recordPersisted = true;
        sweep.sweepDedupeKey = sweepDedupeKey;
      }
      const result: OffboardingResult = {
        userId: memberId, isActive: false, sessionsRevokedBefore: now,
        powerGrantsRevoked, assignmentsEnded, vaultAccessRevoked,
        previewsEnded: previewsAsTarget + previewsAsAdmin,
        breakGlassHeldRevoked, breakGlassApprovalsRevoked,
        taskAssignmentsRemoved, tasksUnowned, ticketsUnassigned,
        leadsUnowned, approvalsUnassigned, projectsUnowned,
        threadParticipationsRemoved, pendingNotificationsFailed,
        notificationPreferencesRemoved, openHandoffsNeedingReassignment,
        sweep,
      };
      await appendAuditChain(
        tx,
        (prevHash) => buildAuditEntry({
          actorId: ctx.userId, action: "MEMBER_OFFBOARDED",
          targetType: "User", targetId: memberId,
          eventId: `member-offboarded:${memberId}:${now.getTime()}`,
          detail: { reason: reason.trim(), ...result, sessionsRevokedBefore: now.toISOString() },
        }, prevHash),
        async (entry) => { await tx.auditLog.create({ data: entry }); },
      );
      return result;
    });
  }
}
