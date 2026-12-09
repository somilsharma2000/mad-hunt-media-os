// R27-B routes calling R26 pure logic via PureLogicService. Global
// KeycloakGuard + explicit @Roles on every route (deny by default).
// Money job triggers are SUPER_ADMIN only (Admin zero money). Draft
// validation routes persist nothing; create routes persist only after the
// pure gate passes. No route accepts caller-supplied money amounts as
// truth, sends a message, settles a payment, or approves a claim.
import { Body, Controller, Get, HttpException, Param, Post, Query } from "@nestjs/common";
import { NOTIFICATION_CATEGORIES, NOTIFICATION_CHANNELS } from "@agency-os/shared";
import type { NotificationCategory, NotificationChannel } from "@agency-os/shared";
import { Roles } from "../auth/roles.decorator";
import { DomainError, validation } from "../domain/errors";
import {
  optString, reqString, validateDto, type DtoSpec,
} from "../domain/dto-validation";
import { assertNotPreviewMutation, getTenantContext } from "../tenancy/tenant-context";
import { notFoundOpaque } from "../domain/errors";
import {
  REVENUE_TRUTH_CONNECTION_TYPES, type RevenueTruthConnectionType,
} from "../integrations/revenue-truth";
import { PureLogicService } from "./pure-logic.service";


@Controller("wiring")
export class PureLogicController {
  constructor(private readonly svc: PureLogicService) {}

