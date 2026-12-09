// R29-C callers: client setup/money workflows, F-120, outbox,
// Super-Admin assignments/members/power/break-glass, threads,
// notification preferences, handoffs, specialist/AM dashboards.
// Every function is called by
// components/operations/AdminWorkflowPanel.tsx — no caller exists
// just to inflate the caller-coverage gate.
//
// Honesty contract (same as client.ts / operations.ts): API
// unconfigured => setup_pending with ZERO fetches; only a validated
// 2xx body is "ok"; no optimistic/local success. Money inputs are
// integer paise entered explicitly. Routes whose honest surface is
// NOT_CONNECTED / duplicate / internal are NOT wired here; they are
// declared disabled-with-reason in scripts/r26-route-accounting.json
// (vault storage/e-sign, file upload, roster seed, metric ingest,
// outbox enqueue, preview-as-member, lead conversion signature
// proof, and the workflows leads/approvals/reports duplicates of
// the already-wired /api/domain/* surface).
import { apiGet, apiPost } from "./client";
import { apiPatch } from "./vertical-slice";
import type { ApiResult } from "./contracts";
import {
  listOf, parseAdminAssignmentEvent, parseAdminBreakGlass,
  parseAdminClientAssignment, parseAdminDashboard, parseAdminHandoff,
  parseAdminMember, parseAdminNotificationPreference, parseAdminOffboarding,
  parseAdminPowerGrant, parseAdminTaskRow, parseAdminThread,
  parseAdminThreadMessage, parseAdminUnsentNotification, parseWfAmAssignment,
  parseWfBusinessUnit, parseWfChecklist, parseWfContact, parseWfContract,
  parseWfCost, parseWfDeactivated, parseWfF120Item, parseWfF120Summary,
  disputeDeepLink, parseWfCreditNotes, parseWfDisputeResolution,
  parseWfFinanceSummary, parseWfInvoice, parseWfMetric, parseWfOutboxEvent,
  parseWfPayment, parseWfPaymentAck, parseWfProposal, parseWfRetainer,
  parseWfTaxProfile, parseWfTenant,
  type AdminAssignmentEvent, type AdminBreakGlass,
  type AdminClientAssignment, type AdminDashboard, type AdminHandoff,
  type AdminMember, type AdminNotificationPreference, type AdminOffboarding,
  type AdminPowerGrant, type AdminTaskRow, type AdminThread,
  type AdminThreadMessage, type AdminUnsentNotification, type WfAmAssignment,
  type WfBusinessUnit, type WfChecklist, type WfContact, type WfContract,
  type WfCreditNote, type WfDisputeResolution,
  type WfCost, type WfDeactivated, type WfF120Item, type WfF120Summary,
  type WfFinanceSummary, type WfInvoice, type WfMetric, type WfOutboxEvent,
  type WfPayment, type WfPaymentAck, type WfProposal, type WfRetainer,
  type WfTaxProfile, type WfTenant,
} from "./admin-workflows-contracts";
export { disputeDeepLink };
export type {
  AdminAssignmentEvent, AdminBreakGlass, AdminClientAssignment,
  AdminDashboard, AdminHandoff, AdminMember, AdminNotificationPreference,
  AdminOffboarding, AdminPowerGrant, AdminTaskRow, AdminThread,
  AdminThreadMessage, AdminUnsentNotification, WfAmAssignment,
  WfBusinessUnit, WfChecklist, WfContact, WfContract, WfCost,
  WfCreditNote, WfDisputeResolution,
  WfDeactivated, WfF120Item, WfF120Summary, WfFinanceSummary, WfInvoice,
  WfMetric, WfOutboxEvent, WfPayment, WfPaymentAck, WfProposal,
  WfRetainer, WfTaxProfile, WfTenant,
} from "./admin-workflows-contracts";
const enc = encodeURIComponent;

