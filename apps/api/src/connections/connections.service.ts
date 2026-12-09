// R31-A connections backend — the ONE Super Admin integrations section
// gets a real API (R30-D BLOCK #2: previously demo UI, no backend).
//
// Laws:
// - SUPER_ADMIN only, server-side, every operation (controller @Roles +
//   this service + RLS SA-only policy). Preview sessions refused whole.
// - A slot is a (client|agency, type, externalAccountId) mapping. Its
//   tenant/type are immutable after creation; every write is pinned by
//   (id, tenantId). Data never mixes: a credential can only ever be
//   stored under its own slot's tenant, AAD-bound to connection+tenant.
// - NO fake connected: storing a credential lands PENDING_APPROVAL
//   (setup_pending, credentialStored, providerVerified=false). Only a
//   future provider OAuth/verification flow may set CONNECTED; no
//   request field can set state/status directly (strict DTOs).
// - Secrets: accepted once over the SA route, encrypted AES-256-GCM
//   via TokenEncryption, never stored plaintext, never returned, never
//   audited raw or plain-hashed. Sole exception (R33-B): a keyed HMAC
//   fingerprint in audit detail so an idempotent replay can prove it
//   carries the SAME credential — without the vault key it reveals
//   nothing and cannot be dictionary-checked. TOKEN_ENCRYPTION_KEY
//   absent/malformed = honest 503 NOT_CONNECTED, nothing stored, no
//   plaintext fallback.
// - test-slot never fakes success: no verified provider adapter exists
//   yet, so it reports NOT_CONNECTED with the precise reason.
// - Idempotency: create/credential/revoke accept idempotencyKey,
//   replayed via audit eventId (import-module precedent); natural
//   slot uniqueness is the second line. Audit detail carries type /
//   tenant / state transition only — no label, account id, or secret.
import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { CONNECTION_TYPES } from "@agency-os/shared";
import { hasFreshHardwareMfa } from "../auth/oidc";
import {
  conflict, forbidden, notFoundOpaque, unavailable, validation,
} from "../domain/errors";
import {
  TOKEN_ENCRYPTION_KEY_ENV, TOKEN_ENCRYPTION_KEY_PREVIOUS_ENV,
  TokenEncryption, TokenEncryptionNotConfiguredError,
  parseTokenEncryptionKey, tokenAadContext,
} from "../security/token-encryption";
import type {
  ConnectionRow, ConnectionsRepository, ConnectionsTx,
} from "./connections-repository";
import {
  allProviderSlots, providerForType, providerSlotStatus,
  type ProviderSlotStatus,
} from "./oauth/provider-registry";
import { saGetReadDetail, saListReadDetail } from "../audit/sa-read-audit";
import {
  buildManualRevokeClosurePayload, buildProviderRevokeOutboxEvent,
  planProviderRevocation, readManualRevokeClosure,
  type ManualRevokeClosure, type ProviderRevocationPlan,
} from "./provider-revoke";
import { redactSecrets } from "../audit/audit";

export interface ConnectionsActor {
  id: string;
  role: string;
  isActive?: boolean;
  isPreview?: boolean;
  /** Verified-token amr + auth_time, installed by KeycloakGuard into
   *  the tenant context and copied by the controller. NEVER from a
   *  header/body. Absent = not proven, step-up fails closed. Preview
   *  contexts carry []/null and are refused before step-up anyway. */
  authMethods?: readonly string[];
  authTimeSec?: number | null;
}

export const STEP_UP_REASON = "STEP_UP_HARDWARE_MFA_REQUIRED";

/** R33-A step-up gate (R32-E S1) for mutating connection ops: create,
 *  storeCredential, externalAccountId remap, scopes change, revoke,
 *  OAuth start/complete. Call AFTER the SA/preview assert, BEFORE any
 *  state/audit write, credential handling, idempotent replay or OAuth
 *  state consumption — a stolen SA bearer alone cannot
 *  revoke->remap->store. Reuses break-glass freshness (amr hwk +
 *  auth_time within 10 minutes, auth/oidc hasFreshHardwareMfa);
 *  acr/otp/pwd/absent/stale never satisfy it. Reads, label-only edits
 *  and the honest test-slot stay ungated. Success audit detail carries
 *  stepUpVerified:true only — never amr/auth_time/secret. */
export function assertConnectionsStepUp(
  actor: ConnectionsActor, operation: string,
): void {
  if (!hasFreshHardwareMfa(actor?.authMethods, actor?.authTimeSec))
    throw forbidden(
      `Step-up required: ${operation} needs a fresh hardware-MFA authentication (within 10 minutes). Re-authenticate with your hardware key and retry; nothing was changed.`,
      STEP_UP_REASON,
    );
}

export type ConnectionStatus = "setup_pending" | "connected" | "revoked" | "error";

