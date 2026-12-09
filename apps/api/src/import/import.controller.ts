// R30-B import HTTP routes. Actor identity ONLY from the guard-
// installed tenant context; the tenant in the path is the import
// TARGET and is re-checked in the service (existence opaque 404,
// role law SA/Admin, invoices SA-only). Preview mutations refused —
// dry-run included, because dry-run appends an audit entry.
// Body: { format: "csv"|"json", content: "<file text>" } or
// { format: "json", rows: [...] }; commit adds idempotencyKey +
// expectedContentHash from the dry-run report.
import {
  Body, Controller, Get, HttpCode, HttpException, Param, Post,
} from "@nestjs/common";
import { Roles } from "../auth/roles.decorator";
import { assertNotPreviewMutation, getTenantContext } from "../tenancy/tenant-context";
import { DomainError, forbidden, mapInfraError, validation } from "../domain/errors";
import { isImportEntity, type ImportEntity } from "./import-parse";
import { ImportService, type ImportActor, type ImportInput } from "./import.service";

@Roles("SUPER_ADMIN", "ADMIN")
@Controller("import")
export class ImportController {
  constructor(private readonly imports: ImportService) {}

  private actor(): ImportActor {
    const ctx = getTenantContext();
    return {
      id: ctx.userId, role: ctx.role,
      isActive: ctx.isActive, isPreview: ctx.isPreview === true,
    };
  }

  private async run<T>(fn: () => Promise<T>): Promise<T> {
    try {
      assertNotPreviewMutation();
      return await fn();
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("DENIED — preview"))
        throw new HttpException(forbidden(e.message, "AUTHZ").toJSON(), 403);
      const mapped = mapInfraError(e);
      if (mapped instanceof DomainError)
        throw new HttpException(mapped.toJSON(), mapped.httpStatus);
      throw mapped;
    }
  }

  private body(b: unknown): ImportInput {
    if (!b || typeof b !== "object" || Array.isArray(b))
      throw new HttpException(
        validation("request body must be a JSON object", "DTO").toJSON(), 400);
    return b as ImportInput;
  }

  private entity(name: string, tenantScoped: boolean): ImportEntity {
    if (!isImportEntity(name) || (name === "clients") === tenantScoped)
      throw new HttpException(
        validation(`unknown import entity "${name}" for this route`, "IMPORT_ENTITY").toJSON(),
        400);
    return name;
  }

  @Get("templates/:entity")
  template(@Param("entity") entity: string) {
    return this.run(async () => {
      if (!isImportEntity(entity))
        throw validation(`unknown import entity "${entity}"`, "IMPORT_ENTITY");
      return this.imports.template(entity);
    });
  }

  @HttpCode(200)
  @Post("clients/dry-run")
  clientsDryRun(@Body() b: unknown) {
    return this.run(() => this.imports.dryRun(this.actor(), "clients", null, this.body(b)));
  }

  @HttpCode(200)
  @Post("clients/commit")
  clientsCommit(@Body() b: unknown) {
    return this.commit("clients", null, b);
  }

  @HttpCode(200)
  @Post("tenants/:tenantId/:entity/dry-run")
  tenantDryRun(
    @Param("tenantId") tenantId: string, @Param("entity") entity: string,
    @Body() b: unknown,
  ) {
    const parsedEntity = this.entity(entity, true);
    return this.run(() =>
      this.imports.dryRun(this.actor(), parsedEntity, tenantId, this.body(b)));
  }

  @HttpCode(200)
  @Post("tenants/:tenantId/:entity/commit")
  tenantCommit(
    @Param("tenantId") tenantId: string, @Param("entity") entity: string,
    @Body() b: unknown,
  ) {
    return this.commit(this.entity(entity, true), tenantId, b);
  }

  /** A commit blocked by row errors/conflicts returns the full report
   *  with 409 — nothing was written (all-or-nothing). */
  private commit(entity: ImportEntity, tenantId: string | null, b: unknown) {
    return this.run(async () => {
      const report = await this.imports.commit(this.actor(), entity, tenantId, this.body(b));
      if (!report.committed) throw new HttpException(report, 409);
      return report;
    });
  }
}
