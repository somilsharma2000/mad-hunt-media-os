// HTTP layer over the canonical DB domain surface, behind the global
// Keycloak guard. Actor identity comes ONLY from the guard-installed
// tenant context — never from a caller-supplied header/body.
// Preview-as-member is read-only: every mutating route refuses inside
// a preview. R26 one-truth completion: EVERY route is served by
// CanonicalDomainService (DB rows, same truth as /workflows/*) or
// fails closed NOT_CONNECTED where schema/DTO cannot represent the
// operation without invention. There is NO in-memory/seed fallback:
// without the canonical provider every route is 503. The legacy
// DomainService constructor parameter is accepted (test-harness
// compatibility) and deliberately never used at runtime.
import { Body, Controller, Get, HttpException, Inject, Optional, Param, Patch, Post } from "@nestjs/common";
import { Roles } from "../auth/roles.decorator";
import { assertNotPreviewMutation, getTenantContext } from "../tenancy/tenant-context";
import { CanonicalDomainService, type CanonicalActor } from "./canonical-domain.service";
import { DomainService } from "./domain.service";
import { idempotencyKey, optString, reqString, validateDto, type DtoSpec } from "./dto-validation";
import { DomainError, mapInfraError } from "./errors";

const IK = { idempotencyKey };
const ONLY_IK: DtoSpec = { ...IK };
const transition = (states: readonly string[], extra: DtoSpec = {}): DtoSpec => ({
  to: { kind: "string", required: true, enum: states }, ...IK, ...extra,
});

@Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT")
@Controller("domain")
export class DomainController {
  constructor(
    @Optional() @Inject(DomainService)
    _legacyDomain?: DomainService,
    @Optional() @Inject(CanonicalDomainService)
    private readonly canonical?: CanonicalDomainService,
  ) {}
  private svc(): CanonicalDomainService {
    if (!this.canonical)
      throw new DomainError("unavailable",
        "Canonical DB surface not wired — no seed/in-memory fallback", "NOT_CONNECTED");
    return this.canonical;
  }
  private actor(): CanonicalActor {
    const c = getTenantContext();
    return {
      id: c.userId, role: c.role, tenantId: c.tenantId,
      accessibleTenantIds: c.accessibleTenantIds,
      assignedTenantIds: c.assignedTenantIds,
      contactType: c.contactType ?? null, isActive: c.isActive,
      // Guard-loaded power grants (never widen scope/money, authz.ts).
      powerGrants: (c as { grants?: CanonicalActor["powerGrants"] }).grants,
    };
  }
  private async run<T>(fn: () => T | Promise<T>): Promise<T> {
    try { return await fn(); } catch (e) {
      const mapped = mapInfraError(e);
      if (mapped instanceof DomainError)
        throw new HttpException(mapped.toJSON(), mapped.httpStatus);
      throw mapped;
    }
  }
  private write<T>(fn: () => T | Promise<T>): Promise<T> {
    assertNotPreviewMutation();
    return this.run(fn);
  }
  private body<T>(b: unknown, spec: DtoSpec, allowEmpty = false): T {
    assertNotPreviewMutation(); // preview refusal precedes DTO errors
    try { return validateDto<T>(b, spec, { allowEmpty }); } catch (e) {
      if (e instanceof DomainError) throw new HttpException(e.toJSON(), e.httpStatus);
      throw e;
    }
  }

  // Users / grants / assignments (canonical DB; writes that belong
  // to the auth/member surface fail closed NOT_CONNECTED)
  @Get("users") listUsers() { return this.run(() => this.svc().listUsers(this.actor())); }
  // POST /domain/users RETIRED R28-B: always NOT_CONNECTED duplicate of
  // POST /admin/members (canonical member creation + identity invite).
  @Get("grants") listGrants() { return this.run(() => this.svc().listGrants(this.actor())); }
  // POST /domain/grants + /grants/:id/revoke RETIRED R28-B: service
  // already refused them as a retired duplicate (legacy permission
  // strings); canonical writes are /admin/members/:id/power-grants.
  // GET /domain/grants (own-grants read projection) stays.
  @Post("assignments") assignUser(@Body() b: unknown) {
    const dto = this.body(b, {
      userId: reqString(), clientId: reqString(),
      kind: { kind: "string", required: true, enum: ["AM", "TEAM"] }, ...IK,
    });
    return this.write(() => this.svc().assignUserToClient(this.actor(), dto as never));
  }
  @Get("workload/:userId") workload(@Param("userId") userId: string) {
    return this.run(() => this.svc().getWorkload(this.actor(), userId));
  }

