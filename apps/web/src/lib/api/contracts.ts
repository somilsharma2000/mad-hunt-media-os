// apps/web/src/lib/api/contracts.ts — Run 15 Worker E; Run 16 Worker D
// (canonical SETUP_PENDING lifecycle + evidence fields).
// Typed READ contracts for the roster / clients / home read paths.
//
// Honesty rules baked into the types:
// - Every read resolves to a discriminated ApiResult. There is no path
//   that fabricates data: unconfigured backend => "setup_pending",
//   transport/HTTP/shape failure => "error", only a validated 2xx body
//   => "ok". Callers must render the non-ok states as what they are.
// - Money is nullable and NEVER coerced: a missing retainer stays null
//   (render "Not added yet"), it does not become a zero amount.
// - The backend domain Client (apps/api/src/domain/types.ts) projects
//   retainerAmount SA-only. The mapper in roster.ts additionally strips
//   money for every non-super-admin role, so even a mis-projecting
//   server response cannot put money in front of Admin/Team/Client/AM
//   through this client. (AM assigned-client money on Home still comes
//   from the existing props path, not from this API read.)
import type { Role } from "@/lib/theme";

/** Why a read did not produce data. "setup_pending" = no API base URL is
 *  configured for this deployment, so no request was even attempted. */
export type ApiFailureKind =
  | "setup_pending"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "http_error"
  | "network_error"
  | "timeout"
  | "invalid_response";

export type ApiResult<T> =
  | { status: "ok"; data: T }
  | { status: "setup_pending"; message: string }
  | { status: "error"; kind: Exclude<ApiFailureKind, "setup_pending">; message: string; httpStatus?: number };

export const setupPending = <T>(message: string): ApiResult<T> => ({
  status: "setup_pending",
  message,
});

export const apiError = <T>(
  kind: Exclude<ApiFailureKind, "setup_pending">,
  message: string,
  httpStatus?: number,
): ApiResult<T> => ({ status: "error", kind, message, httpStatus });

/** Canonical client lifecycle (packages/db/prisma/schema.prisma
 *  ClientStatus, Run 15). The in-memory domain engine still only emits
 *  ACTIVE/PAUSED/CHURNED; a DB-backed roster read emits SETUP_PENDING
 *  for the 9 evidenced roster entries. The client accepts the full
 *  canonical set and rejects anything else — an unknown status is an
 *  invalid_response, never silently rendered as active. */
export type RosterClientStatus =
  | "SETUP_PENDING" | "ONBOARDING" | "ACTIVE" | "PAUSED"
  | "OFFBOARDING" | "ARCHIVED" | "CHURNED";

export type RosterRelationshipKind =
  | "UNKNOWN" | "WEBSITE_LOGO_ROSTER" | "CONFIRMED_CLIENT"
  | "HOUSE_CLIENT" | "SOCIAL_EVIDENCE_CLIENT";

export type RosterEvidenceKind =
  | "NONE" | "WEBSITE_LOGO" | "WEBSITE_LOGO_AND_CASE_STUDY"
  | "WEBSITE_CASE_STUDY" | "SOCIAL_EVIDENCE";

/** Wire shape of GET /api/domain/clients and /api/domain/clients/:id
 *  (global prefix "api" in apps/api/src/main.ts, @Controller("domain")). */
export type RosterClientDto = {
  id: string;
  name: string;
  status: RosterClientStatus;
  /** SA-only projection on the server; absent/null for other roles and
   *  absent while setup is pending (no invented retainer). */
  retainerAmount?: number | null;
  currency: string;
  relationshipKind?: RosterRelationshipKind;
  evidenceKind?: RosterEvidenceKind;
};

/** Client-side roster entry after validation + role money-stripping. */
export type RosterClient = {
  id: string;
  name: string;
  status: RosterClientStatus;
  relationshipKind: RosterRelationshipKind | null;
  evidenceKind: RosterEvidenceKind | null;
  /** null = not added / not visible to this role. Never 0-by-default. */
  retainerAmount: number | null;
  currency: string;
};

/** Home read-path summary derived ONLY from a validated roster read.
 *  Counts describe what the API returned for this actor's scope; they
 *  are not agency-wide totals and must not be labelled as such. */
export type HomeSummary = {
  rosterTotal: number;
  setupPending: number;
  onboarding: number;
  active: number;
  paused: number;
  offboarding: number;
  archived: number;
  churned: number;
  /** Present only for super_admin AND only when at least one retainer
   *  was actually returned; otherwise null (render setup-pending copy,
   *  never a zero total). */
  retainerTotal: number | null;
  currency: string | null;
};

