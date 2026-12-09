// apps/web/src/lib/api/roster.ts — Run 15 Worker E; Run 16 Worker D;
// Run17 Track B (server-derived role in authenticated local mode).
// Roster / clients / home read paths. READ ONLY: no create/update/delete
// helpers exist here, so nothing in this module can claim "saved" or
// "sent" — write paths need their own contracts + idempotency handling.
//
// Role rule: when an access token is present the presentation role is
// resolved from GET /api/auth/me and the `role` argument (the
// self-selected preview role) is IGNORED — money stripping and home
// derivation follow the authenticated identity. Without a token the
// argument is used as before, but an API-configured deployment then
// answers 401 and an unconfigured one setup_pending (zero fetches), so
// no data ever renders off a self-selected role in authenticated mode.
import type { Role } from "@/lib/theme";
import { apiGet } from "./client";
import { resolveReadRole } from "./auth";
import {
  deriveHomeSummary,
  parseRosterClientDto,
  parseRosterClientList,
  toRosterClient,
  type ApiResult,
  type HomeSummary,
  type RosterClient,
} from "./contracts";

/** GET /api/domain/clients — server scopes the list to the actor
 *  (canSeeClient) and projects money SA-only; toRosterClient strips
 *  money again for every non-super-admin role. */
export async function getRosterClients(
  role: Role,
  opts?: { signal?: AbortSignal; accessToken?: string },
): Promise<ApiResult<RosterClient[]>> {
  const readRole = await resolveReadRole(role, opts);
  if (readRole.status !== "ok") return readRole;
  const res = await apiGet("/api/domain/clients", parseRosterClientList, opts);
  if (res.status !== "ok") return res;
  return { status: "ok", data: res.data.map((dto) => toRosterClient(dto, readRole.data)) };
}

/** GET /api/domain/clients/:id — id is encoded; the server re-checks
 *  client scope, so a guessed id yields 403/404, not another client. */
export async function getRosterClient(
  role: Role,
  id: string,
  opts?: { signal?: AbortSignal; accessToken?: string },
): Promise<ApiResult<RosterClient>> {
  const readRole = await resolveReadRole(role, opts);
  if (readRole.status !== "ok") return readRole;
  const res = await apiGet(
    `/api/domain/clients/${encodeURIComponent(id)}`,
    parseRosterClientDto,
    opts,
  );
  if (res.status !== "ok") return res;
  return { status: "ok", data: toRosterClient(res.data, readRole.data) };
}

/** Home read path. There is no dedicated home/summary endpoint on the
 *  backend today, so this composes the one honest read that exists
 *  (the scoped roster) into counts. It deliberately does NOT invent
 *  approvals/tickets/money-due figures the API did not return — Home
 *  keeps deriving those from its existing props until real endpoints
 *  for them are wired and validated the same way. */
export async function getHomeSummary(
  role: Role,
  opts?: { signal?: AbortSignal; accessToken?: string },
): Promise<ApiResult<HomeSummary>> {
  const readRole = await resolveReadRole(role, opts);
  if (readRole.status !== "ok") return readRole;
  const res = await getRosterClients(readRole.data, opts);
  if (res.status !== "ok") return res;
  return { status: "ok", data: deriveHomeSummary(res.data, readRole.data) };
}
