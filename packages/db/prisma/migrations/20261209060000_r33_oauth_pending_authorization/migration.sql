-- R33-D OAuth pending authorization (R32-B schema needs).
-- Durable single-use OAuth state: hash-only, 10-min expiry, bound to
-- connection+tenant (composite FK; tenantId NULL only for agency-level
-- slots where the plain connection FK binds), provider/type, SA actor.
-- PKCE verifier encrypted at rest. RLS SUPER_ADMIN-only like Connection.
-- Connection gains provider-verification proof columns; EncryptedToken
-- gains keyVersion (mirrors the ciphertext envelope version byte).
-- Hand-written to Prisma naming conventions; migrate-diff proof in the
-- run33-d report (PGlite shadow). No data backfill: new columns are
-- nullable/defaulted, existing rows stay honestly unverified.

BEGIN;

ALTER TABLE "Connection" ADD COLUMN "providerVerifiedAt" TIMESTAMP(3);
ALTER TABLE "Connection" ADD COLUMN "verifiedExternalAccountId" TEXT;
ALTER TABLE "Connection" ADD COLUMN "grantedScopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "EncryptedToken" ADD COLUMN "keyVersion" INTEGER NOT NULL DEFAULT 1;

CREATE TABLE "OAuthPendingAuthorization" (
    "id" TEXT NOT NULL,
    "stateHash" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "tenantId" TEXT,
    "provider" TEXT NOT NULL,
    "connectionType" "ConnectionType" NOT NULL,
    "actorId" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "pkceApplied" BOOLEAN NOT NULL DEFAULT false,
    "verifierCiphertext" BYTEA,
    "verifierNonce" BYTEA,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    CONSTRAINT "OAuthPendingAuthorization_pkey" PRIMARY KEY ("id"),
    -- State is stored ONLY as a SHA-256 hex digest, never plaintext.
    CONSTRAINT "OAuthPendingAuthorization_stateHash_check"
        CHECK ("stateHash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "OAuthPendingAuthorization_expiry_check"
        CHECK ("expiresAt" > "createdAt"),
    CONSTRAINT "OAuthPendingAuthorization_consumed_check"
        CHECK ("consumedAt" IS NULL OR "consumedAt" >= "createdAt"),
    -- PKCE material exists exactly when PKCE was applied.
    CONSTRAINT "OAuthPendingAuthorization_pkce_check"
        CHECK (("pkceApplied" AND "verifierCiphertext" IS NOT NULL AND "verifierNonce" IS NOT NULL)
            OR (NOT "pkceApplied" AND "verifierCiphertext" IS NULL AND "verifierNonce" IS NULL))
);

CREATE UNIQUE INDEX "OAuthPendingAuthorization_stateHash_key"
    ON "OAuthPendingAuthorization"("stateHash");
CREATE INDEX "OAuthPendingAuthorization_connectionId_idx"
    ON "OAuthPendingAuthorization"("connectionId");
CREATE INDEX "OAuthPendingAuthorization_tenantId_idx"
    ON "OAuthPendingAuthorization"("tenantId");
CREATE INDEX "OAuthPendingAuthorization_actorId_idx"
    ON "OAuthPendingAuthorization"("actorId");
CREATE INDEX "OAuthPendingAuthorization_expiresAt_idx"
    ON "OAuthPendingAuthorization"("expiresAt");

ALTER TABLE "OAuthPendingAuthorization"
    ADD CONSTRAINT "OAuthPendingAuthorization_connectionId_fkey"
    FOREIGN KEY ("connectionId") REFERENCES "Connection"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
-- Tenant consistency: a pending row can never point at a connection of
-- a different tenant (binds whenever tenantId is non-NULL).
ALTER TABLE "OAuthPendingAuthorization"
    ADD CONSTRAINT "OAuthPendingAuthorization_tenant_connection_fkey"
    FOREIGN KEY ("tenantId", "connectionId")
    REFERENCES "Connection"("tenantId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OAuthPendingAuthorization"
    ADD CONSTRAINT "OAuthPendingAuthorization_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OAuthPendingAuthorization"
    ADD CONSTRAINT "OAuthPendingAuthorization_actorId_fkey"
    FOREIGN KEY ("actorId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS: SUPER_ADMIN-only, same shape as Connection/EncryptedToken.
ALTER TABLE "OAuthPendingAuthorization" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OAuthPendingAuthorization" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON "OAuthPendingAuthorization" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON "OAuthPendingAuthorization" TO agency_app;
CREATE POLICY "OAuthPendingAuthorization_sa_only"
    ON "OAuthPendingAuthorization" FOR ALL
    USING ((app_agency_wide() AND app_role() = 'SUPER_ADMIN'))
    WITH CHECK ((app_agency_wide() AND app_role() = 'SUPER_ADMIN'));

COMMIT;
