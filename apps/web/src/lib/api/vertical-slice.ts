// apps/web/src/lib/api/vertical-slice.ts — R27-A vertical slice callers:
// client -> project -> task -> submit -> client approval (exact version)
// -> ticket. Every function here is called by
// components/vertical-slice/VerticalSlicePanel.tsx; no caller exists
// just to inflate the caller-coverage gate.
//
// Honesty contract (same as client.ts): API unconfigured =>
// setup_pending with ZERO fetches — the panel must say "Not sent /
// setup pending" and keep the user's input. Only a validated 2xx body
// is "ok"; there is no optimistic/local success path. Writes carry a
// caller-supplied idempotency key per user intent so a retry after a
// timeout cannot duplicate the record server-side.
//
// apiPatch lives here (client.ts only had GET/POST transports and is
// owned by parallel teams this run — coordinator may consolidate).
// Known limit: PATCH does not silent-refresh on 401 (the refresher is
// private to client.ts); an expired token surfaces as an honest 401.
import { apiGet, apiPost, getAccessToken, isApiConfigured, API_SETUP_PENDING_MESSAGE } from "./client";
import { apiError, setupPending, type ApiResult } from "./contracts";

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL?.trim() ?? "").replace(/\/+$/, "");

/** Shared PATCH transport (R28-A: also used by lib/api/operations.ts).
 *  Same honesty contract as apiGet/apiPost; no silent-refresh on 401. */
