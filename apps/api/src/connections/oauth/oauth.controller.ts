// R33-D OAuth start/callback routes — Super Admin ONLY (class-level
// @Roles, service + flow re-assert, RLS SA-only behind both).
// Disabled-with-reason until configured: no web caller yet (registered
// in scripts/r26-route-accounting.json) and the flow itself returns
// the precise NOT_CONNECTED reason until provider app config, redirect
// allowlist and the token-encryption vault exist. Stub adapters keep
// CONNECTED unreachable. Callback is POST (SA session + body), so the
// provider code/state never ride in a logged URL.
import {
  Body, Controller, HttpCode, HttpException, Param, Post,
} from "@nestjs/common";
import { Roles } from "../../auth/roles.decorator";
import { DomainError, forbidden, mapInfraError } from "../../domain/errors";
import {
  assertNotPreviewMutation, getTenantContext,
} from "../../tenancy/tenant-context";
import type { ConnectionsActor } from "../connections.service";
import { OAuthRoutesService } from "./oauth-routes.service";

@Roles("SUPER_ADMIN")
@Controller("admin/connections")
export class OAuthConnectionsController {
  constructor(private readonly oauth: OAuthRoutesService) {}

  private actor(): ConnectionsActor {
    const ctx = getTenantContext();
    return {
      id: ctx.userId, role: ctx.role,
      isActive: ctx.isActive, isPreview: ctx.isPreview === true,
      // Verified-token amr/auth_time from guard context only (R33-A
      // step-up gate in the flow service); never headers/body.
      authMethods: ctx.authMethods ?? [], authTimeSec: ctx.authTimeSec ?? null,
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

  @HttpCode(200)
  @Post(":id/oauth/start")
  start(@Param("id") id: string, @Body() body: unknown) {
    return this.run(() => this.oauth.start(this.actor(), id, body));
  }

  @HttpCode(200)
  @Post(":id/oauth/callback")
  callback(@Param("id") id: string, @Body() body: unknown) {
    return this.run(() => this.oauth.callback(this.actor(), id, body));
  }
}
