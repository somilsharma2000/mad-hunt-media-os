// apps/api/src/specialists/dashboard-filter.ts
// Per-specialist dashboard filtering (D-17) — PURE functions. Every
// specialist dashboard is built by filtering server-side; the client never
// receives rows outside the member's scope and filters them itself.
//
// A task reaches a specialist's dashboard ONLY if ALL of these hold:
//  1. the task is assigned to THIS member (TaskAssignee row),
//  2. the task's module matches the specialist's module (SEO sees SEO
//     tasks; a task with NO module appears in NO specialist dashboard),
//  3. the task's tenant is in the member's accessible-tenant list
//     (Super Admin preview included: the previewed member's list, never
//     the admin's all-tenant scope).
// Finance NEVER appears: the projection below is an allowlist — it selects
// only task fields. There is no invoice, report, payment, or finance key
// in the output by construction, and the suite asserts the serialized
// view contains no finance key. A field added to Task later does NOT leak
// into the view unless it is added to this projection.
import type { PowerModule, SpecialistType } from "@agency-os/shared";
import { SPECIALIST_MODULE_FOR_TYPE } from "@agency-os/shared";

export interface DashboardTaskLike {
  id: string;
  tenantId: string;
  projectId: string;
  title: string;
  briefInternal: string;
  briefVendor: string | null;
  status: string;
  module: PowerModule | null;
  dueDate: Date | null;
  outOfScope: boolean;
  assigneeUserIds: string[];
}

/** The specialist task view — allowlisted fields only. No finance, no
 *  other-client data, no internal client identifiers beyond the task's own
 *  tenant (which the member is assigned to). briefInternal IS visible: the
 *  specialist is the person doing the work, not a vendor (vendors get the
 *  separate vendor projection, F-172). */
export interface SpecialistTaskView {
  id: string;
  tenantId: string;
  projectId: string;
  title: string;
  briefInternal: string;
  status: string;
  module: PowerModule;
  dueDate: Date | null;
  outOfScope: boolean;
}

export function toSpecialistTaskView(task: DashboardTaskLike): SpecialistTaskView | null {
  if (!task.module) return null; // D-17: unmoduled tasks appear nowhere
  return {
    id: task.id,
    tenantId: task.tenantId,
    projectId: task.projectId,
    title: task.title,
    briefInternal: task.briefInternal,
    status: task.status,
    module: task.module,
    dueDate: task.dueDate,
    outOfScope: task.outOfScope,
  };
}

/** Filter + project a task list for one specialist's dashboard.
 *  accessibleTenantIds null = all tenants (Super Admin looking directly,
 *  NOT via preview — a preview passes the TARGET member's list). */
export function filterSpecialistDashboard(
  tasks: DashboardTaskLike[],
  opts: {
    memberId: string;
    specialistType: SpecialistType;
    accessibleTenantIds: string[] | null;
    now?: Date;
  },
): {
  tasks: SpecialistTaskView[];
  overdue: SpecialistTaskView[];
  inReview: SpecialistTaskView[];
  counts: { total: number; overdue: number; inReview: number; done: number };
} {
  const module = SPECIALIST_MODULE_FOR_TYPE[opts.specialistType];
  const now = opts.now ?? new Date();
  const visible: SpecialistTaskView[] = [];
  for (const task of tasks) {
    if (!task.assigneeUserIds.includes(opts.memberId)) continue; // not mine
    if (task.module !== module) continue; // not my craft (incl. null module)
    if (opts.accessibleTenantIds !== null && !opts.accessibleTenantIds.includes(task.tenantId)) continue; // not my client
    const view = toSpecialistTaskView(task);
    if (view) visible.push(view);
  }
  visible.sort((a, b) => {
    const ad = a.dueDate?.getTime() ?? Number.POSITIVE_INFINITY;
    const bd = b.dueDate?.getTime() ?? Number.POSITIVE_INFINITY;
    return ad - bd;
  });
  const overdue = visible.filter((t) => t.dueDate && t.dueDate.getTime() < now.getTime() && t.status !== "DONE");
  const inReview = visible.filter((t) => t.status === "IN_REVIEW");
  return {
    tasks: visible,
    overdue,
    inReview,
    counts: {
      total: visible.length,
      overdue: overdue.length,
      inReview: inReview.length,
      done: visible.filter((t) => t.status === "DONE").length,
    },
  };
}
