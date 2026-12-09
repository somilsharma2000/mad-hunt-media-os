// R29-C admin/workflow wire types + validators. Pure (no imports) so
// the node test runner can exercise them directly; callers live in
// admin-workflows.ts and every caller is rendered by
// components/operations/AdminWorkflowPanel.tsx.
// Money stays integer paise exactly as the server returns it; null
// money/tax/contact fields stay null, never coerced to 0/"".
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const nullStr = (v: unknown): string | null | undefined =>
  v === null ? null : str(v) ? v : undefined;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
export const listOf = <T>(parse: (v: unknown) => T | null) =>
  (v: unknown): T[] | null => {
    if (!Array.isArray(v)) return null;
    const out: T[] = [];
    for (const item of v) {
      const parsed = parse(item);
      if (!parsed) return null; // one bad row poisons the read
      out.push(parsed);
    }
    return out;
  };

// ------------------------------------------------------------ client setup
export type WfTenant = {
  id: string; brandName: string; legalName: string; status: string;
  version: number; currency: string;
};
export function parseWfTenant(v: unknown): WfTenant | null {
  if (!isRecord(v) || !str(v.id) || !str(v.brandName) || !str(v.legalName) ||
      !str(v.status) || !num(v.version) || !str(v.currency)) return null;
  return { id: v.id, brandName: v.brandName, legalName: v.legalName,
    status: v.status, version: v.version, currency: v.currency };
}
export type WfChecklist = {
  tenantId: string; status: string; readyForActive: boolean;
  missing: string[]; items: { key: string; satisfied: boolean; count: number }[];
};
export function parseWfChecklist(v: unknown): WfChecklist | null {
  if (!isRecord(v) || !str(v.tenantId) || !str(v.status) ||
      typeof v.readyForActive !== "boolean" || !Array.isArray(v.missing) ||
      v.missing.some((m) => !str(m)) || !Array.isArray(v.items)) return null;
  const items: WfChecklist["items"] = [];
  for (const i of v.items) {
    if (!isRecord(i) || !str(i.key) || typeof i.satisfied !== "boolean" || !num(i.count))
      return null;
    items.push({ key: i.key, satisfied: i.satisfied, count: i.count });
  }
  return { tenantId: v.tenantId, status: v.status,
    readyForActive: v.readyForActive, missing: v.missing as string[], items };
}
export type WfContact = {
  id: string; tenantId: string; name: string; email: string | null;
  phone: string | null; contactType: string; isPrimary: boolean; isActive: boolean;
};
export function parseWfContact(v: unknown): WfContact | null {
  if (!isRecord(v) || !str(v.id) || !str(v.tenantId) || !str(v.name) ||
      !str(v.contactType) || typeof v.isPrimary !== "boolean" ||
      typeof v.isActive !== "boolean") return null;
  const email = nullStr(v.email); const phone = nullStr(v.phone);
  if (email === undefined || phone === undefined) return null;
  return { id: v.id, tenantId: v.tenantId, name: v.name, email, phone,
    contactType: v.contactType, isPrimary: v.isPrimary, isActive: v.isActive };
}
export type WfDeactivated = { tenantId: string; contactId: string; isActive: false };
export function parseWfDeactivated(v: unknown): WfDeactivated | null {
  if (!isRecord(v) || !str(v.tenantId) || !str(v.contactId) || v.isActive !== false)
    return null;
  return { tenantId: v.tenantId, contactId: v.contactId, isActive: false };
}
export type WfBusinessUnit = {
  id: string; tenantId: string; name: string; niche: string; headlineKpi: string;
};
export function parseWfBusinessUnit(v: unknown): WfBusinessUnit | null {
  if (!isRecord(v) || !str(v.id) || !str(v.tenantId) || !str(v.name) ||
      !str(v.niche) || !str(v.headlineKpi)) return null;
  return { id: v.id, tenantId: v.tenantId, name: v.name, niche: v.niche,
    headlineKpi: v.headlineKpi };
}
export type WfTaxProfile = {
  id: string; tenantId: string | null; legalName: string | null;
  gstin: string | null; placeOfSupply: string | null; gstRateBps: number;
  isDefault: boolean;
};
export function parseWfTaxProfile(v: unknown): WfTaxProfile | null {
  if (!isRecord(v) || !str(v.id) || !num(v.gstRateBps) ||
      typeof v.isDefault !== "boolean") return null;
  const tenantId = nullStr(v.tenantId); const legalName = nullStr(v.legalName);
  const gstin = nullStr(v.gstin); const placeOfSupply = nullStr(v.placeOfSupply);
  if (tenantId === undefined || legalName === undefined || gstin === undefined ||
      placeOfSupply === undefined) return null;
  return { id: v.id, tenantId, legalName, gstin, placeOfSupply,
    gstRateBps: v.gstRateBps, isDefault: v.isDefault };
}
export type WfContract = {
  id: string; tenantId: string; status: string; signed: boolean;
  startDate: string; endDate: string;
};
export function parseWfContract(v: unknown): WfContract | null {
  if (!isRecord(v) || !str(v.id) || !str(v.tenantId) || !str(v.status) ||
      typeof v.signed !== "boolean" || !str(v.startDate) || !str(v.endDate))
    return null;
  return { id: v.id, tenantId: v.tenantId, status: v.status, signed: v.signed,
    startDate: v.startDate, endDate: v.endDate };
}
export type WfAmAssignment = {
  tenantId: string; userId: string; kind: string; alreadyAssigned: boolean;
};
export function parseWfAmAssignment(v: unknown): WfAmAssignment | null {
  if (!isRecord(v) || !str(v.tenantId) || !str(v.userId) || !str(v.kind) ||
      typeof v.alreadyAssigned !== "boolean") return null;
  return { tenantId: v.tenantId, userId: v.userId, kind: v.kind,
    alreadyAssigned: v.alreadyAssigned };
}
export type WfProposal = {
  id: string; leadId: string | null; title: string; status: string;
  amountPaise: number | null; currency: string;
};
export function parseWfProposal(v: unknown): WfProposal | null {
  if (!isRecord(v) || !str(v.id) || !str(v.title) || !str(v.status) ||
      !str(v.currency)) return null;
  const leadId = nullStr(v.leadId);
  if (leadId === undefined) return null;
  if (v.amountPaise !== null && !num(v.amountPaise)) return null;
  return { id: v.id, leadId, title: v.title, status: v.status,
    amountPaise: v.amountPaise as number | null, currency: v.currency };
}

