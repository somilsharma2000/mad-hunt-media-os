// apps/api/src/ops/ops.controller.ts
// Operations routes: assignments, threads, notifications, vault.
// Roles declared per route; global KeycloakGuard enforces auth.
// R25: every body DTO-validated (unknown/wrong-type = 400 taxonomy,
// never downstream 500); thread creation pre-checks tenant scope via
// the single authz decision point (services re-check regardless).
import { Controller, Get, Post, Param, Body, Query, HttpException } from "@nestjs/common";
import { Roles } from "../auth/roles.decorator";
import { AssignmentsService } from "../assignments/assignments.service";
import { ThreadsService } from "../comms/threads.service";
import { NotificationsService } from "../notifications/notifications.service";
import { VaultService } from "../vault/vault.service";
import type { ThreadScope } from "@agency-os/shared";
import { RevocationService } from "../auth/revocation.service";
import { assertAuthz } from "../domain/authz";
import { optString, reqString, validateDto, type DtoSpec } from "../domain/dto-validation";
import { DomainError } from "../domain/errors";
import { getTenantContext } from "../tenancy/tenant-context";
import { processAlertEmitter } from "../common/observability/alert-emitter";
import { buildOpsAlertStatus } from "./ops-status";

@Controller()
export class OpsController {
  constructor(
    private readonly assignments: AssignmentsService,
    private readonly threads: ThreadsService,
    private readonly notifications: NotificationsService,
    private readonly vault: VaultService,
    private readonly revocation: RevocationService,
  ) {}

  private v<T>(body: unknown, spec: DtoSpec): T {
    try { return validateDto<T>(body, spec); } catch (e) {
      if (e instanceof DomainError) throw new HttpException(e.toJSON(), e.httpStatus);
      throw e;
    }
  }

  // --- Assignments (Super Admin only) --------------------------------------

  @Post("admin/assignments/client")
  @Roles("SUPER_ADMIN")
  async assignClient(@Body() raw: unknown) {
    const body = this.v<{ userId: string; tenantId: string; reason: string; kind?: "ACCOUNT_MANAGER" | "TEAM" }>(raw, {
      userId: reqString(), tenantId: reqString(), reason: reqString(1000),
      kind: { kind: "string", enum: ["ACCOUNT_MANAGER", "TEAM"] },
    });
    return this.assignments.assignMemberToClient(body);
  }

  @Post("admin/assignments/client/reassign")
  @Roles("SUPER_ADMIN")
  async reassignClient(@Body() raw: unknown) {
    const body = this.v<{ fromUserId: string; toUserId: string; tenantId: string; handoverNote: string; kind?: "ACCOUNT_MANAGER" | "TEAM" }>(raw, {
      fromUserId: reqString(), toUserId: reqString(), tenantId: reqString(),
      handoverNote: reqString(2000),
      kind: { kind: "string", enum: ["ACCOUNT_MANAGER", "TEAM"] },
    });
    return this.assignments.reassignClient(body);
  }

  @Post("admin/assignments/client/unassign")
  @Roles("SUPER_ADMIN")
  async unassignClient(@Body() raw: unknown) {
    const body = this.v<{ userId: string; tenantId: string; handoverNote: string }>(raw, {
      userId: reqString(), tenantId: reqString(), handoverNote: reqString(2000),
    });
    return this.assignments.unassignMemberFromClient(body);
  }

  @Post("admin/assignments/task")
  @Roles("SUPER_ADMIN")
  async assignTask(@Body() raw: unknown) {
    const body = this.v<{ taskId: string; userId: string; dueDate?: string; priority?: string }>(raw, {
      taskId: reqString(), userId: reqString(),
      dueDate: optString(100), priority: optString(50),
    });
    return this.assignments.assignTask({ ...body, dueDate: body.dueDate ? new Date(body.dueDate) : null });
  }