  // Clients / home — canonical DB truth when provided (runtime always).
  @Get("clients") listClients() {
    return this.run(() => this.svc().listClients(this.actor()));
  }
  @Get("home/summary") homeSummary() {
    return this.run(() => this.svc().getHomeSummary(this.actor()));
  }
  @Post("clients/roster-seed") seedRoster(@Body() b: unknown) {
    this.body(b, {}, true);
    return this.write(() => {
      return this.svc().seedRosterTenants(this.actor());
    });
  }
  @Get("clients/:id") getClient(@Param("id") id: string) {
    return this.run(() => this.svc().getClient(this.actor(), id));
  }
  @Get("clients/:id/money") getClientMoney(@Param("id") id: string) {
    return this.run(() => this.svc().getClientMoney(this.actor(), id));
  }
  @Post("clients") createClient(@Body() b: unknown) {
    const dto = this.body<{ name: string; retainerAmount?: number; currency?: string; idempotencyKey?: string }>(b, {
      name: reqString(), retainerAmount: { kind: "number", min: 0 },
      currency: optString(10), ...IK,
    });
    return this.write(() => this.svc().createClient(this.actor(), dto));
  }
  @Patch("clients/:id/transition") transitionClient(@Param("id") id: string, @Body() b: unknown) {
    const dto = this.body<{ to: never; idempotencyKey?: string; churnReason?: string; churnNote?: string }>(b, transition(
      ["SETUP_PENDING", "ONBOARDING", "ACTIVE", "PAUSED", "OFFBOARDING", "ARCHIVED", "CHURNED"],
      { churnReason: optString(50), churnNote: optString(2000) }));
    return this.write(() => this.svc().transitionClient(this.actor(), id, dto.to, dto));
  }

  @Get("leads") listLeads() { return this.run(() => this.svc().listLeads(this.actor())); }
  @Post("leads") createLead(@Body() b: unknown) {
    const dto = this.body(b, {
      name: reqString(), company: optString(), ownerId: optString(),
      estimatedValue: { kind: "number", min: 0 },
      source: optString(200), niche: optString(100), ...IK,
    });
    return this.write(() => this.svc().createLead(this.actor(), dto as never));
  }
  @Patch("leads/:id/transition") transitionLead(@Param("id") id: string, @Body() b: unknown) {
    const dto = this.body<{ to: never; idempotencyKey?: string }>(b, transition(
      ["NEW", "CONTACTED", "QUALIFIED", "PROPOSAL", "WON", "LOST"]));
    return this.write(() => this.svc().transitionLead(this.actor(), id, dto.to));
  }

  @Get("projects") listProjects() { return this.run(() => this.svc().listProjects(this.actor())); }
  @Post("projects") createProject(@Body() b: unknown) {
    const dto = this.body(b, { clientId: reqString(), title: reqString(), ...IK });
    return this.write(() => this.svc().createProject(this.actor(), dto as never));
  }
  @Patch("projects/:id/transition") transitionProject(@Param("id") id: string, @Body() b: unknown) {
    const dto = this.body<{ to: never; idempotencyKey?: string }>(b, transition(
      ["PLANNED", "ACTIVE", "ON_HOLD", "DONE", "CANCELLED"]));
    return this.write(() => this.svc().transitionProject(this.actor(), id, dto.to));
  }

  @Get("tasks") listTasks() { return this.run(() => this.svc().listTasks(this.actor())); }
  @Get("tasks/:id") getTask(@Param("id") id: string) { return this.run(() => this.svc().getTask(this.actor(), id)); }
  @Post("tasks") createTask(@Body() b: unknown) {
    const dto = this.body(b, {
      projectId: reqString(), title: reqString(), brief: optString(5000),
      priority: { kind: "string", enum: ["LOW", "MEDIUM", "HIGH", "URGENT"] },
      module: optString(100), assigneeId: optString(),
      estimateHours: { kind: "number", min: 0, max: 1000 },
      dueAt: optString(100), dependsOnTaskIds: { kind: "stringArray" },
      craftOverrideReason: optString(1000), ...IK,
    });
    return this.write(() => this.svc().createTask(this.actor(), dto as never));
  }
  @Patch("tasks/:id/assign") assignTask(@Param("id") id: string, @Body() b: unknown) {
    const dto = this.body<{ assigneeId: string; idempotencyKey?: string; craftOverrideReason?: string }>(b, {
      assigneeId: reqString(), craftOverrideReason: optString(1000), ...IK,
    });
    return this.write(() => this.svc().assignTask(this.actor(), id, dto.assigneeId, dto.craftOverrideReason));
  }
  @Patch("tasks/:id/transition") transitionTask(@Param("id") id: string, @Body() b: unknown) {
    const dto = this.body<{ to: never; idempotencyKey?: string; blockedReason?: string }>(b, transition(
      ["TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED", "DONE", "CANCELLED"],
      { blockedReason: optString(1000) }));
    return this.write(() => this.svc().transitionTask(this.actor(), id, dto.to, dto.blockedReason));
  }