// ------------------------------------------------------------ money
export type WfRetainer = {
  id: string; tenantId: string; amountPaise: number; currency: string;
  billingCycle: string; status: string; startDate: string;
};
export function parseWfRetainer(v: unknown): WfRetainer | null {
  if (!isRecord(v) || !str(v.id) || !str(v.tenantId) || !num(v.amountPaise) ||
      !str(v.currency) || !str(v.billingCycle) || !str(v.status) ||
      !str(v.startDate)) return null;
  return { id: v.id, tenantId: v.tenantId, amountPaise: v.amountPaise,
    currency: v.currency, billingCycle: v.billingCycle, status: v.status,
    startDate: v.startDate };
}
export type WfInvoice = {
  id: string; tenantId: string; number: string; status: string;
  baseAmountPaise: number; totalPaise: number; currency: string; dueDate: string;
};
export function parseWfInvoice(v: unknown): WfInvoice | null {
  if (!isRecord(v) || !str(v.id) || !str(v.tenantId) || !str(v.number) ||
      !str(v.status) || !num(v.baseAmountPaise) || !num(v.totalPaise) ||
      !str(v.currency) || !str(v.dueDate)) return null;
  return { id: v.id, tenantId: v.tenantId, number: v.number, status: v.status,
    baseAmountPaise: v.baseAmountPaise, totalPaise: v.totalPaise,
    currency: v.currency, dueDate: v.dueDate };
}
// R36-A dispute resolve + credit notes (R35-D C-04 API). Money is
// integer paise; a credit note whose base + tax does not equal its
// total, or a list/resolution mixing tenants or invoices, poisons
// the whole read — client data must never mix.
const paiseInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0;
export type WfCreditNote = {
  id: string; tenantId: string; invoiceId: string; number: string;
  basePaise: number; taxPaise: number; totalPaise: number;
  reason: string; status: string; issuedAt: string | null; version: number;
};
export function parseWfCreditNote(v: unknown): WfCreditNote | null {
  if (!isRecord(v) || !str(v.id) || !str(v.tenantId) || !str(v.invoiceId) ||
      !str(v.number) || !paiseInt(v.basePaise) || !paiseInt(v.taxPaise) ||
      !paiseInt(v.totalPaise) || v.basePaise + v.taxPaise !== v.totalPaise ||
      typeof v.reason !== "string" ||
      !["DRAFT", "ISSUED", "APPLIED", "VOID"].includes(v.status as string) ||
      !num(v.version)) return null;
  const issuedAt = nullStr(v.issuedAt);
  if (issuedAt === undefined) return null;
  return { id: v.id, tenantId: v.tenantId, invoiceId: v.invoiceId,
    number: v.number, basePaise: v.basePaise, taxPaise: v.taxPaise,
    totalPaise: v.totalPaise, reason: v.reason, status: v.status as string,
    issuedAt, version: v.version };
}
export function parseWfCreditNotes(v: unknown): WfCreditNote[] | null {
  const notes = listOf(parseWfCreditNote)(v);
  if (!notes) return null;
  if (notes.some((n) => n.tenantId !== notes[0].tenantId ||
      n.invoiceId !== notes[0].invoiceId)) return null;
  return notes;
}
export type WfDisputeResolution = {
  invoice: WfInvoice; creditNote: WfCreditNote | null;
};
export function parseWfDisputeResolution(v: unknown): WfDisputeResolution | null {
  if (!isRecord(v) || !("creditNote" in v)) return null;
  const invoice = parseWfInvoice(v.invoice);
  if (!invoice) return null;
  if (v.creditNote === null) return { invoice, creditNote: null };
  const creditNote = parseWfCreditNote(v.creditNote);
  if (!creditNote || creditNote.tenantId !== invoice.tenantId ||
      creditNote.invoiceId !== invoice.id) return null;
  return { invoice, creditNote };
}
/** Exact deep link to the dispute block; params only prefill the
 *  selectors — the server still scope-checks every read/write. */