export interface ConnectionView {
  id: string;
  tenantId: string | null;
  scope: "client" | "agency";
  type: string;
  /** Task vocabulary, derived honestly from DB state + credential. */
  status: ConnectionStatus;
  /** Raw DB enum, exposed so no information is lost in mapping. */
  state: string;
  label: string | null;
  externalAccountId: string | null;
  scopes: string[];
  credentialStored: boolean;
  providerVerified: boolean;
  providerVerifiedAt: string | null;
  grantedScopes: string[];
  connectedById: string | null;
  lastSyncAt: string | null;
  tokenExpiresAt: string | null;
  tokenExpiryNote: string | null;
  lastError: string | null;
  quotaUsedPct: number | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

const VERIFIED_STATES = new Set(["CONNECTED", "EXPIRING_SOON", "STALE", "DEGRADED"]);

/** R33-D: verification is a stored proof, not a state guess — credential
 *  present AND providerVerifiedAt set AND the verified account still
 *  equals the slot's pinned externalAccountId. Anything else is false. */
export function isProviderVerified(
  row: Pick<ConnectionRow, "hasCredential" | "externalAccountId"
    | "providerVerifiedAt" | "verifiedExternalAccountId">,
): boolean {
  return row.hasCredential && Boolean(row.providerVerifiedAt)
    && Boolean(row.verifiedExternalAccountId)
    && row.verifiedExternalAccountId === row.externalAccountId;
}

// R32-E: frozen clients (mirror domain/client-offboarding.ts
// FROZEN_CLIENT_STATUSES). The offboarding sweep disconnects + deletes
// tokens; without this check a slot/credential could be re-created for
// an archived client afterwards, resurrecting token material the sweep
// just destroyed. Agency-level slots (tenantId null) are unaffected.
const FROZEN_TENANT_STATUSES = new Set(["OFFBOARDING", "ARCHIVED", "CHURNED"]);

async function assertTenantConnectable(
  tx: ConnectionsTx, tenantId: string | null,
): Promise<void> {
  if (tenantId === null) return;
  const tenant = await tx.findTenant(tenantId);
  if (!tenant) throw notFoundOpaque(); // unknown client: opaque, no existence leak
  if (FROZEN_TENANT_STATUSES.has(tenant.status))
    throw conflict(
      "client is offboarding/archived/churned; connections are frozen for this client",
      "CONNECTION_TENANT_FROZEN",
    );
}

export function deriveStatus(
  row: Pick<ConnectionRow, "state" | "hasCredential"> & { providerVerified?: boolean },
): ConnectionStatus {
  if (row.state === "DISCONNECTED") return "revoked";
  if (row.state === "DEGRADED") return "error";
  if (row.state === "CONNECTED" || row.state === "EXPIRING_SOON" || row.state === "STALE") {
    // A verified state without token material — or, when the caller
    // supplies the R33-D proof flag, without provider verification —
    // is an inconsistency, never a connection to present as live.
    return row.hasCredential && row.providerVerified !== false ? "connected" : "error";
  }
  return "setup_pending"; // NOT_CONNECTED | PENDING_APPROVAL
}

const iso = (v: Date | string | null): string | null =>
  v === null ? null : v instanceof Date ? v.toISOString() : v;

export function toView(row: ConnectionRow): ConnectionView {
  const providerVerified = isProviderVerified(row);
  return {
    id: row.id,
    tenantId: row.tenantId,
    scope: row.tenantId === null ? "agency" : "client",
    type: row.type,
    status: deriveStatus({ ...row, providerVerified }),
    state: row.state,
    label: row.label,
    externalAccountId: row.externalAccountId,
    scopes: [...row.scopes],
    credentialStored: row.hasCredential,
    providerVerified: VERIFIED_STATES.has(row.state) && providerVerified,
    providerVerifiedAt: iso(row.providerVerifiedAt ?? null),
    grantedScopes: [...(row.grantedScopes ?? [])],
    connectedById: row.connectedById,
    lastSyncAt: iso(row.lastSyncAt),
    tokenExpiresAt: iso(row.tokenExpiresAt),
    tokenExpiryNote: row.tokenExpiryNote,
    lastError: row.lastError,
    quotaUsedPct: row.quotaUsedPct,
    version: row.version,
    createdAt: iso(row.createdAt) as string,
    updatedAt: iso(row.updatedAt) as string,
  };
}

// --- strict DTO parsing -----------------------------------------------------

type Body = Record<string, unknown>;

function bodyObject(input: unknown): Body {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw validation("request body must be a JSON object", "DTO");
  return input as Body;
}

function rejectUnknown(body: Body, allowed: readonly string[]): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key))
      throw validation(`unknown field "${key}"`, "DTO");
  }
}

function optString(
  body: Body, key: string, max: number,
): string | null | undefined {
  const v = body[key];
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== "string" || v.trim().length === 0 || v.trim().length > max)
    throw validation(`${key} must be a non-empty string of at most ${max} chars or null`, "DTO");
  return v.trim();
}

function optScopes(body: Body): string[] | undefined {
  const v = body.scopes;
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 50
    || v.some((s) => typeof s !== "string" || !s.trim() || s.trim().length > 128))
    throw validation("scopes must be an array of at most 50 non-empty strings (<=128 chars)", "DTO");
  return [...new Set(v.map((s) => (s as string).trim()))];
}

function idempotencyKey(body: Body, required: boolean): string | null {
  const v = body.idempotencyKey;
  if (v === undefined || v === null) {
    if (required) throw validation("idempotencyKey is required (8-128 chars)", "IDEMPOTENCY_KEY");
    return null;
  }
  if (typeof v !== "string" || v.trim().length < 8 || v.trim().length > 128)
    throw validation("idempotencyKey must be 8-128 chars", "IDEMPOTENCY_KEY");
  return v.trim();
}