export async function apiPatch<T>(
  path: string,
  body: Record<string, unknown>,
  parse: (body: unknown) => T | null,
): Promise<ApiResult<T>> {
  if (!isApiConfigured()) return setupPending(API_SETUP_PENDING_MESSAGE);
  if (!path.startsWith("/api/"))
    return apiError("invalid_response", `Refusing non-API path: ${path}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const token = getAccessToken();
    const res = await fetch(`${API_BASE}${path}`, {
      method: "PATCH",
      credentials: "include",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      cache: "no-store",
    });
    if (res.status === 401) return apiError("unauthorized", "Sign-in is required to send this.", 401);
    if (res.status === 403) return apiError("forbidden", "Your role cannot send this.", 403);
    if (res.status === 404) return apiError("not_found", "This could not be sent — the record was not found.", 404);
    if (res.status === 503)
      return apiError("http_error", "Workspace data service is not ready yet — setup pending on the server. Nothing was sent.", 503);
    if (!res.ok)
      return apiError("http_error", `Sending failed (HTTP ${res.status}). Nothing was confirmed.`, res.status);
    let responseBody: unknown;
    try {
      responseBody = await res.json();
    } catch {
      return apiError("invalid_response", "The server reply was not valid JSON — nothing was confirmed.", res.status);
    }
    const data = parse(responseBody);
    if (data === null)
      return apiError("invalid_response", "The server reply did not match the expected shape — nothing was confirmed.", res.status);
    return { status: "ok", data };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError")
      return apiError("timeout", "Sending did not complete in time — nothing was confirmed.");
    return apiError("network_error", "Workspace data could not be reached — nothing was sent.");
  } finally {
    clearTimeout(timer);
  }
}

// ------------------------------------------------------------ wire types
export type SliceClient = { id: string; name: string; status: string };
export type SliceProject = { id: string; clientId: string; title: string; status: string };
export type SliceTask = {
  id: string; projectId: string; clientId: string; title: string;
  status: string; assigneeId?: string; priority?: string; module?: string;
};
export type SliceApproval = {
  id: string; clientId: string; subjectType: string; subjectId: string;
  title: string; makerId: string; status: string;
  /** Exact submitted ApprovalVersion sequence — decide locks against it. */
  version: number;
  /** Optimistic-concurrency token; decide/submit must echo it back. */
  revision: number;
  artefactSha256?: string; assignedApproverId?: string;
  decidedBy?: string; decisionNote?: string;
};
export type SliceApprovalOutcome = {
  approvalId: string; version: number; status: string;
  decisionNote: string | null; nextAction: string;
};
export type SliceTicket = {
  id: string; clientId: string; title: string; priority: string;
  status: string; category?: string; assigneeId?: string;
};
export type SliceTicketMessage = {
  id: string; ticketId: string; authorId: string; body: string;
  internal: boolean; createdAt: string;
};

// ------------------------------------------------------------ validators
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const optStr = (v: unknown): string | undefined => (str(v) ? v : undefined);

function parseClient(v: unknown): SliceClient | null {
  if (!isRecord(v) || !str(v.id) || !str(v.name) || !str(v.status)) return null;
  return { id: v.id, name: v.name, status: v.status };
}
function parseProject(v: unknown): SliceProject | null {
  if (!isRecord(v) || !str(v.id) || !str(v.clientId) || !str(v.title) || !str(v.status)) return null;
  return { id: v.id, clientId: v.clientId, title: v.title, status: v.status };
}
function parseTask(v: unknown): SliceTask | null {
  if (!isRecord(v) || !str(v.id) || !str(v.projectId) || !str(v.clientId) ||
      !str(v.title) || !str(v.status)) return null;
  return {
    id: v.id, projectId: v.projectId, clientId: v.clientId, title: v.title,
    status: v.status, assigneeId: optStr(v.assigneeId),
    priority: optStr(v.priority), module: optStr(v.module),
  };
}
function parseApproval(v: unknown): SliceApproval | null {
  if (!isRecord(v) || !str(v.id) || !str(v.clientId) || !str(v.subjectType) ||
      !str(v.subjectId) || typeof v.title !== "string" || typeof v.makerId !== "string" ||
      !str(v.status) || typeof v.version !== "number" || typeof v.revision !== "number")
    return null;
  return {
    id: v.id, clientId: v.clientId, subjectType: v.subjectType,
    subjectId: v.subjectId, title: v.title, makerId: v.makerId,
    status: v.status, version: v.version, revision: v.revision,
    artefactSha256: optStr(v.artefactSha256),
    assignedApproverId: optStr(v.assignedApproverId),
    decidedBy: optStr(v.decidedBy), decisionNote: optStr(v.decisionNote),
  };
}
function parseOutcome(v: unknown): SliceApprovalOutcome | null {
  if (!isRecord(v) || !str(v.approvalId) || typeof v.version !== "number" ||
      !str(v.status) || !str(v.nextAction)) return null;
  return {
    approvalId: v.approvalId, version: v.version, status: v.status,
    decisionNote: typeof v.decisionNote === "string" ? v.decisionNote : null,
    nextAction: v.nextAction,
  };
}
function parseTicket(v: unknown): SliceTicket | null {
  if (!isRecord(v) || !str(v.id) || !str(v.clientId) || !str(v.title) ||
      !str(v.priority) || !str(v.status)) return null;
  return {
    id: v.id, clientId: v.clientId, title: v.title, priority: v.priority,
    status: v.status, category: optStr(v.category), assigneeId: optStr(v.assigneeId),
  };
}
function parseMessage(v: unknown): SliceTicketMessage | null {
  if (!isRecord(v) || !str(v.id) || !str(v.ticketId) || !str(v.authorId) ||
      typeof v.body !== "string" || typeof v.internal !== "boolean" || !str(v.createdAt))
    return null;
  return {
    id: v.id, ticketId: v.ticketId, authorId: v.authorId, body: v.body,
    internal: v.internal, createdAt: v.createdAt,
  };
}
const listOf = <T>(parse: (v: unknown) => T | null) => (v: unknown): T[] | null => {
  if (!Array.isArray(v)) return null;
  const out: T[] = [];
  for (const item of v) {
    const parsed = parse(item);
    if (!parsed) return null; // one bad row poisons the read
    out.push(parsed);
  }
  return out;
};

// ------------------------------------------------------------ clients
export function listSliceClients(): Promise<ApiResult<SliceClient[]>> {
  return apiGet("/api/domain/clients", listOf(parseClient));
}
export function createSliceClient(input: {
  name: string; idempotencyKey: string;
}): Promise<ApiResult<SliceClient>> {
  return apiPost("/api/domain/clients",
    { name: input.name, idempotencyKey: input.idempotencyKey }, parseClient);
}
export function transitionSliceClient(id: string, to: string): Promise<ApiResult<SliceClient>> {
  return apiPatch(`/api/domain/clients/${encodeURIComponent(id)}/transition`, { to }, parseClient);
}

// ------------------------------------------------------------ projects
export function listSliceProjects(): Promise<ApiResult<SliceProject[]>> {
  return apiGet("/api/domain/projects", listOf(parseProject));
}
export function createSliceProject(input: {
  clientId: string; title: string; idempotencyKey: string;
}): Promise<ApiResult<SliceProject>> {
  return apiPost("/api/domain/projects",
    { clientId: input.clientId, title: input.title, idempotencyKey: input.idempotencyKey },
    parseProject);
}

// ------------------------------------------------------------ tasks
export function listSliceTasks(): Promise<ApiResult<SliceTask[]>> {
  return apiGet("/api/domain/tasks", listOf(parseTask));
}
export function createSliceTask(input: {
  projectId: string; title: string; brief: string; priority: string;
  module: string; assigneeId?: string; estimateHours?: number; idempotencyKey: string;
}): Promise<ApiResult<SliceTask>> {
  return apiPost("/api/domain/tasks", { ...input }, parseTask);
}
export function transitionSliceTask(
  id: string, to: string, blockedReason?: string,
): Promise<ApiResult<SliceTask>> {
  return apiPatch(`/api/domain/tasks/${encodeURIComponent(id)}/transition`,
    { to, ...(blockedReason ? { blockedReason } : {}) }, parseTask);
}
export function assignSliceTask(id: string, assigneeId: string): Promise<ApiResult<SliceTask>> {
  return apiPatch(`/api/domain/tasks/${encodeURIComponent(id)}/assign`, { assigneeId }, parseTask);
}

// ------------------------------------------------------------ approvals
export function listSliceApprovals(): Promise<ApiResult<SliceApproval[]>> {
  return apiGet("/api/domain/approvals", listOf(parseApproval));
}
/** Submit work for approval: binds the exact artefact bytes (sha256)
 *  to a named approver. Maker != approver is enforced server-side; a
 *  client decider must be OWNER/APPROVER contact type. */
export function createSliceApproval(input: {
  clientId: string; subjectType: string; subjectId: string; title: string;
  artefactSha256: string; fileId: string; fileVersion: number;
  assignedApproverId: string; idempotencyKey: string;
}): Promise<ApiResult<SliceApproval>> {
  return apiPost("/api/domain/approvals", { ...input }, parseApproval);
}
/** New bytes = new exact version; expectedRevision is the version lock. */
export function submitSliceApprovalVersion(
  id: string,
  input: { sha256: string; fileVersion: number; expectedRevision: number; idempotencyKey: string },
): Promise<ApiResult<SliceApproval>> {
  return apiPost(`/api/domain/approvals/${encodeURIComponent(id)}/submit`,
    { ...input }, parseApproval);
}
/** Decide the EXACT version shown: expectedVersion + expectedRevision
 *  must still match server-side or the decision is refused as stale —
 *  nobody approves bytes they never saw. */
export function decideSliceApproval(
  id: string,
  input: {
    decision: "APPROVED" | "CHANGES_REQUESTED" | "REJECTED";
    expectedVersion: number; expectedRevision: number;
    decisionNote?: string; idempotencyKey: string;
  },
): Promise<ApiResult<SliceApproval>> {
  return apiPost(`/api/domain/approvals/${encodeURIComponent(id)}/decide`,
    { ...input }, parseApproval);
}
export function getSliceApprovalOutcome(id: string): Promise<ApiResult<SliceApprovalOutcome>> {
  return apiGet(`/api/domain/approvals/${encodeURIComponent(id)}/outcome`, parseOutcome);
}

// ------------------------------------------------------------ tickets
export function listSliceTickets(): Promise<ApiResult<SliceTicket[]>> {
  return apiGet("/api/domain/tickets", listOf(parseTicket));
}
export function getSliceTicket(id: string): Promise<ApiResult<SliceTicket>> {
  return apiGet(`/api/domain/tickets/${encodeURIComponent(id)}`, parseTicket);
}
/** Ticket from an approval: client + exact version derived server-side. */
export function createTicketFromApproval(
  approvalId: string,
  input: { title?: string; priority?: string; description?: string; idempotencyKey: string },
): Promise<ApiResult<SliceTicket>> {
  return apiPost(`/api/domain/tickets/from-approval/${encodeURIComponent(approvalId)}`,
    { ...input }, parseTicket);
}
export function createTicketFromTask(
  taskId: string,
  input: { title?: string; priority?: string; description?: string; idempotencyKey: string },
): Promise<ApiResult<SliceTicket>> {
  return apiPost(`/api/domain/tickets/from-task/${encodeURIComponent(taskId)}`,
    { ...input }, parseTicket);
}
export function transitionSliceTicket(id: string, to: string): Promise<ApiResult<SliceTicket>> {
  return apiPatch(`/api/domain/tickets/${encodeURIComponent(id)}/transition`, { to }, parseTicket);
}
export function listSliceTicketMessages(id: string): Promise<ApiResult<SliceTicketMessage[]>> {
  return apiGet(`/api/domain/tickets/${encodeURIComponent(id)}/messages`, listOf(parseMessage));
}
export function addSliceTicketMessage(
  id: string, input: { body: string; idempotencyKey: string },
): Promise<ApiResult<SliceTicketMessage>> {
  return apiPost(`/api/domain/tickets/${encodeURIComponent(id)}/messages`,
    { body: input.body, idempotencyKey: input.idempotencyKey }, parseMessage);
}
