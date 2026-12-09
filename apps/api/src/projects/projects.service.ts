// apps/api/src/projects/projects.service.ts
// Projects / Tasks (module 2). The client sees milestone % complete, never
// the internal task list. Vendor access ends at task due date + 7 days,
// revoked automatically by the scheduler (F-172 rule 4) — renewal needs an
// Admin action with a reason. Hard blocks (M-01/M-07/M-10) NEVER auto-fire:
// each needs a Super Admin human decision per client + a client message
// drafted at the same time (F-176 / FIX-6).
import { Injectable, ForbiddenException } from "@nestjs/common";
import { requireTenant, withActorScope, withScopedTx, withTenant } from "../tenancy/tenant.prisma";
import { getTenantContext } from "../tenancy/tenant-context";
import { actorFromContext, assertAllowed } from "../auth/policy";
import { toVendorTaskView, VendorTaskView } from "./vendor-projection";

@Injectable()
export class ProjectsService {
  /** Client view: milestone % only. The internal task list is never returned
   *  to the Client role — the query itself selects only milestone fields. */
  async listProjectsForClient(tenantId: string) {
    const ctx = getTenantContext();
    if (ctx.role !== "CLIENT" || ctx.tenantId !== tenantId) {
      throw new ForbiddenException("Clients see only their own projects.");
    }
    return withTenant(tenantId, (tx) => tx.project.findMany({
      where: { tenantId },
      select: { id: true, name: true, status: true, milestonePct: true },
    }));
  }

  /** Vendor view: the allowlisted projection only (F-172). No client context
   *  beyond the assigned task. Vendor access is per-task, never per-tenant. */
  async getVendorTask(taskId: string): Promise<VendorTaskView> {
    const ctx = getTenantContext();
    if (ctx.role !== "VENDOR") throw new ForbiddenException("Vendor projection is for the Vendor role only.");
    // Explicit actor scope. NOTE (DB residual, schema/RLS owned elsewhere):
    // Task_select excludes VENDOR in every scope, so this fails closed
    // ("Unknown task") until a vendor-assigned-task RLS policy lands.
    const { task, latestApproval } = await withActorScope(
      { userId: ctx.userId, role: ctx.role },
      async (tx) => {
        const taskRow = await tx.task.findUnique({
          where: { id: taskId },
          include: { files: true },
        });
        if (!taskRow) throw new ForbiddenException("Unknown task.");
        const assigned = await tx.taskAssignee.findUnique({
          where: { taskId_userId: { taskId, userId: ctx.userId } },
        });
        if (!assigned) throw new ForbiddenException("This task is not assigned to you.");
        // R44-F (R44-C H1): tenant binding + policy decision. Assignment
        // alone conferred access to any tenant's task; a vendor identity
        // is bound to its own tenant, and decide() is the single authz
        // point. Same generic message as unassigned: no existence leak
        // across tenants.
        if (!ctx.tenantId || taskRow.tenantId !== ctx.tenantId) {
          throw new ForbiddenException("This task is not assigned to you.");
        }
        try {
          assertAllowed(actorFromContext(ctx), {
            module: "PROJECTS", action: "VIEW",
            tenantId: taskRow.tenantId, assigneeIds: [ctx.userId],
          });
        } catch {
          throw new ForbiddenException("This task is not assigned to you.");
        }
        // F-172 expiry is due date + 7 days. No due date (or an invalid
        // one) means the expiry window cannot be proven — access must
        // not become never-expiring by omission (R44-C H1).
        const dueMs = taskRow.dueDate?.getTime();
        if (dueMs === undefined || !Number.isFinite(dueMs)) {
          throw new ForbiddenException("Vendor access needs a task due date (access ends due date + 7 days). Ask an Admin to set one.");
        }
        if (Date.now() > dueMs + 7 * 24 * 60 * 60 * 1000) {
          throw new ForbiddenException("Vendor access expired (due date + 7 days). Ask an Admin to renew it.");
        }
        // Approvals bind to a File (Approval.fileId), not directly to a Task:
        // latest approval across this task's files is the vendor-visible outcome.
        const approval = await tx.approval.findFirst({
          where: { file: { taskId } },
          orderBy: { createdAt: "desc" },
          select: { status: true },
        });
        return { task: taskRow, latestApproval: approval };
      },
    );
    return toVendorTaskView(
      { ...task, approvals: latestApproval ? [latestApproval] : [] },
      ctx.userId,
    );
  }

  async listTasks(tenantId: string) {
    requireTenant(tenantId);
    const ctx = getTenantContext();
    // Clients/vendors never get the internal task list; Team sees only
    // tasks assigned to them; AM/Admin/SA/Auditor use policy VIEW.
    if (ctx.role === "CLIENT" || ctx.role === "VENDOR") {
      throw new ForbiddenException("The internal task list is not available to this role.");
    }
    if (ctx.role === "TEAM") {
      return withTenant(tenantId, (tx) => tx.task.findMany({
        where: { tenantId, assignees: { some: { userId: ctx.userId } } },
        orderBy: { dueDate: "asc" },
      }));
    }
    assertAllowed(actorFromContext(ctx), { module: "PROJECTS", action: "VIEW", tenantId });
    // AM -> tenant scope; SA/Admin/Auditor -> agency scope (withScopedTx).
    return withScopedTx(tenantId, (tx) =>
      tx.task.findMany({ where: { tenantId }, orderBy: { dueDate: "asc" } }));
  }
}
