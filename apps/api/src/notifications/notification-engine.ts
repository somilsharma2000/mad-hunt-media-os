// apps/api/src/notifications/notification-engine.ts
// Notifications / reminders / automation engine (founder elaboration) —
// PURE draft builder. The engine looks at the OS state (tasks, approvals,
// tickets, connections, invoices, contracts) and builds Notification
// DRAFTS: one per recipient, per category, per channel, per day. Drafts
// are PENDING until a sender marks them SENT/FAILED.
//
// THE ISOLATION RULE (tested): a draft's tenantId MUST equal the
// recipient's tenant scope. A notification about client A's overdue task
// is never drafted for a member who cannot see client A, and never for a
// CLIENT user of client B. The engine takes the recipient's accessible
// tenant list and drops every draft outside it — the recipient list is
// computed by the service from assignments, never trusted from input.
//
// Preferences: per recipient, per category, per channel. A disabled
// preference suppresses the OUTBOUND draft for that channel only — the
// IN_APP record is always drafted (it is the audit trail; silencing the
// record would hide that the reminder was due). Turning a category off
// entirely still leaves the in-app record.
import { NOTIFICATION_WINDOWS, THRESHOLDS } from "@agency-os/shared";
import type { NotificationCategory, NotificationChannel } from "@agency-os/shared";
import { nextDeliveryWindowStart, type Audience } from "./routing";

export interface NotificationDraft {
  userId: string;
  tenantId: string | null;
  category: NotificationCategory;
  channel: NotificationChannel;
  title: string;
  body: string;
  scheduledFor: Date;
  dedupeKey: string;
}

/** One preference row: enabled per (category, channel). Absent = enabled
 *  (default on; the user opts OUT, the OS never opts them in silently). */
export interface PreferenceLike {
  category: NotificationCategory;
  channel: NotificationChannel;
  enabled: boolean;
}

export function preferenceAllows(
  prefs: PreferenceLike[],
  category: NotificationCategory,
  channel: NotificationChannel,
): boolean {
  // IN_APP is the audit trail: it is never suppressed by a preference.
  if (channel === "IN_APP") return true;
  const row = prefs.find((p) => p.category === category && p.channel === channel);
  return row ? row.enabled : true;
}

/** Stable dedupe key: category + subject + day. The same reminder never
 *  fires twice for the same thing on the same day, even if the job runs
 *  twice (BullMQ at-least-once delivery). */
export function buildDedupeKey(category: NotificationCategory, subjectId: string, day: Date, scope?: string): string {
  // Scope (recipient + channel) is part of the key in real drafts: without it
  // the DB unique constraint would treat channel 2 / recipient 2 as a
  // duplicate of the first draft and silently drop their notification.
  // D-24: dedupe day is the IST calendar day, not UTC — a 01:00 IST run
  // and a 23:00 IST run are the same reminder day for this agency.
  const istDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(day);
  return scope
    ? `${category}:${subjectId}:${scope}:${istDay}`
    : `${category}:${subjectId}:${istDay}`;
}

