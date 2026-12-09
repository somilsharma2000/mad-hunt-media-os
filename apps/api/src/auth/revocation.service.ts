// apps/api/src/auth/revocation.service.ts
// RevokedSession WRITER (the guard reads these rows every request).
// Paths, all audited in the SAME transaction as the revocation (Run16 —
// previously audit was a separate call that could fail silently):
//  - revokeSession / revokeAllSessions: Super-Admin only.
//  - handleBackchannelLogout: Keycloak server-to-server logout_token,
//    verified in oidc.ts; writes RevokedSession for the named sid (or the
//    sessions watermark when only sub is named). No tenant context exists
//    on that path, so writes run in the target user's actor scope; RLS
//    must allow that INSERT (handoff in run16 report).
import { BadRequestException, ForbiddenException, Injectable, ServiceUnavailableException, UnauthorizedException } from "@nestjs/common";
import { withActorScope, withAgencyScope, withAuthBootstrap } from "../tenancy/tenant.prisma";
import { assertNotPreviewMutation, getTenantContext } from "../tenancy/tenant-context";
import { buildAuditEntry } from "../audit/audit";
import { appendAuditChain } from "../domain/stale-client-adapter";
import { AuditService } from "../audit/audit.service";
import { AuthConfigError, oidcConfigFromEnv, remoteJwksForIssuer, verifyLogoutToken } from "./oidc";
import type { JWTVerifyGetKey } from "jose";

@Injectable()
export class RevocationService {
  // AuditService param retained for existing DI/construction compatibility;
  // audit rows are now written transactionally via buildAuditEntry.
  constructor(private readonly audit: AuditService) { void this.audit; }

  private requireSuperAdmin(): string {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    if (ctx.role !== "SUPER_ADMIN") throw new ForbiddenException("Super Admin only.");
    return ctx.userId;
  }

