// Run17 Track D — shared actor/scope/validation helpers for the
// DB-backed workflow services. R25: scope/money/report decisions are
// NOT re-implemented here — they delegate to the single authz decision
// point (authz.ts, audit D-08) so domain/workflows/ops cannot diverge.
// Behaviour change vs pre-R25: client money now requires contactType
// OWNER/BILLING (was ignored); Admin/Team money still never.
import { decideAuthz, inTenantScope } from "./authz";
import { forbidden, notFoundOpaque, validation } from "./errors";
import type { WorkflowActor } from "./db-workflow-repository";

export type { WorkflowActor };

export const req = (v: unknown, field: string): string => {
  if (typeof v !== "string" || v.trim() === "") throw validation(`${field} is required`, "REQUIRED");
  return v.trim();
};
export const reqDate = (v: unknown, field: string): Date => {
  const d = typeof v === "string" ? new Date(v) : v instanceof Date ? v : new Date(NaN);
  if (Number.isNaN(d.getTime())) throw validation(`${field} must be an ISO date`, "DATE");
  return d;
};
export const optDate = (v: unknown, field: string): Date | undefined =>
  v === undefined || v === null ? undefined : reqDate(v, field);

/** Tenant-scope visibility (not authorization): SA/Admin agency-wide;
 *  CLIENT own tenant only; AM/Team assigned tenants only. */
export function canAccessTenant(actor: WorkflowActor, tenantId: string): boolean {
  return inTenantScope(actor, tenantId);
}
/** Opaque denial: cross-client probing learns nothing, not even that
 *  the tenant/entity exists. Checked BEFORE any DB query. */
export function requireTenantVisible(actor: WorkflowActor, tenantId: string): void {
  if (!tenantId?.trim() || !canAccessTenant(actor, tenantId)) throw notFoundOpaque();
}
/** Money visibility via authz money:read: SA, assigned AM, owning
 *  client OWNER/BILLING contact. Admin/Team/Vendor/Auditor and other
 *  client contacts get opaque not_found — zero money, no leak. */
export function requireMoneyVisible(actor: WorkflowActor, tenantId: string): void {
  if (!decideAuthz(actor, "money:read", tenantId).allow) throw notFoundOpaque();
}
export function requireSA(actor: WorkflowActor, what: string): void {
  if (actor.role !== "SUPER_ADMIN") throw forbidden(`${what} is Super Admin only`);
}
/** Report/metric staff scope via authz report:staff: SA or assigned
 *  AM. Admin has no report access; clients read published only. */
export function isReportStaff(actor: WorkflowActor, tenantId: string): boolean {
  return decideAuthz(actor, "report:staff", tenantId).allow;
}
export function requireReportStaff(actor: WorkflowActor, tenantId: string): void {
  if (!isReportStaff(actor, tenantId)) throw notFoundOpaque();
}