const payloadHash = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

// R33-B (R32-E S1): credential replay used to check only the slot, so
// same idempotencyKey + different credential returned replayed:true
// and rotation silently never happened. The audit detail now carries
// a keyed HMAC fingerprint of the exact payload (credential + expiry),
// bound to connection+tenant. Key = HKDF subkey of the vault key
// (domain-separated, never the raw AES key, never a plain hash), so
// the fingerprint cannot be dictionary-checked from the audit log.
// Candidates cover current + previous vault key so a replay still
// verifies across a key rotation; index 0 (current) is what is stored.
// Callers must have passed TokenEncryption.fromEnv first, so parsing
// here cannot throw a new error.
const FINGERPRINT_INFO = "connection-credential-idempotency-fingerprint:v1";

function credentialFingerprints(
  env: Record<string, string | undefined>,
  connectionId: string, tenantId: string | null,
  credential: string, tokenExpiresAt: Date | null,
): string[] {
  const message = JSON.stringify([
    FINGERPRINT_INFO, connectionId, tenantId,
    tokenExpiresAt?.toISOString() ?? null, credential,
  ]);
  const fingerprints: string[] = [];
  for (const envName of [TOKEN_ENCRYPTION_KEY_ENV, TOKEN_ENCRYPTION_KEY_PREVIOUS_ENV]) {
    if (!env[envName]?.trim()) continue;
    const vaultKey = parseTokenEncryptionKey(env[envName], envName);
    const subkey = Buffer.from(
      hkdfSync("sha256", vaultKey, Buffer.alloc(0), FINGERPRINT_INFO, 32),
    );
    const fp = createHmac("sha256", subkey).update(message).digest("hex");
    if (!fingerprints.includes(fp)) fingerprints.push(fp);
  }
  return fingerprints;
}

function fingerprintMatches(stored: unknown, candidates: readonly string[]): boolean {
  // Missing/malformed stored fingerprint (pre-R33 audit row) can never
  // prove sameness — fail closed, operator retries with a fresh key.
  if (typeof stored !== "string" || !/^[0-9a-f]{64}$/.test(stored)) return false;
  const storedBuf = Buffer.from(stored, "hex");
  return candidates.some((c) => timingSafeEqual(storedBuf, Buffer.from(c, "hex")));
}

export class ConnectionsService {
  constructor(
    private readonly repo: ConnectionsRepository,
    private readonly env: Record<string, string | undefined> = process.env,
  ) {}

  private assertSa(actor: ConnectionsActor): void {
    if (!actor?.id?.trim()) throw forbidden("No actor identity.", "AUTHZ");
    if (actor.isActive === false) throw forbidden("Inactive/offboarded user.", "AUTHZ");
    if (actor.isPreview)
      throw forbidden("Connections are Super Admin-only and unavailable in preview.", "AUTHZ");
    if (actor.role !== "SUPER_ADMIN")
      throw forbidden("Connections are Super Admin-only.", "AUTHZ");
  }

  private encryptionGate(): { state: "CONFIGURED" | "NOT_CONFIGURED"; reason: string } {
    return TokenEncryption.status(this.env);
  }

  async list(
    actor: ConnectionsActor, tenantId: string | null | undefined,
  ): Promise<{
    encryption: { state: string; reason: string };
    /** R32-B provider adapter slots: always NOT_CONNECTED + reason. */
    oauthSlots: ProviderSlotStatus[];
    types: readonly string[];
    slots: ConnectionView[];
    counts: Record<ConnectionStatus | "total", number>;
  }> {
    this.assertSa(actor);
    if (tenantId !== undefined && tenantId !== null
      && (typeof tenantId !== "string" || !tenantId.trim()))
      throw validation("tenantId filter must be a non-empty string", "DTO");
    // R34-E: SA roster/footprint read is audited in the same tx
    // (fail-closed: audit failure = read failure, never unaudited).
    const rows = await this.repo.run(async (tx) => {
      const listed = await tx.list(tenantId);
      await tx.appendAudit("CONNECTION_LIST_READ", {
        tenantId: tenantId ?? null, targetType: "Connection",
        detail: saListReadDetail({
          tenantFilter: tenantId, slotCount: listed.length,
          types: listed.map((r) => r.type),
        }),
      });
      return listed;
    });
    const slots = rows.map(toView);
    const counts: Record<ConnectionStatus | "total", number> = {
      total: slots.length, setup_pending: 0, connected: 0, revoked: 0, error: 0,
    };
    for (const s of slots) counts[s.status] += 1;
    // Counts are SLOT counts from DB rows — never a "connected" claim
    // beyond deriveStatus, and no metrics are synthesised here.
    return {
      encryption: this.encryptionGate(), oauthSlots: allProviderSlots(this.env),
      types: CONNECTION_TYPES, slots, counts,
    };
  }

  async get(actor: ConnectionsActor, id: string): Promise<ConnectionView> {
    this.assertSa(actor);
    const row = await this.repo.run(async (tx) => {
      const found = await tx.findById(id);
      if (!found) return null; // opaque 404: no audit oracle for missing ids
      await tx.appendAudit("CONNECTION_READ", {
        tenantId: found.tenantId, targetType: "Connection", targetId: found.id,
        detail: saGetReadDetail({
          type: found.type, state: found.state,
          credentialStored: found.hasCredential,
        }),
      });
      return found;
    });
    if (!row) throw notFoundOpaque();
    return toView(row);
  }

