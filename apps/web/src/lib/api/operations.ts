// R28-A operations callers: the canonical /api/domain/* routes that
// had no web caller (leads, reports, agreements, files list, people,
// settings, audit, home summary, client money, task detail, project
// transition). Every function is called by
// components/operations/OperationsPanel.tsx — no caller exists just
// to inflate the caller-coverage gate.
//
// Honesty contract (same as client.ts / vertical-slice.ts): API
// unconfigured => setup_pending with ZERO fetches; only a validated
// 2xx body is "ok"; no optimistic/local success. Writes carry a
// caller-supplied idempotency key per user intent.
//
// Deliberately NOT wired (API fails closed NOT_CONNECTED by design;
// offering them would be a dead button): POST /domain/users,
// POST /domain/grants, POST /domain/grants/:id/revoke,
// POST /domain/files (no object storage), POST
// /domain/clients/roster-seed (seed action, not a product surface).
// The panel shows those as disabled-with-reason instead.
import { apiGet, apiPost } from "./client";
import { apiPatch } from "./vertical-slice";
import type { ApiResult } from "./contracts";

import {
  parseHomeSummary, parseClientMoney, parseUser, parseGrant, parseWorkload, parseAssignment, parseLead, parseProject, parseTaskDetail, parseReport, parseFile, parseAgreement, parseSetting, parseAuditEvent, listOf,
  type OpsHomeSummary, type OpsClientMoney, type OpsUser, type OpsGrant, type OpsWorkload, type OpsAssignment, type OpsLead, type OpsProject, type OpsTaskDetail, type OpsReport, type OpsFile, type OpsAgreement, type OpsSetting, type OpsAuditEvent,
} from "./operations-contracts";
export type { OpsHomeSummary, OpsClientMoney, OpsUser, OpsGrant, OpsWorkload, OpsAssignment, OpsLead, OpsProject, OpsTaskDetail, OpsReport, OpsFile, OpsAgreement, OpsSetting, OpsAuditEvent } from "./operations-contracts";
const enc = encodeURIComponent;

// ------------------------------------------------------------ summary / money
export function getOpsHomeSummary(): Promise<ApiResult<OpsHomeSummary>> {
  return apiGet("/api/domain/home/summary", parseHomeSummary);
}
/** SA / assigned-AM money read. Server 403s other roles honestly;
 *  retainerAmount null = not added yet, never rendered as zero. */
export function getOpsClientMoney(clientId: string): Promise<ApiResult<OpsClientMoney>> {
  return apiGet(`/api/domain/clients/${enc(clientId)}/money`, parseClientMoney);
}

// ------------------------------------------------------------ people
export function listOpsUsers(): Promise<ApiResult<OpsUser[]>> {
  return apiGet("/api/domain/users", listOf(parseUser));
}
export function listOpsGrants(): Promise<ApiResult<OpsGrant[]>> {
  return apiGet("/api/domain/grants", listOf(parseGrant));
}
export function getOpsWorkload(userId: string): Promise<ApiResult<OpsWorkload>> {
  return apiGet(`/api/domain/workload/${enc(userId)}`, parseWorkload);
}
export function assignOpsUserToClient(input: {
  userId: string; clientId: string; kind: "AM" | "TEAM"; idempotencyKey: string;
}): Promise<ApiResult<OpsAssignment>> {
  return apiPost("/api/domain/assignments", { ...input }, parseAssignment);
}

// ------------------------------------------------------------ leads
export function listOpsLeads(): Promise<ApiResult<OpsLead[]>> {
  return apiGet("/api/domain/leads", listOf(parseLead));
}
/** Canonical lead creation requires source + niche (DB columns).
 *  No estimatedValue field in the UI: money entry is SA-only. */
export function createOpsLead(input: {
  name: string; source: string; niche: string; ownerId?: string;
  idempotencyKey: string;
}): Promise<ApiResult<OpsLead>> {
  return apiPost("/api/domain/leads", { ...input }, parseLead);
}
export function transitionOpsLead(id: string, to: string): Promise<ApiResult<OpsLead>> {
  return apiPatch(`/api/domain/leads/${enc(id)}/transition`, { to }, parseLead);
}

