// apps/api/src/vault/vault.service.ts
// Docs vault (founder elaboration): versioned documents, per-member access,
// audit log, e-sign stub. Rules live in vault-access.ts + esign.stub.ts
// (pure, tested); this service is the audited shell.
//  - Versions are append-only: a new upload is version N+1, never an
//    overwrite. The old version stays readable (audit + "what did the
//    client actually sign").
//  - Access is per member per document. No access row = no read, even for
//    a member assigned to the client. Revocation stops reads immediately.
//  - E-sign: requestSignature throws ESIGN_NOT_CONFIGURED (no provider).
//    There is NO markSigned method anywhere — a "signed" state can only
//    come from a provider callback, verified by isValidSignatureRecord.
//  - Every read/write/grant/revoke is audit-logged (VAULT_* actions).
// Every query runs in an explicit RLS scope (agency for SA, tenant for
// AM/staff/client via withScopedTx); raw prisma with no GUCs is banned.
import { Injectable, ForbiddenException } from "@nestjs/common";
import { withAgencyScope, withScopedTx } from "../tenancy/tenant.prisma";
import type { Prisma } from "@agency-os/db";
import { assertNotPreviewMutation, getTenantContext, assertTenantAccess } from "../tenancy/tenant-context";
import { AuditService } from "../audit/audit.service";
import { assertVaultVersionAccess, nextVaultVersion } from "./vault-access";
import { requestSignature } from "./esign.stub";
import { vaultStorageHonesty } from "./vault-honesty";
import type { VaultDocType } from "@agency-os/shared";
import { randomUUID } from "node:crypto";

/** Server-generated, tenant-prefixed object key. Caller-supplied keys are
 *  never accepted (a caller key could point at another tenant's object). */
function vaultKey(tenantId: string): string {
  return `vault/${tenantId}/${randomUUID()}`;
}
function stripKey<T extends Record<string, unknown>>(row: T): Omit<T, "s3Key"> {
  const { s3Key: _s3Key, ...rest } = row;
  return rest;
}

@Injectable()
export class VaultService {
  constructor(private readonly audit: AuditService) {}

  /** Create a document (version 1). The first version's s3Key is recorded
   *  at creation; later versions come through uploadVersion. */
  async createDocument(opts: { tenantId: string; type: VaultDocType; title: string }) {
    assertNotPreviewMutation();
    assertTenantAccess(opts.tenantId);
    const ctx = getTenantContext();
    const doc = await withScopedTx(opts.tenantId, async (tx) => {
      const created = await tx.vaultDocument.create({
        data: {
          tenantId: opts.tenantId,
          type: opts.type,
          title: opts.title,
          currentVersion: 1,
          createdById: ctx.userId,
          versions: { create: { version: 1, s3Key: vaultKey(opts.tenantId), uploadedById: ctx.userId } },
        },
      });
      await this.audit.logInTx(tx, "VAULT_DOCUMENT_CREATED", { tenantId: opts.tenantId, targetType: "VaultDocument", targetId: created.id, detail: { type: opts.type, title: opts.title } });
      return created;
    });
    // R26-D honesty: no bytes exist behind the recorded key yet.
    return { ...stripKey(doc), storage: vaultStorageHonesty({ version: 1 }) };
  }

  /** Upload a new version (N+1). Old versions are never overwritten. */
  async uploadVersion(documentId: string, note?: string) {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    const { row } = await this.withDocumentScope(documentId, async (tx, docRow) => {
      assertTenantAccess(docRow.tenantId);
      await this.assertCanWrite(tx, ctx.userId, documentId);
      const next = nextVaultVersion(docRow.currentVersion);
      const created = await tx.vaultVersion.create({
        data: { documentId, version: next, s3Key: vaultKey(docRow.tenantId), note: note ?? null, uploadedById: ctx.userId },
      });
      await tx.vaultDocument.update({ where: { id: documentId }, data: { currentVersion: next } });
      await this.audit.logInTx(tx, "VAULT_VERSION_UPLOADED", { tenantId: docRow.tenantId, targetType: "VaultDocument", targetId: documentId, detail: { version: next, note: note ?? null } });
      return { doc: docRow, row: created, version: next };
    });
    return { ...stripKey(row), storage: vaultStorageHonesty(row as never) };
  }

  /** Read a version. Access is checked on EVERY read: a revoked member's
   *  reads stop immediately, even for a version they read yesterday. */
  async readVersion(documentId: string, version: number) {
    const ctx = getTenantContext();
    const { row } = await this.withDocumentScope(documentId, async (tx, docRow) => {
      assertTenantAccess(docRow.tenantId);
      // VaultAccess_select is self/SA/Auditor: a non-SA reader sees only
      // their own grant rows, which is exactly what the access check needs.
      const grants = (await tx.vaultAccess.findMany({ where: { documentId } })) as never[];
      assertVaultVersionAccess(grants as never, { userId: ctx.userId, documentId, version, role: ctx.role });
      const versionRow = await tx.vaultVersion.findUnique({ where: { documentId_version: { documentId, version } } });
      if (!versionRow) throw new ForbiddenException("Unknown document version.");
      // Run21 (F-371): read-audit in the read tx. A failed audit now
      // fails the read (no unaudited vault read), and the read tx
      // briefly holds the audit advisory lock — accepted contention,
      // audit is the last step before commit.
      await this.audit.logInTx(tx, "VAULT_READ", { tenantId: docRow.tenantId, targetType: "VaultDocument", targetId: documentId, detail: { version, by: ctx.userId } });
      return { doc: docRow, row: versionRow };
    });
    return { ...stripKey(row), storage: vaultStorageHonesty(row as never) };
  }