  @Post("admin/assignments/task/reassign")
  @Roles("SUPER_ADMIN")
  async reassignTask(@Body() raw: unknown) {
    const body = this.v<{ taskId: string; fromUserId: string; toUserId: string; handoverNote: string; dueDate?: string; priority?: string }>(raw, {
      taskId: reqString(), fromUserId: reqString(), toUserId: reqString(),
      handoverNote: reqString(2000), dueDate: optString(100), priority: optString(50),
    });
    return this.assignments.reassignTask({ ...body, dueDate: body.dueDate ? new Date(body.dueDate) : null });
  }

  @Get("admin/assignments/history")
  @Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER")
  async assignmentHistory(@Query("tenantId") tenantId?: string, @Query("taskId") taskId?: string) {
    return this.assignments.listHistory({ tenantId, taskId });
  }

  @Post("admin/members/:id/revoke-sessions")
  @Roles("SUPER_ADMIN")
  async revokeSessions(@Param("id") id: string, @Body() raw: unknown) {
    const body = this.v<{ reason: string; sessionId?: string }>(raw, {
      reason: reqString(1000), sessionId: optString(),
    });
    if (body.sessionId) {
      return this.revocation.revokeSession({ userId: id, sessionId: body.sessionId, reason: body.reason });
    }
    return this.revocation.revokeAllSessions(id, body.reason);
  }

  // --- Ops alert/backup status (Super Admin only, R44-F) -------------------
  // Process-scoped API alert states + operator-reported backup/restore
  // slot honesty. No web caller yet: declared disabled-with-reason in
  // scripts/r26-route-accounting.json (production BLOCK).

  @Get("admin/ops/alerts")
  @Roles("SUPER_ADMIN")
  async opsAlerts() {
    return buildOpsAlertStatus(processAlertEmitter());
  }

  // --- Threads --------------------------------------------------------------

  @Post("threads")
  @Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT")
  async createThread(@Body() raw: unknown) {
    const body = this.v<{ tenantId: string; scopeType: ThreadScope; scopeId: string; title: string; participantUserIds?: string[] }>(raw, {
      tenantId: reqString(), scopeType: reqString(50), scopeId: reqString(),
      title: reqString(), participantUserIds: { kind: "stringArray" },
    });
    const c = getTenantContext();
    try {
      assertAuthz({
        id: c.userId, role: c.role, tenantId: c.tenantId,
        accessibleTenantIds: c.accessibleTenantIds,
        contactType: c.contactType ?? null, isActive: c.isActive,
      }, "tenant:read", body.tenantId);
    } catch (e) {
      if (e instanceof DomainError) throw new HttpException(e.toJSON(), e.httpStatus);
      throw e;
    }
    return this.threads.createThread(body);
  }

  @Get("threads/:id/messages")
  @Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT")
  async listMessages(@Param("id") id: string) {
    return this.threads.listMessages(id);
  }

  @Post("threads/:id/messages")
  @Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT")
  async postMessage(@Param("id") id: string, @Body() raw: unknown) {
    const body = this.v<{ body: string }>(raw, { body: reqString(10000) });
    return this.threads.postMessage(id, body.body);
  }

  // --- Notifications ---------------------------------------------------------

  @Post("notifications/preferences")
  @Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT")
  async setPreference(@Body() raw: unknown) {
    const body = this.v<{ userId: string; category: string; channel: "IN_APP" | "EMAIL" | "WHATSAPP"; enabled: boolean }>(raw, {
      userId: reqString(), category: reqString(100),
      channel: { kind: "string", required: true, enum: ["IN_APP", "EMAIL", "WHATSAPP"] },
      enabled: { kind: "boolean", required: true },
    });
    return this.notifications.setPreference(body.userId, body.category, body.channel, body.enabled);
  }

  @Get("admin/notifications/unsent")
  @Roles("SUPER_ADMIN", "ADMIN")
  async listUnsent() {
    return this.notifications.listUnsentOutbound();
  }

