// apps/api/src/notifications/notifications.service.ts
// Notifications / reminders / automation (D-24/D-25 unified fabric):
//   - ONE recipient resolver (recipients.ts) feeds both the reminder
//     engine and the outbox processor — invoice/contract client users,
//     ticket assignees and approval AMs are resolved from real rows,
//     never hard-coded empty (the old INVOICE_DUE/RENEWAL_DUE dead end).
//   - Quiet hours are applied at draft time (notification-engine.ts):
//     outbound EMAIL/WHATSAPP scheduledFor = next delivery window;
//     IN_APP is the inbox record and is never deferred.
//   - Inbox: listInbox/markRead/unreadCount over IN_APP SENT rows,
//     actor-self scope, cursor-paginated (explicit hasMore/nextCursor —
//     no silent caps anywhere in this file; bulk reads page internally).
//   - Outbox processor: claims due OutboxEvents, converts them to
//     Notification rows (IN_APP SENT = visible in inbox; EMAIL/WHATSAPP
//     PENDING = setup-pending, NO provider is connected and nothing is
//     ever marked provider-sent), retry/backoff/dead-letter, stale
//     PROCESSING reclaim. Category enum has no PAYMENT_* value yet, so
//     payment events land in the INVOICE_DUE finance bucket with a
//     truthful title — schema-owner follow-up, not hidden.
//   - Scheduler: NotificationJobs cron. Multi-replica double-run is
//     dedupe-safe (unique dedupeKeys); leader election remains a
//     deployment concern (single replica until Valkey/worker lands).
// Cron work runs in withSystemScope (refuses on request path);
// preference/inbox writes are actor-self scope; unsent list agency scope.
import { ForbiddenException, Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { withAgencyScope, withActorScope, withSystemScope } from "../tenancy/tenant.prisma";
import { buildNotificationDrafts } from "./notification-engine";
import type { EngineInputs } from "./notification-engine";
import { NOTIFICATION_CATEGORIES, NOTIFICATION_CHANNELS } from "@agency-os/shared";
import type { NotificationCategory, NotificationChannel } from "@agency-os/shared";
import { assertNotPreviewMutation, getTenantContext } from "../tenancy/tenant-context";
import {
  isReachableUser, resolveClientRecipients, resolveStaffRecipients, tenantScopeOf,
  type ResolvableUser,
} from "./recipients";
import { nextDeliveryWindowStart, recordDeliveryFailure, type Audience } from "./routing";
import { PROVIDER_REVOKE_OUTBOX_EVENT } from "../connections/provider-revoke";

const PAGE = 500;

/** Page through ALL rows by id cursor — bounded page size, no silent cap. */
export async function paginateAll<T extends { id: string }>(
  fetchPage: (cursorId: string | undefined, take: number) => Promise<T[]>,
  pageSize = PAGE,
): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  for (;;) {
    const rows = await fetchPage(cursor, pageSize);
    out.push(...rows);
    if (rows.length < pageSize) return out;
    cursor = rows[rows.length - 1].id;
  }
}