  @Get("approvals") listApprovals() { return this.run(() => this.svc().listApprovals(this.actor())); }
  @Post("approvals") createApproval(@Body() b: unknown) {
    const dto = this.body(b, {
      clientId: reqString(), subjectType: reqString(100), subjectId: reqString(),
      title: reqString(), artefactSha256: optString(128),
      fileId: optString(), fileVersion: { kind: "number", integer: true, min: 1 },
      assignedApproverId: optString(), ...IK,
    });
    return this.write(() => this.svc().createApproval(this.actor(), dto as never));
  }
  @Post("approvals/:id/submit") submitApproval(@Param("id") id: string, @Body() b: unknown) {
    const dto = this.body(b, {
      sha256: optString(128), fileId: optString(),
      fileVersion: { kind: "number", integer: true, min: 1 },
      expectedRevision: { kind: "number", integer: true, min: 0 }, ...IK,
    }, true);
    return this.write(() => this.svc().submitApprovalVersion(this.actor(), id, dto as never));
  }
  @Post("approvals/:id/decide") decide(@Param("id") id: string, @Body() b: unknown) {
    const dto = this.body(b, {
      decision: { kind: "string", required: true, enum: ["APPROVED", "CHANGES_REQUESTED", "REJECTED"] },
      expectedVersion: { kind: "number", required: true, integer: true, min: 0 },
      expectedRevision: { kind: "number", required: true, integer: true, min: 0 },
      decisionNote: optString(2000), ...IK,
    });
    return this.write(() => this.svc().decideApproval(this.actor(), id, dto as never));
  }
  /** Maker outcome return (B-03): maker/decider/SA/Admin only. */
  @Get("approvals/:id/outcome") approvalOutcome(@Param("id") id: string) {
    return this.run(() => this.svc().getApprovalOutcome(this.actor(), id));
  }

  // Tickets — canonical DB truth when provided (runtime always).
  @Get("tickets") listTickets() {
    return this.run(() => this.svc().listTickets(this.actor()));
  }
  @Get("tickets/:id") getTicket(@Param("id") id: string) {
    return this.run(() => this.svc().getTicket(this.actor(), id));
  }
  @Post("tickets") createTicket(@Body() b: unknown) {
    const dto = this.body(b, {
      clientId: reqString(), title: reqString(1000),
      priority: { kind: "string", required: true, enum: ["P1", "P2", "P3", "P4"] },
      category: optString(100), description: optString(5000),
      assigneeId: optString(), ...IK,
    });
    return this.write(() => this.svc().createTicket(this.actor(), dto as never));
  }
  /** R27-A slice: ticket raised from an approval / task. Client is
   *  derived server-side from the subject row; body cannot name one. */
  @Post("tickets/from-approval/:id") ticketFromApproval(@Param("id") id: string, @Body() b: unknown) {
    const dto = this.body(b, {
      title: optString(1000),
      priority: { kind: "string", enum: ["P1", "P2", "P3", "P4"] },
      description: optString(5000), ...IK,
    }, true);
    return this.write(() => this.svc().createTicketFromApproval(this.actor(), id, dto as never));
  }
  @Post("tickets/from-task/:id") ticketFromTask(@Param("id") id: string, @Body() b: unknown) {
    const dto = this.body(b, {
      title: optString(1000),
      priority: { kind: "string", enum: ["P1", "P2", "P3", "P4"] },
      description: optString(5000), ...IK,
    }, true);
    return this.write(() => this.svc().createTicketFromTask(this.actor(), id, dto as never));
  }
  @Patch("tickets/:id/transition") transitionTicket(@Param("id") id: string, @Body() b: unknown) {
    const dto = this.body<{ to: never; idempotencyKey?: string }>(b, transition(
      ["OPEN", "IN_PROGRESS", "WAITING_CLIENT", "RESOLVED", "CLOSED"]));
    return this.write(() => this.svc().transitionTicket(this.actor(), id, dto.to));
  }
  @Get("tickets/:id/messages") messages(@Param("id") id: string) {
    return this.run(() => this.svc().listTicketMessages(this.actor(), id));
  }
  @Post("tickets/:id/messages") addMessage(@Param("id") id: string, @Body() b: unknown) {
    const dto = this.body(b, {
      body: reqString(5000), internal: { kind: "boolean" }, ...IK,
    });
    return this.write(() => this.svc().addTicketMessage(this.actor(), id, dto as never));
  }