// ------------------------------------------------------------ projects / tasks
export function transitionOpsProject(id: string, to: string): Promise<ApiResult<OpsProject>> {
  return apiPatch(`/api/domain/projects/${enc(id)}/transition`, { to }, parseProject);
}
export function getOpsTask(id: string): Promise<ApiResult<OpsTaskDetail>> {
  return apiGet(`/api/domain/tasks/${enc(id)}`, parseTaskDetail);
}

// ------------------------------------------------------------ reports
export function listOpsReports(): Promise<ApiResult<OpsReport[]>> {
  return apiGet("/api/domain/reports", listOf(parseReport));
}
export function getOpsReport(id: string): Promise<ApiResult<OpsReport>> {
  return apiGet(`/api/domain/reports/${enc(id)}`, parseReport);
}
/** Freshness fields are required by the API and entered explicitly —
 *  the UI never defaults lastSyncAt to "now" (that would fake a sync). */
export function createOpsReport(input: {
  clientId: string; title: string; periodStart: string; periodEnd: string;
  source: string; lastSyncAt: string; idempotencyKey: string;
}): Promise<ApiResult<OpsReport>> {
  return apiPost("/api/domain/reports", { ...input }, parseReport);
}
export function updateOpsReport(
  id: string,
  input: {
    sections?: Record<string, string>; verdict?: string; badNews?: string;
    expectedRevision: number; idempotencyKey: string;
  },
): Promise<ApiResult<OpsReport>> {
  return apiPatch(`/api/domain/reports/${enc(id)}`, { ...input }, parseReport);
}
export function submitOpsReport(id: string, idempotencyKey: string): Promise<ApiResult<OpsReport>> {
  return apiPost(`/api/domain/reports/${enc(id)}/submit`, { idempotencyKey }, parseReport);
}
/** Approve locks against the exact report version shown. */
export function approveOpsReport(
  id: string, expectedVersion: number, idempotencyKey: string,
): Promise<ApiResult<OpsReport>> {
  return apiPost(`/api/domain/reports/${enc(id)}/approve`,
    { expectedVersion, idempotencyKey }, parseReport);
}
export function publishOpsReport(id: string, idempotencyKey: string): Promise<ApiResult<OpsReport>> {
  return apiPost(`/api/domain/reports/${enc(id)}/publish`, { idempotencyKey }, parseReport);
}

// ------------------------------------------------------------ files / agreements
export function listOpsFiles(): Promise<ApiResult<OpsFile[]>> {
  return apiGet("/api/domain/files", listOf(parseFile));
}
export function listOpsAgreements(): Promise<ApiResult<OpsAgreement[]>> {
  return apiGet("/api/domain/agreements", listOf(parseAgreement));
}
/** Title is required by the DTO but has no DB column yet — the panel
 *  labels it as not stored. Dates are the stored truth. */
export function createOpsAgreement(input: {
  clientId: string; title: string; startDate: string; endDate: string;
  documentUrl?: string; idempotencyKey: string;
}): Promise<ApiResult<OpsAgreement>> {
  return apiPost("/api/domain/agreements", { ...input }, parseAgreement);
}
export function transitionOpsAgreement(id: string, to: string): Promise<ApiResult<OpsAgreement>> {
  return apiPatch(`/api/domain/agreements/${enc(id)}/transition`, { to }, parseAgreement);
}

// ------------------------------------------------------------ settings / audit
export function listOpsSettings(): Promise<ApiResult<OpsSetting[]>> {
  return apiGet("/api/domain/settings", listOf(parseSetting));
}
export function updateOpsSetting(input: {
  key: string; value: unknown; idempotencyKey: string;
}): Promise<ApiResult<OpsSetting>> {
  return apiPatch("/api/domain/settings",
    { key: input.key, value: input.value, idempotencyKey: input.idempotencyKey },
    parseSetting);
}
export function listOpsAudit(): Promise<ApiResult<OpsAuditEvent[]>> {
  return apiGet("/api/domain/audit", listOf(parseAuditEvent));
}