type UserRow = ResolvableUser & {
  notificationPreferences: { category: never; channel: never; enabled: boolean }[];
};

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  async runEngine(now: Date = new Date()): Promise<{ drafted: number; skippedDuplicate: number }> {
    const data = await withSystemScope(async (tx) => {
      const page = <T extends { id: string }>(delegate: {
        findMany: (args: never) => Promise<T[]>;
      }, args: Record<string, unknown>) => paginateAll<T>((cursor, take) =>
        delegate.findMany({
          ...args, orderBy: { id: "asc" }, take,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        } as never));
      const [tasks, approvals, tickets, connections, invoices, contracts, users, tenants] =
        await Promise.all([
          page(tx.task as never, {
            where: { status: { notIn: ["DONE", "CANCELLED"] }, dueDate: { not: null } },
            include: { assignees: { select: { userId: true } } },
          }),
          page(tx.approval as never, { where: { status: "PENDING" } }),
          page(tx.ticket as never, { where: { status: "WAITING_ON_CLIENT" } }),
          page(tx.connection as never, { where: { tokenExpiresAt: { not: null } } }),
          page(tx.invoice as never, {
            where: { status: { in: ["UNPAID", "ISSUED", "SENT", "PARTIALLY_PAID", "OVERDUE"] } },
          }),
          page(tx.contract as never, {}),
          page(tx.user as never, {
            include: {
              notificationPreferences: true,
              clientAssignments: { where: { unassignedAt: null } },
            },
          }),
          page(tx.tenant as never, { select: { id: true, timezone: true } }),
        ]);
      return { tasks, approvals, tickets, connections, invoices, contracts, users, tenants };
    });
    const users = data.users as unknown as UserRow[];
    const tzByTenant = new Map(
      (data.tenants as unknown as { id: string; timezone: string }[])
        .map((t) => [t.id, t.timezone]),
    );
    const recipients: EngineInputs["recipients"] = users.map((u) => ({
      userId: u.id,
      tenantScope: tenantScopeOf(u),
      role: u.role,
      prefs: u.notificationPreferences as never,
      active: isReachableUser(u),
      timeZone: u.tenantId ? tzByTenant.get(u.tenantId) : undefined,
    }));
    const drafts = buildNotificationDrafts({
      now,
      tasks: (data.tasks as never[]).map((t: never) => {
        const task = t as { id: string; tenantId: string; title: string; dueDate: Date | null; status: string; assignees: { userId: string }[] };
        return { id: task.id, tenantId: task.tenantId, title: task.title, dueDate: task.dueDate, status: task.status, assigneeUserIds: task.assignees.map((a) => a.userId) };
      }),
      approvals: (data.approvals as never[]).map((a: never) => {
        const ap = a as { id: string; tenantId: string; fileId: string; status: string; createdAt: Date; decidedById?: string | null };
        return {
          ...ap,
          notifiedUserIds: resolveStaffRecipients(users, ap.tenantId, { accountManagersOnly: true }),
        };
      }),
      waitingTickets: (data.tickets as never[]).map((t: never) => {
        const ticket = t as { id: string; tenantId: string; title: string; status: string; updatedAt: Date; assigneeId?: string | null };
        return { ...ticket, assigneeUserIds: ticket.assigneeId ? [ticket.assigneeId] : [] };
      }),
      connections: data.connections as never,
      invoices: (data.invoices as never[]).map((i: never) => {
        const inv = i as { id: string; tenantId: string; number: string; dueDate: Date; status: string };
        return { ...inv, clientUserIds: resolveClientRecipients(users, inv.tenantId, { billing: true }) };
      }),
      contracts: (data.contracts as never[]).map((c: never) => {
        const con = c as { id: string; tenantId: string; endDate: Date };
        return { ...con, clientUserIds: resolveClientRecipients(users, con.tenantId, { billing: true }) };
      }),
      recipients,
    });
    let drafted = 0;
    let skippedDuplicate = 0;
    for (const d of drafts) {
      try {
        await withSystemScope((tx) => tx.notification.create({ data: { ...d, status: "PENDING" } }));
        drafted++;
      } catch (e) {
        if (String((e as Error).message).includes("dedupeKey")) skippedDuplicate++;
        else throw e;
      }
    }
    return { drafted, skippedDuplicate };
  }

  /** Mark due IN_APP drafts SENT (delivery IS the inbox write), in
   *  batches until drained — never a silent first-N cap. */
  async deliverInApp(now: Date = new Date()): Promise<number> {
    let total = 0;
    for (;;) {
      const batch = await withSystemScope(async (tx) => {
        const rows = await tx.notification.findMany({
          where: { channel: "IN_APP", status: "PENDING", scheduledFor: { lte: now } },
          select: { id: true }, orderBy: { id: "asc" }, take: PAGE,
        }) as { id: string }[];
        for (const n of rows) {
          await tx.notification.update({ where: { id: n.id }, data: { status: "SENT", sentAt: now } });
        }
        return rows.length;
      });
      total += batch;
      if (batch < PAGE) return total;
    }
  }

  // --- Inbox (actor-self) --------------------------------------------------
  async listInbox(opts: { cursor?: string; limit?: number; unreadOnly?: boolean } = {}) {
    const ctx = getTenantContext();
    const limit = opts.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
      throw new ForbiddenException("Inbox limit must be an integer 1..200 (paginate with cursor).");
    }
    const rows = await withActorScope({ userId: ctx.userId, role: ctx.role }, (tx) =>
      tx.notification.findMany({
        where: {
          userId: ctx.userId, channel: "IN_APP", status: "SENT",
          scheduledFor: { lte: new Date() },
          ...(opts.unreadOnly ? { readAt: null } : {}),
        },
        orderBy: [{ scheduledFor: "desc" }, { id: "desc" }],
        take: limit + 1,
        ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
      })) as { id: string }[];
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    return {
      rows: pageRows, hasMore,
      nextCursor: hasMore ? pageRows[pageRows.length - 1].id : null,
    };
  }

  async markInboxRead(id: string) {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    return withActorScope({ userId: ctx.userId, role: ctx.role }, async (tx) => {
      const updated = await tx.notification.updateMany({
        where: { id, userId: ctx.userId, channel: "IN_APP", readAt: null },
        data: { readAt: new Date() },
      });
      return { updated: updated.count };
    });
  }

  async unreadCount(): Promise<number> {
    const ctx = getTenantContext();
    return withActorScope({ userId: ctx.userId, role: ctx.role }, (tx) =>
      tx.notification.count({
        where: {
          userId: ctx.userId, channel: "IN_APP", status: "SENT",
          scheduledFor: { lte: new Date() }, readAt: null,
        },
      }));
  }

  // --- Outbox processor (D-25) ---------------------------------------------
  /** One pass over due outbox events. Converts each to Notification rows
   *  for resolved recipients; EMAIL/WHATSAPP stay PENDING setup-pending
   *  (no provider credentials — honest, visible in listUnsentOutbound).
   *  Unknown event types / zero recipients retry with backoff, then
   *  DEAD_LETTER with lastError — never silently dropped or faked. */
  async processOutboxDue(now: Date = new Date(), limit = 100): Promise<{
    processed: number; retried: number; deadLettered: number; notifications: number;
  }> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      throw new ForbiddenException("Outbox limit must be an integer 1..500.");
    }
    return withSystemScope(async (tx) => {
      // Reclaim stale PROCESSING (crashed worker): no heartbeat column in
      // schema, so availableAt doubles as the claim timestamp.
      await tx.outboxEvent.updateMany({
        where: { status: "PROCESSING", availableAt: { lt: new Date(now.getTime() - 15 * 60_000) } },
        data: { status: "FAILED", lastError: "Reclaimed stale PROCESSING claim" },
      });
      const events = await tx.outboxEvent.findMany({
        // R35-C: provider-revoke manual-action records are NOT
        // notifications; never claim/retry/dead-letter them here.
        // They stay PENDING until a manual-action closure path lands.
        where: {
          status: { in: ["PENDING", "FAILED"] }, availableAt: { lte: now },
          eventType: { not: PROVIDER_REVOKE_OUTBOX_EVENT },
        },
        orderBy: [{ availableAt: "asc" }, { id: "asc" }], take: limit,
      }) as unknown as {
        id: string; tenantId: string | null; aggregateType: string; aggregateId: string;
        eventType: string; payload: Record<string, unknown>; attempts: number;
      }[];
      const users = await paginateAll<UserRow>((cursor, take) =>
        tx.user.findMany({
          include: { notificationPreferences: true, clientAssignments: { where: { unassignedAt: null } } },
          orderBy: { id: "asc" }, take,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        }) as unknown as Promise<UserRow[]>);
      const result = { processed: 0, retried: 0, deadLettered: 0, notifications: 0 };
      for (const ev of events) {
        const claim = await tx.outboxEvent.updateMany({
          where: { id: ev.id, status: { in: ["PENDING", "FAILED"] } },
          data: { status: "PROCESSING", attempts: { increment: 1 }, availableAt: now },
        });
        if (claim.count !== 1) continue; // another worker won
        const mapped = mapOutboxEvent(ev.eventType);
        const recipientIds = mapped && ev.tenantId
          ? [...new Set([
            ...resolveStaffRecipients(users, ev.tenantId),
            ...(mapped.client ? resolveClientRecipients(users, ev.tenantId, { billing: mapped.billing }) : []),
          ])]
          : mapped ? resolveStaffRecipients(users, null) : [];
        if (!mapped || recipientIds.length === 0) {
          const failure = recordDeliveryFailure(ev.attempts + 1, now);
          await tx.outboxEvent.updateMany({
            where: { id: ev.id, status: "PROCESSING" },
            data: failure.status === "DEAD_LETTER"
              ? { status: "DEAD_LETTER", processedAt: now, lastError: mapped ? "No reachable recipients resolved" : `No notification mapping for ${ev.eventType}` }
              : { status: "FAILED", availableAt: failure.nextAttemptAt ?? now, lastError: mapped ? "No reachable recipients resolved" : `No notification mapping for ${ev.eventType}` },
          });
          if (failure.status === "DEAD_LETTER") result.deadLettered++; else result.retried++;
          continue;
        }
        for (const userId of recipientIds) {
          const user = users.find((u) => u.id === userId);
          const audience = (user && ["SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT"].includes(user.role)
            ? user.role : "TEAM") as Audience;
          for (const channel of ["IN_APP", "EMAIL", "WHATSAPP"] as const) {
            const created = await tx.notification.createMany({
              data: [{
                userId, tenantId: ev.tenantId, category: mapped.category, channel,
                title: mapped.title, body: mapped.body(ev),
                status: channel === "IN_APP" ? "SENT" : "PENDING",
                scheduledFor: channel === "IN_APP" ? now : nextDeliveryWindowStart(audience, now),
                sentAt: channel === "IN_APP" ? now : null,
                failureReason: channel === "IN_APP" ? null : "SETUP_PENDING: no email/WhatsApp provider connected",
                dedupeKey: `outbox:${ev.id}:${userId}:${channel}`,
                subjectType: ev.aggregateType, subjectId: ev.aggregateId,
              }],
              skipDuplicates: true,
            });
            result.notifications += created.count;
          }
        }
        await tx.outboxEvent.updateMany({
          where: { id: ev.id, status: "PROCESSING" },
          data: { status: "DELIVERED", processedAt: now, lastError: null },
        });
        result.processed++;
      }
      return result;
    });
  }

  async setPreference(userId: string, category: string, channel: NotificationChannel, enabled: boolean) {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    if (userId !== ctx.userId) throw new ForbiddenException("Preferences can only be changed for yourself.");
    if (!(NOTIFICATION_CATEGORIES as readonly string[]).includes(category)) {
      throw new ForbiddenException("Unknown notification category.");
    }
    if (!(NOTIFICATION_CHANNELS as readonly string[]).includes(channel) || typeof enabled !== "boolean") {
      throw new ForbiddenException("Invalid notification preference.");
    }
    return withActorScope({ userId: ctx.userId, role: ctx.role }, (tx) => tx.notificationPreference.upsert({
      where: { userId_category_channel: { userId, category: category as never, channel } },
      update: { enabled },
      create: { userId, category: category as never, channel, enabled },
    }));
  }

  /** ALL pending outbound drafts (setup-pending honesty list), paged
   *  internally — the old take:100 silently truncated this list. */
  async listUnsentOutbound() {
    const ctx = getTenantContext();
    if (ctx.role !== "SUPER_ADMIN" && ctx.role !== "ADMIN") {
      throw new ForbiddenException("Unsent outbound list is Super Admin / Admin only.");
    }
    const admin = ctx.role === "ADMIN";
    return withAgencyScope((tx) => paginateAll((cursor, take) =>
      tx.notification.findMany({
        where: admin
          ? {
            channel: { in: ["EMAIL", "WHATSAPP"] }, status: "PENDING",
            category: { notIn: ["INVOICE_DUE", "TOKEN_EXPIRY", "RENEWAL_DUE", "SECURITY_ALERT"] },
          }
          : { channel: { in: ["EMAIL", "WHATSAPP"] }, status: "PENDING" },
        ...(admin
          ? { select: { id: true, category: true, channel: true, status: true, scheduledFor: true, tenantId: true } }
          : {}),
        orderBy: { id: "asc" }, take,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }) as Promise<{ id: string }[]>));
  }
}