// ------------------------------------------------------------ client setup
export function getWfClient(tenantId: string): Promise<ApiResult<WfTenant>> {
  return apiGet(`/api/workflows/clients/${enc(tenantId)}`, parseWfTenant);
}
export function getWfOnboardingChecklist(
  tenantId: string,
): Promise<ApiResult<WfChecklist>> {
  return apiGet(`/api/workflows/clients/${enc(tenantId)}/onboarding-checklist`,
    parseWfChecklist);
}
export function listWfContacts(tenantId: string): Promise<ApiResult<WfContact[]>> {
  return apiGet(`/api/workflows/clients/${enc(tenantId)}/contacts`,
    listOf(parseWfContact));
}
export function createWfContact(
  tenantId: string,
  input: { name: string; email?: string; phone?: string;
    contactType?: string; isPrimary?: boolean },
): Promise<ApiResult<WfContact>> {
  return apiPost(`/api/workflows/clients/${enc(tenantId)}/contacts`,
    { ...input }, parseWfContact);
}
export function deactivateWfContact(
  tenantId: string, contactId: string,
): Promise<ApiResult<WfDeactivated>> {
  return apiPatch(
    `/api/workflows/clients/${enc(tenantId)}/contacts/${enc(contactId)}/deactivate`,
    {}, parseWfDeactivated);
}
export function listWfBusinessUnits(
  tenantId: string,
): Promise<ApiResult<WfBusinessUnit[]>> {
  return apiGet(`/api/workflows/clients/${enc(tenantId)}/business-units`,
    listOf(parseWfBusinessUnit));
}
export function createWfBusinessUnit(
  tenantId: string,
  input: { name: string; niche: string; headlineKpi: string },
): Promise<ApiResult<WfBusinessUnit>> {
  return apiPost(`/api/workflows/clients/${enc(tenantId)}/business-units`,
    { ...input }, parseWfBusinessUnit);
}
export function listWfTaxProfiles(
  tenantId: string,
): Promise<ApiResult<WfTaxProfile[]>> {
  return apiGet(`/api/workflows/clients/${enc(tenantId)}/tax-profiles`,
    listOf(parseWfTaxProfile));
}
export function createWfTaxProfile(
  tenantId: string,
  input: { legalName?: string; gstin?: string; placeOfSupply?: string;
    sacCode?: string; gstRateBps?: number; isDefault?: boolean },
): Promise<ApiResult<WfTaxProfile>> {
  return apiPost(`/api/workflows/clients/${enc(tenantId)}/tax-profiles`,
    { ...input }, parseWfTaxProfile);
}
export function listWfContracts(tenantId: string): Promise<ApiResult<WfContract[]>> {
  return apiGet(`/api/workflows/clients/${enc(tenantId)}/contracts`,
    listOf(parseWfContract));
}
/** No signatureProof is ever sent from the web: without provider
 *  proof the server stores DRAFT/unsigned, and the panel says so. */
export function createWfContract(
  tenantId: string,
  input: { startDate: string; endDate: string; documentUrl?: string },
): Promise<ApiResult<WfContract>> {
  return apiPost(`/api/workflows/clients/${enc(tenantId)}/contracts`,
    { ...input }, parseWfContract);
}
export function assignWfAccountManager(
  tenantId: string, input: { userId: string; reason: string },
): Promise<ApiResult<WfAmAssignment>> {
  return apiPost(`/api/workflows/clients/${enc(tenantId)}/account-manager`,
    { ...input }, parseWfAmAssignment);
}
export function transitionWfClient(
  tenantId: string, to: string, expectedVersion: number,
): Promise<ApiResult<WfTenant>> {
  return apiPatch(`/api/workflows/clients/${enc(tenantId)}/transition`,
    { to, expectedVersion }, parseWfTenant);
}
export function createWfProposal(
  leadId: string,
  input: { title: string; amountPaise?: number; validUntil?: string },
): Promise<ApiResult<WfProposal>> {
  return apiPost(`/api/workflows/leads/${enc(leadId)}/proposals`,
    { ...input }, parseWfProposal);
}
export function transitionWfProposal(
  id: string, to: string,
): Promise<ApiResult<WfProposal>> {
  return apiPatch(`/api/workflows/proposals/${enc(id)}/transition`,
    { to }, parseWfProposal);
}

