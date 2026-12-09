// R27-C: craft HTTP routes. Actor identity ONLY from the guard-installed
// tenant context; tenantId in the path is scope-checked by the service
// (opaque 404 outside scope). Preview mutations refused. Until the
// Prisma client is regenerated + DB connected, production routes fail
// closed 503 (PRISMA_CLIENT_STALE / SCHEMA_PENDING) — never seed/fake.
import {
  Body, Controller, Delete, Get, HttpException, Param, Patch, Post, Query,
} from "@nestjs/common";
import { Roles } from "../auth/roles.decorator";
import { assertNotPreviewMutation, getTenantContext } from "../tenancy/tenant-context";
import { DomainError, forbidden, mapInfraError, validation } from "../domain/errors";
import { CraftService, type CraftActor } from "./craft.service";

@Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT", "AUDITOR")
@Controller("craft")
export class CraftController {
  constructor(private readonly craft: CraftService) {}

  private actor(): CraftActor {
    const ctx = getTenantContext();
    // assignedTenantIds / specialistTypes: guard plumbing residual —
    // read if a future guard supplies them; absent = fail-closed money
    // law for AM (see craft-authz.ts), single specialistType otherwise.
    const extra = ctx as unknown as Record<string, unknown>;
    const types = Array.isArray(extra.specialistTypes) && extra.specialistTypes.length
      ? (extra.specialistTypes as string[])
      : ctx.specialistType ? [ctx.specialistType] : [];
    return {
      id: ctx.userId, role: ctx.role, tenantId: ctx.tenantId,
      accessibleTenantIds: ctx.accessibleTenantIds,
      assignedTenantIds: Array.isArray(extra.assignedTenantIds)
        ? (extra.assignedTenantIds as string[]) : undefined,
      specialistTypes: types,
      contactType: ctx.contactType ?? null,
      isActive: ctx.isActive, isPreview: ctx.isPreview === true,
    };
  }
  private async run<T>(fn: () => Promise<T> | T): Promise<T> {
    try { return await fn(); } catch (e) {
      if (e instanceof Error && e.message.startsWith("DENIED — preview"))
        throw new HttpException(forbidden(e.message, "AUTHZ").toJSON(), 403);
      const mapped = mapInfraError(e);
      if (mapped instanceof DomainError)
        throw new HttpException(mapped.toJSON(), mapped.httpStatus);
      throw mapped;
    }
  }
  private body(b: unknown): Record<string, unknown> {
    assertNotPreviewMutation();
    if (!b || typeof b !== "object" || Array.isArray(b))
      throw new HttpException(validation("request body must be a JSON object", "DTO").toJSON(), 400);
    return b as Record<string, unknown>;
  }
  private write<T>(fn: () => Promise<T>): Promise<T> {
    return this.run(() => { assertNotPreviewMutation(); return fn(); });
  }
  private page(limit?: string, offset?: string): [number | undefined, number | undefined] {
    const parse = (v?: string) => {
      if (v === undefined) return undefined;
      const n = Number(v);
      if (!Number.isInteger(n)) throw new HttpException(
        validation("limit/offset must be integers", "DTO").toJSON(), 400);
      return n;
    };
    return [parse(limit), parse(offset)];
  }

  // Niche KPI templates (specific routes before generic craft routes)
  @Get("tenants/:tenantId/kpi-templates")
  listKpi(@Param("tenantId") t: string) { return this.run(() => this.craft.listKpiTemplates(this.actor(), t)); }
  @Get("tenants/:tenantId/kpi-templates/applied")
  appliedKpi(@Param("tenantId") t: string) { return this.run(() => this.craft.listAppliedKpiTemplates(this.actor(), t)); }
  @Get("tenants/:tenantId/kpi-templates/:niche")
  getKpi(@Param("tenantId") t: string, @Param("niche") n: string) {
    return this.run(() => this.craft.getKpiTemplate(this.actor(), t, n));
  }
  @Post("tenants/:tenantId/kpi-templates/apply")
  applyKpi(@Param("tenantId") t: string, @Body() b: unknown) {
    return this.write(() => this.craft.applyKpiTemplate(this.actor(), t, this.body(b)));
  }

