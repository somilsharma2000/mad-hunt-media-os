// R31-A connections persistence boundary (Super Admin only).
// RLS backstop: Connection/EncryptedToken policies are
// app_agency_wide() AND app_role()='SUPER_ADMIN' (foundation migration),
// so this repository runs in agency scope and the DB itself refuses
// every non-SA role. NO-DATA-MIX on top of that: every write below is
// pinned by (id, tenantId) — a slot's tenant can never be re-pointed
// by an update — and EncryptedToken rows are stamped with the slot's
// own tenantId (NULL = agency-level), never a caller-supplied value.
// Token material is write-only here: selects expose hasCredential
// (existence) only, never ciphertext/nonce.
import { Injectable } from "@nestjs/common";
import type { ConnectionState, ConnectionType, Prisma } from "@agency-os/db";
import { AuditService, type AuditLogOptions } from "../audit/audit.service";
import { conflict } from "../domain/errors";
import { withAgencyScope } from "../tenancy/tenant.prisma";
import {
  PROVIDER_REVOKE_OUTBOX_EVENT, type ProviderRevokeOutboxEvent,
} from "./provider-revoke";

export interface ConnectionRow {
  id: string;
  tenantId: string | null;
  type: string;
  externalAccountId: string | null;
  state: string;
  label: string | null;
  scopes: string[];
  connectedById: string | null;
  lastSyncAt: Date | string | null;
  tokenExpiresAt: Date | string | null;
  tokenExpiryNote: string | null;
  lastError: string | null;
  quotaUsedPct: number | null;
  /** R33-D verification proof; optional so pre-R33 fakes stay valid.
   *  Absent/null = never provider-verified. */
  providerVerifiedAt?: Date | string | null;
  verifiedExternalAccountId?: string | null;
  grantedScopes?: string[];
  version: number;
  createdAt: Date | string;
  updatedAt: Date | string;
  /** Existence only — ciphertext/nonce never leave the DB layer. */
  hasCredential: boolean;
}

export interface CreateSlotData {
  tenantId: string | null;
  type: string;
  externalAccountId: string | null;
  label: string | null;
  scopes: string[];
}

export interface UpdateSlotData {
  label?: string | null;
  externalAccountId?: string | null;
  scopes?: string[];
  state?: string;
  connectedById?: string | null;
  providerVerifiedAt?: Date | null;
  verifiedExternalAccountId?: string | null;
  grantedScopes?: string[];
  tokenExpiresAt?: Date | null;
  lastError?: string | null;
}

/** R36-B: one provider-revoke manual-action outbox row (R35-C). */
export interface ProviderRevokeManualActionRow {
  id: string;
  tenantId: string | null;
  dedupeKey: string | null;
  status: string;
  payload: unknown;
  createdAt: Date | string;
  processedAt: Date | string | null;
}

export interface AuditRecord {
  eventId: string;
  targetId: string | null;
  detail: unknown;
}