// ------------------------------------------------------------ money
export function createWfRetainer(
  tenantId: string,
  input: { amountPaise: number; billingCycle: string; startDate: string;
    endDate?: string },
): Promise<ApiResult<WfRetainer>> {
  return apiPost(`/api/workflows/clients/${enc(tenantId)}/retainers`,
    { ...input }, parseWfRetainer);
}
export function getWfRetainer(
  tenantId: string, id: string,
): Promise<ApiResult<WfRetainer>> {
  return apiGet(`/api/workflows/clients/${enc(tenantId)}/retainers/${enc(id)}`,
    parseWfRetainer);
}
export function transitionWfRetainer(
  tenantId: string, id: string, to: string,
): Promise<ApiResult<WfRetainer>> {
  return apiPatch(
    `/api/workflows/clients/${enc(tenantId)}/retainers/${enc(id)}/transition`,
    { to }, parseWfRetainer);
}
export function generateWfRetainerInvoice(
  tenantId: string, retainerId: string,
  input: { periodKey: string; dueDate: string },
): Promise<ApiResult<WfInvoice>> {
  return apiPost(
    `/api/workflows/clients/${enc(tenantId)}/retainers/${enc(retainerId)}/invoices`,
    { ...input }, parseWfInvoice);
}
export function createWfInvoice(
  tenantId: string,
  input: { basePaise: number; dueDate: string; idempotencyKey: string },
): Promise<ApiResult<WfInvoice>> {
  return apiPost(`/api/workflows/clients/${enc(tenantId)}/invoices`,
    { ...input }, parseWfInvoice);
}
export function listWfInvoices(tenantId: string): Promise<ApiResult<WfInvoice[]>> {
  return apiGet(`/api/workflows/clients/${enc(tenantId)}/invoices`,
    listOf(parseWfInvoice));
}
export function getWfInvoice(
  tenantId: string, id: string,
): Promise<ApiResult<WfInvoice>> {
  return apiGet(`/api/workflows/clients/${enc(tenantId)}/invoices/${enc(id)}`,
    parseWfInvoice);
}
export function issueWfInvoice(
  tenantId: string, id: string,
): Promise<ApiResult<WfInvoice>> {
  return apiPost(
    `/api/workflows/clients/${enc(tenantId)}/invoices/${enc(id)}/issue`,
    {}, parseWfInvoice);
}
export function voidWfInvoice(
  tenantId: string, id: string, reason: string,
): Promise<ApiResult<WfInvoice>> {
  return apiPost(
    `/api/workflows/clients/${enc(tenantId)}/invoices/${enc(id)}/void`,
    { reason }, parseWfInvoice);
}
export function disputeWfInvoice(
  tenantId: string, id: string, reason: string,
): Promise<ApiResult<WfInvoice>> {
  return apiPost(
    `/api/workflows/clients/${enc(tenantId)}/invoices/${enc(id)}/dispute`,
    { reason }, parseWfInvoice);
}
/** R36-A: Super-Admin-only dispute exit (R35-D). ACCEPT may issue a
 *  credit note; REJECT / ACCEPT without creditTotalPaise re-derives
 *  invoice status server-side. idempotencyKey is required by the
 *  server so a retry can never double-credit. */
export function resolveWfDispute(
  tenantId: string, id: string,
  input: { outcome: "ACCEPT" | "REJECT"; note: string;
    creditTotalPaise?: number; idempotencyKey: string },
): Promise<ApiResult<WfDisputeResolution>> {
  return apiPost(
    `/api/workflows/clients/${enc(tenantId)}/invoices/${enc(id)}/dispute/resolve`,
    { ...input }, parseWfDisputeResolution);
}
/** Credit-note evidence for one invoice (money-visible, tenant-pinned
 *  server-side). Read before any resolve decision. */
export function listWfCreditNotes(
  tenantId: string, id: string,
): Promise<ApiResult<WfCreditNote[]>> {
  return apiGet(
    `/api/workflows/clients/${enc(tenantId)}/invoices/${enc(id)}/credit-notes`,
    parseWfCreditNotes);
}
/** Staff recording of an already-captured provider payment (SA only
 *  server-side). The panel requires the provider payment id; this
 *  never charges anyone. */