  async create(
    actor: ConnectionsActor, input: unknown,
  ): Promise<{ slot: ConnectionView; replayed: boolean }> {
    this.assertSa(actor);
    assertConnectionsStepUp(actor, "creating a connection slot");
    const body = bodyObject(input);
    rejectUnknown(body, ["tenantId", "type", "externalAccountId", "label", "scopes", "idempotencyKey"]);
    if (!("tenantId" in body) || body.tenantId === undefined)
      throw validation("tenantId is required (null = agency-level slot, chosen explicitly)", "DTO");
    const tenantId = body.tenantId === null ? null : optString(body, "tenantId", 128) as string;
    const type = optString(body, "type", 64);
    if (!type || !(CONNECTION_TYPES as readonly string[]).includes(type))
      throw validation(`type must be one of: ${CONNECTION_TYPES.join(", ")}`, "CONNECTION_TYPE");
    const externalAccountId = optString(body, "externalAccountId", 256) ?? null;
    const label = optString(body, "label", 160) ?? null;
    const scopes = optScopes(body) ?? [];
    const key = idempotencyKey(body, true) as string;
    const eventId = `connection-create:${key}`;
    const hash = payloadHash({ tenantId, type, externalAccountId, label, scopes });

    return this.repo.run(async (tx) => {
      await tx.lock(eventId);
      const prior = await tx.findAudit(eventId);
      if (prior) {
        const detail = (prior.detail ?? {}) as { payloadHash?: unknown };
        if (detail.payloadHash !== hash)
          throw conflict("idempotencyKey was already used for a different connection slot", "IDEMPOTENCY_KEY");
        const existing = prior.targetId ? await tx.findById(prior.targetId) : null;
        if (!existing) throw conflict("idempotent replay target no longer exists", "IDEMPOTENCY_KEY");
        return { slot: toView(existing), replayed: true };
      }
      await assertTenantConnectable(tx, tenantId);
      await tx.lock(`connection-slot:${tenantId ?? "AGENCY"}:${type}:${externalAccountId ?? ""}`);
      const dupe = await tx.findSlot(tenantId, type, externalAccountId);
      if (dupe) {
        // Natural idempotency: the mapping already exists. Identical
        // re-create replays; a differing label/scopes is a conflict,
        // never a silent overwrite of another setup's slot.
        const same = dupe.label === label
          && JSON.stringify([...dupe.scopes].sort()) === JSON.stringify([...scopes].sort());
        if (!same)
          throw conflict(
            "a slot for this client + type + external account already exists with different label/scopes",
            "CONNECTION_SLOT_EXISTS",
          );
        await tx.appendAudit("CONNECTION_SLOT_CREATE_REPLAYED", {
          tenantId, targetType: "Connection", targetId: dupe.id, eventId,
          detail: { type, payloadHash: hash, stepUpVerified: true },
        });
        return { slot: toView(dupe), replayed: true };
      }
      const row = await tx.createSlot({ tenantId, type, externalAccountId, label, scopes });
      await tx.appendAudit("CONNECTION_SLOT_CREATED", {
        tenantId, targetType: "Connection", targetId: row.id, eventId,
        detail: { type, payloadHash: hash, stepUpVerified: true },
        after: { state: row.state, version: row.version },
      });
      return { slot: toView(row), replayed: false };
    });
  }

  async update(
    actor: ConnectionsActor, id: string, input: unknown,
  ): Promise<ConnectionView> {
    this.assertSa(actor);
    const body = bodyObject(input);
    rejectUnknown(body, ["label", "externalAccountId", "scopes", "expectedVersion"]);
    const label = optString(body, "label", 160);
    const externalAccountId = optString(body, "externalAccountId", 256);
    const scopes = optScopes(body);
    let expectedVersion: number | undefined;
    if (body.expectedVersion !== undefined) {
      if (!Number.isSafeInteger(body.expectedVersion) || (body.expectedVersion as number) < 1)
        throw validation("expectedVersion must be a positive integer", "DTO");
      expectedVersion = body.expectedVersion as number;
    }
    if (label === undefined && externalAccountId === undefined && scopes === undefined)
      throw validation("nothing to update: provide label, externalAccountId, or scopes", "DTO");
    // R33-A: remap/scopes are security-relevant (repoint / widen) and
    // need step-up even if the value turns out unchanged (fail-closed,
    // no row read needed to decide). Label-only edits stay ungated.
    const stepUp = externalAccountId !== undefined || scopes !== undefined;
    if (stepUp) assertConnectionsStepUp(actor, "remapping a connection or changing its scopes");

    return this.repo.run(async (tx) => {
      await tx.lock(`connection:${id}`);
      const row = await tx.findById(id);
      if (!row) throw notFoundOpaque();
      if (externalAccountId !== undefined && externalAccountId !== row.externalAccountId) {
        // Remapping a frozen client's slot is connection setup by
        // another name — refused (label/scopes edits stay allowed).
        await assertTenantConnectable(tx, row.tenantId);
        // Re-pointing the external account while a credential is stored
        // is exactly how one client's token ends up reading another
        // client's data. Revoke first, then remap, then re-connect.
        if (row.hasCredential)
          throw conflict(
            "externalAccountId cannot change while a credential is stored; revoke first",
            "CONNECTION_REMAP_BLOCKED",
          );
        const dupe = await tx.findSlot(row.tenantId, row.type, externalAccountId);
        if (dupe && dupe.id !== row.id)
          throw conflict("another slot already maps this client + type + external account", "CONNECTION_SLOT_EXISTS");
      }
      const updated = await tx.updateSlot(id, row.tenantId, {
        ...(label !== undefined ? { label } : {}),
        ...(externalAccountId !== undefined ? { externalAccountId } : {}),
        ...(scopes !== undefined ? { scopes } : {}),
      }, expectedVersion);
      if (!updated)
        throw conflict("slot was modified concurrently (stale expectedVersion)", "VERSION_CONFLICT");
      await tx.appendAudit("CONNECTION_SLOT_UPDATED", {
        tenantId: row.tenantId, targetType: "Connection", targetId: row.id,
        detail: {
          type: row.type,
          fields: [
            ...(label !== undefined ? ["label"] : []),
            ...(externalAccountId !== undefined ? ["externalAccountId"] : []),
            ...(scopes !== undefined ? ["scopes"] : []),
          ],
          ...(stepUp ? { stepUpVerified: true } : {}),
        },
        before: { state: row.state, version: row.version },
        after: { state: updated.state, version: updated.version },
      });
      return toView(updated);
    });
  }

