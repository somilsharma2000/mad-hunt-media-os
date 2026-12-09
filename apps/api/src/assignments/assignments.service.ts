// apps/api/src/assignments/assignments.service.ts
// Super Admin assignment (founder elaboration): assign / reassign /
// unassign members to clients and tasks, with mandatory handover notes.
// Every change writes an AssignmentEvent (append-only history) + an
// AuditLog entry. Every query runs in an explicit RLS scope (agency scope
// for the Super-Admin mutations, caller scope for history) — raw prisma
// calls with no GUCs are banned here. The no-silent-reassign rule lives in the
// pure module (assignment-rules.ts) and is tested there.
import { Injectable, ForbiddenException } from "@nestjs/common";
import { withAgencyScope, withScopedTx } from "../tenancy/tenant.prisma";
import type { Prisma } from "@agency-os/db";
import { assertNotPreviewMutation, assertTenantAccess, getTenantContext } from "../tenancy/tenant-context";
import { AuditService } from "../audit/audit.service";
import { assertAssignmentValid, assertValidTaskPriority, resolveAssignmentKind, type ClientAssignmentKind } from "./assignment-rules";

/** Assignee must be a real, active, assignable member. CLIENT/VENDOR/
 *  AUDITOR/SUPER_ADMIN can never be client-assigned; a VENDOR may hold a
 *  task only inside their own tenant. Checked BEFORE any write. */
async function assertAssignable(tx: Prisma.TransactionClient, userId: string, kind: "CLIENT" | "TASK", tenantId?: string): Promise<{ role: string }> {
  const user = await tx.user.findUnique({ where: { id: userId } });
  if (!user || !user.isActive) throw new ForbiddenException("Assignee is unknown or inactive.");
  if (kind === "CLIENT" && user.role !== "ACCOUNT_MANAGER" && user.role !== "TEAM") {
    throw new ForbiddenException("Only an Account Manager or Team member can be assigned to a client.");
  }
  if (kind === "TASK") {
    if (user.role === "CLIENT" || user.role === "AUDITOR" || user.role === "SUPER_ADMIN") {
      throw new ForbiddenException("This role cannot be assigned delivery tasks.");
    }
    if (user.role === "VENDOR" && user.tenantId !== tenantId) {
      throw new ForbiddenException("A vendor can only be assigned tasks in their own tenant.");
    }
    // R39-C data-mix: AM/Team task assignee must hold a live client
    // assignment to the task's tenant (Admin is agency-wide).
    if ((user.role === "ACCOUNT_MANAGER" || user.role === "TEAM") && tenantId) {
      const assigned = await tx.clientAssignment.findFirst({
        where: { userId, tenantId, kind: user.role, unassignedAt: null },
        select: { id: true },
      });
      if (!assigned) {
        throw new ForbiddenException("Assignee is not assigned to this client.");
      }
    }
  }
  return user;
}

function requireSuperAdmin(): void {
  const ctx = getTenantContext();
  if (ctx.role !== "SUPER_ADMIN") throw new ForbiddenException("Super Admin only.");
}

@Injectable()
export class AssignmentsService {
  constructor(private readonly audit: AuditService) {}

  /** Assign a member to a client. Creates the ClientAssignment row + event. */
  async assignMemberToClient(opts: { userId: string; tenantId: string; reason: string; kind?: ClientAssignmentKind }) {
    requireSuperAdmin();
    assertNotPreviewMutation();
    assertAssignmentValid({ action: "ASSIGN", fromUserId: null, toUserId: opts.userId, actedById: getTenantContext().userId });
    const ctx = getTenantContext();
    const row = await withAgencyScope(async (tx) => {
      const assignee = await assertAssignable(tx, opts.userId, "CLIENT", opts.tenantId);
      // D-06: kind explicit, derived from role — never the TEAM default.
      const kind = resolveAssignmentKind({ role: assignee.role, explicitKind: opts.kind });
      const existing = await tx.clientAssignment.findFirst({
        where: { userId: opts.userId, tenantId: opts.tenantId, unassignedAt: null },
      });
      if (existing) throw new ForbiddenException("Member is already assigned to this client.");
      const created = await tx.clientAssignment.create({
        data: { userId: opts.userId, tenantId: opts.tenantId, assignedById: ctx.userId, reason: opts.reason, kind },
      });
      await tx.assignmentEvent.create({
        data: { action: "ASSIGN", tenantId: opts.tenantId, toUserId: opts.userId, actedById: ctx.userId },
      });
      await this.audit.logInTx(tx, "MEMBER_ASSIGNED_TO_CLIENT", { tenantId: opts.tenantId, targetType: "User", targetId: opts.userId, detail: { reason: opts.reason, kind } });
      return created;
    });
    return row;
  }