export function recordWfPayment(
  tenantId: string, invoiceId: string,
  input: { amountPaise: number; provider: string; providerPaymentId: string;
    method?: string; capturedAt?: string },
): Promise<ApiResult<WfPaymentAck>> {
  return apiPost(
    `/api/workflows/clients/${enc(tenantId)}/invoices/${enc(invoiceId)}/payments`,
    { ...input, status: "CAPTURED" }, parseWfPaymentAck);
}
export function refundWfPayment(
  tenantId: string, paymentId: string,
  input: { amountPaise: number; idempotencyKey: string; reason?: string },
): Promise<ApiResult<WfPayment>> {
  return apiPost(
    `/api/workflows/clients/${enc(tenantId)}/payments/${enc(paymentId)}/refund`,
    { ...input }, parseWfPayment);
}
export function recordWfCost(
  tenantId: string,
  input: { category: string; amountPaise: number; incurredAt: string;
    description?: string },
): Promise<ApiResult<WfCost>> {
  return apiPost(`/api/workflows/clients/${enc(tenantId)}/costs`,
    { ...input }, parseWfCost);
}
export function getWfFinanceSummary(
  tenantId: string,
): Promise<ApiResult<WfFinanceSummary>> {
  return apiGet(`/api/workflows/clients/${enc(tenantId)}/finance-summary`,
    parseWfFinanceSummary);
}
export function listWfMetrics(tenantId: string): Promise<ApiResult<WfMetric[]>> {
  return apiGet(`/api/workflows/clients/${enc(tenantId)}/metrics`,
    listOf(parseWfMetric));
}

// ------------------------------------------------------------ f120 / outbox
export function listWfF120Items(): Promise<ApiResult<WfF120Item[]>> {
  return apiGet("/api/workflows/f120/items", listOf(parseWfF120Item));
}
export function createWfF120Item(input: {
  surface: string; accountLabel?: string; dueDate?: string;
}): Promise<ApiResult<WfF120Item>> {
  return apiPost("/api/workflows/f120/items", { ...input }, parseWfF120Item);
}
export function transitionWfF120Item(
  id: string,
  input: { to: string; evidenceNote?: string; blockedReason?: string;
    expectedVersion?: number },
): Promise<ApiResult<WfF120Item>> {
  return apiPatch(`/api/workflows/f120/items/${enc(id)}/transition`,
    { ...input }, parseWfF120Item);
}
export function getWfF120Summary(): Promise<ApiResult<WfF120Summary>> {
  return apiGet("/api/workflows/f120/summary", parseWfF120Summary);
}
export function listWfOutbox(): Promise<ApiResult<WfOutboxEvent[]>> {
  return apiGet("/api/workflows/outbox", listOf(parseWfOutboxEvent));
}
export function replayWfOutbox(
  id: string, reason: string,
): Promise<ApiResult<WfOutboxEvent>> {
  return apiPost(`/api/workflows/outbox/${enc(id)}/replay`,
    { reason }, parseWfOutboxEvent);
}

// ------------------------------------------------------------ admin assignments
export function assignAdminClient(input: {
  userId: string; tenantId: string; reason: string;
  kind?: "ACCOUNT_MANAGER" | "TEAM";
}): Promise<ApiResult<AdminClientAssignment>> {
  return apiPost("/api/admin/assignments/client",
    { ...input }, parseAdminClientAssignment);
}
export function reassignAdminClient(input: {
  fromUserId: string; toUserId: string; tenantId: string; handoverNote: string;
}): Promise<ApiResult<AdminClientAssignment>> {
  return apiPost("/api/admin/assignments/client/reassign",
    { ...input }, parseAdminClientAssignment);
}
export function unassignAdminClient(input: {
  userId: string; tenantId: string; handoverNote: string;
}): Promise<ApiResult<AdminClientAssignment>> {
  return apiPost("/api/admin/assignments/client/unassign",
    { ...input }, parseAdminClientAssignment);
}
export function assignAdminTask(input: {
  taskId: string; userId: string; dueDate?: string; priority?: string;
}): Promise<ApiResult<AdminTaskRow>> {
  return apiPost("/api/admin/assignments/task", { ...input }, parseAdminTaskRow);
}
export function reassignAdminTask(input: {
  taskId: string; fromUserId: string; toUserId: string; handoverNote: string;
}): Promise<ApiResult<AdminTaskRow>> {
  return apiPost("/api/admin/assignments/task/reassign",
    { ...input }, parseAdminTaskRow);
}
export function listAdminAssignmentHistory(
  tenantId: string,
): Promise<ApiResult<AdminAssignmentEvent[]>> {
  return apiGet(
    `/api/admin/assignments/history?tenantId=${enc(tenantId)}`,
    listOf(parseAdminAssignmentEvent));
}

