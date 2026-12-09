// apps/web/src/lib/api/connections.ts — R32-A web caller for the
// R31-A Super Admin connections routes (the 7 routes that shipped
// disabled-with-reason). This is the ONE place the founder connects
// platforms post-launch; server enforces SUPER_ADMIN on every route.
//
// Honesty contract (client.ts): unconfigured API => setup_pending
// with ZERO fetches; only a validated server body is "ok". Storing a
// credential lands PENDING_APPROVAL server-side — nothing here can
// claim CONNECTED. Secrets go one way (request body) and are never
// returned, stored, or logged by this module.
// Paths stay literal inside apiGet/apiPost/apiPatch(...) — the
// caller-coverage gate matches method + literal path.
import { apiGet, apiPatch, apiPost } from "./client";
import type { ApiResult } from "./contracts";
import {
  parseConnectionManualClosure,
  parseConnectionMutation,
  parseConnectionRevoke,
  parseConnectionSlot,
  parseConnectionTest,
  parseConnectionsList,
  type ConnectionManualClosure,
  type ConnectionMutation,
  type ConnectionRevoke,
  type ConnectionSlot,
  type ConnectionTest,
  type ConnectionsList,
} from "./connections-contracts";

export {
  connectionPinLabel,
  connectionStatusLabel,
  manualClosureDeepLink,
  parseConnectionManualClosure,
  parseConnectionMutation,
  parseConnectionRevoke,
  parseConnectionSlot,
  parseConnectionTest,
  parseConnectionsList,
  parseManualRevokeClosure,
  type ConnectionManualClosure,
  type ConnectionMutation,
  type ConnectionRevoke,
  type ConnectionSlot,
  type ConnectionStatus,
  type ConnectionTest,
  type ConnectionsList,
  type ManualRevokeClosure,
} from "./connections-contracts";

/** filter: undefined = all slots, null = agency-level only,
 *  string = that client tenant only (data never mixes). */
export function listConnections(
  filter?: string | null,
): Promise<ApiResult<ConnectionsList>> {
  if (filter === undefined)
    return apiGet("/api/admin/connections", parseConnectionsList);
  const tenantId = filter === null ? "agency" : filter;
  return apiGet(
    `/api/admin/connections?tenantId=${encodeURIComponent(tenantId)}`,
    parseConnectionsList,
  );
}

export function getConnection(
  id: string,
): Promise<ApiResult<ConnectionSlot>> {
  return apiGet(
    `/api/admin/connections/${encodeURIComponent(id)}`,
    parseConnectionSlot,
  );
}

export interface CreateConnectionInput {
  /** Explicit: null = agency-level slot, string = that client only. */
  tenantId: string | null;
  type: string;
  externalAccountId?: string | null;
  label?: string | null;
  scopes?: string[];
  idempotencyKey: string;
}

export function createConnection(
  input: CreateConnectionInput,
): Promise<ApiResult<ConnectionMutation>> {
  return apiPost("/api/admin/connections", { ...input }, parseConnectionMutation);
}

export interface UpdateConnectionInput {
  label?: string | null;
  externalAccountId?: string | null;
  scopes?: string[];
  expectedVersion: number;
}

export function updateConnection(
  id: string,
  input: UpdateConnectionInput,
): Promise<ApiResult<ConnectionSlot>> {
  return apiPatch(
    `/api/admin/connections/${encodeURIComponent(id)}`,
    { ...input },
    parseConnectionSlot,
  );
}

/** One-way secret send. Caller must clear its input immediately;
 *  success means PENDING_APPROVAL, never connected. */
export function storeConnectionCredential(
  id: string,
  input: { credential: string; idempotencyKey: string },
): Promise<ApiResult<ConnectionMutation>> {
  return apiPost(
    `/api/admin/connections/${encodeURIComponent(id)}/credential`,
    { ...input },
    parseConnectionMutation,
  );
}

export function revokeConnection(
  id: string,
  input: { reason?: string; idempotencyKey: string },
): Promise<ApiResult<ConnectionRevoke>> {
  return apiPost(
    `/api/admin/connections/${encodeURIComponent(id)}/revoke`,
    { ...input },
    parseConnectionRevoke,
  );
}

export interface ManualClosureInput {
  /** 8–500 chars describing the external revocation; never a secret. */
  evidenceNote: string;
  performedBy?: string;
  /** ISO date-time, not in the future (server re-checks). */
  performedAt?: string;
  /** Omit to close the oldest pending manual-action record for the
   *  slot; the server returns the exact key it closed. */
  manualActionDedupeKey?: string;
  idempotencyKey: string;
}

/** R37-A: record the SA assertion that provider-side revocation was
 *  done externally (R36-B). Server enforces SUPER_ADMIN + fresh
 *  hardware-MFA step-up and requires a pending manual-action record
 *  (409 otherwise). Success is CLOSED_BY_SA_ASSERTION only —
 *  providerRevoked stays false, never provider proof. */
export function recordManualRevokeClosure(
  id: string,
  input: ManualClosureInput,
): Promise<ApiResult<ConnectionManualClosure>> {
  return apiPost(
    `/api/admin/connections/${encodeURIComponent(id)}/revoke/manual-closure`,
    { ...input },
    (body) => parseConnectionManualClosure(body, id),
  );
}

/** Honest test: server reports NOT_CONNECTED until a verified
 *  provider adapter exists; the UI shows that reason verbatim. */
export function testConnection(
  id: string,
): Promise<ApiResult<ConnectionTest>> {
  return apiPost(
    `/api/admin/connections/${encodeURIComponent(id)}/test`,
    {},
    parseConnectionTest,
  );
}