  /** Store a provider credential encrypted. Lands PENDING_APPROVAL —
   *  provider verification (OAuth callback / adapter check) is what
   *  may later set CONNECTED; this endpoint never claims it. */
  async storeCredential(
    actor: ConnectionsActor, id: string, input: unknown,
  ): Promise<{ slot: ConnectionView; replayed: boolean }> {
    this.assertSa(actor);
    assertConnectionsStepUp(actor, "storing a connection credential");
    const body = bodyObject(input);
    rejectUnknown(body, ["credential", "tokenExpiresAt", "idempotencyKey"]);
    const credential = body.credential;
    if (typeof credential !== "string" || credential.trim().length < 8
      || credential.length > 8192)
      throw validation("credential must be a string of 8-8192 chars", "DTO");
    let tokenExpiresAt: Date | null = null;
    if (body.tokenExpiresAt !== undefined && body.tokenExpiresAt !== null) {
      if (typeof body.tokenExpiresAt !== "string"
        || Number.isNaN(Date.parse(body.tokenExpiresAt)))
        throw validation("tokenExpiresAt must be an ISO date-time or null", "DTO");
      tokenExpiresAt = new Date(body.tokenExpiresAt);
    }
    const key = idempotencyKey(body, false);
    const eventId = key ? `connection-credential:${key}` : null;

    let encryption: TokenEncryption;
    try {
      encryption = TokenEncryption.fromEnv(this.env);
    } catch (e) {
      if (e instanceof TokenEncryptionNotConfiguredError)
        throw unavailable(
          "NOT_CONNECTED — token encryption vault is not configured; credential was NOT stored (no plaintext fallback).",
          "TOKEN_ENCRYPTION_NOT_CONFIGURED",
        );
      throw e;
    }

    return this.repo.run(async (tx) => {
      await tx.lock(`connection:${id}`);
      const row = await tx.findById(id);
      if (!row) throw notFoundOpaque();
      // Frozen check BEFORE idempotent replay: a replay must not report
      // success for a credential the offboarding sweep has since deleted.
      await assertTenantConnectable(tx, row.tenantId);
      // Fingerprint only when an idempotencyKey is in play — no key,
      // no fingerprint in the audit log (minimise what is recorded).
      const fingerprints = eventId
        ? credentialFingerprints(this.env, row.id, row.tenantId, credential, tokenExpiresAt)
        : [];
      if (eventId) {
        const prior = await tx.findAudit(eventId);
        if (prior) {
          if (prior.targetId !== row.id)
            throw conflict("idempotencyKey was already used for a different connection", "IDEMPOTENCY_KEY");
          const detail = (prior.detail ?? {}) as { idemFingerprint?: unknown };
          if (!fingerprintMatches(detail.idemFingerprint, fingerprints))
            throw conflict(
              "idempotencyKey was already used with a different credential for this connection; use a new idempotencyKey to rotate",
              "IDEMPOTENCY_KEY",
            );
          return { slot: toView(row), replayed: true };
        }
      }
      const material = encryption.encrypt(
        credential, tokenAadContext(row.id, row.tenantId),
      );
      await tx.upsertToken(row.id, row.tenantId, material.ciphertext, material.nonce, tokenExpiresAt);
      const updated = await tx.updateSlot(row.id, row.tenantId, {
        state: "PENDING_APPROVAL",
        providerVerifiedAt: null,
        verifiedExternalAccountId: null,
        grantedScopes: [],
        connectedById: actor.id,
        tokenExpiresAt,
        lastError: null,
      });
      if (!updated) throw conflict("slot changed concurrently; retry", "VERSION_CONFLICT");
      await tx.appendAudit("CONNECTION_CREDENTIAL_STORED", {
        tenantId: row.tenantId, targetType: "Connection", targetId: row.id,
        ...(eventId ? { eventId } : {}),
        // No credential, no plain hash of it, no account id. The keyed
        // HMAC fingerprint (idemFingerprint — a name audit redaction
        // leaves intact) exists only to verify idempotent replays.
        detail: {
          type: row.type, credentialStored: true, providerVerified: false, stepUpVerified: true,
          ...(eventId ? { idemFingerprint: fingerprints[0] } : {}),
        },
        before: { state: row.state, version: row.version },
        after: { state: updated.state, version: updated.version },
      });
      return { slot: toView({ ...updated, hasCredential: true }), replayed: false };
    });
  }

