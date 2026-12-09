// apps/api/src/comms/threads.service.ts
// In-OS communication threads (founder elaboration). One thread per
// client / task / project, tenant-scoped, participant-gated. WhatsApp
// messages land in the same thread via the channel adapter (stub —
// NOT_CONNECTED until F-120 migration + vault credentials).
// Every query runs in an explicit RLS scope: withScopedTx(tenantId)
// (agency for SA/Admin/Auditor, tenant for staff/client) or, for the
// WhatsApp mapping lookup with no request actor, withSystemScope.
// Raw prisma calls with no GUCs are banned here. The isolation rules
// live in thread-scope.ts and are tested there.
import { Injectable, ForbiddenException } from "@nestjs/common";
import { withScopedTx, withSystemScope } from "../tenancy/tenant.prisma";
import type { Prisma } from "@agency-os/db";
import { assertNotPreviewMutation, assertTenantAccess, getTenantContext, hasTenantContext } from "../tenancy/tenant-context";
import { AuditService } from "../audit/audit.service";
import { assertThreadAccess, assertThreadScopeBelongsToTenant } from "./thread-scope";
import type { ThreadScope } from "@agency-os/shared";
import { identifiableDataProblems } from "../craft/identifiable-data";

@Injectable()
export class ThreadsService {
  constructor(private readonly audit: AuditService) {}

  /** Create a thread. The scope row's tenant must equal the thread's
   *  tenant — a cross-client thread cannot be created (asserted in the
   *  pure module). Creator + task/project assignees become participants. */
  async createThread(opts: { tenantId: string; scopeType: ThreadScope; scopeId: string; title: string; participantUserIds?: string[] }) {
    assertNotPreviewMutation();
    // C-16 remainder: thread free text is aggregate-only.
    const titleProblems = identifiableDataProblems({ title: opts.title ?? "" });
    if (titleProblems.length) throw new ForbiddenException(titleProblems.join("; "));
    const ctx = getTenantContext();
    assertTenantAccess(opts.tenantId);
    const thread = await withScopedTx(opts.tenantId, async (tx) => {
      let scopeTenantId: string | null;
      if (opts.scopeType === "TASK") {
        const task = await tx.task.findUnique({ where: { id: opts.scopeId } });
        scopeTenantId = task?.tenantId ?? null;
      } else if (opts.scopeType === "PROJECT") {
        const project = await tx.project.findUnique({ where: { id: opts.scopeId } });
        scopeTenantId = project?.tenantId ?? null;
      } else {
        scopeTenantId = opts.scopeId === opts.tenantId ? opts.tenantId : null;
      }
      assertThreadScopeBelongsToTenant({ scopeType: opts.scopeType, scopeTenantId, threadTenantId: opts.tenantId });
      await this.assertParticipantsValid(tx, opts.tenantId, opts.participantUserIds ?? []);
      const created = await tx.thread.create({
        data: {
          tenantId: opts.tenantId,
          scopeType: opts.scopeType,
          scopeId: opts.scopeId,
          title: opts.title,
          createdById: ctx.userId,
          participants: {
            create: [...new Set([ctx.userId, ...(opts.participantUserIds ?? [])])].map((userId) => ({ userId })),
          },
        },
      });
      await this.audit.logInTx(tx, "THREAD_CREATED", { tenantId: opts.tenantId, targetType: "Thread", targetId: created.id, detail: { scopeType: opts.scopeType, scopeId: opts.scopeId } });
      return created;
    });
    return thread;
  }

  /** Read a thread's messages. Participant + tenant checks apply. */
  async listMessages(threadId: string) {
    const ctx = getTenantContext();
    return this.withThreadScope(threadId, async (tx, thread) => {
      assertThreadAccess({
        memberId: ctx.userId,
        role: ctx.role as never,
        accessibleTenantIds: ctx.accessibleTenantIds,
        thread: { ...thread, participantUserIds: thread.participants.map((p) => p.userId) },
      });
      return tx.threadMessage.findMany({ where: { threadId: thread.id }, orderBy: { createdAt: "asc" }, take: 200 });
    });
  }

  /** Post an in-OS message. WhatsApp-originated messages go through the
   *  channel adapter instead (postWhatsAppMessage) so the mapping rule runs. */
  async postMessage(threadId: string, body: string) {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    if (!body.trim()) throw new ForbiddenException("A message needs a body.");
    const bodyProblems = identifiableDataProblems({ body });
    if (bodyProblems.length) throw new ForbiddenException(bodyProblems.join("; "));
    const { message } = await this.withThreadScope(threadId, async (tx, threadRow) => {
      assertThreadAccess({
        memberId: ctx.userId,
        role: ctx.role as never,
        accessibleTenantIds: ctx.accessibleTenantIds,
        thread: { ...threadRow, participantUserIds: threadRow.participants.map((p) => p.userId) },
      });
      const created = await tx.threadMessage.create({
        data: { threadId: threadRow.id, authorId: ctx.userId, body, channel: "IN_OS" },
      });
      await this.audit.logInTx(tx, "THREAD_MESSAGE_POSTED", { tenantId: threadRow.tenantId, targetType: "Thread", targetId: threadRow.id, detail: { messageId: created.id, channel: "IN_OS" } });
      return { thread: threadRow, message: created };
    });
    return message;
  }

