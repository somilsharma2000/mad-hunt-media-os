// apps/api/src/auth/keycloak.guard.ts
// Keycloak JWT guard (D-09, primary). Verifies the access token against
// Keycloak's JWKS, loads the OS user record, checks revocation, then installs
// the tenant context. No token = no context = no data (deny by default).
//
// FAIL-CLOSED RULES (no fake passes):
//  - Auth not configured (KEYCLOAK_URL/REALM missing) => 503, never a decode.
//  - Bad/expired token, unknown/inactive/offboarded user => 401.
//  - Revocation is REAL: RevokedSession rows (sid/jti) + the user's
//    sessionsRevokedBefore watermark are checked on every request. A token
//    with neither sid nor jti cannot be revocation-checked => 401. If the
//    revocation store is unreachable => 503, never "assume not revoked".
//    Writers (auth/revocation.service.ts, wired in app.module.ts):
//    Keycloak back-channel logout (POST auth/backchannel-logout, signed
//    logout_token), SA revokeSession/revokeAllSessions (ops controller),
//    plus offboarding's isActive=false + watermark. Live Keycloak
//    delivery is still NOT-RUN — do not read this as live proof.
//    A RevokedSession row with a future expiresAt (SA-set temporary
//    revocation) stops blocking after that instant; back-channel rows
//    always carry expiresAt=null (permanent for that sid).
//  - A route with no @Roles() is denied (403), per roles.decorator contract.
//  - CLIENT/VENDOR without a tenant, or agency-wide roles WITH one => 403
//    (corrupt identity record fails closed, never guessed).
//  - Preview-as-member (D-15): `x-preview-session-id` + a Super Admin
//    token installs the TARGET member as context, read-only, until the
//    session expires/ends; every such request is audit-logged as the
//    admin (auth/preview-session.ts). Non-SA presenting the header, a
//    mutating method, or a dead/foreign session => 403. Start/end
//    preview routes run as the admin (no installation).
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
  ForbiddenException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ROLES_KEY, PUBLIC_KEY } from "./roles.decorator";
import { tenantContextStorage, TenantContext } from "../tenancy/tenant-context";
import { withActorScope, withAgencyScopeAs, withAuthBootstrap } from "../tenancy/tenant.prisma";
import type { PowerGrant, PreviewSession, User } from "@agency-os/db";
import type { Role } from "@agency-os/shared";
import {
  AuthConfigError, oidcConfigFromEnv, remoteJwksForIssuer, verifyAccessToken,
  type VerifiedIdentity,
} from "./oidc";
import { assertIdentityShape, IdentityShapeError, resolveAccessibleScope, withAuthExtras } from "./identity";
import {
  assertPreviewSessionUsable, isPreviewAdminRoute, isReadOnlyMethod,
  previewSessionIdFromHeaders, PreviewSessionError,
} from "./preview-session";
import { buildAuditEntry } from "../audit/audit";
import { assertGrantAllowsTx } from "./break-glass.service";
import { appendAuditChain } from "../domain/stale-client-adapter";

