// apps/api/src/auth/auth.controller.ts
// Auth administration API (Run16 Worker C): per-person grants, break-glass
// request/approve/reject/review, offboarding, back-channel logout.
// Registered in app.module.ts (Run16 B2: AuthController in controllers,
// PowerGrantsService + OffboardingService in providers), so these routes
// exist when Nest boots. Keycloak itself has run only as a local spike
// (Run17/18 scripted, dev-file H2); with Keycloak unconfigured the guard
// fails closed. Run19: the logout receiver is proven over HTTP against a
// local test issuer (form POST -> revocation -> next request 401); a real
// Keycloak -> Nest delivery is still NOT-RUN.
// Global KeycloakGuard + @Roles
// apply to every route except the logout receiver, which verifies the
// signed logout_token itself (server-to-server, no bearer token).
import { BadRequestException, Body, Controller, Get, Header, HttpCode, Param, Post } from "@nestjs/common";
import { Public, Roles } from "./roles.decorator";
import { getTenantContext } from "../tenancy/tenant-context";
import { PowerGrantsService } from "./grants.service";
import { BreakGlassService } from "./break-glass.service";
import { OffboardingService } from "./offboarding.service";
import { RevocationService } from "./revocation.service";
import { auditedBreakGlassUse } from "../common/observability/break-glass-use-audit";

function parseDate(value: unknown, field: string): Date | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new BadRequestException(`${field} must be an ISO date string.`);
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) throw new BadRequestException(`${field} is not a valid date.`);
  return d;
}

function requireString(body: Record<string, unknown>, field: string): string {
  const v = body?.[field];
  if (typeof v !== "string" || !v.trim()) throw new BadRequestException(`${field} is required.`);
  return v;
}

/** R44-C: an OPTIONAL tenantId that is present but malformed must be
 *  rejected, never silently coerced to null — null is the broader
 *  (assigned-tenants) grant, so coercion widened a tenant-pinned
 *  grant the caller tried to create. Absent/null stays null. */
function optionalTenantId(body: Record<string, unknown>): string | null {
  const v = body?.tenantId;
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || !v.trim() || v !== v.trim()) {
    throw new BadRequestException("tenantId must be an exact tenant id string when supplied.");
  }
  return v;
}

/** R44-C: same law for requestedHours — a present non-number was
 *  silently replaced by the configured maximum lifetime. */
function optionalHours(body: Record<string, unknown>): number | undefined {
  const v = body?.requestedHours;
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new BadRequestException("requestedHours must be a finite number when supplied.");
  }
  return v;
}

@Controller()
export class AuthController {
  constructor(
    private readonly grants: PowerGrantsService,
    private readonly breakGlass: BreakGlassService,
    private readonly offboarding: OffboardingService,
    private readonly revocation: RevocationService,
  ) {}

  // --- Current identity (Run17 Track B) -----------------------------------
  // The web client in authenticated local mode derives its role/scope from
  // THIS response (guard-installed context: verified token sub -> OS user
  // row), never from the self-selected preview role. Preview requests
  // report the TARGET member with isPreview=true, matching what every
  // other route will do with the same headers.
  @Get("auth/me")
  @Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT", "VENDOR", "AUDITOR")
  me() {
    const ctx = getTenantContext();
    return {
      userId: ctx.userId,
      role: ctx.role,
      tenantId: ctx.tenantId,
      accessibleTenantIds: ctx.accessibleTenantIds,
      specialistType: ctx.specialistType ?? null,
      isPreview: ctx.isPreview === true,
    };
  }

  // --- Per-person power grants (Super Admin) ------------------------------
  @Get("admin/members/:id/power-grants")
  @Roles("SUPER_ADMIN")
  async listPowerGrants(@Param("id") id: string) {
    return this.grants.listMemberPowers(id);
  }

  @Post("admin/members/:id/power-grants")
  @Roles("SUPER_ADMIN")
  async grantPower(@Param("id") id: string, @Body() body: Record<string, unknown>) {
    return this.grants.grantPower({
      userId: id,
      module: requireString(body, "module"),
      action: requireString(body, "action"),
      tenantId: optionalTenantId(body),
      reason: requireString(body, "reason"),
      expiresAt: parseDate(body.expiresAt, "expiresAt"),
    });
  }

  @Post("admin/members/:id/power-grants/:grantId/revoke")
  @Roles("SUPER_ADMIN")
  async revokePower(@Param("id") id: string, @Param("grantId") grantId: string, @Body() body: Record<string, unknown>) {
    return this.grants.revokePower(grantId, requireString(body, "revokeReason"), id);
  }

  // --- Offboarding (Super Admin) ------------------------------------------
  @Post("admin/members/:id/offboard")
  @Roles("SUPER_ADMIN")
  async offboard(@Param("id") id: string, @Body() body: Record<string, unknown>) {
    return this.offboarding.offboardMember(id, requireString(body, "reason"));
  }