export interface ConnectionsTx {
  /** Serialise one logical operation inside this tx (advisory xact lock). */
  lock(scopeKey: string): Promise<void>;
  findTenant(tenantId: string): Promise<{ id: string; status: string } | null>;
  /** tenantId undefined = all slots (SA list); null = agency-level only. */
  list(tenantId: string | null | undefined): Promise<ConnectionRow[]>;
  findById(id: string): Promise<ConnectionRow | null>;
  findSlot(
    tenantId: string | null, type: string, externalAccountId: string | null,
  ): Promise<ConnectionRow | null>;
  createSlot(data: CreateSlotData): Promise<ConnectionRow>;
  /** Pinned by (id, tenantId); expectedVersion adds optimistic locking.
   *  Returns null when nothing matched (missing / wrong tenant / stale). */
  updateSlot(
    id: string, tenantId: string | null, data: UpdateSlotData,
    expectedVersion?: number,
  ): Promise<ConnectionRow | null>;
  /** Store encrypted material only. tenantId is the slot's own scope.
   *  Update is pinned by (connectionId, tenantId) and never rewrites
   *  tenantId; an existing row under a different tenant fails 409
   *  (R33-B / R32-E S2 — a corrupt/copied row is never re-tenanted). */
  upsertToken(
    connectionId: string, tenantId: string | null,
    ciphertext: Buffer, nonce: Buffer, expiresAt: Date | null,
    keyVersion?: number,
  ): Promise<void>;
  deleteToken(connectionId: string, tenantId: string | null): Promise<number>;
  /** R35-C: durable provider-revoke manual-action record, written in
   *  the SAME tx as local token deletion + audit (failure rolls the
   *  whole revoke back — no silent local-only deletion). Payload is
   *  secret-free by construction (provider-revoke.ts). Caller holds
   *  the per-connection advisory lock, so the dedupe pre-check is
   *  serialised; duplicate = already enqueued for this occurrence. */
  enqueueProviderRevokeOutbox(
    event: ProviderRevokeOutboxEvent,
  ): Promise<{ duplicate: boolean }>;
  /** R36-B manual-revoke closure lookup, pinned by (aggregateId =
   *  connection, tenantId, eventType). With dedupeKey: that exact row
   *  in ANY status (so an already-closed record is detected, never
   *  overwritten). Without: the OLDEST still-PENDING record for the
   *  slot, or null. Optional on the interface so pre-R36 test fakes
   *  stay valid; the Prisma repository always implements it and the
   *  service fails closed when absent. */
  findProviderRevokeManualAction?(
    connectionId: string, tenantId: string | null, dedupeKey?: string,
  ): Promise<ProviderRevokeManualActionRow | null>;
  /** R36-B: close one PENDING manual-action row (status DELIVERED =
   *  closed by SA assertion, never provider confirmation), pinned by
   *  (id, tenantId, eventType, status=PENDING). Returns rows written;
   *  anything but 1 aborts the closure tx in the service. */
  closeProviderRevokeManualAction?(
    id: string, tenantId: string | null,
    payload: Record<string, unknown>, processedAt: Date,
  ): Promise<number>;
  findAudit(eventId: string): Promise<AuditRecord | null>;
  appendAudit(action: string, opts: AuditLogOptions): Promise<void>;
}

export interface ConnectionsRepository {
  run<T>(fn: (tx: ConnectionsTx) => Promise<T>): Promise<T>;
}

/** R33-B (R32-E S2): decide create vs pinned update for a token row.
 *  existingTenantId undefined = no row yet; null = agency-level row.
 *  Any tenant mismatch throws — the row is never silently re-tenanted. */
export function planTokenUpsert(
  existingTenantId: string | null | undefined, tenantId: string | null,
): "create" | "update" {
  if (existingTenantId === undefined) return "create";
  if (existingTenantId !== tenantId)
    throw conflict(
      "stored credential belongs to a different tenant scope; refusing to overwrite or re-tenant it",
      "CONNECTION_TOKEN_TENANT_MISMATCH",
    );
  return "update";
}

const SELECT = {
  id: true, tenantId: true, type: true, externalAccountId: true,
  state: true, label: true, scopes: true, connectedById: true,
  lastSyncAt: true, tokenExpiresAt: true, tokenExpiryNote: true,
  lastError: true, quotaUsedPct: true, version: true,
  providerVerifiedAt: true, verifiedExternalAccountId: true,
  grantedScopes: true,
  createdAt: true, updatedAt: true,
  token: { select: { id: true } },
} satisfies Prisma.ConnectionSelect;

type Selected = Prisma.ConnectionGetPayload<{ select: typeof SELECT }>;

const toRow = (r: Selected): ConnectionRow => {
  const { token, ...rest } = r;
  return { ...rest, hasCredential: token !== null };
};

@Injectable()
export class PrismaConnectionsRepository implements ConnectionsRepository {
  constructor(private readonly audit: AuditService) {}