@Injectable()
export class KeycloakGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [context.getHandler(), context.getClass()])) {
      return true;
    }
    const req = context.switchToHttp().getRequest();
    const token = this.extractToken(req);
    if (!token) throw new UnauthorizedException("Missing bearer token.");

    const identity = await this.verifyToken(token);
    let user: User | null;
    try {
      // Identity mapping: verified sub → keycloakId ONLY (identity.ts).
      user = await withAuthBootstrap(identity.subject, (tx) => tx.user.findUnique({ where: { keycloakId: identity.subject } }));
    } catch {
      throw new ServiceUnavailableException("Identity store unavailable.");
    }
    if (!user || !user.isActive) throw new UnauthorizedException("Unknown or inactive user.");
    try {
      assertIdentityShape(user);
    } catch (err) {
      if (err instanceof IdentityShapeError) throw new ForbiddenException(err.message);
      throw err;
    }
    await this.assertNotRevoked(identity, user);

    const required = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) {
      throw new ForbiddenException("Route declares no roles — denied by default.");
    }

    // Preview-as-member installation (D-15). The header is honoured only
    // for an authenticated Super Admin, only on read-only methods, and
    // never on the start/end admin routes.
    const method = String(req.method ?? "GET");
    const url = String(req.url ?? req.originalUrl ?? "");
    let previewSessionId: string | null;
    try {
      previewSessionId = previewSessionIdFromHeaders(req.headers ?? {});
    } catch (err) {
      if (err instanceof PreviewSessionError) throw new ForbiddenException(err.message);
      throw err;
    }
    if (previewSessionId && isPreviewAdminRoute(method, url)) previewSessionId = null;
    if (previewSessionId) {
      if (user.role !== "SUPER_ADMIN") {
        throw new ForbiddenException("Only Super Admin may preview as a member.");
      }
      if (!isReadOnlyMethod(method)) {
        throw new ForbiddenException("Preview sessions are read-only. End the preview to make changes.");
      }
      const tenantCtx = await this.installPreviewContext(previewSessionId, user, method, url, required);
      if (!required.includes(tenantCtx.role)) {
        throw new ForbiddenException("This role may not call this route.");
      }
      req.tenantContext = tenantCtx;
      tenantContextStorage.enterWith(tenantCtx);
      return true;
    }

    if (!required.includes(user.role)) {
      throw new ForbiddenException("This role may not call this route.");
    }

    const { accessibleTenantIds, assignedTenantIds, grants } = await this.resolveScope(user, method, url);
    const tenantCtx: TenantContext = {
      userId: user.id,
      keycloakId: user.keycloakId,
      role: user.role,
      tenantId: user.tenantId,
      accessibleTenantIds,
      assignedTenantIds,
      isActive: user.isActive,
      contactType: user.contactType ?? null,
      grants,
      specialistType: user.specialistType ?? null,
      // amr from the VERIFIED token only (never a header/body; acr is a
      // level, not a method, and is kept separate). Always an array on
      // this path, so break-glass hardware-MFA fails closed when
      // Keycloak emits no hwk claim.
      authMethods: identity.authMethods,
    };
    withAuthExtras(tenantCtx, { authTimeSec: identity.authTimeSec, acr: identity.acr });
    req.tenantContext = tenantCtx;
    // enterWith alone does NOT reach the handler under Nest+Fastify
    // (Run17 HTTP proof: every authenticated handler 500'd with "no
    // tenant context"). req.tenantContext above is the carrier;
    // TenantContextInterceptor re-enters ALS with run() around the
    // handler. enterWith is kept only for guard-adjacent code.
    tenantContextStorage.enterWith(tenantCtx);
    return true;
  }

  private extractToken(req: { headers: Record<string, string | string[] | undefined> }): string | null {
    const header = req.headers.authorization;
    // Exactly one Bearer credential; arrays/duplicates are ambiguous → deny.
    if (typeof header !== "string" || !header.startsWith("Bearer ")) return null;
    const token = header.slice("Bearer ".length);
    if (!token || token.trim() !== token || /\s/.test(token)) return null;
    return token;
  }

  private async verifyToken(token: string): Promise<VerifiedIdentity> {
    let config;
    try {
      config = oidcConfigFromEnv();
    } catch (err) {
      if (err instanceof AuthConfigError) throw new ServiceUnavailableException(err.message);
      throw err;
    }
    try {
      return await verifyAccessToken(token, config, remoteJwksForIssuer(config.issuer));
    } catch {
      throw new UnauthorizedException("Invalid or expired token.");
    }
  }

  private async assertNotRevoked(
    identity: VerifiedIdentity,
    user: { id: string; role: string; sessionsRevokedBefore?: Date | null },
  ): Promise<void> {
    // Offboarding watermark: any token issued at/before it is dead.
    // R44-C: a present-but-invalid watermark date must fail closed
    // (503), not compare false against NaN and wave the token through.
    if (user.sessionsRevokedBefore &&
        !Number.isFinite(user.sessionsRevokedBefore.getTime())) {
      throw new ServiceUnavailableException("Revocation store unavailable.");
    }
    if (user.sessionsRevokedBefore && identity.issuedAtSec * 1000 <= user.sessionsRevokedBefore.getTime()) {
      throw new UnauthorizedException("Session revoked (offboarding watermark).");
    }
    const sessionIds = [identity.sessionId, identity.jwtId].filter(
      (v): v is string => typeof v === "string" && v.length > 0,
    );
    let revoked: unknown;
    try {
      revoked = await withActorScope({ userId: user.id, role: user.role }, (tx) =>
        tx.revokedSession.findFirst({
          where: {
            userId: user.id, sessionId: { in: sessionIds },
            // R31-C: expiresAt was written (validated future) but never
            // read, so an SA temporary revocation was silently permanent.
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          },
          select: { id: true },
        }),
      );
    } catch {
      // Never fake a revocation pass when the store cannot answer.
      throw new ServiceUnavailableException("Revocation store unavailable.");
    }
    if (revoked) throw new UnauthorizedException("Session revoked.");
  }

  /** Load + validate the preview session as the authenticated Super
   *  Admin, audit the access as the admin, and build the TARGET member's
   *  context. DB/audit failure => 503 (no unaudited preview); a dead,
   *  foreign or non-read-only session => 403. The admin's auth methods
   *  (hwk etc.) deliberately do NOT carry into the preview. */
  private async installPreviewContext(
    previewSessionId: string,
    admin: User,
    method: string,
    url: string,
    requiredRoles: Role[],
  ): Promise<TenantContext> {
    let loaded: {
      session: PreviewSession | null;
      target: User | null;
      clientAssignments: { tenantId: string }[];
      powerGrants: PowerGrant[];
    };
    try {
      loaded = await withAgencyScopeAs({ userId: admin.id, role: admin.role }, async (tx) => {
        const session = await tx.previewSession.findUnique({ where: { id: previewSessionId } });
        const target = session
          ? await tx.user.findUnique({ where: { id: session.targetUserId } })
          : null;
        // Validate BEFORE the audit write so a refused preview leaves no
        // PREVIEW_ACCESSED row claiming access happened.
        assertPreviewSessionUsable({ session, target, adminId: admin.id });
        assertIdentityShape(target as User);
        // R44-C: route-role check BEFORE the PREVIEW_ACCESSED audit
        // write — a role-denied preview must not leave an audit row
        // claiming access happened.
        if (!requiredRoles.includes((target as User).role)) {
          throw new PreviewSessionError("This role may not call this route.");
        }
        const now = new Date();
        const [clientAssignments, powerGrants] =
          target && (target.role === "ACCOUNT_MANAGER" || target.role === "TEAM")
            ? await Promise.all([
                tx.clientAssignment.findMany({ where: { userId: target.id, unassignedAt: null }, select: { tenantId: true } }),
                tx.powerGrant.findMany({
                  where: { userId: target.id, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
                }),
              ])
            : [[], []];
        await appendAuditChain(
          tx,
          (prevHash) => buildAuditEntry({
            actorId: admin.id,
            action: "PREVIEW_ACCESSED",
            tenantId: target?.tenantId ?? null,
            targetType: "PreviewSession",
            targetId: previewSessionId,
            detail: {
              targetUserId: target?.id ?? null,
              targetRole: target?.role ?? null,
              method,
              path: url.split("?")[0],
            },
          }, prevHash),
          async (entry) => { await tx.auditLog.create({ data: entry }); },
        );
        return { session, target, clientAssignments, powerGrants };
      });
    } catch (err) {
      if (err instanceof PreviewSessionError || err instanceof IdentityShapeError) {
        throw new ForbiddenException(err.message);
      }
      throw new ServiceUnavailableException("Preview session store unavailable.");
    }
    const { session, target } = loaded;
    // assertPreviewSessionUsable already proved both non-null.
    const targetUser = target as User;
    const { accessibleTenantIds, assignedTenantIds, grants } = resolveAccessibleScope(
      targetUser, loaded.clientAssignments, loaded.powerGrants,
    );
    const tenantCtx: TenantContext = {
      userId: targetUser.id,
      keycloakId: targetUser.keycloakId,
      role: targetUser.role,
      tenantId: targetUser.tenantId,
      accessibleTenantIds,
      assignedTenantIds,
      isActive: targetUser.isActive,
      contactType: targetUser.contactType ?? null,
      grants,
      specialistType: targetUser.specialistType ?? null,
      authMethods: [],
      isPreview: true,
      previewSessionId,
      previewedById: admin.id,
      previewExpiresAt: (session as { expiresAt: Date }).expiresAt,
    };
    withAuthExtras(tenantCtx, { authTimeSec: null, acr: null });
    return tenantCtx;
  }

  private async resolveScope(
    user: { role: string; tenantId: string | null; id: string },
    method = "GET", url = "",
  ): Promise<{
    accessibleTenantIds: string[] | null;
    assignedTenantIds: string[] | null;
    grants: TenantContext["grants"];
  }> {
    if (user.role !== "ACCOUNT_MANAGER" && user.role !== "TEAM") {
      return resolveAccessibleScope(user, [], []);
    }
    // Assigned tenants (identity.resolveAccessibleScope) + CLIENT-scope
    // break-glass tenants conferred ONLY for this request when the
    // path names the tenant and the per-use assertion+audit succeeds
    // in this same tx (R43-B: shared assertGrantAllowsTx core, full
    // policy validation; audit/policy failure => 503, no silent
    // break-glass). A break-glass tenant is deliberately NOT added to
    // accessible scope on routes whose path does not name it (list/
    // query-scoped routes): conferral without a per-use audit row is
    // exactly what break-glass forbids, so those routes fail closed
    // for break-glass-only access. Assigned tenants need no grant.
    // INTEGRATION-scope grants confer nothing here (connections stay
    // Super-Admin-only; see the explicit use route's honest
    // NOT_CONNECTED conferral). Preview never reaches here.
    const now = new Date();
    let clientAssignments: { tenantId: string }[], powerGrants: PowerGrant[];
    let breakGlassTenantIds: string[];
    try {
      [clientAssignments, powerGrants, breakGlassTenantIds] = await withActorScope(
        { userId: user.id, role: user.role },
        async (tx) => {
          const [assignments, grants] = await Promise.all([
            tx.clientAssignment.findMany({ where: { userId: user.id, unassignedAt: null }, select: { tenantId: true } }),
            tx.powerGrant.findMany({
              where: { userId: user.id, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
            }),
          ]);
          // Delegate guard: fake-DB fixtures omit breakGlassGrant; the
          // real Prisma client always has it, so production confers.
          if (typeof tx.breakGlassGrant?.findMany !== "function") return [assignments, grants, []] as const;
          const bg = await tx.breakGlassGrant.findMany({
            where: {
              holderId: user.id, scopeType: "CLIENT", status: "ACTIVE",
              revokedAt: null, expiresAt: { gt: now },
            },
            select: { id: true, scopeId: true },
          });
          const assigned = new Set(assignments.map((a) => a.tenantId));
          const path = url.split("?")[0];
          const conferred: string[] = [];
          for (const g of bg) {
            if (assigned.has(g.scopeId)) continue; // normal access, not break-glass use
            if (!path.split("/").includes(g.scopeId)) continue; // unaudited conferral refused
            await assertGrantAllowsTx(
              tx, { userId: user.id, role: user.role }, g.id,
              `${method} ${path}`, { scopeType: "CLIENT", scopeId: g.scopeId },
            );
            conferred.push(g.scopeId);
          }
          return [assignments, grants, conferred] as const;
        },
      ) as [{ tenantId: string }[], PowerGrant[], string[]];
    } catch {
      throw new ServiceUnavailableException("Assignment store unavailable.");
    }
    return resolveAccessibleScope(user, clientAssignments, powerGrants, breakGlassTenantIds);
  }
}
