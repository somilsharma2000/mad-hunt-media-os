// apps/api/src/audit/audit.service.ts
// Append-only audit log (ROLES-DEEP §1.3). NO role, including Super Admin,
// can edit or delete an entry in the application. There is no update/delete
// method in this service on purpose — if one is ever added, the Guardian
// review must approve it in writing first. Entries are written, never edited.
// DB-level backstop: migration revokes UPDATE/DELETE on "AuditLog" from the
// app role and RLS has no update/delete policy (deny by default).
//
// Run20 (F-371): this was the second, unserialised chain writer —
// ORDER BY createdAt DESC head + .catch(() => null) genesis swallow, in
// a separate tx from the insert, never taking the advisory lock, so
// interleaved AuditService + repository appends forked/reused prevHash.
// Now both writers route through appendAuditChain (stale-client
// adapter): advisory xact lock + tip + insert in ONE tx,
// fail-closed head reads.
// Run21 (F-371 closure attempt): tip is the GLOBAL head for every
// role via SECURITY DEFINER app_audit_chain_head() (migration
// 20261209030000; pre-existing fork rows NOT repaired — see its
// header), and every known log() caller (crm/specialists/
// assignments/threads/vault) rewired to logInTx inside its mutation
// tx, so mutation + audit commit or roll back together. log()
// remains only for a genuinely standalone append with no mutation
// tx; new callers with a tx must use logInTx.
//  - Run20 E routed the auth/* direct writers through
//    appendAuditChain too; no known genesis bypass remains. New
//    writers must use logInTx/appendAuditChain, never direct create.
import { ForbiddenException, Injectable } from "@nestjs/common";
import type { AuditLog, Prisma } from "@agency-os/db";
import { withAgencyScope, withScopedTx } from "../tenancy/tenant.prisma";
import { assertTenantAccess, getTenantContext } from "../tenancy/tenant-context";
import { appendAuditChain } from "../domain/stale-client-adapter";
import { buildAuditEntry } from "./audit";

export interface AuditLogOptions {
  tenantId?: string | null;
  targetType?: string;
  targetId?: string;
  grantId?: string;
  eventId?: string;
  detail?: Record<string, unknown>;
  before?: unknown;
  after?: unknown;
}

@Injectable()
export class AuditService {
  /** Append inside the CALLER's transaction (same tx as the mutation —
   *  the preferred path). Actor/action/tenant default from the request
   *  context exactly as log(). A visible eventId replay is a no-op; an
   *  invisible one surfaces the unique violation and aborts the
   *  caller's tx (never swallowed here — the tx is already aborted). */
  async logInTx(
    tx: Prisma.TransactionClient, action: string, opts: AuditLogOptions = {},
  ): Promise<void> {
    const ctx = getTenantContext();
    await appendAuditChain(
      tx,
      (prevHash) => buildAuditEntry(
        {
          actorId: ctx.userId,
          action,
          tenantId: opts.tenantId ?? ctx.tenantId,
          targetType: opts.targetType,
          targetId: opts.targetId,
          grantId: opts.grantId,
          eventId: opts.eventId,
          detail: opts.detail,
          before: opts.before,
          after: opts.after,
        },
        prevHash,
      ),
      async (entry) => { await tx.auditLog.create({ data: entry }); },
      { eventId: opts.eventId ?? null },
    );
  }

  /** Standalone append: lock + tip + insert in ONE scoped tx (was two
   *  actor-scope txs with a swallowed head read). Scope: SA/Admin/
   *  Auditor agency scope, everyone else actor scope; the tip is the
   *  global head in both (Run21 definer function). Insert policy
   *  (actorId = app_user_id) holds in both scopes. Prefer logInTx
   *  whenever a mutation tx exists (all known callers now do). */
  async log(action: string, opts: AuditLogOptions = {}): Promise<void> {
    try {
      await withScopedTx(null, (tx) => this.logInTx(tx, action, opts));
    } catch (err: unknown) {
      // Idempotent replay: same eventId already appended (by a writer
      // this scope could not see, so the in-tx pre-check missed it) =
      // success, no dup. Caught OUTSIDE the tx: the unique violation
      // aborted it, so nothing partial commits. Any P2002 with an
      // eventId keeps the pre-Run20 replay semantics.
      if (opts.eventId && (err as { code?: string })?.code === "P2002") return;
      throw err;
    }
  }

  // Read-only query. Super Admin / Auditor / Admin only (Admin: operations
  // audit, still zero money data — audit detail is redacted at write time).
  // There is deliberately no update or delete method anywhere in this codebase.
  async listForTenant(tenantId: string, limit = 100): Promise<AuditLog[]> {
    const ctx = getTenantContext();
    if (ctx.role !== "SUPER_ADMIN" && ctx.role !== "AUDITOR" && ctx.role !== "ADMIN") {
      throw new ForbiddenException("Audit log is not available to this role.");
    }
    assertTenantAccess(tenantId);
    const take = Math.min(Math.max(1, Math.floor(limit) || 100), 500);
    return withAgencyScope((tx) =>
      tx.auditLog.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" }, take }),
    );
  }
}
