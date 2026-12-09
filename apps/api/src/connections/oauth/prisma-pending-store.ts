// R33-D Prisma OAuthPendingStore — durable single-use OAuth state.
// Replaces FailClosedPendingStore in production wiring now that the
// OAuthPendingAuthorization table exists (migration 20261209060000).
// Laws:
// - Runs in agency scope; RLS on the table is SUPER_ADMIN-only, so the
//   DB refuses every non-SA role even if a caller forgets to assert.
// - create() validates the record shape (hash-only state, expiry after
//   creation, PKCE material exactly when applied) before insert, and
//   sweeps expired rows in the same tx (ephemeral table, SA-only,
//   low volume; consumed rows survive until expiry for replay proof).
// - consumeByStateHash() is ONE atomic UPDATE ... WHERE consumedAt
//   IS NULL RETURNING: concurrent/replayed callbacks race on the row,
//   exactly one wins, the rest get null. No read-then-write window.
// - Verifier bytes are ciphertext only; nothing here logs or returns
//   state/verifier plaintext (there is none to return).
import type { ConnectionType, Prisma } from "@agency-os/db";
import { validation } from "../../domain/errors";
import { withAgencyScope } from "../../tenancy/tenant.prisma";
import type {
  OAuthPendingStore, PendingAuthorization,
} from "./oauth.service";

type TxRunner = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => Promise<T>;

interface ConsumedRow {
  stateHash: string;
  connectionId: string;
  tenantId: string | null;
  connectionType: string;
  provider: string;
  actorId: string;
  redirectUri: string;
  scopes: string[];
  pkceApplied: boolean;
  verifierCiphertext: Uint8Array | null;
  verifierNonce: Uint8Array | null;
  createdAt: Date;
  expiresAt: Date;
}

const STATE_HASH_RE = /^[0-9a-f]{64}$/;

function assertRecord(record: PendingAuthorization): void {
  if (!STATE_HASH_RE.test(record.stateHash))
    throw validation("pending authorization stateHash must be a SHA-256 hex digest", "OAUTH_STATE");
  if (!record.connectionId?.trim() || !record.actorId?.trim()
    || !record.provider?.trim() || !record.connectionType?.trim()
    || !record.redirectUri?.trim())
    throw validation("pending authorization binding fields are required", "OAUTH_STATE");
  if (!(record.expiresAt.getTime() > record.createdAt.getTime()))
    throw validation("pending authorization expiry must be after creation", "OAUTH_STATE");
  const hasVerifier = record.verifierCiphertext !== null
    && record.verifierNonce !== null;
  if (record.pkceApplied !== hasVerifier)
    throw validation("pending authorization PKCE material mismatch", "OAUTH_STATE");
}

const toBuffer = (v: Uint8Array | null): Buffer | null =>
  v === null ? null : Buffer.from(v);

export class PrismaOAuthPendingStore implements OAuthPendingStore {
  constructor(private readonly run: TxRunner = withAgencyScope) {}

  async create(record: PendingAuthorization): Promise<void> {
    assertRecord(record);
    await this.run(async (tx) => {
      // Expiry sweep: dead rows (consumed or not) never accumulate.
      await tx.oAuthPendingAuthorization.deleteMany({
        where: { expiresAt: { lt: record.createdAt } },
      });
      await tx.oAuthPendingAuthorization.create({
        data: {
          stateHash: record.stateHash,
          connectionId: record.connectionId,
          tenantId: record.tenantId,
          provider: record.provider,
          connectionType: record.connectionType as ConnectionType,
          actorId: record.actorId,
          redirectUri: record.redirectUri,
          scopes: [...record.scopes],
          pkceApplied: record.pkceApplied,
          verifierCiphertext: record.verifierCiphertext
            ? Uint8Array.from(record.verifierCiphertext) : null,
          verifierNonce: record.verifierNonce
            ? Uint8Array.from(record.verifierNonce) : null,
          createdAt: record.createdAt,
          expiresAt: record.expiresAt,
        },
      });
    });
  }

  async consumeByStateHash(
    stateHash: string,
  ): Promise<PendingAuthorization | null> {
    if (!STATE_HASH_RE.test(stateHash)) return null;
    return this.run(async (tx) => {
      // Atomic single-use consume. Parameterised; the state hash is
      // the only input and it is a digest, never the state itself.
      const rows = await tx.$queryRawUnsafe<ConsumedRow[]>(
        `UPDATE "OAuthPendingAuthorization"
            SET "consumedAt" = CURRENT_TIMESTAMP
          WHERE "stateHash" = $1 AND "consumedAt" IS NULL
          RETURNING "stateHash", "connectionId", "tenantId",
                    "connectionType", "provider", "actorId",
                    "redirectUri", "scopes", "pkceApplied",
                    "verifierCiphertext", "verifierNonce",
                    "createdAt", "expiresAt"`,
        stateHash,
      );
      const row = rows[0];
      if (!row) return null;
      return {
        stateHash: row.stateHash,
        connectionId: row.connectionId,
        tenantId: row.tenantId,
        connectionType: row.connectionType,
        provider: row.provider,
        actorId: row.actorId,
        redirectUri: row.redirectUri,
        scopes: [...row.scopes],
        pkceApplied: row.pkceApplied,
        verifierCiphertext: toBuffer(row.verifierCiphertext),
        verifierNonce: toBuffer(row.verifierNonce),
        createdAt: new Date(row.createdAt),
        expiresAt: new Date(row.expiresAt),
      };
    });
  }
}