  /** WhatsApp writeback entry point (called by the webhook receiver in
   *  Phase 6). Resolves the tenant from the Connection mapping FIRST —
   *  unknown/ambiguous mapping is refused before any row is written. STUB:
   *  the adapter throws NOT_CONNECTED until WhatsApp is connected; this
   *  method exists so the receiver has a wired call site. */
  async postWhatsAppMessage(opts: { externalAccountId: string; externalMessageId: string; body: string; senderUserId: string }) {
    const waProblems = identifiableDataProblems({ body: opts.body ?? "" });
    if (waProblems.length) throw new ForbiddenException(waProblems.join("; "));
    // Request-path callers are preview-bound; the webhook receiver has no
    // tenant context and runs the mapping lookup in system scope (the
    // Connection table is SA-only at the DB layer).
    if (hasTenantContext()) assertNotPreviewMutation();
    const { resolveWhatsAppTenant, isDuplicateInbound, handleWhatsAppInbound } = await import("./whatsapp-channel");
    // The adapter refuses (NOT_CONNECTED) until WhatsApp is live. When it
    // is live, the receiver calls this method AFTER the adapter accepts the
    // payload; the mapping + dedupe checks below are the writeback guards.
    await handleWhatsAppInbound({ externalAccountId: opts.externalAccountId });
    const lookup = async (tx: Prisma.TransactionClient) => {
      const mappings = await tx.connection.findMany({ where: { type: "WHATSAPP" }, select: { externalAccountId: true, tenantId: true } });
      const tenantId = resolveWhatsAppTenant(
        (mappings as { externalAccountId: string | null; tenantId: string | null }[]).map((m) => ({ externalAccountId: m.externalAccountId ?? "", tenantId: m.tenantId ?? "" })),
        opts.externalAccountId,
      );
      const seen = await tx.threadMessage.findMany({
        where: { thread: { tenantId }, externalMessageId: { not: null } },
        select: { externalMessageId: true },
      });
      if (isDuplicateInbound((seen as { externalMessageId: string | null }[]).map((s) => s.externalMessageId as string), opts.externalMessageId)) return { duplicate: true as const };
      return { tenantId, duplicate: false as const };
    };
    return hasTenantContext() ? withScopedTx(null, lookup) : withSystemScope(lookup);
  }

  /** Every participant must exist, be active, and belong to this thread's
   *  world: CLIENT/VENDOR only from the thread's own tenant; AM/TEAM only
   *  with a live client assignment; AUDITOR never; SA/ADMIN agency-wide.
   *  NOTE (DB residual): User_select admits self / own-tenant contacts /
   *  agency-wide only, so a non-agency creator cannot see staff (tenantId
   *  NULL) participant rows in tenant scope and this fails closed for
   *  them until a staff-directory read policy lands (schema/RLS owned
   *  elsewhere). SA/Admin agency scope is unaffected. */
  private async assertParticipantsValid(tx: Prisma.TransactionClient, tenantId: string, participantUserIds: string[]): Promise<void> {
    const ids = [...new Set(participantUserIds)];
    if (ids.length === 0) return;
    const users = await tx.user.findMany({ where: { id: { in: ids } } });
    if ((users as unknown[]).length !== ids.length) throw new ForbiddenException("Unknown thread participant.");
    for (const u of users as { id: string; role: string; tenantId: string | null; isActive: boolean }[]) {
      if (!u.isActive) throw new ForbiddenException("Inactive users cannot join threads.");
      if (u.role === "AUDITOR") throw new ForbiddenException("Auditors do not join threads.");
      if ((u.role === "CLIENT" || u.role === "VENDOR") && u.tenantId !== tenantId) {
        throw new ForbiddenException("Thread participants must belong to the thread's client.");
      }
      if (u.role === "ACCOUNT_MANAGER" || u.role === "TEAM") {
        const assigned = await tx.clientAssignment.findFirst({
          where: { userId: u.id, tenantId, unassignedAt: null }, select: { id: true },
        });
        if (!assigned) throw new ForbiddenException("Thread participants must be assigned to the thread's client.");
      }
    }
  }

  /** Run fn in the scope that can see this thread. A thread id alone
   *  carries no tenant: agency roles use agency scope; staff/client probe
   *  ONLY their accessible tenants, one tenant-scoped tx each (the RLS
   *  tenant GUC is single-tenant by design). Not found in any accessible
   *  scope = "Unknown thread", never a cross-tenant peek. */
  private async withThreadScope<T>(
    threadId: string,
    fn: (tx: Prisma.TransactionClient, thread: { id: string; tenantId: string; scopeType: ThreadScope; scopeId: string; participants: { userId: string }[] }) => Promise<T>,
  ): Promise<T> {
    const ctx = getTenantContext();
    const candidates: (string | null)[] = ctx.accessibleTenantIds === null ? [null] : ctx.accessibleTenantIds;
    for (const candidate of candidates) {
      const result = await withScopedTx(candidate, async (tx) => {
        const thread = await tx.thread.findUnique({
          where: { id: threadId },
          include: { participants: { select: { userId: true } } },
        });
        if (!thread) return null;
        return { value: await fn(tx, thread) };
      });
      if (result) return result.value;
    }
    throw new ForbiddenException("Unknown thread.");
  }
}