// ------------------------------------------------------------ admin members/power
/** Creates a pending member row only — no invite is sent and no
 *  identity exists until link-identity with a real Keycloak subject. */
export function createAdminMember(input: {
  email: string; displayName: string; role: string; reason: string;
  tenantId?: string; specialistType?: string; contactType?: string;
}): Promise<ApiResult<AdminMember>> {
  return apiPost("/api/admin/members", { ...input }, parseAdminMember);
}
export function linkAdminMemberIdentity(
  id: string, input: { keycloakSubject: string; reason: string },
): Promise<ApiResult<AdminMember>> {
  return apiPost(`/api/admin/members/${enc(id)}/link-identity`,
    { ...input }, parseAdminMember);
}
export function changeAdminMemberRole(
  id: string,
  input: { role: string; reason: string; tenantId?: string;
    contactType?: string },
): Promise<ApiResult<AdminMember>> {
  return apiPost(`/api/admin/members/${enc(id)}/role`,
    { ...input }, parseAdminMember);
}
export function assignAdminSpecialist(
  id: string, input: { specialistType: string; reason: string },
): Promise<ApiResult<AdminMember>> {
  return apiPost(`/api/admin/members/${enc(id)}/specialist`,
    { ...input }, parseAdminMember);
}
/** Suspend delegates to atomic offboarding server-side. */
export function suspendAdminMember(
  id: string, reason: string,
): Promise<ApiResult<AdminOffboarding>> {
  return apiPost(`/api/admin/members/${enc(id)}/suspend`,
    { reason }, parseAdminOffboarding);
}
export function reactivateAdminMember(
  id: string, reason: string,
): Promise<ApiResult<AdminMember>> {
  return apiPost(`/api/admin/members/${enc(id)}/reactivate`,
    { reason }, parseAdminMember);
}
export function offboardAdminMember(
  id: string, reason: string,
): Promise<ApiResult<AdminOffboarding>> {
  return apiPost(`/api/admin/members/${enc(id)}/offboard`,
    { reason }, parseAdminOffboarding);
}
export function revokeAdminMemberSessions(
  id: string, reason: string,
): Promise<ApiResult<AdminMember>> {
  return apiPost(`/api/admin/members/${enc(id)}/revoke-sessions`,
    { reason }, parseAdminMember);
}
export function listAdminPowerGrants(
  memberId: string,
): Promise<ApiResult<AdminPowerGrant[]>> {
  return apiGet(`/api/admin/members/${enc(memberId)}/power-grants`,
    listOf(parseAdminPowerGrant));
}
export function grantAdminPower(
  memberId: string,
  input: { module: string; action: string; reason: string;
    tenantId?: string; expiresAt?: string },
): Promise<ApiResult<AdminPowerGrant>> {
  return apiPost(`/api/admin/members/${enc(memberId)}/power-grants`,
    { ...input }, parseAdminPowerGrant);
}
export function revokeAdminPower(
  memberId: string, grantId: string, revokeReason: string,
): Promise<ApiResult<AdminPowerGrant>> {
  return apiPost(
    `/api/admin/members/${enc(memberId)}/power-grants/${enc(grantId)}/revoke`,
    { revokeReason }, parseAdminPowerGrant);
}