function mapOutboxEvent(eventType: string): {
  category: NotificationCategory; title: string;
  body: (ev: { aggregateId: string; payload: Record<string, unknown> }) => string;
  client: boolean; billing?: boolean;
} | null {
  switch (eventType) {
    case "PAYMENT_CAPTURED":
      return {
        category: "INVOICE_DUE", title: "Payment received", client: true, billing: true,
        body: (ev) => `Payment of ${String(ev.payload.amountPaise ?? "?")} paise was captured for invoice ${ev.aggregateId}.`,
      };
    case "PAYMENT_REFUNDED":
      return {
        category: "INVOICE_DUE", title: "Payment refunded", client: true, billing: true,
        body: (ev) => `A refund of ${String(ev.payload.amountPaise ?? "?")} paise was recorded for invoice ${ev.aggregateId}.`,
      };
    case "APPROVAL_REQUESTED":
      return {
        category: "APPROVAL_WAITING", title: "Approval requested", client: true,
        body: (ev) => `An approval is waiting on ${ev.aggregateId}.`,
      };
    case "APPROVAL_DECIDED":
      return {
        category: "APPROVAL_WAITING", title: "Approval decided", client: false,
        body: (ev) => `Approval ${ev.aggregateId} was decided.`,
      };
    default:
      return null;
  }
}

/** Cron jobs. Schedules are CHOSEN DEFAULTS (founder elaboration). */
@Injectable()
export class NotificationJobs {
  private readonly logger = new Logger(NotificationJobs.name);
  constructor(private readonly notifications: NotificationsService) {}

  @Cron("*/15 * * * *")
  async runDueChecks() {
    const result = await this.notifications.runEngine(new Date());
    await this.notifications.deliverInApp(new Date());
    const outbox = await this.notifications.processOutboxDue(new Date());
    this.logger.log(`Notification due-checks: drafted=${result.drafted} duplicates=${result.skippedDuplicate} outboxProcessed=${outbox.processed}`);
  }

  /** Daily 08:00 IST (02:30 UTC): token-expiry, invoice-due, renewal-due. */
  @Cron("30 2 * * *")
  async runDailyChecks() {
    const result = await this.notifications.runEngine(new Date());
    this.logger.log(`Notification daily checks: drafted=${result.drafted} duplicates=${result.skippedDuplicate}`);
  }
}
