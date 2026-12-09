// R30-C — client offboarding transition side-effects (one truth).
//
// Before R30-C, transitionClient (both surfaces) only flipped
// Tenant.status: portal logins stayed active, tenant-scoped power
// grants stayed live, retainers kept generating, connections stayed
// CONNECTED and new work could still be created for a departed
// client. This module is the single sweep both transition surfaces
// run inside the SAME transaction as the status flip + audit +
// outbox, so offboarding is atomic: all revocations land or none do.
//
// Lifecycle semantics:
//  - OFFBOARDING (from ACTIVE/PAUSED): portal access revoked now,
//    new work frozen, recurring billing stopped, connections
//    disconnected, pending approvals/notifications cancelled/failed.
//    Staff assignments + staff vault access survive for wrap-up
//    (final invoice/report/export handover by SA/Admin/assigned AM).
//  - ARCHIVED / CHURNED (terminal): everything above PLUS staff
//    assignments ended, all vault access revoked, thread
//    participants removed, encrypted connection tokens deleted.
//  - Nothing historical is deleted or rewritten: invoices, payments,
//    reports, contracts, files, audit rows and the tenant row itself
//    are preserved in place (counts recorded in the audit detail).
//    Money collection on already-issued invoices is untouched.
//
// Authz: OFFBOARDING/ARCHIVED/CHURNED are SUPER_ADMIN only. RLS makes
// User/PowerGrant/BreakGlassGrant/Connection/Retainer/VaultAccess/
// Notification writes SA-only (run15 hardening), so an Admin-run
// sweep would silently update 0 rows on those tables and report a
// false success — a partial offboarding is worse than a refusal.
// Admin keeps every non-terminal transition (PAUSED/ACTIVE/...).
// Member offboarding (auth/offboarding.service.ts) is SA-only for
// the same reason; this mirrors it.
//
// Every query carries tenantId (or ids derived from tenant-scoped
// rows) in its WHERE: the sweep can never touch another tenant.
// All steps are conditional on still-live state, so replaying the
// transition is idempotent (second sweep revokes 0).
import type { ClientStatus } from "@agency-os/shared";
import { conflict, forbidden } from "./errors";
import type { WorkflowTx } from "./db-workflow-repository";

/** Statuses that trigger the revocation sweep + freeze. */
export const OFFBOARDING_TARGETS: readonly ClientStatus[] = [
  "OFFBOARDING", "ARCHIVED", "CHURNED",
];
/** Statuses in which no new work may be created for the client. */
export const FROZEN_CLIENT_STATUSES: readonly ClientStatus[] = OFFBOARDING_TARGETS;

export const isOffboardingTarget = (to: ClientStatus): boolean =>
  OFFBOARDING_TARGETS.includes(to);
export const isClientFrozen = (status: string): boolean =>
  (FROZEN_CLIENT_STATUSES as readonly string[]).includes(status);

/** SA-only gate for terminal/freeze transitions (see header). */
export function assertOffboardingActor(role: string, to: ClientStatus): void {
  if (isOffboardingTarget(to) && role !== "SUPER_ADMIN")
    throw forbidden(
      `Client ${to.toLowerCase()} is Super Admin only (portal/grant/connection revocation is SA-only at the DB layer; a partial sweep must never report success)`,
      "OFFBOARDING_SA_ONLY",
    );
}

/** Freeze guard for new-work creation paths. Existing rows stay
 *  readable/preserved; only creation is refused. */
export function assertClientNotFrozen(status: string, what: string): void {
  if (isClientFrozen(status))
    throw conflict(
      `Client is ${status}: ${what} creation is frozen (offboarding/archive in progress or complete)`,
      "CLIENT_FROZEN",
    );
}

export interface ClientOffboardingSweep {
  portalUsersRevoked: number;
  clientContactsDeactivated: number;
  powerGrantsRevoked: number;
  breakGlassGrantsRevoked: number;
  previewSessionsEnded: number;
  connectionsDisconnected: number;
  retainersEnded: number;
  projectsPaused: number;
  approvalsCancelled: number;
  pendingNotificationsFailed: number;
  clientVaultAccessRevoked: number;
  /** Terminal-only (ARCHIVED/CHURNED); 0 during OFFBOARDING wrap-up. */
  assignmentsEnded: number;
  staffVaultAccessRevoked: number;
  threadParticipationsRemoved: number;
  encryptedTokensDeleted: number;
  /** Preserved, never touched — recorded so the audit proves it. */
  preservedInvoices: number;
  preservedReports: number;
  preservedAuditEntries: number;
  /** Open work left for SA closure; statuses are not falsified. */
  openTicketsRemaining: number;
  openTasksRemaining: number;
}