  /** Grant a member access to a document (Super Admin only). Reason required. */
  async grantAccess(documentId: string, userId: string, reason: string, expiresAt?: Date | null) {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    if (ctx.role !== "SUPER_ADMIN") throw new ForbiddenException("Super Admin only.");
    if (!reason.trim()) throw new ForbiddenException("A grant reason is required.");
    if (expiresAt && expiresAt.getTime() <= Date.now()) throw new ForbiddenException("Vault access expiry must be in the future.");
    const { grant } = await withAgencyScope(async (tx) => {
      const docRow = await tx.vaultDocument.findUnique({ where: { id: documentId } });
      if (!docRow) throw new ForbiddenException("Unknown document.");
      const target = await tx.user.findUnique({ where: { id: userId } });
      if (!target || !target.isActive) throw new ForbiddenException("Vault access target is unknown or inactive.");
      if ((target.role === "CLIENT" || target.role === "VENDOR") && target.tenantId !== docRow.tenantId) {
        throw new ForbiddenException("Vault access cannot cross clients.");
      }
      const created = await tx.vaultAccess.create({
        data: { documentId, userId, grantedById: ctx.userId, reason, expiresAt: expiresAt ?? null },
      });
      await this.audit.logInTx(tx, "VAULT_ACCESS_GRANTED", { tenantId: docRow.tenantId, targetType: "VaultDocument", targetId: documentId, detail: { userId, reason } });
      return { doc: docRow, grant: created };
    });
    return grant;
  }

  /** Revoke a member's access. Revocation is a timestamp — reads stop now. */
  async revokeAccess(accessId: string, revokeReason: string) {
    assertNotPreviewMutation();
    const ctx = getTenantContext();
    if (ctx.role !== "SUPER_ADMIN") throw new ForbiddenException("Super Admin only.");
    if (!revokeReason.trim()) throw new ForbiddenException("A revoke reason is required.");
    const { updated } = await withAgencyScope(async (tx) => {
      const grantRow = await tx.vaultAccess.findUnique({ where: { id: accessId } });
      if (!grantRow) throw new ForbiddenException("Unknown access grant.");
      if (grantRow.revokedAt) throw new ForbiddenException("Access is already revoked.");
      const row = await tx.vaultAccess.update({
        where: { id: accessId },
        data: { revokedAt: new Date(), revokedById: ctx.userId, revokeReason },
      });
      await this.audit.logInTx(tx, "VAULT_ACCESS_REVOKED", { targetType: "VaultDocument", targetId: grantRow.documentId, detail: { userId: grantRow.userId, revokeReason } });
      return { grant: grantRow, updated: row };
    });
    return updated;
  }

  /** Request an e-signature. STUB — throws ESIGN_NOT_CONFIGURED (no
   *  provider connected, no signature sent, nothing marked signed). */
  requestEsign(documentId: string, version: number, signerUserId: string, signerEmail: string): never {
    assertNotPreviewMutation();
    return requestSignature({ documentId, version, signerUserId, signerEmail });
  }

  /** Who can write (upload new versions): Super Admin, Admin, or a member
   *  holding the document's tenant scope + a live VaultAccess grant.
   *  Clients never write. */
  private async assertCanWrite(tx: Prisma.TransactionClient, userId: string, documentId: string) {
    const ctx = getTenantContext();
    if (ctx.role === "SUPER_ADMIN") return; // Admin has NO write bypass: grant required like everyone else.
    if (ctx.role === "CLIENT") throw new ForbiddenException("Clients cannot upload vault versions.");
    const grants = (await tx.vaultAccess.findMany({ where: { documentId } })) as never[];
    assertVaultVersionAccess(grants as never, { userId, documentId, version: 1, role: ctx.role });
  }

  /** Run fn in the scope that can see this document. A document id alone
   *  carries no tenant: agency roles use agency scope (Admin still sees
   *  no VaultDocument rows at the DB layer — vault is SA/Auditor/AM/
   *  grant-holder only); staff/client probe ONLY their accessible
   *  tenants, one tenant-scoped tx each. */
  private async withDocumentScope<T>(
    documentId: string,
    fn: (tx: Prisma.TransactionClient, doc: { id: string; tenantId: string; currentVersion: number }) => Promise<T>,
  ): Promise<T> {
    const ctx = getTenantContext();
    const candidates: (string | null)[] = ctx.accessibleTenantIds === null ? [null] : ctx.accessibleTenantIds;
    for (const candidate of candidates) {
      const result = await withScopedTx(candidate, async (tx) => {
        const doc = await tx.vaultDocument.findUnique({ where: { id: documentId } });
        if (!doc) return null;
        return { value: await fn(tx, doc) };
      });
      if (result) return result.value;
    }
    throw new ForbiddenException("Unknown document.");
  }
}