  @Get("reports") listReports() { return this.run(() => this.svc().listReports(this.actor())); }
  @Get("reports/:id") getReport(@Param("id") id: string) { return this.run(() => this.svc().getReport(this.actor(), id)); }
  @Post("reports") createReport(@Body() b: unknown) {
    const dto = this.body(b, {
      clientId: reqString(), title: reqString(), sections: { kind: "object" },
      sectionFigures: { kind: "object" }, sectionLabels: { kind: "object" },
      verdict: optString(5000), badNews: optString(5000),
      periodStart: optString(100), periodEnd: optString(100),
      source: optString(500), lastSyncAt: optString(100), ...IK,
    });
    return this.write(() => this.svc().createReport(this.actor(), dto as never));
  }
  @Patch("reports/:id") updateReport(@Param("id") id: string, @Body() b: unknown) {
    const dto = this.body(b, {
      sections: { kind: "object" }, sectionFigures: { kind: "object" },
      sectionLabels: { kind: "object" }, verdict: optString(5000),
      badNews: optString(5000),
      expectedRevision: { kind: "number", integer: true, min: 0 }, ...IK,
    });
    return this.write(() => this.svc().updateReport(this.actor(), id, dto as never));
  }
  @Post("reports/:id/submit") submitReport(@Param("id") id: string, @Body() b: unknown) {
    this.body<{ idempotencyKey?: string }>(b, ONLY_IK, true); // validate only; canonical transition takes no dto
    return this.write(() => this.svc().submitReport(this.actor(), id));
  }
  @Post("reports/:id/approve") approveReport(@Param("id") id: string, @Body() b: unknown) {
    const dto = this.body<{ expectedVersion: number; idempotencyKey?: string }>(b, {
      expectedVersion: { kind: "number", required: true, integer: true, min: 0 }, ...IK,
    });
    return this.write(() => this.svc().approveReport(this.actor(), id, dto.expectedVersion));
  }
  @Post("reports/:id/publish") publish(@Param("id") id: string, @Body() b: unknown) {
    this.body<{ idempotencyKey?: string }>(b, ONLY_IK, true); // validate only; canonical transition takes no dto
    return this.write(() => this.svc().publishReport(this.actor(), id));
  }

  @Get("files") listFiles() { return this.run(() => this.svc().listFiles(this.actor())); }
  @Post("files") createFile(@Body() b: unknown) {
    // Validate only; canonical createFile is NOT_CONNECTED (no storage).
    this.body(b, {
      clientId: reqString(), name: reqString(), mime: reqString(200),
      sizeBytes: { kind: "number", required: true, min: 0 },
      visibility: { kind: "string", required: true, enum: ["INTERNAL", "CLIENT"] }, ...IK,
    });
    return this.write(() => this.svc().createFile(this.actor()));
  }
  @Get("agreements") listAgreements() { return this.run(() => this.svc().listAgreements(this.actor())); }
  @Post("agreements") createAgreement(@Body() b: unknown) {
    const dto = this.body(b, {
      clientId: reqString(), title: reqString(),
      amount: { kind: "number", min: 0 },
      startDate: optString(100), endDate: optString(100),
      documentUrl: optString(2000), ...IK,
    });
    return this.write(() => this.svc().createAgreement(this.actor(), dto as never));
  }
  @Patch("agreements/:id/transition") transitionAgreement(@Param("id") id: string, @Body() b: unknown) {
    const dto = this.body<{ to: never; idempotencyKey?: string }>(b, transition(
      ["DRAFT", "SENT", "SIGNED", "EXPIRED", "VOID"]));
    return this.write(() => this.svc().transitionAgreement(this.actor(), id, dto.to));
  }
  @Get("settings") settings() { return this.run(() => this.svc().getSettings(this.actor())); }
  @Patch("settings") updateSetting(@Body() b: unknown) {
    const dto = this.body(b, { key: reqString(200), value: { kind: "any" }, ...IK });
    return this.write(() => this.svc().updateSetting(this.actor(), dto as never));
  }
  @Get("audit") audit() { return this.run(() => this.svc().listAudit(this.actor())); }
}
