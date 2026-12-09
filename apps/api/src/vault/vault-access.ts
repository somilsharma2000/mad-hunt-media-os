// apps/api/src/vault/vault-access.ts
// Docs vault access control (founder elaboration) — PURE rules.
// - A member reads a vault version ONLY with a live VaultAccess row for
//   that document: granted, never revoked, and (if it has an expiry) not
//   expired. No access row = no read, even for a member assigned to the
//   client — client assignment is NOT vault access (deliberate: a
//   designer assigned to a client must not see the client's signed
//   agreement unless explicitly granted).
// - Revocation is a timestamp, enforced on EVERY read: a revoked member's
//   old version reads stop immediately. The suite asserts a read after
//   revoke is refused even when the member still holds the document id.
// - Super Admin bypasses VaultAccess rows (they own the vault) but every
//   Super Admin read is audit-logged (VAULT_READ) — the bypass is visible,
//   not silent. The service logs it; this module states the rule.
export interface VaultAccessLike {
  id: string;
  documentId: string;
  userId: string;
  grantedAt: Date;
  expiresAt?: Date | null;
  revokedAt: Date | null;
  revokeReason: string | null;
}

/** Is this single access grant live right now? */
export function vaultAccessActive(grant: VaultAccessLike, now: Date = new Date()): boolean {
  if (grant.revokedAt) return false;
  if (grant.expiresAt && grant.expiresAt.getTime() <= now.getTime()) return false;
  return true;
}

/** Can this user read this document's versions right now?
 *  Super Admin bypasses (audited at the service layer). Everyone else
 *  needs a live grant for THIS document. */
export function canReadVaultDocument(
  grants: VaultAccessLike[],
  opts: { userId: string; documentId: string; role: string; now?: Date },
): boolean {
  if (opts.role === "SUPER_ADMIN") return true;
  const now = opts.now ?? new Date();
  return grants.some(
    (g) => g.documentId === opts.documentId && g.userId === opts.userId && vaultAccessActive(g, now),
  );
}

/** Assert a version read is allowed. Throws the generic denial — the
 *  caller learns nothing about whether the document exists. */
export function assertVaultVersionAccess(
  grants: VaultAccessLike[],
  opts: { userId: string; documentId: string; version: number; role: string; now?: Date },
): void {
  if (!canReadVaultDocument(grants, opts)) {
    throw new Error("DENIED — you do not have access to this document version (access revoked, expired, or never granted).");
  }
}

/** A new version number is always currentVersion + 1. Versions are
 *  append-only: uploading never overwrites, and a version number is never
 *  reused — the old version stays readable for audit ("what did the client
 *  actually sign"). */
export function nextVaultVersion(currentVersion: number): number {
  if (currentVersion < 1) throw new Error("Vault document version must start at 1.");
  return currentVersion + 1;
}