  // R39-B: inbox service (listInbox/markInboxRead/unreadCount, actor-self
  // scoped) existed with no route — IN_APP alerts (incl. break-glass)
  // were written but unreachable over HTTP. Query params are validated
  // here; the service re-checks limit and scopes every row to the actor.
  @Get("notifications/inbox")
  @Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT")
  async listInbox(
    @Query("cursor") cursor?: string,
    @Query("limit") limit?: string,
    @Query("unreadOnly") unreadOnly?: string,
  ) {
    if (cursor !== undefined && (typeof cursor !== "string" || !cursor || cursor.length > 200)) {
      throw new HttpException({ code: "VALIDATION", message: "cursor must be a non-empty string." }, 400);
    }
    let parsedLimit: number | undefined;
    if (limit !== undefined) {
      parsedLimit = Number(limit);
      if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 200) {
        throw new HttpException({ code: "VALIDATION", message: "limit must be an integer 1..200." }, 400);
      }
    }
    if (unreadOnly !== undefined && unreadOnly !== "true" && unreadOnly !== "false") {
      throw new HttpException({ code: "VALIDATION", message: "unreadOnly must be true or false." }, 400);
    }
    return this.notifications.listInbox({
      cursor, limit: parsedLimit, unreadOnly: unreadOnly === "true",
    });
  }

  @Get("notifications/inbox/unread-count")
  @Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT")
  async inboxUnreadCount() {
    return { unread: await this.notifications.unreadCount() };
  }

  @Post("notifications/inbox/:id/read")
  @Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT")
  async markInboxRead(@Param("id") id: string) {
    // Actor-self + preview-mutation guard live in the service; a foreign
    // or already-read id updates 0 rows (no existence leak).
    return this.notifications.markInboxRead(id);
  }

  // --- Vault -----------------------------------------------------------------

  @Post("vault/documents")
  @Roles("SUPER_ADMIN", "ADMIN")
  async createDocument(@Body() raw: unknown) {
    const body = this.v<{ tenantId: string; type: string; title: string }>(raw, {
      tenantId: reqString(), type: reqString(100), title: reqString(),
    });
    return this.vault.createDocument({ ...body, type: body.type as never });
  }

  @Post("vault/documents/:id/versions")
  @Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM")
  async uploadVersion(@Param("id") id: string, @Body() raw: unknown) {
    const body = this.v<{ note?: string }>(raw ?? {}, { note: optString(2000) });
    return this.vault.uploadVersion(id, body.note);
  }

  @Get("vault/documents/:id/versions/:version")
  @Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT", "AUDITOR")
  async readVersion(@Param("id") id: string, @Param("version") version: string) {
    return this.vault.readVersion(id, Number(version));
  }

  @Post("vault/documents/:id/access")
  @Roles("SUPER_ADMIN")
  async grantAccess(@Param("id") id: string, @Body() raw: unknown) {
    const body = this.v<{ userId: string; reason: string; expiresAt?: string }>(raw, {
      userId: reqString(), reason: reqString(1000), expiresAt: optString(100),
    });
    return this.vault.grantAccess(id, body.userId, body.reason, body.expiresAt ? new Date(body.expiresAt) : null);
  }

  @Post("vault/access/:accessId/revoke")
  @Roles("SUPER_ADMIN")
  async revokeAccess(@Param("accessId") accessId: string, @Body() raw: unknown) {
    const body = this.v<{ revokeReason: string }>(raw, { revokeReason: reqString(1000) });
    return this.vault.revokeAccess(accessId, body.revokeReason);
  }

  @Post("vault/documents/:id/esign")
  @Roles("SUPER_ADMIN")
  async requestEsign(@Param("id") id: string, @Body() raw: unknown) {
    const body = this.v<{ version: number; signerUserId: string; signerEmail: string }>(raw, {
      version: { kind: "number", required: true, integer: true, min: 0 },
      signerUserId: reqString(), signerEmail: reqString(320),
    });
    return this.vault.requestEsign(id, body.version, body.signerUserId, body.signerEmail);
  }
}