  /** Reassign a client from one member to another. Handover note MANDATORY.
   *  The old assignment is closed (unassignedAt + note) and the new one
   *  opened in the same call — there is no moment where the client has no
   *  owner and no moment where the handover is missing. */
  async reassignClient(opts: { fromUserId: string; toUserId: string; tenantId: string; handoverNote: string; kind?: ClientAssignmentKind }) {
    requireSuperAdmin();
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    assertAssignmentValid({ action: "REASSIGN", fromUserId: opts.fromUserId, toUserId: opts.toUserId, actedById: ctx.userId, handoverNote: opts.handoverNote });
    const row = await withAgencyScope(async (tx) => {
      const assignee = await assertAssignable(tx, opts.toUserId, "CLIENT", opts.tenantId);
      const current = await tx.clientAssignment.findFirst({
        where: { userId: opts.fromUserId, tenantId: opts.tenantId, unassignedAt: null },
      });
      if (!current) throw new ForbiddenException("The from-member is not currently assigned to this client.");
      // D-06: preserve the outgoing kind when it matches the new
      // holder's role; never drop an AM assignment to the TEAM default.
      const kind = resolveAssignmentKind({
        role: assignee.role, explicitKind: opts.kind, preserveKind: current.kind,
      });
      const now = new Date();
      await tx.clientAssignment.update({ where: { id: current.id }, data: { unassignedAt: now, unassignedById: ctx.userId, handoverNote: opts.handoverNote } });
      const created = await tx.clientAssignment.create({
        data: { userId: opts.toUserId, tenantId: opts.tenantId, assignedById: ctx.userId, reason: `Reassigned from ${opts.fromUserId}: ${opts.handoverNote}`, kind },
      });
      await tx.assignmentEvent.create({
        data: { action: "REASSIGN", tenantId: opts.tenantId, fromUserId: opts.fromUserId, toUserId: opts.toUserId, handoverNote: opts.handoverNote, actedById: ctx.userId },
      });
      await this.audit.logInTx(tx, "CLIENT_REASSIGNED", { tenantId: opts.tenantId, targetType: "User", targetId: opts.toUserId, detail: { fromUserId: opts.fromUserId, handoverNote: opts.handoverNote, kind, previousKind: current.kind } });
      return created;
    });
    return row;
  }

  /** Unassign a member from a client. Handover note MANDATORY — unassigned
   *  work without a status note is lost work. */
  async unassignMemberFromClient(opts: { userId: string; tenantId: string; handoverNote: string }) {
    requireSuperAdmin();
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    assertAssignmentValid({ action: "UNASSIGN", fromUserId: opts.userId, toUserId: null, actedById: ctx.userId, handoverNote: opts.handoverNote });
    const updated = await withAgencyScope(async (tx) => {
      const current = await tx.clientAssignment.findFirst({
        where: { userId: opts.userId, tenantId: opts.tenantId, unassignedAt: null },
      });
      if (!current) throw new ForbiddenException("Member is not currently assigned to this client.");
      const row = await tx.clientAssignment.update({
        where: { id: current.id },
        data: { unassignedAt: new Date(), unassignedById: ctx.userId, handoverNote: opts.handoverNote },
      });
      await tx.assignmentEvent.create({
        data: { action: "UNASSIGN", tenantId: opts.tenantId, fromUserId: opts.userId, handoverNote: opts.handoverNote, actedById: ctx.userId },
      });
      await this.audit.logInTx(tx, "MEMBER_UNASSIGNED_FROM_CLIENT", { tenantId: opts.tenantId, targetType: "User", targetId: opts.userId, detail: { handoverNote: opts.handoverNote } });
      return row;
    });
    return updated;
  }

  /** Assign a task to a member, with deadline + priority. Deadline and
   *  priority are set at assignment time, never silently. */
  async assignTask(opts: { taskId: string; userId: string; dueDate?: Date | null; priority?: string | null }) {
    requireSuperAdmin();
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    const priority = opts.priority ? assertValidTaskPriority(opts.priority) : undefined;
    const { updated } = await withAgencyScope(async (tx) => {
      const taskRow = await tx.task.findUnique({ where: { id: opts.taskId } });
      if (!taskRow) throw new ForbiddenException("Unknown task.");
      await assertAssignable(tx, opts.userId, "TASK", taskRow.tenantId);
      await tx.taskAssignee.upsert({
        where: { taskId_userId: { taskId: opts.taskId, userId: opts.userId } },
        update: {},
        create: { taskId: opts.taskId, userId: opts.userId },
      });
      const row = await tx.task.update({
        where: { id: opts.taskId },
        data: { ...(opts.dueDate ? { dueDate: opts.dueDate } : {}), ...(priority ? { priority } : {}) },
      });
      await tx.assignmentEvent.create({
        data: { action: "ASSIGN", taskId: opts.taskId, toUserId: opts.userId, actedById: ctx.userId },
      });
      await this.audit.logInTx(tx, "TASK_ASSIGNED", { tenantId: taskRow.tenantId, targetType: "Task", targetId: opts.taskId, detail: { userId: opts.userId, dueDate: opts.dueDate ?? null, priority: priority ?? null } });
      return { task: taskRow, updated: row };
    });
    return updated;
  }