  // --- Break-glass ---------------------------------------------------------
  @Post("admin/break-glass")
  @Roles("SUPER_ADMIN")
  async requestBreakGlass(@Body() body: Record<string, unknown>) {
    const scopeType = requireString(body, "scopeType");
    if (scopeType !== "CLIENT" && scopeType !== "INTEGRATION") {
      throw new BadRequestException("scopeType must be CLIENT or INTEGRATION.");
    }
    return this.breakGlass.createGrant({
      holderId: requireString(body, "holderId"),
      approverId: requireString(body, "approverId"),
      scopeType,
      scopeId: requireString(body, "scopeId"),
      reason: requireString(body, "reason"),
      incidentId: requireString(body, "incidentId"),
      requestedHours: optionalHours(body),
    });
  }

  /** The named approver approves personally — identity from the verified
   *  token (guard context), never from the body. */
  @Post("admin/break-glass/:id/approve")
  @Roles("ADMIN", "SUPER_ADMIN")
  async approveBreakGlass(@Param("id") id: string) {
    return this.breakGlass.approveGrant(id);
  }

  @Post("admin/break-glass/:id/reject")
  @Roles("ADMIN", "SUPER_ADMIN")
  async rejectBreakGlass(@Param("id") id: string, @Body() body: Record<string, unknown>) {
    return this.breakGlass.rejectGrant(id, requireString(body, "reason"));
  }

  @Post("admin/break-glass/:id/revoke")
  @Roles("SUPER_ADMIN")
  async revokeBreakGlass(@Param("id") id: string, @Body() body: Record<string, unknown>) {
    return this.breakGlass.revokeGrant(id, requireString(body, "reason"));
  }

  @Post("admin/break-glass/:id/review")
  @Roles("SUPER_ADMIN")
  async reviewBreakGlass(@Param("id") id: string, @Body() body: Record<string, unknown>) {
    return this.breakGlass.reviewGrant(id, requireString(body, "reviewNote"));
  }

  /** R43-B explicit per-use audit adoption: the holder declares a
   *  use; auditedBreakGlassUse runs the grant assertion (ACTIVE +
   *  holder + exact scope + forbidden list) and writes the
   *  BREAK_GLASS_USED row BEFORE anything else, or refuses. Honest
   *  conferral: CLIENT scope is conferred by the guard only on
   *  path-named, per-request audited access (this call alone grants
   *  no tenant scope); INTEGRATION scope confers NOTHING yet —
   *  connections remain Super-Admin-only, so conferral reports
   *  NOT_CONNECTED and no access is granted by this route. */
  @Post("admin/break-glass/:id/use")
  @Roles("ADMIN", "ACCOUNT_MANAGER", "TEAM")
  async useBreakGlass(@Param("id") id: string, @Body() body: Record<string, unknown>) {
    const scopeType = requireString(body, "scopeType");
    if (scopeType !== "CLIENT" && scopeType !== "INTEGRATION") {
      throw new BadRequestException("scopeType must be CLIENT or INTEGRATION.");
    }
    const action = requireString(body, "action");
    const scopeId = requireString(body, "scopeId");
    return auditedBreakGlassUse(
      this.breakGlass,
      { grantId: id, action, scopeType, scopeId },
      async () => ({
        audited: true,
        grantId: id,
        action,
        scopeType,
        scopeId,
        conferral: scopeType === "CLIENT"
          ? "GUARD_PATH_NAMED_AUDITED"
          : "NOT_CONNECTED",
        note: scopeType === "CLIENT"
          ? "Use audited. Tenant scope is conferred by the guard only on path-named requests, each audited per use."
          : "Use audited, but INTEGRATION conferral is NOT_CONNECTED: connections remain Super-Admin-only and this route grants no access.",
      }),
    );
  }

  @Get("admin/break-glass/pending-reviews")
  @Roles("SUPER_ADMIN")
  async pendingReviews() {
    return this.breakGlass.listPendingReviews();
  }

  // --- Keycloak back-channel logout (signed logout_token, no bearer) ------
  @Post("auth/backchannel-logout")
  @Public()
  // OIDC Back-Channel Logout §2.8: 200 (not Nest's POST-default 201),
  // Cache-Control: no-store. Body arrives form-urlencoded from Keycloak
  // (@nestjs/platform-fastify registers that parser; Run19 spec proves
  // the form POST reaches here); JSON is also accepted.
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async backchannelLogout(@Body() body: Record<string, unknown>) {
    const token = body?.logout_token;
    if (typeof token !== "string" || !token) throw new BadRequestException("logout_token is required.");
    await this.revocation.handleBackchannelLogout(token);
    return { ok: true };
  }
}