/** Total revocations a sweep performed (replay detection). */
export function sweepRevocationTotal(s: ClientOffboardingSweep): number {
  return s.portalUsersRevoked + s.clientContactsDeactivated +
    s.powerGrantsRevoked + s.breakGlassGrantsRevoked +
    s.previewSessionsEnded + s.connectionsDisconnected +
    s.retainersEnded + s.projectsPaused + s.approvalsCancelled +
    s.pendingNotificationsFailed + s.clientVaultAccessRevoked +
    s.assignmentsEnded + s.staffVaultAccessRevoked +
    s.threadParticipationsRemoved + s.encryptedTokensDeleted;
}

const countOf = (r: { count: number }): number =>
  (typeof r?.count === "number" ? r.count : 0);

/** Run the revocation sweep for one tenant inside the caller's tx.
 *  Fail-closed: a missing Prisma delegate throws and rolls the whole
 *  transition back — revocation is never silently skipped. */
export async function applyClientOffboardingSweep(
  tx: WorkflowTx,
  opts: { tenantId: string; to: ClientStatus; actorId: string; now: Date },
): Promise<ClientOffboardingSweep> {
  const { tenantId, to, actorId, now } = opts;
  const terminal = to === "ARCHIVED" || to === "CHURNED";
  const why = `Client ${to.toLowerCase()} by Super Admin`;

  // Portal logins: deactivate + session watermark (guard kills any
  // token issued at/before it). Staff users are never touched here —
  // role=CLIENT + this tenant only.
  const portalUsers = await tx.user.findMany({
    where: { tenantId, role: "CLIENT" }, select: { id: true },
  });
  const portalIds = portalUsers.map((u) => u.id);
  const portalUsersRevoked = countOf(await tx.user.updateMany({
    where: { tenantId, role: "CLIENT", isActive: true },
    data: {
      isActive: false, deactivatedAt: now, offboardedAt: now,
      sessionsRevokedBefore: now, version: { increment: 1 },
    },
  }));
  const clientContactsDeactivated = countOf(await tx.clientContact.updateMany({
    where: { tenantId, isActive: true },
    data: { isActive: false, version: { increment: 1 } },
  }));
  // Tenant-scoped grants die. Agency-wide (tenantId NULL) grants are
  // NOT revoked: they cover other clients; scope to this tenant is
  // removed by ending assignments (terminal) + the freeze meanwhile.
  const powerGrantsRevoked = countOf(await tx.powerGrant.updateMany({
    where: { tenantId, revokedAt: null },
    data: { revokedAt: now, revokedById: actorId, revokeReason: why },
  }));
  const breakGlassGrantsRevoked = countOf(await tx.breakGlassGrant.updateMany({
    where: {
      scopeType: "CLIENT", scopeId: tenantId, revokedAt: null,
      status: { in: ["REQUESTED", "ACTIVE"] },
    },
    data: { revokedAt: now, status: "REVOKED" },
  }));
  const previewSessionsEnded = portalIds.length === 0 ? 0
    : countOf(await tx.previewSession.updateMany({
      where: { targetUserId: { in: portalIds }, endedAt: null },
      data: { endedAt: now },
    }));
  // Disconnect, never delete the mapping row. Provider-side token
  // revocation has no connected OAuth revoke path (honest limit,
  // see export slot); token material is deleted at terminal stage.
  const connectionsDisconnected = countOf(await tx.connection.updateMany({
    where: { tenantId, state: { notIn: ["DISCONNECTED", "NOT_CONNECTED"] } },
    data: { state: "DISCONNECTED", lastError: why, version: { increment: 1 } },
  }));
  // Stop recurring billing generation; issued invoices untouched.
  const retainersEnded = countOf(await tx.retainer.updateMany({
    where: { tenantId, status: { in: ["DRAFT", "ACTIVE", "PAUSED"] } },
    data: { status: "ENDED", version: { increment: 1 } },
  }));
  const projectsPaused = countOf(await tx.project.updateMany({
    where: { tenantId, status: "ACTIVE" },
    data: { status: "PAUSED", version: { increment: 1 } },
  }));
  const approvalsCancelled = countOf(await tx.approval.updateMany({
    where: { tenantId, status: "PENDING" },
    data: { status: "CANCELLED", version: { increment: 1 } },
  }));
  const pendingNotificationsFailed = countOf(await tx.notification.updateMany({
    where: { tenantId, status: "PENDING" },
    data: { status: "FAILED", failureReason: why },
  }));
  // Vault: client-side access dies immediately; staff access dies at
  // terminal stage (wrap-up/export handover may still need the docs).
  const vaultDocs = await tx.vaultDocument.findMany({
    where: { tenantId }, select: { id: true },
  });
  const vaultDocIds = vaultDocs.map((d) => d.id);
  const clientVaultAccessRevoked =
    vaultDocIds.length === 0 || portalIds.length === 0 ? 0
      : countOf(await tx.vaultAccess.updateMany({
        where: {
          documentId: { in: vaultDocIds }, userId: { in: portalIds },
          revokedAt: null,
        },
        data: { revokedAt: now, revokedById: actorId, revokeReason: why },
      }));

  let assignmentsEnded = 0;
  let staffVaultAccessRevoked = 0;
  let threadParticipationsRemoved = 0;
  let encryptedTokensDeleted = 0;
  if (terminal) {
    assignmentsEnded = countOf(await tx.clientAssignment.updateMany({
      where: { tenantId, unassignedAt: null },
      data: { unassignedAt: now, unassignedById: actorId, handoverNote: why },
    }));
    staffVaultAccessRevoked = vaultDocIds.length === 0 ? 0
      : countOf(await tx.vaultAccess.updateMany({
        where: { documentId: { in: vaultDocIds }, revokedAt: null },
        data: { revokedAt: now, revokedById: actorId, revokeReason: why },
      }));
    const threads = await tx.thread.findMany({
      where: { tenantId }, select: { id: true },
    });
    threadParticipationsRemoved = threads.length === 0 ? 0
      : countOf(await tx.threadParticipant.deleteMany({
        where: { threadId: { in: threads.map((t) => t.id) } },
      }));
    encryptedTokensDeleted = countOf(await tx.encryptedToken.deleteMany({
      where: { tenantId },
    }));
  }

  const [preservedInvoices, preservedReports, preservedAuditEntries,
    openTicketsRemaining, openTasksRemaining] = await Promise.all([
    tx.invoice.count({ where: { tenantId } }),
    tx.report.count({ where: { tenantId } }),
    tx.auditLog.count({ where: { tenantId } }),
    tx.ticket.count({
      where: { tenantId, status: { in: ["OPEN", "IN_PROGRESS", "WAITING_ON_CLIENT"] } },
    }),
    tx.task.count({
      where: { tenantId, status: { in: ["TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED"] } },
    }),
  ]);

  return {
    portalUsersRevoked, clientContactsDeactivated, powerGrantsRevoked,
    breakGlassGrantsRevoked, previewSessionsEnded, connectionsDisconnected,
    retainersEnded, projectsPaused, approvalsCancelled,
    pendingNotificationsFailed, clientVaultAccessRevoked,
    assignmentsEnded, staffVaultAccessRevoked, threadParticipationsRemoved,
    encryptedTokensDeleted, preservedInvoices, preservedReports,
    preservedAuditEntries, openTicketsRemaining, openTasksRemaining,
  };
}

/** Honest data-export slot: no export pipeline is connected, so no
 *  file/URL is ever fabricated. Records are preserved in place;
 *  export becomes real only when a pipeline is wired by SA. */
export function clientDataExportSlot(
  tenantId: string, status: string,
  preserved?: { invoices: number; reports: number; auditEntries: number },
): {
  tenantId: string; clientStatus: string; status: "NOT_CONNECTED";
  available: false; reason: string;
  preserved: { invoices: number; reports: number; auditEntries: number } | null;
} {
  return {
    tenantId, clientStatus: status, status: "NOT_CONNECTED",
    available: false,
    reason:
      "No client data-export pipeline is connected; no export file has been generated. " +
      "Invoices, reports and audit history are preserved in place for Super Admin retrieval.",
    preserved: preserved ?? null,
  };
}