export function disputeDeepLink(tenantId: string, invoiceId: string): string {
  const q = new URLSearchParams(
    { disputeTenant: tenantId, disputeInvoice: invoiceId }).toString();
  return `/operations?${q}#invoice-dispute-resolution`;
}
export type WfPayment = {
  id: string; tenantId: string; invoiceId: string; provider: string;
  amountPaise: number; refundedPaise: number; status: string; currency: string;
};
export function parseWfPayment(v: unknown): WfPayment | null {
  if (!isRecord(v) || !str(v.id) || !str(v.tenantId) || !str(v.invoiceId) ||
      !str(v.provider) || !num(v.amountPaise) || !str(v.status) ||
      !str(v.currency)) return null;
  // refundedPaise absent on legacy rows = unknown, never guessed as 0 in
  // a refund decision; the UI only displays it when the server sent it.
  const refundedPaise = num(v.refundedPaise) ? v.refundedPaise : -1;
  return { id: v.id, tenantId: v.tenantId, invoiceId: v.invoiceId,
    provider: v.provider, amountPaise: v.amountPaise, refundedPaise,
    status: v.status, currency: v.currency };
}
export type WfPaymentAck = {
  payment: WfPayment; invoice: WfInvoice; unallocatedPaise: number;
};
export function parseWfPaymentAck(v: unknown): WfPaymentAck | null {
  if (!isRecord(v) || !num(v.unallocatedPaise)) return null;
  const payment = parseWfPayment(v.payment);
  const invoice = parseWfInvoice(v.invoice);
  if (!payment || !invoice) return null;
  return { payment, invoice, unallocatedPaise: v.unallocatedPaise };
}
export type WfCost = {
  id: string; tenantId: string | null; category: string;
  amountPaise: number; currency: string; incurredAt: string;
};
export function parseWfCost(v: unknown): WfCost | null {
  if (!isRecord(v) || !str(v.id) || !str(v.category) || !num(v.amountPaise) ||
      !str(v.currency) || !str(v.incurredAt)) return null;
  const tenantId = nullStr(v.tenantId);
  if (tenantId === undefined) return null;
  return { id: v.id, tenantId, category: v.category,
    amountPaise: v.amountPaise, currency: v.currency, incurredAt: v.incurredAt };
}
export type WfFinanceSummary = {
  tenantId: string; revenueExGstPaise: number; gstOnIssuedPaise: number;
  cashReceivedPaise: number; outstandingPaise: number; overduePaise: number;
  costPaise: number; marginPaise: number;
};
export function parseWfFinanceSummary(v: unknown): WfFinanceSummary | null {
  if (!isRecord(v) || !str(v.tenantId)) return null;
  const keys = ["revenueExGstPaise", "gstOnIssuedPaise", "cashReceivedPaise",
    "outstandingPaise", "overduePaise", "costPaise", "marginPaise"] as const;
  for (const k of keys) if (!num(v[k])) return null;
  return { tenantId: v.tenantId,
    revenueExGstPaise: v.revenueExGstPaise as number,
    gstOnIssuedPaise: v.gstOnIssuedPaise as number,
    cashReceivedPaise: v.cashReceivedPaise as number,
    outstandingPaise: v.outstandingPaise as number,
    overduePaise: v.overduePaise as number,
    costPaise: v.costPaise as number, marginPaise: v.marginPaise as number };
}
export type WfMetric = {
  id: string; tenantId: string; platform: string; metric: string;
  date: string; value: string;
};
export function parseWfMetric(v: unknown): WfMetric | null {
  if (!isRecord(v) || !str(v.id) || !str(v.tenantId) || !str(v.platform) ||
      !str(v.metric) || !str(v.date)) return null;
  // Prisma Decimal serialises as string (or number via JSON) — keep the
  // server's exact text, never float-round a metric.
  const value = typeof v.value === "string" && v.value ? v.value
    : num(v.value) ? String(v.value) : null;
  if (value === null) return null;
  return { id: v.id, tenantId: v.tenantId, platform: v.platform,
    metric: v.metric, date: v.date, value };
}

