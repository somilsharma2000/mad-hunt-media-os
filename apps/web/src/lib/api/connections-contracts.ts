// apps/web/src/lib/api/connections-contracts.ts — R32-A typed contracts
// for the R31-A Super Admin connections API (7 routes under
// /api/admin/connections). Shapes mirror
// apps/api/src/connections/connections.service.ts ConnectionView.
//
// Honesty rules baked in (no fake connected, ever):
// - A slot may only parse as status "connected" when the server also
//   says providerVerified=true AND credentialStored=true. Anything
//   else claiming connected is an invalid_response, never rendered.
// - scope must agree with tenantId (agency <=> tenantId null) so a
//   slot can never be displayed under the wrong client.
// - Only whitelisted fields are copied out; a secret-shaped field in
//   a response (credential/token/ciphertext/...) is dropped, never
//   carried into UI state.
// - Counts must add up to total; types must be non-empty strings.
export type ConnectionStatus =
  | "setup_pending"
  | "connected"
  | "revoked"
  | "error";

export interface ConnectionSlot {
  id: string;
  tenantId: string | null;
  scope: "client" | "agency";
  type: string;
  status: ConnectionStatus;
  /** Raw DB state: NOT_CONNECTED | PENDING_APPROVAL | CONNECTED | ... */
  state: string;
  label: string | null;
  externalAccountId: string | null;
  scopes: string[];
  credentialStored: boolean;
  providerVerified: boolean;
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

export interface ConnectionsList {
  encryption: { state: "CONFIGURED" | "NOT_CONFIGURED"; reason: string };
  types: string[];
  slots: ConnectionSlot[];
  counts: Record<ConnectionStatus | "total", number>;
}

export interface ConnectionMutation {
  slot: ConnectionSlot;
  replayed: boolean;
}

export interface ConnectionRevoke extends ConnectionMutation {
  providerRevocation: string;
}

export interface ConnectionTest {
  slot: ConnectionSlot;
  result: "NOT_CONNECTED";
  reason: string;
  checkedAt: string;
}

/** R37-A: SA assertion that provider-side revocation was done
 *  externally (R36-B). Assertion != provider proof: both revoked
 *  flags are literal false and any other value poisons the parse. */
export interface ManualRevokeClosure {
  closureKind: "manual_external_assertion";
  recordedById: string;
  performedBy: string;
  performedAt: string;
  recordedAt: string;
  evidenceNote: string;
  providerRevoked: false;
  systemProviderRevoked: false;
}

export interface ConnectionManualClosure {
  slot: ConnectionSlot;
  replayed: boolean;
  manualActionDedupeKey: string | null;
  manualActionStatus: "CLOSED_BY_SA_ASSERTION";
  closure: ManualRevokeClosure;
  providerRevoked: false;
  instruction: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const strOrNull = (v: unknown): v is string | null =>
  v === null || typeof v === "string";
const STATUSES: readonly string[] = [
  "setup_pending",
  "connected",
  "revoked",
  "error",
];

export function parseConnectionSlot(body: unknown): ConnectionSlot | null {
  if (!isRecord(body)) return null;
  const b = body;
  if (
    !str(b.id) ||
    !(b.tenantId === null || str(b.tenantId)) ||
    (b.scope !== "client" && b.scope !== "agency") ||
    !str(b.type) ||
    typeof b.status !== "string" ||
    !STATUSES.includes(b.status) ||
    !str(b.state) ||
    !strOrNull(b.label) ||
    !strOrNull(b.externalAccountId) ||
    !Array.isArray(b.scopes) ||
    b.scopes.some((s) => typeof s !== "string") ||
    typeof b.credentialStored !== "boolean" ||
    typeof b.providerVerified !== "boolean" ||
    !strOrNull(b.connectedById) ||
    !strOrNull(b.lastSyncAt) ||
    !strOrNull(b.tokenExpiresAt) ||
    !strOrNull(b.tokenExpiryNote) ||
    !strOrNull(b.lastError) ||
    !(b.quotaUsedPct === null || typeof b.quotaUsedPct === "number") ||
    !Number.isSafeInteger(b.version) ||
    (b.version as number) < 1 ||
    !str(b.createdAt) ||
    !str(b.updatedAt)
  )
    return null;
  // Tenant pinning must be self-consistent.
  if ((b.scope === "agency") !== (b.tenantId === null)) return null;
  // No fake connected: verified + stored credential, or it is not data.
  if (
    b.status === "connected" &&
    !(b.providerVerified === true && b.credentialStored === true)
  )
    return null;
  if (b.providerVerified === true && b.credentialStored !== true) return null;
  return {
    id: b.id,
    tenantId: b.tenantId as string | null,
    scope: b.scope,
    type: b.type,
    status: b.status as ConnectionStatus,
    state: b.state,
    label: b.label,
    externalAccountId: b.externalAccountId,
    scopes: [...(b.scopes as string[])],
    credentialStored: b.credentialStored,
    providerVerified: b.providerVerified,
    connectedById: b.connectedById,
    lastSyncAt: b.lastSyncAt,
    tokenExpiresAt: b.tokenExpiresAt,
    tokenExpiryNote: b.tokenExpiryNote,
    lastError: b.lastError,
    quotaUsedPct: b.quotaUsedPct as number | null,
    version: b.version as number,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
  };
}

export function parseConnectionsList(body: unknown): ConnectionsList | null {
  if (!isRecord(body) || !isRecord(body.encryption) || !isRecord(body.counts))
    return null;
  const enc = body.encryption;
  if (
    (enc.state !== "CONFIGURED" && enc.state !== "NOT_CONFIGURED") ||
    typeof enc.reason !== "string" ||
    !Array.isArray(body.types) ||
    body.types.length === 0 ||
    body.types.some((t) => !str(t)) ||
    !Array.isArray(body.slots)
  )
    return null;
  const slots: ConnectionSlot[] = [];
  for (const raw of body.slots) {
    const slot = parseConnectionSlot(raw);
    if (!slot) return null;
    slots.push(slot);
  }
  const counts = body.counts;
  const keys = ["total", ...STATUSES] as const;
  for (const k of keys)
    if (!Number.isSafeInteger(counts[k]) || (counts[k] as number) < 0)
      return null;
  const sum = STATUSES.reduce((n, k) => n + (counts[k] as number), 0);
  if (counts.total !== slots.length || sum !== counts.total) return null;
  // Per-status counts must match the slots actually returned — a
  // "connected: 1" count over setup-pending slots is fake connected.
  for (const k of STATUSES)
    if (counts[k] !== slots.filter((s) => s.status === k).length) return null;
  return {
    encryption: { state: enc.state, reason: enc.reason },
    types: [...(body.types as string[])],
    slots,
    counts: counts as ConnectionsList["counts"],
  };
}

export function parseConnectionMutation(
  body: unknown,
): ConnectionMutation | null {
  if (!isRecord(body) || typeof body.replayed !== "boolean") return null;
  const slot = parseConnectionSlot(body.slot);
  return slot ? { slot, replayed: body.replayed } : null;
}

export function parseConnectionRevoke(body: unknown): ConnectionRevoke | null {
  const m = parseConnectionMutation(body);
  if (!m || !isRecord(body) || !str(body.providerRevocation)) return null;
  return { ...m, providerRevocation: body.providerRevocation };
}

export function parseConnectionTest(body: unknown): ConnectionTest | null {
  if (
    !isRecord(body) ||
    body.result !== "NOT_CONNECTED" ||
    !str(body.reason) ||
    !str(body.checkedAt)
  )
    return null;
  const slot = parseConnectionSlot(body.slot);
  return slot
    ? { slot, result: "NOT_CONNECTED", reason: body.reason, checkedAt: body.checkedAt }
    : null;
}

const isoDate = (v: unknown): v is string =>
  str(v) && !Number.isNaN(Date.parse(v));

export function parseManualRevokeClosure(
  body: unknown,
): ManualRevokeClosure | null {
  if (!isRecord(body)) return null;
  if (
    body.closureKind !== "manual_external_assertion" ||
    !str(body.recordedById) ||
    !str(body.performedBy) ||
    body.performedBy.length > 120 ||
    !isoDate(body.performedAt) ||
    !isoDate(body.recordedAt) ||
    !str(body.evidenceNote) ||
    body.evidenceNote.length > 500 ||
    // Honesty law: a closure claiming provider/system revocation is
    // not data this UI may render, ever.
    body.providerRevoked !== false ||
    body.systemProviderRevoked !== false
  )
    return null;
  return {
    closureKind: "manual_external_assertion",
    recordedById: body.recordedById,
    performedBy: body.performedBy,
    performedAt: body.performedAt,
    recordedAt: body.recordedAt,
    evidenceNote: body.evidenceNote,
    providerRevoked: false,
    systemProviderRevoked: false,
  };
}

/** Strict closure response. When expectedId is given the returned
 *  slot must be that exact connection — a closure for another slot
 *  (or another client's slot) poisons the read. */
export function parseConnectionManualClosure(
  body: unknown,
  expectedId?: string,
): ConnectionManualClosure | null {
  if (!isRecord(body)) return null;
  const slot = parseConnectionSlot(body.slot);
  const closure = parseManualRevokeClosure(body.closure);
  if (
    !slot ||
    !closure ||
    (expectedId !== undefined && slot.id !== expectedId) ||
    typeof body.replayed !== "boolean" ||
    !(
      body.manualActionDedupeKey === null ||
      (str(body.manualActionDedupeKey) &&
        body.manualActionDedupeKey.length <= 256)
    ) ||
    body.manualActionStatus !== "CLOSED_BY_SA_ASSERTION" ||
    body.providerRevoked !== false ||
    !str(body.instruction)
  )
    return null;
  return {
    slot,
    replayed: body.replayed,
    manualActionDedupeKey: body.manualActionDedupeKey as string | null,
    manualActionStatus: "CLOSED_BY_SA_ASSERTION",
    closure,
    providerRevoked: false,
    instruction: body.instruction,
  };
}

/** Exact deep link to the manual-closure block. Params only prefill
 *  the connection id selector; server scope/step-up checks decide. */
export function manualClosureDeepLink(connectionId: string): string {
  const q = new URLSearchParams({
    role: "super_admin",
    section: "integrations",
    manualClosureConnection: connectionId,
  });
  return `/?${q}#connection-manual-closure`;
}

/** Honest display label. "Connected" is reachable only via the
 *  parser-enforced providerVerified + credentialStored pair. */
export function connectionStatusLabel(slot: ConnectionSlot): string {
  if (slot.status === "connected" && slot.providerVerified)
    return "Connected (provider-verified)";
  if (slot.state === "PENDING_APPROVAL")
    return "Pending approval — not connected";
  if (slot.status === "revoked") return "Revoked — not connected";
  if (slot.status === "error") return "Error — not connected";
  return "Not connected";
}

/** Tenant pinning, visible on every slot. */
export function connectionPinLabel(slot: ConnectionSlot): string {
  return slot.scope === "agency"
    ? "Agency-level slot — pinned to no client"
    : `Pinned to client tenant ${slot.tenantId}`;
}
