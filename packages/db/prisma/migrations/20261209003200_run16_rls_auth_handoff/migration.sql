-- Run 16 Loop 2 W3 — RLS auth handoff (03-AUTH.md blocker 3).
--
-- The back-channel logout receiver (revocation.service.ts
-- handleBackchannelLogout) has no tenant context: after verifying the
-- logout_token it writes in the TARGET user's actor scope
-- (withActorScope: app.user_id = target, app.role = target role,
-- agency_wide=false). Before this migration those writes were denied:
-- RevokedSession INSERT/UPDATE were SA-agency-only and User UPDATE was
-- SA-agency-only, so a verified logout could not revoke anything under
-- RLS. Break-glass use (assertGrantAllows) likewise runs in holder actor
-- scope and needs BreakGlassGrant self-SELECT (already present, Run 15)
-- plus an AuditLog INSERT whose RETURNING row is visible (was NOT: the
-- INSERT policy admitted the row but AuditLog SELECT was SA/Auditor
-- only, so Prisma create() — INSERT ... RETURNING — raised an RLS
-- violation in actor scope; proven on PGlite before this migration).
--
-- Narrowness law for everything added here:
--   * self means app_user_id() equals the row's own user/actor id AND a
--     role GUC is present; no tenant/agency widening, no other user.
--   * A plain self UPDATE policy on "User" would let any actor-scope
--     code path rewrite role/tenantId/keycloakId/isActive on its own
--     row (privilege escalation), and a plain self UPDATE on
--     RevokedSession would let the holder rename sessionId / move
--     expiresAt to un-revoke a session. Column scope therefore cannot
--     come from the policy alone: BEFORE UPDATE guard triggers (same
--     pattern as the Run 15 webhook invoice guard) confine the
--     non-SA self path to exactly the columns the auth code writes —
--     User: sessionsRevokedBefore (+ Prisma @updatedAt), monotonic
--     forward, never NULL, never future-dated beyond clock skew;
--     RevokedSession: reason + revokedAt (monotonic forward), every
--     other column immutable. The jsonb-minus comparison covers
--     columns added later without editing the trigger.
--   * SA agency scope (app_sa()) is exempt from the guards — the
--     existing SA policies already govern it (revokeSession /
--     revokeAllSessions / offboarding). Owner/migration sessions set
--     no app.user_id GUC, so backfills are unaffected.
--   * No self DELETE anywhere; RevokedSession delete stays SA-only.
--   * AuditLog actor self-SELECT admits only rows the actor authored.
--     It exists so INSERT ... RETURNING (Prisma create) works in actor
--     scope; it also makes an actor's own audit trail readable by that
--     actor and nobody else (Admin still cannot read others' entries).
-- Caveats stand: RLS trusts the GUCs the app sets (second line only —
-- a compromised app role can set GUCs; app policy checks mandatory);
-- proof is PGlite PG17.5 until docker postgres:18.6 re-run.
BEGIN;

-- ---------------------------------------------------------------------------
-- RevokedSession: actor-self INSERT/UPDATE for back-channel logout.
-- INSERT expiry, when set, must be future (mirrors revokeSession
-- validation; the logout path leaves it NULL). Self-read and SA
-- write/update/delete policies from earlier migrations are unchanged.
-- ---------------------------------------------------------------------------
CREATE POLICY "RevokedSession_self_insert" ON "RevokedSession" FOR INSERT
  WITH CHECK ("userId" = app_user_id() AND app_role() IS NOT NULL
    AND "revokedAt" <= now() + interval '5 minutes'
    AND ("expiresAt" IS NULL OR "expiresAt" > now()));
CREATE POLICY "RevokedSession_self_update" ON "RevokedSession" FOR UPDATE
  USING ("userId" = app_user_id() AND app_role() IS NOT NULL)
  WITH CHECK ("userId" = app_user_id() AND app_role() IS NOT NULL);

-- Self UPDATE may only refresh reason/revokedAt (the upsert update shape
-- in handleBackchannelLogout); identity/expiry columns are immutable and
-- revokedAt may only move forward, so a revoked session cannot be
-- un-revoked, renamed, or backdated through the self path.
CREATE OR REPLACE FUNCTION app_guard_revoked_session_self_update()
  RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF app_user_id() = OLD."userId" AND NOT app_sa() THEN
    IF (to_jsonb(OLD) - ARRAY['reason', 'revokedAt'])
       IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['reason', 'revokedAt']) THEN
      RAISE EXCEPTION 'actor-self RevokedSession update may only change reason/revokedAt';
    END IF;
    IF NEW."revokedAt" < OLD."revokedAt"
       OR NEW."revokedAt" > now() + interval '5 minutes' THEN
      RAISE EXCEPTION 'actor-self RevokedSession revokedAt must move forward and not be future-dated';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION app_guard_revoked_session_self_update() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_guard_revoked_session_self_update() TO agency_app;
CREATE TRIGGER "RevokedSession_self_update_guard" BEFORE UPDATE ON "RevokedSession"
  FOR EACH ROW EXECUTE FUNCTION app_guard_revoked_session_self_update();

-- ---------------------------------------------------------------------------
-- User: actor-self UPDATE for the sessionsRevokedBefore watermark
-- (sub-only back-channel logout). The guard trigger confines it to the
-- watermark column (+ updatedAt): role, tenant, keycloakId, isActive
-- and every other column are immutable through this path, and the
-- watermark only moves forward to a non-future instant, so it cannot
-- be cleared or wound back to resurrect revoked tokens.
-- ---------------------------------------------------------------------------
CREATE POLICY "User_self_watermark_update" ON "User" FOR UPDATE
  USING (id = app_user_id() AND app_role() IS NOT NULL)
  WITH CHECK (id = app_user_id() AND app_role() IS NOT NULL);

CREATE OR REPLACE FUNCTION app_guard_user_self_watermark_update()
  RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF app_user_id() = OLD.id AND NOT app_sa() THEN
    IF (to_jsonb(OLD) - ARRAY['sessionsRevokedBefore', 'updatedAt'])
       IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['sessionsRevokedBefore', 'updatedAt']) THEN
      RAISE EXCEPTION 'actor-self User update may only change sessionsRevokedBefore';
    END IF;
    IF NEW."sessionsRevokedBefore" IS NULL
       OR (OLD."sessionsRevokedBefore" IS NOT NULL
           AND NEW."sessionsRevokedBefore" < OLD."sessionsRevokedBefore")
       OR NEW."sessionsRevokedBefore" > now() + interval '5 minutes' THEN
      RAISE EXCEPTION 'actor-self sessionsRevokedBefore must move forward and not be future-dated';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION app_guard_user_self_watermark_update() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_guard_user_self_watermark_update() TO agency_app;
CREATE TRIGGER "User_self_watermark_guard" BEFORE UPDATE ON "User"
  FOR EACH ROW EXECUTE FUNCTION app_guard_user_self_watermark_update();

-- ---------------------------------------------------------------------------
-- AuditLog: actor may SELECT only entries they authored. Required for
-- INSERT ... RETURNING (Prisma auditLog.create) in actor scope —
-- break-glass use audit and back-channel logout audit — which the
-- existing actor INSERT policy alone did not permit. Append-only
-- grants (no UPDATE/DELETE) and SA/Auditor read are unchanged.
-- ---------------------------------------------------------------------------
CREATE POLICY "AuditLog_actor_self_select" ON "AuditLog" FOR SELECT
  USING ("actorId" = app_user_id() AND app_role() IS NOT NULL);

COMMIT;