  async revoke(
    actor: ConnectionsActor, id: string, input: unknown,
  ): Promise<{
    slot: ConnectionView; replayed: boolean; providerRevocation: string;
    providerRevocationPlan: ProviderRevocationPlan;
  }> {
    this.assertSa(actor);
    assertConnectionsStepUp(actor, "revoking a connection");
    const body = input === undefined || input === null ? {} : bodyObject(input);
    rejectUnknown(body, ["reason", "idempotencyKey"]);
    const reason = optString(body, "reason", 300) ?? null;
    const key = idempotencyKey(body, false);
    const eventId = key ? `connection-revoke:${key}` : null;
    const hash = payloadHash({ connectionId: id, reason });

    return this.repo.run(async (tx) => {
      await tx.lock(`connection:${id}`);
      const row = await tx.findById(id);
      if (!row) throw notFoundOpaque();
      if (eventId) {
        const prior = await tx.findAudit(eventId);
        if (prior) {
          if (prior.targetId !== row.id)
            throw conflict("idempotencyKey was already used for a different connection", "IDEMPOTENCY_KEY");
          const detail = (prior.detail ?? {}) as {
            payloadHash?: unknown; credentialDeleted?: unknown;
            wasProviderVerified?: unknown;
          };
          // R35-C: same key + different reason is a conflict, not a
          // silent replay (legacy rows without a hash still replay).
          if (typeof detail.payloadHash === "string" && detail.payloadHash !== hash)
            throw conflict("idempotencyKey was already used with a different revoke reason", "IDEMPOTENCY_KEY");
          // Replay plan comes from the ORIGINAL audit facts, not the
          // current row: after deletion hasCredential is false, which
          // previously misreported "nothing to revoke at provider".
          const plan = planProviderRevocation({
            type: row.type,
            hadCredential: detail.credentialDeleted === true,
            wasProviderVerified: detail.wasProviderVerified === true,
            env: this.env,
          });
          return {
            slot: toView(row), replayed: true,
            providerRevocation: plan.instruction, providerRevocationPlan: plan,
          };
        }
      }
      if (row.state === "DISCONNECTED" && !row.hasCredential) {
        // Already disconnected locally. Whether a credential was ever
        // live at the provider is NOT proven here — never report
        // "nothing to revoke"; providerRevoked stays false.
        const plan: ProviderRevocationPlan = {
          ...planProviderRevocation({
            type: row.type, hadCredential: true,
            wasProviderVerified: isProviderVerified(row), env: this.env,
          }),
          localCredentialDeleted: false, outboxRequired: false,
          instruction:
            "Already disconnected locally; provider-side revocation is not proven (providerRevoked: false). If a credential was ever live, revoke it at the provider console too.",
        };
        return {
          slot: toView(row), replayed: true,
          providerRevocation: plan.instruction, providerRevocationPlan: plan,
        };
      }
      const plan = planProviderRevocation({
        type: row.type, hadCredential: row.hasCredential,
        wasProviderVerified: isProviderVerified(row), env: this.env,
      });
      const hadCredential = row.hasCredential;
      const slotVersion = row.version;
      const deleted = await tx.deleteToken(row.id, row.tenantId);
      // Fail closed on token-row inconsistency (e.g. tenant-mismatched
      // row the pinned delete cannot reach): claiming local deletion
      // while material remains would be a fake revoke. Tx rolls back.
      if (deleted !== (hadCredential ? 1 : 0))
        throw conflict(
          "stored credential could not be deleted for this slot's tenant scope; revoke aborted, nothing changed",
          "CONNECTION_TOKEN_DELETE_MISMATCH",
        );
      const updated = await tx.updateSlot(row.id, row.tenantId, {
        state: "DISCONNECTED",
        // R33-D: revocation destroys the verification proof too.
        providerVerifiedAt: null,
        verifiedExternalAccountId: null,
        grantedScopes: [],
        tokenExpiresAt: null,
        lastError: reason ? `Revoked by Super Admin: ${reason}` : "Revoked by Super Admin",
      });
      if (!updated) throw conflict("slot changed concurrently; retry", "VERSION_CONFLICT");
      // R35-C: durable manual-action outbox record in the SAME tx as
      // local deletion + audit. Secret-free payload; failure here
      // rolls back the whole revoke (no silent local-only deletion).
      let outboxDuplicate: boolean | null = null;
      if (plan.outboxRequired) {
        const outbox = buildProviderRevokeOutboxEvent({
          connectionId: row.id, tenantId: row.tenantId,
          slotVersion, plan,
        });
        outboxDuplicate = (await tx.enqueueProviderRevokeOutbox(outbox)).duplicate;
      }
      await tx.appendAudit("CONNECTION_REVOKED", {
        tenantId: row.tenantId, targetType: "Connection", targetId: row.id,
        ...(eventId ? { eventId } : {}),
        detail: {
          type: row.type, credentialDeleted: deleted === 1, stepUpVerified: true,
          payloadHash: hash,
          providerAction: plan.providerAction, providerRevoked: false,
          wasProviderVerified: plan.wasProviderVerified,
          contractMode: plan.contract.mode,
          endpointEnv: plan.contract.endpointEnv ?? null,
          endpointConfigured: plan.endpointConfigured,
          outboxRequired: plan.outboxRequired, outboxDuplicate,
        },
        before: { state: row.state, version: row.version },
        after: { state: updated.state, version: updated.version },
      });
      return {
        slot: toView({ ...updated, hasCredential: false }),
        replayed: false,
        providerRevocation: plan.instruction,
        providerRevocationPlan: plan,
      };
    });
  }