// ------------------------------------------------------------ f120 / outbox
export type WfF120Item = {
  id: string; surface: string; accountLabel: string | null;
  status: string; version: number; dueDate: string | null;
};
export function parseWfF120Item(v: unknown): WfF120Item | null {
  if (!isRecord(v) || !str(v.id) || !str(v.surface) || !str(v.status) ||
      !num(v.version)) return null;
  const accountLabel = nullStr(v.accountLabel);
  const dueDate = nullStr(v.dueDate);
  if (accountLabel === undefined || dueDate === undefined) return null;
  return { id: v.id, surface: v.surface, accountLabel, status: v.status,
    version: v.version, dueDate };
}
export type WfF120Summary = {
  total: number; readiness: string; readyPct: number | null;
  deadline: string; daysToDeadline: number;
};
export function parseWfF120Summary(v: unknown): WfF120Summary | null {
  if (!isRecord(v) || !num(v.total) || !str(v.readiness) ||
      !str(v.deadline) || !num(v.daysToDeadline)) return null;
  if (v.readyPct !== null && !num(v.readyPct)) return null;
  return { total: v.total, readiness: v.readiness,
    readyPct: v.readyPct as number | null, deadline: v.deadline,
    daysToDeadline: v.daysToDeadline };
}
export type WfOutboxEvent = {
  id: string; aggregateType: string; eventType: string; status: string;
  attempts: number; lastError: string | null;
};
export function parseWfOutboxEvent(v: unknown): WfOutboxEvent | null {
  if (!isRecord(v) || !str(v.id) || !str(v.aggregateType) ||
      !str(v.eventType) || !str(v.status) || !num(v.attempts)) return null;
  const lastError = nullStr(v.lastError);
  if (lastError === undefined) return null;
  return { id: v.id, aggregateType: v.aggregateType, eventType: v.eventType,
    status: v.status, attempts: v.attempts, lastError };
}