  run<T>(fn: (tx: ConnectionsTx) => Promise<T>): Promise<T> {
    // Agency scope: SA/Admin/Auditor wrapper-side, but Connection RLS
    // narrows to SUPER_ADMIN at the DB; the service also asserts SA
    // before any repository call (defence in depth, three layers).
    return withAgencyScope((tx) => fn(this.wrap(tx)));
  }

  private wrap(tx: Prisma.TransactionClient): ConnectionsTx {
    const findPinned = async (
      id: string, tenantId: string | null,
    ): Promise<ConnectionRow | null> => {
      const row = await tx.connection.findFirst({
        where: { id, tenantId }, select: SELECT,
      });
      return row ? toRow(row) : null;
    };
    return {
      lock: async (scopeKey) => {
        await tx.$executeRawUnsafe(
          "SELECT pg_advisory_xact_lock(hashtext($1))", scopeKey,
        );
      },
      findTenant: (tenantId) =>
        tx.tenant.findFirst({ where: { id: tenantId }, select: { id: true, status: true } }),
      list: async (tenantId) => {
        const rows = await tx.connection.findMany({
          where: tenantId === undefined ? {} : { tenantId },
          select: SELECT,
          orderBy: [{ tenantId: "asc" }, { type: "asc" }, { createdAt: "asc" }],
        });
        return rows.map(toRow);
      },
      findById: async (id) => {
        const row = await tx.connection.findFirst({ where: { id }, select: SELECT });
        return row ? toRow(row) : null;
      },
      findSlot: async (tenantId, type, externalAccountId) => {
        const row = await tx.connection.findFirst({
          where: { tenantId, type: type as ConnectionType, externalAccountId },
          select: SELECT,
        });
        return row ? toRow(row) : null;
      },
      createSlot: async (data) => toRow(await tx.connection.create({
        data: {
          tenantId: data.tenantId,
          type: data.type as ConnectionType,
          externalAccountId: data.externalAccountId,
          label: data.label,
          scopes: data.scopes,
          state: "NOT_CONNECTED",
        },
        select: SELECT,
      })),
      updateSlot: async (id, tenantId, data, expectedVersion) => {
        const { count } = await tx.connection.updateMany({
          where: {
            id, tenantId,
            ...(expectedVersion !== undefined ? { version: expectedVersion } : {}),
          },
          data: {
            ...(data.label !== undefined ? { label: data.label } : {}),
            ...(data.externalAccountId !== undefined
              ? { externalAccountId: data.externalAccountId } : {}),
            ...(data.scopes !== undefined ? { scopes: data.scopes } : {}),
            ...(data.state !== undefined ? { state: data.state as ConnectionState } : {}),
            ...(data.connectedById !== undefined ? { connectedById: data.connectedById } : {}),
            ...(data.providerVerifiedAt !== undefined ? { providerVerifiedAt: data.providerVerifiedAt } : {}),
            ...(data.verifiedExternalAccountId !== undefined ? { verifiedExternalAccountId: data.verifiedExternalAccountId } : {}),
            ...(data.grantedScopes !== undefined ? { grantedScopes: data.grantedScopes } : {}),
            ...(data.tokenExpiresAt !== undefined ? { tokenExpiresAt: data.tokenExpiresAt } : {}),
            ...(data.lastError !== undefined ? { lastError: data.lastError } : {}),
            version: { increment: 1 },
          },
        });
        return count === 0 ? null : findPinned(id, tenantId);
      },
      upsertToken: async (connectionId, tenantId, ciphertext, nonce, expiresAt, keyVersion = 1) => {
        // Uint8Array.from copies into a plain ArrayBuffer for Prisma Bytes.
        const ct = Uint8Array.from(ciphertext);
        const nn = Uint8Array.from(nonce);
        // R33-B (R32-E S2): the old upsert keyed by connectionId alone
        // and rewrote tenantId on update — a corrupt/copied token row
        // would be silently re-tenanted. Read-then-pin instead: create
        // stamps the slot tenant; update is pinned (connectionId,
        // tenantId) and never touches tenantId; mismatch fails 409.
        // The service holds the per-connection advisory lock, so the
        // read/create window is serialised; a racing create outside
        // that lock hits the unique constraint and aborts the tx
        // (fail-closed, never a silent overwrite).
        const existing = await tx.encryptedToken.findFirst({
          where: { connectionId }, select: { tenantId: true },
        });
        const plan = planTokenUpsert(
          existing ? existing.tenantId : undefined, tenantId,
        );
        if (plan === "create") {
          await tx.encryptedToken.create({
            data: { connectionId, tenantId, ciphertext: ct, nonce: nn, expiresAt, keyVersion },
          });
          return;
        }
        const { count } = await tx.encryptedToken.updateMany({
          where: { connectionId, tenantId },
          data: { ciphertext: ct, nonce: nn, expiresAt, keyVersion },
        });
        if (count === 0)
          throw conflict(
            "stored credential belongs to a different tenant scope; refusing to overwrite or re-tenant it",
            "CONNECTION_TOKEN_TENANT_MISMATCH",
          );
      },
      deleteToken: async (connectionId, tenantId) => {
        const { count } = await tx.encryptedToken.deleteMany({
          where: { connectionId, tenantId },
        });
        return count;
      },
      enqueueProviderRevokeOutbox: async (event) => {
        // SA scope can SELECT OutboxEvent, so the dedupe pre-check is
        // visible (unlike non-SA enqueuers, F-370). createMany = no
        // RETURNING clause. A racing insert outside the connection
        // lock hits the dedupeKey unique constraint and aborts the
        // tx (fail-closed, never a duplicate manual-action record).
        const existing = await tx.outboxEvent.findFirst({
          where: { dedupeKey: event.dedupeKey }, select: { id: true },
        });
        if (existing) return { duplicate: true };
        const inserted = await tx.outboxEvent.createMany({
          data: [{
            tenantId: event.tenantId,
            aggregateType: event.aggregateType,
            aggregateId: event.aggregateId,
            eventType: event.eventType,
            payload: event.payload as Prisma.InputJsonValue,
            dedupeKey: event.dedupeKey,
          }],
        });
        if (inserted.count !== 1)
          throw new Error(
            `Provider-revoke outbox insert wrote ${inserted.count} rows, expected 1`,
          );
        return { duplicate: false };
      },
      findProviderRevokeManualAction: async (connectionId, tenantId, dedupeKey) => {
        // SA scope SELECTs OutboxEvent (RLS SA-only); tenant pin keeps
        // one client's manual record unreachable from another's slot.
        const row = await tx.outboxEvent.findFirst({
          where: {
            aggregateType: "Connection", aggregateId: connectionId,
            tenantId, eventType: PROVIDER_REVOKE_OUTBOX_EVENT,
            ...(dedupeKey ? { dedupeKey } : { status: "PENDING" as const }),
          },
          select: {
            id: true, tenantId: true, dedupeKey: true, status: true,
            payload: true, createdAt: true, processedAt: true,
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        return row ? { ...row, status: row.status as string } : null;
      },
      closeProviderRevokeManualAction: async (id, tenantId, payload, processedAt) => {
        // Pinned update: only a still-PENDING row for this tenant can
        // close; a racing closure makes count 0 and the service aborts.
        const { count } = await tx.outboxEvent.updateMany({
          where: {
            id, tenantId, eventType: PROVIDER_REVOKE_OUTBOX_EVENT,
            status: "PENDING",
          },
          data: {
            status: "DELIVERED", processedAt,
            payload: payload as Prisma.InputJsonValue,
          },
        });
        return count;
      },
      findAudit: async (eventId) => {
        const found = await tx.auditLog.findFirst({
          where: { eventId },
          select: { eventId: true, targetId: true, detail: true },
        });
        return found?.eventId
          ? { eventId: found.eventId, targetId: found.targetId, detail: found.detail }
          : null;
      },
      appendAudit: (action, opts) => this.audit.logInTx(tx, action, opts),
    };
  }
}