  /** R36-B manual-revoke closure: the SA records that the provider-side
   *  revocation was done EXTERNALLY (provider console) — who/when/
   *  evidence note. This closes the R35-C manual-action outbox record
   *  (PENDING -> DELIVERED) and writes the audit entry in the SAME tx.
   *  It is an SA ASSERTION, never provider proof: providerRevoked and
   *  systemProviderRevoked stay false in the return, the outbox
   *  payload and the audit detail. No pending manual record = 409
   *  (a closure can never be manufactured); an already-closed record
   *  is never overwritten (identical re-assertion replays, a different
   *  one conflicts). Step-up gated like revoke itself. */
  async recordManualProviderRevokeClosure(
    actor: ConnectionsActor, id: string, input: unknown,
  ): Promise<{
    slot: ConnectionView; replayed: boolean;
    manualActionDedupeKey: string | null;
    manualActionStatus: "CLOSED_BY_SA_ASSERTION";
    closure: ManualRevokeClosure;
    providerRevoked: false;
    instruction: string;
  }> {
    this.assertSa(actor);
    assertConnectionsStepUp(actor, "recording a manual provider-revoke closure");
    const body = bodyObject(input);
    rejectUnknown(body, [
      "evidenceNote", "performedBy", "performedAt",
      "manualActionDedupeKey", "idempotencyKey",
    ]);
    const rawEvidence = optString(body, "evidenceNote", 500);
    if (!rawEvidence || rawEvidence.length < 8)
      throw validation(
        "evidenceNote is required (8-500 chars; describe the external revocation, never paste a secret)",
        "DTO",
      );
    // Scrub secret-shaped values before anything is persisted; only
    // the scrubbed text is stored/compared/returned.
    const evidenceNote = redactSecrets(rawEvidence) as string;
    const performedBy = redactSecrets(
      optString(body, "performedBy", 120) ?? actor.id,
    ) as string;
    let performedAt: string | null = null;
    if (body.performedAt !== undefined && body.performedAt !== null) {
      if (typeof body.performedAt !== "string"
        || Number.isNaN(Date.parse(body.performedAt)))
        throw validation("performedAt must be an ISO date-time or null", "DTO");
      const at = new Date(body.performedAt);
      if (at.getTime() > Date.now() + 5 * 60_000)
        throw validation("performedAt cannot be in the future", "DTO");
      performedAt = at.toISOString();
    }
    const dedupeKey = optString(body, "manualActionDedupeKey", 256) ?? undefined;
    const key = idempotencyKey(body, true) as string;
    const eventId = `connection-manual-revoke-closure:${key}`;
    const hash = payloadHash({
      connectionId: id, dedupeKey: dedupeKey ?? null,
      evidenceNote, performedBy, performedAt,
    });
    const instruction =
      "Manual-action record closed by Super Admin assertion that the provider-side revocation was done externally. The system did not revoke at the provider and has no provider confirmation: providerRevoked remains false.";

    return this.repo.run(async (tx) => {
      if (!tx.findProviderRevokeManualAction || !tx.closeProviderRevokeManualAction)
        throw unavailable(
          "NOT_CONNECTED — manual-revoke closure store is not available; nothing was recorded.",
          "MANUAL_REVOKE_CLOSURE_NOT_AVAILABLE",
        );
      await tx.lock(`connection:${id}`);
      const row = await tx.findById(id);
      if (!row) throw notFoundOpaque();
      const prior = await tx.findAudit(eventId);
      if (prior) {
        if (prior.targetId !== row.id)
          throw conflict("idempotencyKey was already used for a different connection", "IDEMPOTENCY_KEY");
        const detail = (prior.detail ?? {}) as {
          payloadHash?: unknown; manualActionDedupeKey?: unknown;
          recordedById?: unknown; performedBy?: unknown;
          performedAt?: unknown; recordedAt?: unknown; evidenceNote?: unknown;
        };
        if (detail.payloadHash !== hash)
          throw conflict(
            "idempotencyKey was already used with a different manual-revoke closure",
            "IDEMPOTENCY_KEY",
          );
        // Replay from the ORIGINAL audit facts; no second write.
        return {
          slot: toView(row), replayed: true,
          manualActionDedupeKey:
            typeof detail.manualActionDedupeKey === "string"
              ? detail.manualActionDedupeKey : null,
          manualActionStatus: "CLOSED_BY_SA_ASSERTION" as const,
          closure: {
            closureKind: "manual_external_assertion" as const,
            recordedById: String(detail.recordedById ?? actor.id),
            performedBy: String(detail.performedBy ?? performedBy),
            performedAt: String(detail.performedAt ?? performedAt ?? ""),
            recordedAt: String(detail.recordedAt ?? ""),
            evidenceNote: String(detail.evidenceNote ?? evidenceNote),
            providerRevoked: false as const, systemProviderRevoked: false as const,
          },
          providerRevoked: false as const, instruction,
        };
      }
      const manual = await tx.findProviderRevokeManualAction(
        row.id, row.tenantId, dedupeKey,
      );
      if (!manual)
        throw conflict(
          dedupeKey
            ? "no provider-revoke manual-action record with that dedupeKey exists for this connection; nothing to close"
            : "no pending provider-revoke manual-action record exists for this connection; a closure cannot be recorded without one",
          "MANUAL_REVOKE_NO_PENDING_RECORD",
        );
      const existingPayload = (
        manual.payload && typeof manual.payload === "object"
        && !Array.isArray(manual.payload)
      ) ? manual.payload as Record<string, unknown> : {};
      if (manual.status !== "PENDING") {
        // Already closed: identical re-assertion replays, a different
        // assertion conflicts — the first record is never overwritten.
        const stored = readManualRevokeClosure(existingPayload);
        const identical = stored !== null
          && stored.evidenceNote === evidenceNote
          && stored.performedBy === performedBy
          && (performedAt === null || stored.performedAt === performedAt);
        if (!identical)
          throw conflict(
            "this provider-revoke manual-action record is already closed with a different assertion; it cannot be overwritten",
            "MANUAL_REVOKE_ALREADY_CLOSED",
          );
        return {
          slot: toView(row), replayed: true,
          manualActionDedupeKey: manual.dedupeKey,
          manualActionStatus: "CLOSED_BY_SA_ASSERTION" as const,
          closure: stored, providerRevoked: false as const, instruction,
        };
      }
      const now = new Date();
      const closure: ManualRevokeClosure = {
        closureKind: "manual_external_assertion",
        recordedById: actor.id, performedBy,
        performedAt: performedAt ?? now.toISOString(),
        recordedAt: now.toISOString(), evidenceNote,
        providerRevoked: false, systemProviderRevoked: false,
      };
      const closed = await tx.closeProviderRevokeManualAction(
        manual.id, row.tenantId,
        buildManualRevokeClosurePayload(existingPayload, closure), now,
      );
      if (closed !== 1)
        throw conflict(
          "provider-revoke manual-action record changed concurrently; closure aborted, nothing recorded",
          "MANUAL_REVOKE_CLOSURE_CONFLICT",
        );
      await tx.appendAudit("CONNECTION_PROVIDER_REVOKE_MANUAL_CLOSURE_RECORDED", {
        tenantId: row.tenantId, targetType: "Connection", targetId: row.id,
        eventId,
        detail: {
          type: row.type, payloadHash: hash, stepUpVerified: true,
          manualActionDedupeKey: manual.dedupeKey,
          closureKind: closure.closureKind,
          recordedById: closure.recordedById,
          performedBy: closure.performedBy,
          performedAt: closure.performedAt,
          recordedAt: closure.recordedAt,
          evidenceNote: closure.evidenceNote,
          // Assertion != provider proof, in the audit trail too.
          providerRevoked: false, systemProviderRevoked: false,
        },
        before: { state: row.state, version: row.version },
        after: { state: row.state, version: row.version },
      });
      return {
        slot: toView(row), replayed: false,
        manualActionDedupeKey: manual.dedupeKey,
        manualActionStatus: "CLOSED_BY_SA_ASSERTION" as const,
        closure, providerRevoked: false as const, instruction,
      };
    });
  }