// ------------------------------------------------------------ break-glass
export function requestBreakGlass(input: {
  holderId: string; approverId: string; scopeType: "CLIENT" | "INTEGRATION";
  scopeId: string; reason: string; incidentId: string; requestedHours?: number;
}): Promise<ApiResult<AdminBreakGlass>> {
  return apiPost("/api/admin/break-glass", { ...input }, parseAdminBreakGlass);
}
export function approveBreakGlass(id: string): Promise<ApiResult<AdminBreakGlass>> {
  return apiPost(`/api/admin/break-glass/${enc(id)}/approve`,
    {}, parseAdminBreakGlass);
}
export function rejectBreakGlass(
  id: string, reason: string,
): Promise<ApiResult<AdminBreakGlass>> {
  return apiPost(`/api/admin/break-glass/${enc(id)}/reject`,
    { reason }, parseAdminBreakGlass);
}
export function revokeBreakGlass(
  id: string, reason: string,
): Promise<ApiResult<AdminBreakGlass>> {
  return apiPost(`/api/admin/break-glass/${enc(id)}/revoke`,
    { reason }, parseAdminBreakGlass);
}
export function reviewBreakGlass(
  id: string, reviewNote: string,
): Promise<ApiResult<AdminBreakGlass>> {
  return apiPost(`/api/admin/break-glass/${enc(id)}/review`,
    { reviewNote }, parseAdminBreakGlass);
}
export function listBreakGlassPendingReviews(): Promise<
  ApiResult<AdminBreakGlass[]>
> {
  return apiGet("/api/admin/break-glass/pending-reviews",
    listOf(parseAdminBreakGlass));
}

// ------------------------------------------------------------ threads / notifications
export function createAdminThread(input: {
  tenantId: string; scopeType: string; scopeId: string; title: string;
  participantUserIds?: string[];
}): Promise<ApiResult<AdminThread>> {
  return apiPost("/api/threads", { ...input }, parseAdminThread);
}
export function listAdminThreadMessages(
  threadId: string,
): Promise<ApiResult<AdminThreadMessage[]>> {
  return apiGet(`/api/threads/${enc(threadId)}/messages`,
    listOf(parseAdminThreadMessage));
}
export function postAdminThreadMessage(
  threadId: string, body: string,
): Promise<ApiResult<AdminThreadMessage>> {
  return apiPost(`/api/threads/${enc(threadId)}/messages`,
    { body }, parseAdminThreadMessage);
}
/** Own preferences only — userId must be the signed-in identity
 *  (server refuses anyone else). EMAIL/WHATSAPP providers are
 *  NOT_CONNECTED; a saved preference sends nothing by itself. */
export function setNotificationPreference(input: {
  userId: string; category: string; channel: string; enabled: boolean;
}): Promise<ApiResult<AdminNotificationPreference>> {
  return apiPost("/api/notifications/preferences",
    { ...input }, parseAdminNotificationPreference);
}
export function listUnsentNotifications(): Promise<
  ApiResult<AdminUnsentNotification[]>
> {
  return apiGet("/api/admin/notifications/unsent",
    listOf(parseAdminUnsentNotification));
}

// ------------------------------------------------------------ handoffs / dashboards
export function createAdminHandoff(input: {
  taskId: string; reviewerId: string; deadline: string;
}): Promise<ApiResult<AdminHandoff>> {
  return apiPost("/api/handoffs", { ...input }, parseAdminHandoff);
}
export function submitAdminHandoff(id: string): Promise<ApiResult<AdminHandoff>> {
  return apiPost(`/api/handoffs/${enc(id)}/submit`, {}, parseAdminHandoff);
}
export function decideAdminHandoff(
  id: string,
  input: { decision: "APPROVE" | "REQUEST_CHANGES"; approvalId?: string;
    note?: string },
): Promise<ApiResult<AdminHandoff>> {
  return apiPost(`/api/handoffs/${enc(id)}/decide`,
    { ...input }, parseAdminHandoff);
}
export function deliverAdminHandoff(id: string): Promise<ApiResult<AdminHandoff>> {
  return apiPost(`/api/handoffs/${enc(id)}/deliver`, {}, parseAdminHandoff);
}
export function getSpecialistDashboard(
  slug: string,
): Promise<ApiResult<AdminDashboard>> {
  return apiGet(`/api/specialists/${enc(slug)}/dashboard`, parseAdminDashboard);
}
export function getAmDashboard(): Promise<ApiResult<AdminDashboard>> {
  return apiGet("/api/specialists/am/dashboard", parseAdminDashboard);
}
