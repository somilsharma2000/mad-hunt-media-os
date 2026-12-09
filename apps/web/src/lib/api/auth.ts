// apps/web/src/lib/api/auth.ts — Run17 Track B.
// Server-derived identity for authenticated local mode. GET /api/auth/me
// returns the guard-installed context (verified token sub -> OS user
// row): role/scope come from the server, so roster/home reads in this
// mode never depend on the self-selected preview role. Unconfigured
// (founder preview) => setup_pending with zero fetches, as everywhere.
import type { Role } from "@/lib/theme";
import { apiGet, getAccessToken } from "./client";
import { apiError, type ApiResult } from "./contracts";

/** Roles with a web world. Any other server role parses with
 *  webRole=null and resolveReadRole refuses it — never a fallback. */
export type ServerRole =
  | "SUPER_ADMIN" | "ADMIN" | "ACCOUNT_MANAGER" | "TEAM" | "CLIENT";

export type AuthIdentity = {
  userId: string;
  role: ServerRole;
  /** Web presentation role; null when the server role has no web world. */
  webRole: Role | null;
  tenantId: string | null;
  /** null = agency-wide (SA/Admin/Auditor). */
  accessibleTenantIds: string[] | null;
  specialistType: string | null;
  isPreview: boolean;
};

const SERVER_TO_WEB: Record<ServerRole, Role> = {
  SUPER_ADMIN: "super_admin",
  ADMIN: "admin",
  ACCOUNT_MANAGER: "account_manager",
  TEAM: "team",
  CLIENT: "client",
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function parseAuthIdentity(v: unknown): AuthIdentity | null {
  if (!isRecord(v)) return null;
  const { userId, role, tenantId, accessibleTenantIds, specialistType, isPreview } = v;
  if (typeof userId !== "string" || userId.length === 0) return null;
  if (typeof role !== "string" || !/^[A-Z_]+$/.test(role)) return null;
  if (tenantId !== null && typeof tenantId !== "string") return null;
  if (
    accessibleTenantIds !== null &&
    (!Array.isArray(accessibleTenantIds) ||
      accessibleTenantIds.some((t) => typeof t !== "string"))
  ) return null;
  if (specialistType !== null && specialistType !== undefined &&
      typeof specialistType !== "string") return null;
  if (typeof isPreview !== "boolean") return null;
  return {
    userId,
    role: role as ServerRole,
    webRole: SERVER_TO_WEB[role as ServerRole] ?? null,
    tenantId: tenantId as string | null,
    accessibleTenantIds: accessibleTenantIds as string[] | null,
    specialistType: (specialistType as string | null | undefined) ?? null,
    isPreview,
  };
}

// One identity fetch per token (home + clients both ask). Keyed by the
// token itself so a token change can never serve a stale identity.
let cached: { token: string; result: ApiResult<AuthIdentity> } | null = null;

export async function getCurrentIdentity(
  opts?: { signal?: AbortSignal; accessToken?: string },
): Promise<ApiResult<AuthIdentity>> {
  const token = opts?.accessToken ?? getAccessToken() ?? undefined;
  if (token && cached?.token === token && cached.result.status === "ok") {
    return cached.result;
  }
  const result = await apiGet("/api/auth/me", parseAuthIdentity, opts);
  if (token && result.status === "ok") cached = { token, result };
  return result;
}

/** Resolve the role a read must present as. In authenticated mode (token
 *  present) that is the SERVER role and the caller's self-selected role
 *  is ignored; a server role with no web world is a hard forbidden, not
 *  a fallback to the preview role. Without a token the caller's role is
 *  returned unchanged (the fetch itself will 401 if an API is configured
 *  but unauthenticated, and setup_pending if none is). */
export async function resolveReadRole(
  fallbackRole: Role,
  opts?: { signal?: AbortSignal; accessToken?: string },
): Promise<ApiResult<Role>> {
  const token = opts?.accessToken ?? getAccessToken() ?? undefined;
  if (!token) return { status: "ok", data: fallbackRole };
  const identity = await getCurrentIdentity(opts);
  if (identity.status !== "ok") return identity;
  if (!identity.data.webRole) {
    return apiError(
      "forbidden",
      `Your ${identity.data.role} account has no workspace view.`,
      403,
    );
  }
  return { status: "ok", data: identity.data.webRole };
}