// ------------------------------------------------------------ admin: assignments
export type AdminClientAssignment = {
  id: string; userId: string; tenantId: string; kind: string;
  unassignedAt: string | null;
};
export function parseAdminClientAssignment(v: unknown): AdminClientAssignment | null {
  if (!isRecord(v) || !str(v.id) || !str(v.userId) || !str(v.tenantId) ||
      !str(v.kind)) return null;
  const unassignedAt = nullStr(v.unassignedAt);
  if (unassignedAt === undefined) return null;
  return { id: v.id, userId: v.userId, tenantId: v.tenantId, kind: v.kind,
    unassignedAt };
}
export type AdminTaskRow = { id: string; title: string; status: string };
export function parseAdminTaskRow(v: unknown): AdminTaskRow | null {
  if (!isRecord(v) || !str(v.id) || !str(v.title) || !str(v.status)) return null;
  return { id: v.id, title: v.title, status: v.status };
}
export type AdminAssignmentEvent = {
  id: string; action: string; createdAt: string;
  fromUserId: string | null; toUserId: string | null;
  handoverNote: string | null;
};
export function parseAdminAssignmentEvent(v: unknown): AdminAssignmentEvent | null {
  if (!isRecord(v) || !str(v.id) || !str(v.action) || !str(v.createdAt))
    return null;
  const fromUserId = nullStr(v.fromUserId);
  const toUserId = nullStr(v.toUserId);
  const handoverNote = nullStr(v.handoverNote);
  if (fromUserId === undefined || toUserId === undefined ||
      handoverNote === undefined) return null;
  return { id: v.id, action: v.action, createdAt: v.createdAt,
    fromUserId, toUserId, handoverNote };
}

// ------------------------------------------------------------ admin: members/power
export type AdminMember = {
  id: string; email: string; displayName: string; role: string;
  isActive: boolean; tenantId: string | null; specialistType: string | null;
};
export function parseAdminMember(v: unknown): AdminMember | null {
  if (!isRecord(v) || !str(v.id) || !str(v.email) || !str(v.displayName) ||
      !str(v.role) || typeof v.isActive !== "boolean") return null;
  const tenantId = nullStr(v.tenantId);
  const specialistType = nullStr(v.specialistType);
  if (tenantId === undefined || specialistType === undefined) return null;
  return { id: v.id, email: v.email, displayName: v.displayName, role: v.role,
    isActive: v.isActive, tenantId, specialistType };
}
export type AdminOffboarding = {
  userId: string; isActive: false; powerGrantsRevoked: number;
  assignmentsEnded: number; openHandoffsNeedingReassignment: number;
};
export function parseAdminOffboarding(v: unknown): AdminOffboarding | null {
  if (!isRecord(v) || !str(v.userId) || v.isActive !== false ||
      !num(v.powerGrantsRevoked) || !num(v.assignmentsEnded) ||
      !num(v.openHandoffsNeedingReassignment)) return null;
  return { userId: v.userId, isActive: false,
    powerGrantsRevoked: v.powerGrantsRevoked,
    assignmentsEnded: v.assignmentsEnded,
    openHandoffsNeedingReassignment: v.openHandoffsNeedingReassignment };
}
export type AdminPowerGrant = {
  id: string; userId: string; module: string; action: string;
  tenantId: string | null; expiresAt: string | null;
  revokedAt: string | null; active?: boolean;
};
export function parseAdminPowerGrant(v: unknown): AdminPowerGrant | null {
  if (!isRecord(v) || !str(v.id) || !str(v.userId) || !str(v.module) ||
      !str(v.action)) return null;
  const tenantId = nullStr(v.tenantId);
  const expiresAt = nullStr(v.expiresAt);
  const revokedAt = nullStr(v.revokedAt);
  if (tenantId === undefined || expiresAt === undefined || revokedAt === undefined)
    return null;
  return { id: v.id, userId: v.userId, module: v.module, action: v.action,
    tenantId, expiresAt, revokedAt,
    ...(typeof v.active === "boolean" ? { active: v.active } : {}) };
}
export type AdminBreakGlass = {
  id: string; holderId: string; approverId: string; scopeType: string;
  scopeId: string; status: string; expiresAt: string;
  reviewOverdue?: boolean;
};
export function parseAdminBreakGlass(v: unknown): AdminBreakGlass | null {
  if (!isRecord(v) || !str(v.id) || !str(v.holderId) || !str(v.approverId) ||
      !str(v.scopeType) || !str(v.scopeId) || !str(v.status) ||
      !str(v.expiresAt)) return null;
  return { id: v.id, holderId: v.holderId, approverId: v.approverId,
    scopeType: v.scopeType, scopeId: v.scopeId, status: v.status,
    expiresAt: v.expiresAt,
    ...(typeof v.reviewOverdue === "boolean"
      ? { reviewOverdue: v.reviewOverdue } : {}) };
}

