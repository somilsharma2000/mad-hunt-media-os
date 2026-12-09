-- Run21 Worker C (F-371 closure attempt) — global audit chain head.
--
-- Problem (run20/D-audit-db.md failure 2): the chain tip was computed
-- over RLS-visible AuditLog rows. SA/Auditor agency scope saw the
-- global tip; Admin (excluded from AuditLog_select) and every non-SA
-- actor saw only own-authored rows and chained onto their own tip —
-- a per-actor fork of the global hash chain on every non-SA append.
--
-- Fix: app_audit_chain_head() SECURITY DEFINER returns ONLY the tip
-- entryHash (no row, no detail, no actor/tenant/action). The next
-- appender learns that hash as its own prevHash anyway (actor
-- self-SELECT exposes its own row), so this discloses no new class
-- of data. Callers must still hold the advisory xact lock
-- (lockAuditChain) in the same tx as tip read + insert; this
-- function does not serialise anything by itself.
--
-- Caller gate mirrors AuditLog_insert: an authenticated GUC actor
-- (app_role() + app_user_id() present). No GUCs = NULL (genesis
-- answer would be a lie for a non-actor, and insert would be denied
-- anyway; the app path always sets GUCs before appending).
--
-- OWNER-BYPASS CAVEAT, fail-closed: SECURITY DEFINER + FORCE RLS
-- means the inner SELECT only sees the global chain if the function
-- owner is superuser or BYPASSRLS (true for the PGlite/postgres
-- harness owner). Unlike app_tax_profile_present (boolean, fails
-- closed to false), a NOBYPASSRLS owner here would silently return
-- the caller's RLS-visible tip and re-fork the chain. So the
-- function CHECKS its owner (current_user inside SECURITY DEFINER)
-- and RAISES if the owner cannot bypass RLS: audit appends then
-- fail loudly instead of forking silently. Before deploying,
-- verify the migration owner:  SELECT rolname, rolsuper,
-- rolbypassrls FROM pg_roles WHERE rolname = '<migration owner>';
-- one of rolsuper/rolbypassrls must be true, or reassign function
-- ownership to a BYPASSRLS role. Do NOT weaken this check to make a
-- deployment pass.
--
-- PRE-EXISTING FORKS ARE NOT REPAIRED by this migration, on purpose:
-- rows already written on per-actor forks are historical audit
-- evidence; rewriting prevHash/entryHash would falsify the log and
-- break entryHash verification of every touched row. No UPDATE/
-- DELETE/backfill runs here. Tip selection is deterministic with
-- forks present (latest createdAt, entryHash tie-break — same rule
-- as the Run20 anti-join and auditChainTip()): new appends chain
-- onto that one tip and orphaned fork tips stay orphaned, visible
-- to SA/Auditor chain verification as a known historical fork, not
-- silently merged. Any future fork-repair is a separate, explicit,
-- Guardian-approved decision.
--
-- prevHash index is deliberately NON-unique: a unique/partial-unique
-- index would (a) fail to build on databases that already contain
-- fork rows reusing a prevHash, and (b) turn any residual race into
-- insert failures. Uniqueness of prevHash is enforced by the
-- advisory lock + this global head, not by the index. The index
-- exists so the anti-join inside the function stops seq-scanning
-- AuditLog as it grows.
BEGIN;

CREATE INDEX IF NOT EXISTS "AuditLog_prevHash_idx" ON "AuditLog"("prevHash");

CREATE OR REPLACE FUNCTION app_audit_chain_head() RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  head text;
BEGIN
  IF app_role() IS NULL OR app_user_id() IS NULL THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
     WHERE rolname = current_user AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'app_audit_chain_head owner % cannot bypass RLS; refusing to return an RLS-visible (forking) chain head', current_user;
  END IF;
  SELECT a."entryHash" INTO head
    FROM "AuditLog" a
   WHERE a."entryHash" IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "AuditLog" b WHERE b."prevHash" = a."entryHash")
   ORDER BY a."createdAt" DESC, a."entryHash" DESC
   LIMIT 1;
  RETURN head;
END $$;
REVOKE EXECUTE ON FUNCTION app_audit_chain_head() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_audit_chain_head() TO agency_app;

COMMIT;