  async revokeSession(opts: { userId: string; sessionId: string; reason: string; expiresAt?: Date | null }) {
    const actorId = this.requireSuperAdmin();
    // Bounded, trimmed inputs: sessionId is matched verbatim against the
    // token's sid/jti by the guard, so stray whitespace would write a row
    // that never matches (silent non-revocation).
    const sessionId = opts.sessionId?.trim();
    const reason = opts.reason?.trim();
    if (!sessionId || sessionId.length > 512) throw new ForbiddenException("A session id (max 512 chars) is required.");
    if (!reason || reason.length > 1000) throw new ForbiddenException("A revocation reason (max 1000 chars) is required.");
    opts = { ...opts, sessionId, reason };
    if (opts.expiresAt && (!Number.isFinite(opts.expiresAt.getTime()) || opts.expiresAt.getTime() <= Date.now())) {
      throw new ForbiddenException("Revocation expiry must be in the future.");
    }
    return withAgencyScope(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: opts.userId }, select: { id: true } });
      if (!user) throw new ForbiddenException("Unknown user.");
      const row = await tx.revokedSession.upsert({
        where: { userId_sessionId: { userId: opts.userId, sessionId: opts.sessionId } },
        update: { reason: opts.reason, revokedAt: new Date(), expiresAt: opts.expiresAt ?? null },
        create: { userId: opts.userId, sessionId: opts.sessionId, reason: opts.reason, expiresAt: opts.expiresAt ?? null },
      });
      await appendAuditChain(
        tx,
        (prevHash) => buildAuditEntry({
          actorId, action: "SESSION_REVOKED", targetType: "User", targetId: opts.userId,
          eventId: `session-revoked:${opts.userId}:${opts.sessionId}:${Date.now()}`,
          detail: { reason: opts.reason },
        }, prevHash),
        async (entry) => { await tx.auditLog.create({ data: entry }); },
      );
      return row;
    });
  }

  async revokeAllSessions(userId: string, reason: string) {
    const actorId = this.requireSuperAdmin();
    if (!reason?.trim()) throw new ForbiddenException("A revocation reason is required.");
    const now = new Date();
    return withAgencyScope(async (tx) => {
      const existing = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
      if (!existing) throw new ForbiddenException("Unknown user.");
      const updated = await tx.user.update({
        where: { id: userId }, data: { sessionsRevokedBefore: now },
      });
      await appendAuditChain(
        tx,
        (prevHash) => buildAuditEntry({
          actorId, action: "ALL_SESSIONS_REVOKED", targetType: "User", targetId: userId,
          eventId: `all-sessions-revoked:${userId}:${now.getTime()}`,
          detail: { reason, sessionsRevokedBefore: now.toISOString() },
        }, prevHash),
        async (entry) => { await tx.auditLog.create({ data: entry }); },
      );
      return updated;
    });
  }

  /** OIDC back-channel logout receiver logic. `keySetOverride` exists for
   *  the local test issuer; production resolves the realm JWKS from env.
   *  Returns revoked:false (still success to Keycloak) for a valid token
   *  naming an unknown subject — no account-existence oracle. */
  async handleBackchannelLogout(
    logoutToken: string,
    keySetOverride?: JWTVerifyGetKey,
  ): Promise<{ revoked: boolean }> {
    let config;
    try {
      config = oidcConfigFromEnv();
    } catch (err) {
      if (err instanceof AuthConfigError) throw new ServiceUnavailableException(err.message);
      throw err;
    }
    let verified;
    try {
      verified = await verifyLogoutToken(
        logoutToken, config, keySetOverride ?? remoteJwksForIssuer(config.issuer),
      );
    } catch {
      throw new UnauthorizedException("Invalid logout token.");
    }
    if (!verified.subject) {
      // sid-only token: without a subject we cannot map to an OS user.
      // Keycloak sends sub when backchannel.logout.session.required is on;
      // realm config must keep it on (run16 report handoff).
      throw new BadRequestException("Logout token names no subject.");
    }
    const user = await withAuthBootstrap(verified.subject, (tx) =>
      tx.user.findUnique({ where: { keycloakId: verified.subject as string } }));
    if (!user) return { revoked: false };
    const now = new Date();
    // Replay safety (Run19): the same logout_token may be delivered more
    // than once (Keycloak retry, or a captured token inside its 5-minute
    // freshness window). Revocation must be idempotent and must NOT move
    // forward on replay — otherwise a replayed sub-only logout would
    // kill a fresh login made after the real logout. So the sub-only
    // watermark is pinned to the token's iat (never `now`), only ever
    // advances, and the audit row is keyed by jti/sid/iat so a replay
    // finds it instead of dying on the eventId unique constraint (which
    // previously turned a replay into a 500 with the tx rolled back).
    const eventId = `backchannel-logout:${user.id}:${verified.jwtId ?? verified.sessionId ?? verified.issuedAtSec}`;
    try {
      await withActorScope({ userId: user.id, role: user.role }, async (tx) => {
        if (verified.sessionId) {
          await tx.revokedSession.upsert({
            where: { userId_sessionId: { userId: user.id, sessionId: verified.sessionId } },
            // expiresAt cleared: a Keycloak logout is permanent for this
            // sid, even if an earlier SA revocation carried an expiry
            // (the guard honours expiresAt — see keycloak.guard.ts).
            update: { reason: "Keycloak back-channel logout", revokedAt: now, expiresAt: null },
            create: { userId: user.id, sessionId: verified.sessionId, reason: "Keycloak back-channel logout" },
          });
        } else {
          const watermark = new Date(verified.issuedAtSec * 1000);
          // Re-read INSIDE the tx: the pre-tx `user` snapshot may be
          // stale, and writing from it could move the watermark
          // BACKWARDS past a concurrent revoke-all/offboarding.
          const current = await tx.user.findUnique({
            where: { id: user.id }, select: { sessionsRevokedBefore: true },
          });
          const existing = current?.sessionsRevokedBefore;
          if (!existing || existing.getTime() < watermark.getTime()) {
            await tx.user.update({
              where: { id: user.id },
              data: { sessionsRevokedBefore: watermark },
            });
          }
        }
        // Audit is mandatory, same tx (R31-C): the previous
        // `typeof tx.auditLog?.create === "function"` guard silently
        // skipped the audit row on a tx without the delegate, and its
        // structural cast was F-368 residue. appendAuditChain's
        // eventId pre-check makes a visible replay a no-op; a missing
        // delegate now throws and rolls the revocation back with it
        // (Keycloak retries; unaudited revocation never reports success).
        await appendAuditChain(
          tx,
          (prevHash) => buildAuditEntry({
            actorId: user.id, action: "BACKCHANNEL_LOGOUT",
            targetType: "User", targetId: user.id,
            eventId,
            detail: { sessionRevoked: !!verified.sessionId },
          }, prevHash),
          async (entry) => { await tx.auditLog.create({ data: entry }); },
          { eventId },
        );
      });
    } catch (err) {
      // Concurrent duplicate delivery: the other transaction committed
      // the revocation + audit; ours rolled back on a unique constraint.
      // R31-C: do NOT assume that from P2002 alone — an unrelated unique
      // failure would otherwise report "revoked" to Keycloak while the
      // session stays live (fail-open). Verify the revocation is
      // actually in force; anything else is a 503 so Keycloak retries.
      if ((err as { code?: string })?.code !== "P2002") throw err;
      const inForce = await this.revocationInForce(user, verified).catch(() => false);
      if (!inForce) {
        throw new ServiceUnavailableException("Back-channel logout could not be recorded.");
      }
    }
    return { revoked: true };
  }

  /** Is the revocation a logout_token asked for actually recorded?
   *  Used only after a P2002 rollback (see handleBackchannelLogout). */
  private async revocationInForce(
    user: { id: string; role: string },
    verified: { sessionId: string | null; issuedAtSec: number },
  ): Promise<boolean> {
    return withActorScope({ userId: user.id, role: user.role }, async (tx) => {
      if (verified.sessionId) {
        const row = await tx.revokedSession.findFirst({
          where: {
            userId: user.id, sessionId: verified.sessionId,
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          },
          select: { id: true },
        });
        return row !== null;
      }
      const current = await tx.user.findUnique({
        where: { id: user.id }, select: { sessionsRevokedBefore: true },
      });
      return !!current?.sessionsRevokedBefore &&
        current.sessionsRevokedBefore.getTime() >= verified.issuedAtSec * 1000;
    });
  }
}