// ------------------------------------------------------------ comms / handoffs
export type AdminThread = {
  id: string; tenantId: string; scopeType: string; scopeId: string; title: string;
};
export function parseAdminThread(v: unknown): AdminThread | null {
  if (!isRecord(v) || !str(v.id) || !str(v.tenantId) || !str(v.scopeType) ||
      !str(v.scopeId) || !str(v.title)) return null;
  return { id: v.id, tenantId: v.tenantId, scopeType: v.scopeType,
    scopeId: v.scopeId, title: v.title };
}
export type AdminThreadMessage = {
  id: string; threadId: string; authorId: string; body: string;
  channel: string; createdAt: string;
};
export function parseAdminThreadMessage(v: unknown): AdminThreadMessage | null {
  if (!isRecord(v) || !str(v.id) || !str(v.threadId) || !str(v.authorId) ||
      typeof v.body !== "string" || !str(v.channel) || !str(v.createdAt))
    return null;
  return { id: v.id, threadId: v.threadId, authorId: v.authorId, body: v.body,
    channel: v.channel, createdAt: v.createdAt };
}
export type AdminNotificationPreference = {
  userId: string; category: string; channel: string; enabled: boolean;
};
export function parseAdminNotificationPreference(
  v: unknown,
): AdminNotificationPreference | null {
  if (!isRecord(v) || !str(v.userId) || !str(v.category) || !str(v.channel) ||
      typeof v.enabled !== "boolean") return null;
  return { userId: v.userId, category: v.category, channel: v.channel,
    enabled: v.enabled };
}
export type AdminUnsentNotification = {
  id: string; category: string; channel: string; status: string;
  scheduledFor: string; tenantId: string | null;
};
export function parseAdminUnsentNotification(
  v: unknown,
): AdminUnsentNotification | null {
  if (!isRecord(v) || !str(v.id) || !str(v.category) || !str(v.channel) ||
      !str(v.status) || !str(v.scheduledFor)) return null;
  const tenantId = nullStr(v.tenantId);
  if (tenantId === undefined) return null;
  return { id: v.id, category: v.category, channel: v.channel,
    status: v.status, scheduledFor: v.scheduledFor, tenantId };
}
export type AdminHandoff = {
  id: string; taskId: string; ownerId: string; reviewerId: string; stage: string;
};
export function parseAdminHandoff(v: unknown): AdminHandoff | null {
  if (!isRecord(v) || !str(v.id) || !str(v.taskId) || !str(v.ownerId) ||
      !str(v.reviewerId) || !str(v.stage)) return null;
  return { id: v.id, taskId: v.taskId, ownerId: v.ownerId,
    reviewerId: v.reviewerId, stage: v.stage };
}
export type AdminDashboard = {
  label: string; note?: string;
  counts?: { total: number; overdue: number; inReview: number; done: number };
  taskTitles: string[];
};
/** Specialist dashboard (task counts), Finance/Ops slot (note, no
 *  invented counts) and AM dashboard (note) have different shapes by
 *  design — normalise without inventing any of them. */
export function parseAdminDashboard(v: unknown): AdminDashboard | null {
  if (!isRecord(v)) return null;
  if (isRecord(v.counts) && Array.isArray(v.tasks)) {
    const c = v.counts;
    if (!num(c.total) || !num(c.overdue) || !num(c.inReview) || !num(c.done))
      return null;
    const taskTitles: string[] = [];
    for (const t of v.tasks) {
      if (!isRecord(t) || !str(t.id) || !str(t.title) || !str(t.status))
        return null;
      taskTitles.push(`${t.title} (${t.status})`);
    }
    return { label: "specialist tasks",
      counts: { total: c.total, overdue: c.overdue, inReview: c.inReview,
        done: c.done },
      taskTitles };
  }
  if (str(v.dashboard) && str(v.note))
    return { label: v.dashboard, note: v.note, taskTitles: [] };
  return null;
}
