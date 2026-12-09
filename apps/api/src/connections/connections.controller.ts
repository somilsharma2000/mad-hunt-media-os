// R31-A connections HTTP routes — Super Admin ONLY (class-level
// @Roles, service re-asserts, RLS SA-only policy behind both).
// Actor identity only from the guard-installed tenant context.
// Preview mutations refused; the service refuses preview reads too.
// No web caller yet: routes must be registered disabled-with-reason
// in scripts/r26-route-accounting.json by the coordinator when wiring
// ConnectionsModule into app.module.ts (see run31-a report).
import {
  Body, Controller, Get, HttpCode, HttpException, Param, Patch, Post, Query,
} from "@nestjs/common";
import { Roles } from "../auth/roles.decorator";
import { assertNotPreviewMutation, getTenantContext } from "../tenancy/tenant-context";
import { DomainError, forbidden, mapInfraError } from "../domain/errors";
import { ConnectionsService, type ConnectionsActor } from "./connections.service";

@Roles("SUPER_ADMIN")
@Controller("admin/connections")
export class ConnectionsController {
  constructor(private readonly connections: ConnectionsService) {}

  private actor(): ConnectionsActor {
    const ctx = getTenantContext();
    return {
      id: ctx.userId, role: ctx.role,
      isActive: ctx.isActive, isPreview: ctx.isPreview === true,
      // Verified-token amr/auth_time from the guard-installed context
      // only (R33-A step-up); never from headers/body.
      authMethods: ctx.authMethods ?? [], authTimeSec: ctx.authTimeSec ?? null,
    };
  }

  private async run<T>(mutation: boolean, fn: () => Promise<T>): Promise<T> {
    try {
      if (mutation) assertNotPreviewMutation();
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

  /** ?tenantId=<id> client slots; ?tenantId=agency agency-level only;
   *  absent = all slots (SA overview). */
  @Get()
  list(@Query("tenantId") tenantId?: string) {
    const filter = tenantId === undefined ? undefined
      : tenantId === "agency" ? null : tenantId;
    return this.run(false, () => this.connections.list(this.actor(), filter));
  }

  @Get(":id")
  get(@Param("id") id: string) {
    return this.run(false, () => this.connections.get(this.actor(), id));
  }

  @Post()
  create(@Body() body: unknown) {
    return this.run(true, () => this.connections.create(this.actor(), body));
  }

  @Patch(":id")
  update(@Param("id") id: string, @Body() body: unknown) {
    return this.run(true, () => this.connections.update(this.actor(), id, body));
  }

  @HttpCode(200)
  @Post(":id/credential")
  credential(@Param("id") id: string, @Body() body: unknown) {
    return this.run(true, () => this.connections.storeCredential(this.actor(), id, body));
  }

  @HttpCode(200)
  @Post(":id/revoke")
  revoke(@Param("id") id: string, @Body() body: unknown) {
    return this.run(true, () => this.connections.revoke(this.actor(), id, body));
  }

  /** R36-B: SA records the external (provider-console) revocation as
   *  done — assertion only, providerRevoked stays false. No web caller
   *  yet: coordinator registers this route disabled-with-reason. */
  @HttpCode(200)
  @Post(":id/revoke/manual-closure")
  manualRevokeClosure(@Param("id") id: string, @Body() body: unknown) {
    return this.run(true, () =>
      this.connections.recordManualProviderRevokeClosure(this.actor(), id, body));
  }

  @HttpCode(200)
  @Post(":id/test")
  test(@Param("id") id: string) {
    return this.run(true, () => this.connections.testSlot(this.actor(), id));
  }
}