  /** Honest test: no verified provider adapter exists yet, so this can
   *  only report NOT_CONNECTED with the precise blocker. It never
   *  flips state, never invents metrics, and is audit-logged. */
  async testSlot(
    actor: ConnectionsActor, id: string,
  ): Promise<{
    slot: ConnectionView;
    result: "NOT_CONNECTED";
    reason: string;
    checkedAt: string;
  }> {
    this.assertSa(actor);
    return this.repo.run(async (tx: ConnectionsTx) => {
      const row = await tx.findById(id);
      if (!row) throw notFoundOpaque();
      const gate = this.encryptionGate();
      const descriptor = providerForType(row.type);
      const slotReason = descriptor
        ? providerSlotStatus(descriptor, this.env).reason
        : "No adapter slot for this type.";
      const reason = !row.hasCredential
        ? "No credential stored for this slot yet (setup pending)."
        : gate.state !== "CONFIGURED"
          ? "Credential stored but token encryption vault is not configured; cannot use it."
          : `Credential stored encrypted, but no verified provider adapter/OAuth verification has run; NOT_CONNECTED until it does. ${slotReason}`;
      await tx.appendAudit("CONNECTION_TESTED", {
        tenantId: row.tenantId, targetType: "Connection", targetId: row.id,
        detail: { type: row.type, result: "NOT_CONNECTED", credentialStored: row.hasCredential },
      });
      return {
        slot: toView(row),
        result: "NOT_CONNECTED" as const,
        reason,
        checkedAt: new Date().toISOString(),
      };
    });
  }
}