// ------------------------------------------------------------ validators
// Hand-rolled (no zod in apps/web). A body that fails validation is an
// "invalid_response" error — it is never partially rendered.

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const STATUSES: readonly string[] = [
  "SETUP_PENDING", "ONBOARDING", "ACTIVE", "PAUSED", "OFFBOARDING", "ARCHIVED", "CHURNED",
];
const RELATIONSHIPS: readonly string[] = [
  "UNKNOWN", "WEBSITE_LOGO_ROSTER", "CONFIRMED_CLIENT", "HOUSE_CLIENT", "SOCIAL_EVIDENCE_CLIENT",
];
const EVIDENCE: readonly string[] = [
  "NONE", "WEBSITE_LOGO", "WEBSITE_LOGO_AND_CASE_STUDY", "WEBSITE_CASE_STUDY", "SOCIAL_EVIDENCE",
];

export function parseRosterClientDto(v: unknown): RosterClientDto | null {
  if (!isRecord(v)) return null;
  const { id, name, status, retainerAmount, currency, relationshipKind, evidenceKind } = v;
  if (typeof id !== "string" || id.length === 0) return null;
  if (typeof name !== "string" || name.length === 0) return null;
  if (typeof status !== "string" || !STATUSES.includes(status)) return null;
  if (typeof currency !== "string" || currency.length === 0) return null;
  if (
    retainerAmount !== undefined && retainerAmount !== null &&
    (typeof retainerAmount !== "number" || !Number.isFinite(retainerAmount) || retainerAmount < 0)
  ) {
    return null;
  }
  if (relationshipKind !== undefined && relationshipKind !== null &&
      (typeof relationshipKind !== "string" || !RELATIONSHIPS.includes(relationshipKind))) return null;
  if (evidenceKind !== undefined && evidenceKind !== null &&
      (typeof evidenceKind !== "string" || !EVIDENCE.includes(evidenceKind))) return null;
  return {
    id, name, status: status as RosterClientStatus, currency,
    ...(typeof retainerAmount === "number" ? { retainerAmount } : {}),
    ...(typeof relationshipKind === "string"
      ? { relationshipKind: relationshipKind as RosterRelationshipKind } : {}),
    ...(typeof evidenceKind === "string"
      ? { evidenceKind: evidenceKind as RosterEvidenceKind } : {}),
  };
}

export function parseRosterClientList(v: unknown): RosterClientDto[] | null {
  if (!Array.isArray(v)) return null;
  const out: RosterClientDto[] = [];
  for (const item of v) {
    const dto = parseRosterClientDto(item);
    if (!dto) return null; // one bad row poisons the read — no partial roster
    out.push(dto);
  }
  return out;
}

/** Map a validated DTO to the role-safe client shape. Money survives
 *  only for super_admin; every other role gets null even if the server
 *  sent a figure (defence in depth behind the server projection). */
export function toRosterClient(dto: RosterClientDto, role: Role): RosterClient {
  return {
    id: dto.id,
    name: dto.name,
    status: dto.status,
    retainerAmount:
      role === "super_admin" && typeof dto.retainerAmount === "number" && dto.retainerAmount > 0
        ? dto.retainerAmount
        : null,
    currency: dto.currency,
    relationshipKind: dto.relationshipKind ?? null,
    evidenceKind: dto.evidenceKind ?? null,
  };
}

export function deriveHomeSummary(clients: RosterClient[], role: Role): HomeSummary {
  const withRetainer = clients.filter((c) => c.retainerAmount !== null);
  return {
    rosterTotal: clients.length,
    setupPending: clients.filter((c) => c.status === "SETUP_PENDING").length,
    onboarding: clients.filter((c) => c.status === "ONBOARDING").length,
    active: clients.filter((c) => c.status === "ACTIVE").length,
    paused: clients.filter((c) => c.status === "PAUSED").length,
    offboarding: clients.filter((c) => c.status === "OFFBOARDING").length,
    archived: clients.filter((c) => c.status === "ARCHIVED").length,
    churned: clients.filter((c) => c.status === "CHURNED").length,
    retainerTotal:
      role === "super_admin" && withRetainer.length > 0
        ? withRetainer.reduce((s, c) => s + (c.retainerAmount as number), 0)
        : null,
    currency: withRetainer[0]?.currency ?? null,
  };
}