  // Competitors
  @Get("tenants/:tenantId/competitors")
  listCompetitors(@Param("tenantId") t: string, @Query("limit") l?: string, @Query("offset") o?: string) {
    const [limit, offset] = this.page(l, o);
    return this.run(() => this.craft.listCompetitors(this.actor(), t, limit, offset));
  }
  @Post("tenants/:tenantId/competitors")
  createCompetitor(@Param("tenantId") t: string, @Body() b: unknown) {
    return this.write(() => this.craft.createCompetitor(this.actor(), t, this.body(b)));
  }
  @Get("tenants/:tenantId/competitors/:id")
  getCompetitor(@Param("tenantId") t: string, @Param("id") id: string) {
    return this.run(() => this.craft.getCompetitor(this.actor(), t, id));
  }
  @Patch("tenants/:tenantId/competitors/:id")
  updateCompetitor(@Param("tenantId") t: string, @Param("id") id: string, @Body() b: unknown) {
    return this.write(() => this.craft.updateCompetitor(this.actor(), t, id, this.body(b)));
  }
  @Delete("tenants/:tenantId/competitors/:id")
  deleteCompetitor(@Param("tenantId") t: string, @Param("id") id: string) {
    return this.write(() => this.craft.deleteCompetitor(this.actor(), t, id));
  }
  @Get("tenants/:tenantId/competitors/:id/observations")
  listObservations(@Param("tenantId") t: string, @Param("id") id: string) {
    return this.run(() => this.craft.listObservations(this.actor(), t, id));
  }
  @Post("tenants/:tenantId/competitors/:id/observations")
  addObservation(@Param("tenantId") t: string, @Param("id") id: string, @Body() b: unknown) {
    return this.write(() => this.craft.addObservation(this.actor(), t, id, this.body(b)));
  }

  // Claims / compliance gate
  @Get("tenants/:tenantId/claims")
  listClaims(@Param("tenantId") t: string, @Query("limit") l?: string, @Query("offset") o?: string) {
    const [limit, offset] = this.page(l, o);
    return this.run(() => this.craft.listClaims(this.actor(), t, limit, offset));
  }
  @Post("tenants/:tenantId/claims")
  createClaim(@Param("tenantId") t: string, @Body() b: unknown) {
    return this.write(() => this.craft.createClaim(this.actor(), t, this.body(b)));
  }
  @Get("tenants/:tenantId/claims/:id")
  getClaim(@Param("tenantId") t: string, @Param("id") id: string) {
    return this.run(() => this.craft.getClaim(this.actor(), t, id));
  }
  @Patch("tenants/:tenantId/claims/:id")
  updateClaim(@Param("tenantId") t: string, @Param("id") id: string, @Body() b: unknown) {
    return this.write(() => this.craft.updateClaim(this.actor(), t, id, this.body(b)));
  }
  @Delete("tenants/:tenantId/claims/:id")
  deleteClaim(@Param("tenantId") t: string, @Param("id") id: string) {
    return this.write(() => this.craft.deleteClaim(this.actor(), t, id));
  }
  @Post("tenants/:tenantId/claims/:id/submit")
  submitClaim(@Param("tenantId") t: string, @Param("id") id: string) {
    return this.write(() => this.craft.submitClaim(this.actor(), t, id));
  }
  @Post("tenants/:tenantId/claims/:id/approve")
  approveClaim(@Param("tenantId") t: string, @Param("id") id: string) {
    return this.write(() => this.craft.approveClaim(this.actor(), t, id));
  }
  @Post("tenants/:tenantId/claims/:id/reject")
  rejectClaim(@Param("tenantId") t: string, @Param("id") id: string) {
    return this.write(() => this.craft.rejectClaim(this.actor(), t, id));
  }

  // Generic craft CRUD: /craft/tenants/:tenantId/:craft/:kind[/:id]
  @Get("tenants/:tenantId/:craft/:kind")
  listCraft(@Param("tenantId") t: string, @Param("craft") c: string, @Param("kind") k: string,
    @Query("limit") l?: string, @Query("offset") o?: string) {
    const [limit, offset] = this.page(l, o);
    return this.run(() => this.craft.listCraft(this.actor(), t, c, k, limit, offset));
  }
  @Post("tenants/:tenantId/:craft/:kind")
  createCraft(@Param("tenantId") t: string, @Param("craft") c: string, @Param("kind") k: string,
    @Body() b: unknown) {
    return this.write(() => this.craft.createCraft(this.actor(), t, c, k, this.body(b)));
  }
  @Get("tenants/:tenantId/:craft/:kind/:id")
  getCraft(@Param("tenantId") t: string, @Param("craft") c: string, @Param("kind") k: string,
    @Param("id") id: string) {
    return this.run(() => this.craft.getCraft(this.actor(), t, c, k, id));
  }
  @Patch("tenants/:tenantId/:craft/:kind/:id")
  updateCraft(@Param("tenantId") t: string, @Param("craft") c: string, @Param("kind") k: string,
    @Param("id") id: string, @Body() b: unknown) {
    return this.write(() => this.craft.updateCraft(this.actor(), t, c, k, id, this.body(b)));
  }
  @Delete("tenants/:tenantId/:craft/:kind/:id")
  archiveCraft(@Param("tenantId") t: string, @Param("craft") c: string, @Param("kind") k: string,
    @Param("id") id: string) {
    return this.write(() => this.craft.archiveCraft(this.actor(), t, c, k, id));
  }
}