  /** Reassign a task. Handover note MANDATORY — same rule as clients. */
  async reassignTask(opts: { taskId: string; fromUserId: string; toUserId: string; handoverNote: string; dueDate?: Date | null; priority?: string | null }) {
    requireSuperAdmin();
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    assertAssignmentValid({ action: "REASSIGN", fromUserId: opts.fromUserId, toUserId: opts.toUserId, actedById: ctx.userId, handoverNote: opts.handoverNote });
    const priority = opts.priority ? assertValidTaskPriority(opts.priority) : undefined;
    const { updated } = await withAgencyScope(async (tx) => {
      const taskRow = await tx.task.findUnique({ where: { id: opts.taskId } });
      if (!taskRow) throw new ForbiddenException("Unknown task.");
      await assertAssignable(tx, opts.toUserId, "TASK", taskRow.tenantId);
      const held = await tx.taskAssignee.findUnique({ where: { taskId_userId: { taskId: opts.taskId, userId: opts.fromUserId } } });
      if (!held) throw new ForbiddenException("The from-member is not assigned to this task.");
      await tx.taskAssignee.delete({ where: { taskId_userId: { taskId: opts.taskId, userId: opts.fromUserId } } });
      await tx.taskAssignee.upsert({
        where: { taskId_userId: { taskId: opts.taskId, userId: opts.toUserId } },
        update: {},
        create: { taskId: opts.taskId, userId: opts.toUserId },
      });
      const row = await tx.task.update({
        where: { id: opts.taskId },
        data: { ...(opts.dueDate ? { dueDate: opts.dueDate } : {}), ...(priority ? { priority } : {}) },
      });
      await tx.assignmentEvent.create({
        data: { action: "REASSIGN", taskId: opts.taskId, fromUserId: opts.fromUserId, toUserId: opts.toUserId, handoverNote: opts.handoverNote, actedById: ctx.userId },
      });
      await this.audit.logInTx(tx, "TASK_REASSIGNED", { tenantId: taskRow.tenantId, targetType: "Task", targetId: opts.taskId, detail: { fromUserId: opts.fromUserId, toUserId: opts.toUserId, handoverNote: opts.handoverNote } });
      return { task: taskRow, updated: row };
    });
    return updated;
  }

  /** Assignment history for one client or one task — the audit trail of
   *  who owned what, when, and with what handover note. */
  async listHistory(opts: { tenantId?: string; taskId?: string }) {
    // Scoped history only: an unscoped call is refused for EVERY role
    // (global history leaked other clients' ownership/handover notes).
    if (!opts.tenantId && !opts.taskId) {
      throw new ForbiddenException("Assignment history must name a client or a task.");
    }
    // A task id alone carries no tenant: agency roles resolve it in agency
    // scope; staff resolve it by probing ONLY their assigned tenants, one
    // tenant-scoped tx each (RLS tenant GUC is single-tenant by design).
    const ctx = getTenantContext();
    const candidates: (string | null)[] = opts.tenantId
      ? [opts.tenantId]
      : ctx.accessibleTenantIds === null
        ? [null]
        : ctx.accessibleTenantIds;
    for (const candidate of candidates) {
      const found = await withScopedTx(candidate, async (tx) => {
        let tenantId = opts.tenantId;
        if (opts.taskId) {
          const task = await tx.task.findUnique({ where: { id: opts.taskId }, select: { tenantId: true } });
          if (!task) return null;
          if (tenantId && tenantId !== task.tenantId) throw new ForbiddenException("Task does not belong to that client.");
          tenantId = task.tenantId;
        }
        assertTenantAccess(tenantId as string);
        return tx.assignmentEvent.findMany({
          where: opts.taskId ? { taskId: opts.taskId } : { tenantId },
          orderBy: { createdAt: "desc" },
          take: 100,
        });
      });
      if (found) return found;
    }
    throw new ForbiddenException("Unknown task.");
  }
}