  private v<T>(body: unknown, spec: DtoSpec): T {
    try { return validateDto<T>(body, spec); } catch (e) { throw this.http(e); }
  }
  private http(e: unknown): unknown {
    return e instanceof DomainError ? new HttpException(e.toJSON(), e.httpStatus) : e;
  }
  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (e) { throw this.http(e); }
  }
  private requireRevenueTruthScope(tenantId: string): void {
    const ctx = getTenantContext();
    const ok = ctx.role === "SUPER_ADMIN" || (ctx.role === "ACCOUNT_MANAGER" && (ctx.assignedTenantIds ?? []).includes(tenantId));
    if (!ok) throw this.http(notFoundOpaque());
  }
  private date(value: string | undefined, field: string): Date | undefined {
    if (value === undefined) return undefined;
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) throw this.http(validation(`${field} must be an ISO date`, "DATE"));
    return d;
  }

  // --- Money jobs (SUPER_ADMIN only) ---------------------------------------
  @Post("reconciliation/run")
  @Roles("SUPER_ADMIN")
  async reconciliationRun(@Body() raw: unknown) {
    assertNotPreviewMutation();
    const body = this.v<{ windowFrom: string; windowTo: string }>(raw, {
      windowFrom: reqString(100), windowTo: reqString(100),
    });
    return this.call(() => this.svc.reconciliationRun(body.windowFrom, body.windowTo));
  }

  @Get("retainers/:id/catch-up-plan")
  @Roles("SUPER_ADMIN")
  async retainerCatchUpPlan(@Param("id") id: string) {
    return this.call(() => this.svc.retainerCatchUpPlan(id));
  }

  // R37-C (C-09): execute catch-up for one retainer. SA-only money
  // write; no web caller yet (route-accounting disabled-with-reason).
  @Post("retainers/:id/catch-up-execute")
  @Roles("SUPER_ADMIN")
  async retainerCatchUpExecute(@Param("id") id: string, @Body() raw: unknown) {
    assertNotPreviewMutation();
    this.v<Record<string, never>>(raw ?? {}, {});
    const ctx = getTenantContext();
    return this.call(() => this.svc.retainerCatchUpExecute({
      id: ctx.userId, role: ctx.role, tenantId: ctx.tenantId,
      accessibleTenantIds: ctx.accessibleTenantIds,
      assignedTenantIds: ctx.assignedTenantIds,
      contactType: ctx.contactType ?? null, isActive: ctx.isActive,
    } as never, id));
  }

  @Get("retainers/:id/economics")
  @Roles("SUPER_ADMIN")
  async retainerEconomics(
    @Param("id") id: string,
    @Query("periodFrom") periodFrom?: string,
    @Query("periodTo") periodTo?: string,
  ) {
    if (!periodFrom || !periodTo) {
      throw this.http(validation("periodFrom and periodTo query params are required", "WINDOW"));
    }
    return this.call(() => this.svc.retainerEconomics(id, periodFrom, periodTo));
  }

  @Get("dunning/plan")
  @Roles("SUPER_ADMIN")
  async dunningPlan() {
    return this.call(() => this.svc.dunningPlan());
  }

  @Post("dunning/run")
  @Roles("SUPER_ADMIN")
  async dunningRun(@Body() raw: unknown) {
    assertNotPreviewMutation();
    this.v<Record<string, never>>(raw ?? {}, {});
    return this.call(() => this.svc.dunningRun());
  }

  // --- Notification taxonomy ----------------------------------------------
  @Get("notifications/taxonomy")
  @Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER")
  taxonomyTiers() {
    return this.svc.taxonomyTiers();
  }

  @Post("notifications/taxonomy/decision")
  @Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER")
  async taxonomyDecision(@Body() raw: unknown) {
    const body = this.v<{
      category: NotificationCategory; subjectId: string; recipientId: string;
      eventTenantId?: string; channels: string[]; clientTimeZone?: string;
    }>(raw, {
      category: { kind: "string", required: true, enum: NOTIFICATION_CATEGORIES },
      subjectId: reqString(), recipientId: reqString(),
      eventTenantId: optString(), channels: { kind: "stringArray", required: true, maxItems: 3 },
      clientTimeZone: optString(100),
    });
    const bad = body.channels.filter(
      (c) => !(NOTIFICATION_CHANNELS as readonly string[]).includes(c));
    if (bad.length || body.channels.length === 0) {
      throw this.http(validation(
        `channels must be a non-empty subset of ${NOTIFICATION_CHANNELS.join(", ")}`, "DTO"));
    }
    return this.call(() => this.svc.taxonomyDecision({
      category: body.category, subjectId: body.subjectId,
      recipientId: body.recipientId, eventTenantId: body.eventTenantId ?? null,
      channels: body.channels as NotificationChannel[],
      clientTimeZone: body.clientTimeZone,
    }));
  }

  // --- Competitor / Claims / KPI: NOT registered here (R27-G dedupe).
  // Canonical owner is CraftModule (/craft/tenants/:tenantId/...):
  // full CRUD + claims lifecycle (submit/approve/reject) + KPI apply,
  // with craft authz law. The R27-B duplicates under /wiring were
  // removed so one surface has one route owner and one authz law;
  // PureLogicService competitor/claim/KPI methods remain as tested
  // pure-gate adapters but expose no HTTP routes.

  // --- Revenue truth -------------------------------------------------------
  @Get("tenants/:tenantId/revenue-truth")
  @Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER")
  async revenueTruthStatus(@Param("tenantId") tenantId: string) {
    this.requireRevenueTruthScope(tenantId);
    return this.call(() => this.svc.revenueTruthStatus(tenantId));
  }

  @Post("tenants/:tenantId/revenue-truth/:type/sync")
  @Roles("SUPER_ADMIN") // connections are Super Admin controlled only
  revenueTruthSync(@Param("tenantId") _tenantId: string, @Param("type") type: string,
    @Body() raw: unknown) {
    assertNotPreviewMutation();
    this.v<Record<string, never>>(raw ?? {}, {});
    const known = REVENUE_TRUTH_CONNECTION_TYPES.map((c) => c.type as string);
    if (!known.includes(type)) {
      throw this.http(validation(`type must be one of ${known.join(", ")}`, "DTO"));
    }
    return this.svc.revenueTruthSync(type as RevenueTruthConnectionType);
  }

  @Post("tenants/:tenantId/revenue-truth/evaluate")
  @Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER")
  async revenueTruthEvaluate(@Param("tenantId") tenantId: string, @Body() raw: unknown) {
    this.requireRevenueTruthScope(tenantId);
    const types = REVENUE_TRUTH_CONNECTION_TYPES.map((c) => c.type as string);
    const body = this.v<{
      kind: "STORE_VS_ADS" | "CRM_ADMISSIONS_VS_ADS" | "GBP_VS_CALLS" | "OTHER";
      leftType: RevenueTruthConnectionType; rightType: RevenueTruthConnectionType;
    }>(raw, {
      kind: { kind: "string", required: true,
        enum: ["STORE_VS_ADS", "CRM_ADMISSIONS_VS_ADS", "GBP_VS_CALLS", "OTHER"] },
      leftType: { kind: "string", required: true, enum: types },
      rightType: { kind: "string", required: true, enum: types },
    });
    return this.call(() => this.svc.revenueTruthEvaluate({ tenantId, ...body }));
  }
}