export interface EngineInputs {
  now: Date;
  tasks: {
    id: string;
    tenantId: string;
    title: string;
    dueDate: Date | null;
    status: string;
    assigneeUserIds: string[];
  }[];
  approvals: { id: string; tenantId: string; fileId: string; status: string; createdAt: Date; decidedById?: string | null; notifiedUserIds?: string[] }[];
  waitingTickets: { id: string; tenantId: string; title: string; status: string; updatedAt: Date; assigneeUserIds: string[] }[];
  connections: { id: string; tenantId: string | null; type: string; tokenExpiresAt: Date | null; status?: string }[];
  invoices: { id: string; tenantId: string; number: string; dueDate: Date; status: string; clientUserIds: string[] }[];
  contracts: { id: string; tenantId: string; endDate: Date; clientUserIds: string[] }[];
  /** Recipients the service resolved from assignments. tenantScope null =
   *  Super Admin (all tenants). A CLIENT recipient's scope is their own
   *  tenant only — the engine enforces that here as well. */
  recipients: { userId: string; tenantScope: string[] | null; role: string; prefs: PreferenceLike[]; active?: boolean; timeZone?: string }[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

function draftFor(
  recipient: EngineInputs["recipients"][number],
  tenantId: string | null,
  category: NotificationCategory,
  channel: NotificationChannel,
  title: string,
  body: string,
  subjectId: string,
  now: Date,
): NotificationDraft | null {
  // ISOLATION: never draft outside the recipient's tenant scope.
  if (tenantId !== null && recipient.tenantScope !== null && !recipient.tenantScope.includes(tenantId)) {
    return null;
  }
  if (!preferenceAllows(recipient.prefs, category, channel)) return null;
  // D-24 quiet hours actually applied: outbound EMAIL/WHATSAPP drafts are
  // scheduled at the next delivery window (staff IST / client TZ);
  // IN_APP is the record and is never deferred.
  const audience = (["SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT"].includes(recipient.role)
    ? recipient.role : "TEAM") as Audience;
  const scheduledFor = channel === "IN_APP"
    ? now
    : nextDeliveryWindowStart(audience, now, recipient.timeZone ?? "Asia/Kolkata");
  return {
    userId: recipient.userId,
    tenantId,
    category,
    channel,
    title,
    body,
    scheduledFor,
    dedupeKey: buildDedupeKey(category, subjectId, now, `${recipient.userId}:${channel}`),
  };
}

function draftsForRecipient(
  recipient: EngineInputs["recipients"][number],
  tenantId: string | null,
  category: NotificationCategory,
  title: string,
  body: string,
  subjectId: string,
  now: Date,
): NotificationDraft[] {
  const out: NotificationDraft[] = [];
  for (const channel of ["IN_APP", "EMAIL", "WHATSAPP"] as const) {
    const d = draftFor(recipient, tenantId, category, channel, title, body, subjectId, now);
    if (d) out.push(d);
  }
  return out;
}

/** Build all due drafts for one engine run. Pure: same inputs, same drafts.
 *  Categories (windows = NOTIFICATION_WINDOWS, CHOSEN DEFAULTS):
 *  - DUE_SOON: task due within 48h, not done → assignees.
 *  - OVERDUE: task past due, not done → assignees.
 *  - APPROVAL_WAITING: approval PENDING > 48h → client approvers are
 *    notified by the service separately; here: the task's assignees + AM.
 *  - CLIENT_WAITING: ticket WAITING_ON_CLIENT > 48h → client users.
 *  - TOKEN_EXPIRY: connection token inside a 14/7/3-day warning (D-03e)
 *    → Super Admin recipients (agency-level; tenant may be null).
 *  - INVOICE_DUE: invoice due within 3 days, unpaid → client billing users.
 *  - RENEWAL_DUE: contract ending in 30/14/7 days → client users + AM.
 *  Recipient routing inside each category is deliberately narrow: a draft
 *  goes to the people who can act on it, never to everyone. */
export function buildNotificationDrafts(input: EngineInputs): NotificationDraft[] {
  const { now } = input;
  const drafts: NotificationDraft[] = [];
  const reachable = input.recipients.filter((r) => r.active !== false);
  const teamRecipients = reachable.filter((r) => r.role !== "CLIENT");
  const clientRecipients = reachable.filter((r) => r.role === "CLIENT");

  for (const task of input.tasks) {
    if (task.status === "DONE" || task.status === "CANCELLED" || !task.dueDate) continue;
    const dueInMs = task.dueDate.getTime() - now.getTime();
    const assignees = teamRecipients.filter((r) => task.assigneeUserIds.includes(r.userId));
    if (dueInMs < 0) {
      for (const r of assignees) {
        drafts.push(...draftsForRecipient(r, task.tenantId, "OVERDUE", `Overdue: ${task.title}`, `Task "${task.title}" is past its deadline.`, `task-${task.id}`, now));
      }
    } else if (dueInMs <= NOTIFICATION_WINDOWS.dueSoonHours * 3_600_000) {
      for (const r of assignees) {
        drafts.push(...draftsForRecipient(r, task.tenantId, "DUE_SOON", `Due soon: ${task.title}`, `Task "${task.title}" is due within 48 hours.`, `task-${task.id}`, now));
      }
    }
  }

  for (const approval of input.approvals) {
    if (approval.status !== "PENDING") continue;
    if (now.getTime() - approval.createdAt.getTime() < NOTIFICATION_WINDOWS.approvalWaitingHours * 3_600_000) continue;
    // Narrow audience (D-24): when the service resolved who can act
    // (assigned AMs), only they are drafted — never every in-scope staffer.
    const audience = approval.notifiedUserIds
      ? teamRecipients.filter((r) => approval.notifiedUserIds!.includes(r.userId))
      : teamRecipients;
    for (const r of audience) {
      if (r.tenantScope !== null && !r.tenantScope.includes(approval.tenantId)) continue;
      drafts.push(...draftsForRecipient(r, approval.tenantId, "APPROVAL_WAITING", "Approval waiting over 48h", `An approval has waited more than 48 hours (file ${approval.fileId}).`, `approval-${approval.id}`, now));
    }
  }

  for (const ticket of input.waitingTickets) {
    if (ticket.status !== "WAITING_ON_CLIENT") continue;
    if (now.getTime() - ticket.updatedAt.getTime() < NOTIFICATION_WINDOWS.clientWaitingHours * 3_600_000) continue;
    for (const r of clientRecipients) {
      if (r.tenantScope !== null && !r.tenantScope.includes(ticket.tenantId)) continue;
      drafts.push(...draftsForRecipient(r, ticket.tenantId, "CLIENT_WAITING", `Waiting on you: ${ticket.title}`, `The agency is waiting on your response for "${ticket.title}".`, `ticket-${ticket.id}`, now));
    }
  }

  for (const conn of input.connections) {
    if (!conn.tokenExpiresAt) continue;
    if (conn.status && ["DISCONNECTED", "REVOKED", "DISABLED"].includes(conn.status)) continue;
    const daysLeft = (conn.tokenExpiresAt.getTime() - now.getTime()) / DAY_MS;
    if (!THRESHOLDS.tokenWarningDays.some((d) => Math.abs(daysLeft - d) < 1)) continue;
    for (const r of reachable.filter((x) => x.role === "SUPER_ADMIN")) {
      drafts.push(...draftsForRecipient(r, conn.tenantId, "TOKEN_EXPIRY", `Token expiring: ${conn.type}`, `The ${conn.type} token expires in about ${Math.round(daysLeft)} days.`, `conn-${conn.id}`, now));
    }
  }

  for (const invoice of input.invoices) {
    if (!["UNPAID", "ISSUED", "SENT", "PARTIALLY_PAID", "OVERDUE"].includes(invoice.status)) continue;
    const daysLeft = (invoice.dueDate.getTime() - now.getTime()) / DAY_MS;
    if (daysLeft > NOTIFICATION_WINDOWS.invoiceDueDays) continue; // overdue still reminds (dedupe = once/day)
    for (const r of clientRecipients) {
      if (!invoice.clientUserIds.includes(r.userId)) continue;
      drafts.push(...draftsForRecipient(r, invoice.tenantId, "INVOICE_DUE", `Invoice ${invoice.number} due soon`, `Invoice ${invoice.number} is due within 3 days.`, `invoice-${invoice.id}`, now));
    }
  }

  for (const contract of input.contracts) {
    const daysLeft = Math.round((contract.endDate.getTime() - now.getTime()) / DAY_MS);
    if (!NOTIFICATION_WINDOWS.renewalDueDays.includes(daysLeft as never)) continue;
    for (const r of clientRecipients) {
      if (!contract.clientUserIds.includes(r.userId)) continue;
      drafts.push(...draftsForRecipient(r, contract.tenantId, "RENEWAL_DUE", "Contract renewal due", `Your contract ends in ${daysLeft} days.`, `contract-${contract.id}`, now));
    }
  }

  return drafts;
}
