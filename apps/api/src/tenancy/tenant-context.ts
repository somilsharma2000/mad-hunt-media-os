// apps/api/src/tenancy/tenant-context.ts
// Tenant context: the request-scoped identity every query is filtered by.
// RULE (F-06): no service reads client-owned data without a tenant filter.
// The context is set ONCE per request by the auth guard from the verified
// Keycloak token + the OS user record. It is never taken from a query param,
// a request body, or a URL segment the caller controls.
// NOTE: tenant scope is NOT authorization. Money/module/action rules live in
// auth/policy.ts (decide/assertAllowed) and must be checked separately —
// e.g. ADMIN reaches every tenant here yet has zero money access there.
import { AsyncLocalStorage } from "node:async_hooks";
import type { PowerAction, PowerModule, Role } from "@agency-os/shared";

export interface ContextGrant {
  userId: string;
  module: PowerModule;
  action: PowerAction;
  tenantId: string | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
}

export interface TenantContext {
  userId: string;
  keycloakId: string;
  role: Role;
  /** NULL for agency-wide roles (SUPER_ADMIN / ADMIN / AUDITOR).
   *  ALWAYS set for CLIENT / VENDOR. TEAM / ACCOUNT_MANAGER get their
   *  assigned-tenant list from the assignment service, not from here. */
  tenantId: string | null;
  /** Tenants this user may access (assigned clients for TEAM/AM; the single
   *  own tenant for CLIENT; [] for VENDOR — per-task only).
   *  null = agency-wide (SUPER_ADMIN / ADMIN / AUDITOR only). */
  accessibleTenantIds: string[] | null;
  /** Assignment-row tenants ONLY (excludes break-glass conferral).
   *  Money/report-staff law reads this; absent = fail closed for AM
   *  (domain/authz.ts inAssignedScope, R36-D). Guard must populate
   *  it from ClientAssignment rows separately from the merged list. */
  assignedTenantIds?: string[] | null;
  isActive?: boolean;
  contactType?: string | null;
  /** Live + dead per-person grants loaded by the guard; policy.ts checks
   *  expiry/revocation on every decision. */
  grants?: ContextGrant[];
  /** Specialist craft for TEAM members (D-12). NULL for everyone else. */
  specialistType?: string | null;
  /** Multi-hat crafts (B-08) when the guard/member join supplies them. */
  specialistTypes?: string[];
  /** Preview-as-member (D-15). When set, this request runs AS the target
   *  member, read-only, until previewExpiresAt. */
  /** Token auth methods (amr/acr claims) captured by the guard. Always set
   *  on the real request path (possibly []); break-glass requires "hwk". */
  authMethods?: string[];
  /** Token auth_time (epoch seconds) + acr, captured by the guard.
   *  Break-glass step-up freshness reads these (auth/oidc.ts
   *  hasFreshHardwareMfa); null/absent = not proven fresh, fail closed. */
  authTimeSec?: number | null;
  acr?: string | null;
  isPreview?: boolean;
  previewSessionId?: string;
  previewedById?: string;
  previewExpiresAt?: Date;
}

export const tenantContextStorage = new AsyncLocalStorage<TenantContext>();

/** True when a request context is installed (cron/webhook-internal paths
 *  have none and must use an explicit system scope, never a fake user). */
export function hasTenantContext(): boolean {
  return tenantContextStorage.getStore() !== undefined;
}

export function getTenantContext(): TenantContext {
  const ctx = tenantContextStorage.getStore();
  if (!ctx) {
    // Deny by default: no context = no data. Never fail open.
    throw new Error("DENIED — no tenant context. Request was not authenticated.");
  }
  if (ctx.isActive === false) throw new Error("DENIED — inactive/offboarded user.");
  if (!ctx.userId?.trim()) throw new Error("DENIED — context has no actor identity.");
  if (ctx.isPreview && (!ctx.previewExpiresAt || !Number.isFinite(ctx.previewExpiresAt.getTime()) || ctx.previewExpiresAt.getTime() <= Date.now())) {
    throw new Error("DENIED — preview session expired.");
  }
  return ctx;
}

/** Assert the caller may access this tenant (scope only, not authorization).
 *  Agency-wide roles (accessibleTenantIds === null) pass scope; policy.ts
 *  still gates module/action (Admin money, Auditor mutations). VENDOR never
 *  passes tenant scope — vendor access is per assigned task only. */
export function assertTenantAccess(tenantId: string): void {
  const ctx = getTenantContext();
  if (!tenantId) throw new Error("DENIED — no tenant named.");
  if (ctx.role === "VENDOR") throw new Error("DENIED — vendors have no tenant scope (assigned tasks only).");
  if (ctx.role === "CLIENT" && ctx.tenantId !== tenantId) {
    throw new Error("DENIED — clients may only access their own tenant.");
  }
  if (ctx.accessibleTenantIds === null) {
    if (ctx.role === "SUPER_ADMIN" || ctx.role === "ADMIN" || ctx.role === "AUDITOR") return;
    throw new Error("DENIED — agency-wide scope is not valid for this role.");
  }
  if (!ctx.accessibleTenantIds.includes(tenantId)) {
    throw new Error("DENIED — outside this user's scope.");
  }
}

/** Preview-as-member (D-15): mutations are forbidden inside a preview. */
export function assertNotPreviewMutation(): void {
  const ctx = getTenantContext();
  if (ctx.isPreview) {
throw new Error("DENIED — preview sessions are read-only. End the preview to make changes.");
  }
}
