// R35-C provider-side revocation slots — canonical contract registry.
//
// Honesty laws (production BLOCK, no live provider proof exists):
// - implemented:false and providerRevoked:false for EVERY type today.
//   Configuring an endpoint env var, registering an adapter, deleting
//   the local token, or an adapter merely returning a success-shaped
//   object NEVER flips either flag. Flipping `implemented` is a
//   reviewed code change gated on live provider proof (see
//   validateProviderRevocationProof, which rejects all proof while
//   implemented is false).
// - Local revoke deletes only our encrypted credential. A token copied
//   before revoke stays live at the provider until the provider kills
//   it. Because local deletion destroys the material a future revoke
//   call would need, the outbox event below is a MANUAL-ACTION record
//   for the Super Admin — it is not an executable provider revoke and
//   must never carry token/secret material in its payload. A future
//   real adapter must call the provider BEFORE local deletion (or
//   quarantine the encrypted token until provider confirmation);
//   queueing a secret-bearing revoke job is forbidden.
// - Endpoint facts: Google revoke endpoint verified on official Google
//   docs (R35-C, developers.google.com identity OAuth2 web-server
//   token revocation: POST https://oauth2.googleapis.com/revoke,
//   token param, HTTP 200 = processed, 400 = error). Meta/Instagram/
//   WhatsApp revoke shapes remain UNVERIFIED official (R33-E/R34-C):
//   env-pinned names only, no endpoint/version hard-coded. Razorpay
//   is manual-console-only (regenerate key, R33-E official). Types
//   with no provider descriptor get no invented endpoint at all.
export type ProviderRevocationAction =
  | "NOT_NEEDED_NO_CREDENTIAL"
  | "MANUAL_PROVIDER_CONSOLE"
  | "ADAPTER_REQUIRED_NOT_CONNECTED";

export type ProviderRevokeMode =
  | "endpoint_contract_not_connected"
  | "manual_console_only"
  | "no_adapter_slot";

export type ProviderRevokeDocsStatus =
  | "verified_official"
  | "partially_verified"
  | "unverified_env_pinned"
  | "no_adapter_slot";

export interface ProviderRevokeContract {
  connectionType: string;
  provider: string;
  /** False for every slot today; see header laws. */
  implemented: false;
  mode: ProviderRevokeMode;
  docsStatus: ProviderRevokeDocsStatus;
  /** HTTP method a future adapter must use, when a contract exists. */
  method?: "POST";
  /** Env NAME pinning the revoke endpoint (value never returned). */
  endpointEnv?: string;
  /** Public well-known endpoint (Google only, verified official). */
  defaultEndpoint?: string;
  /** What material the future call presents, inside vault boundary. */
  tokenMaterial: "refresh_or_access_token" | "access_token" | "api_key" | "unknown";
  /** The only evidence that may ever count as provider confirmation. */
  successProof: string;
  note: string;
}

const NOT_IMPLEMENTED_NOTE =
  "Provider-side revocation NOT implemented: local revoke deletes only our stored credential. Revoke at the provider console too if the credential was ever live, until a verified adapter revoke lands with live proof.";

const googleContract = (connectionType: string): ProviderRevokeContract => ({
  connectionType, provider: connectionType, implemented: false,
  mode: "endpoint_contract_not_connected", docsStatus: "verified_official",
  method: "POST", endpointEnv: "GOOGLE_OAUTH_REVOKE_ENDPOINT",
  defaultEndpoint: "https://oauth2.googleapis.com/revoke",
  tokenMaterial: "refresh_or_access_token",
  successProof:
    "Future adapter: POST token (refresh preferred) as form body to the revoke endpoint; only HTTP 200 from the provider counts as confirmation. 400/other/timeout = not revoked, fail closed. No adapter exists yet, so this proof is unreachable today.",
  note: NOT_IMPLEMENTED_NOTE,
});

const envPinnedContract = (
  connectionType: string, endpointEnv: string,
  docsStatus: ProviderRevokeDocsStatus,
): ProviderRevokeContract => ({
  connectionType, provider: connectionType, implemented: false,
  mode: "endpoint_contract_not_connected", docsStatus,
  method: "POST", endpointEnv, tokenMaterial: "access_token",
  successProof:
    "No verified success shape: endpoint, request and confirmation semantics must be verified on official provider docs at app setup and pinned via env before any adapter may claim confirmation. Until then providerRevoked stays false.",
  note: NOT_IMPLEMENTED_NOTE,
});

const noSlotContract = (connectionType: string): ProviderRevokeContract => ({
  connectionType, provider: connectionType, implemented: false,
  mode: "no_adapter_slot", docsStatus: "no_adapter_slot",
  tokenMaterial: "unknown",
  successProof:
    "No provider adapter slot exists for this type; no endpoint is invented. Provider-side revocation is manual-console-only until a descriptor + verified contract land.",
  note: NOT_IMPLEMENTED_NOTE,
});

/** One contract per CONNECTION_TYPES entry (17). Unknown types fail
 *  closed to the no-slot contract — never an invented endpoint. */
export const PROVIDER_REVOKE_CONTRACTS: readonly ProviderRevokeContract[] = [
  envPinnedContract("META", "META_OAUTH_REVOKE_ENDPOINT", "unverified_env_pinned"),
  googleContract("GOOGLE_ADS"),
  googleContract("GA4"),
  noSlotContract("YOUTUBE"),
  noSlotContract("LINKEDIN"),
  envPinnedContract("WHATSAPP", "WHATSAPP_OAUTH_REVOKE_ENDPOINT", "unverified_env_pinned"),
  {
    connectionType: "RAZORPAY", provider: "RAZORPAY", implemented: false,
    mode: "manual_console_only", docsStatus: "verified_official",
    tokenMaterial: "api_key",
    successProof:
      "No provider revoke call exists: regenerate the key set in the Razorpay dashboard to roll/revoke (R33-E official). Local deletion alone is never provider confirmation.",
    note: "No provider revoke call: one key set, regenerate in the Razorpay dashboard to roll/revoke (R33-E official). Local revoke deletes only our stored copy.",
  },
  noSlotContract("EMAIL"),
  googleContract("DRIVE"),
  googleContract("CALENDAR"),
  noSlotContract("CRM_FORMS"),
  noSlotContract("GOOGLE_BUSINESS_PROFILE"),
  noSlotContract("SEARCH_CONSOLE"),
  envPinnedContract("INSTAGRAM", "INSTAGRAM_OAUTH_REVOKE_ENDPOINT", "partially_verified"),
  noSlotContract("WEBSITE"),
  noSlotContract("STORE_ORDERS"),
  noSlotContract("CRM_ADMISSIONS"),
];

export function providerRevokeContract(type: string): ProviderRevokeContract {
  return PROVIDER_REVOKE_CONTRACTS.find((c) => c.connectionType === type)
    ?? noSlotContract(type);
}

/** Resolve the endpoint a FUTURE adapter would call. Fail-closed:
 *  env override must be https with no embedded credentials, query or
 *  fragment (token goes in the POST body, never the URL). Returns the
 *  URL for adapter-internal use only — callers exposing status must
 *  surface `configured` boolean + env NAME, never an env-pinned value.
 *  A configured endpoint does NOT make revocation implemented. */
export function resolveProviderRevokeEndpoint(
  contract: ProviderRevokeContract,
  env: Record<string, string | undefined>,
): { configured: boolean; endpoint: string | null; reason: string } {
  const pinned = contract.endpointEnv ? env[contract.endpointEnv]?.trim() : undefined;
  const candidate = pinned || contract.defaultEndpoint;
  if (!candidate)
    return {
      configured: false, endpoint: null,
      reason: contract.endpointEnv
        ? `Revoke endpoint not pinned (${contract.endpointEnv} unset) and no verified default exists; provider revoke not connected.`
        : "No revoke endpoint contract for this type; provider revoke not connected.",
    };
  let url: URL;
  try { url = new URL(candidate); } catch {
    return { configured: false, endpoint: null, reason: "Revoke endpoint is misconfigured (value withheld); provider revoke not connected." };
  }
  if (url.protocol !== "https:" || url.username || url.password
    || url.search || url.hash)
    return {
      configured: false, endpoint: null,
      reason: "Revoke endpoint must be https with no credentials/query/fragment (value withheld); provider revoke not connected.",
    };
  return {
    configured: true, endpoint: url.toString(),
    reason: "Endpoint contract configured, but no verified revoke adapter is connected; providerRevoked remains false until live provider proof.",
  };
}

export interface ProviderRevocationPlan {
  /** Local credential deletion is what revoke() actually does. */
  localCredentialDeleted: boolean;
  providerAction: ProviderRevocationAction;
  /** True only with live provider confirmation — unreachable today. */
  providerRevoked: false;
  /** Was the credential ever provider-verified (i.e. known live)? */
  wasProviderVerified: boolean;
  contract: ProviderRevokeContract;
  /** Endpoint contract resolvable (env/default). NOT implemented. */
  endpointConfigured: boolean;
  /** Durable manual-action outbox record required for this revoke. */
  outboxRequired: boolean;
  instruction: string;
}

export function planProviderRevocation(input: {
  type: string;
  hadCredential: boolean;
  wasProviderVerified: boolean;
  /** Legacy R34-E flag: a registered adapter is still NOT connected
   *  for revocation until implemented flips with live proof. */
  adapterRegistered?: boolean;
  env?: Record<string, string | undefined>;
}): ProviderRevocationPlan {
  const contract = providerRevokeContract(input.type);
  const endpointConfigured = resolveProviderRevokeEndpoint(
    contract, input.env ?? {},
  ).configured;
  const base = {
    providerRevoked: false as const,
    wasProviderVerified: input.wasProviderVerified,
    contract, endpointConfigured,
  };
  if (!input.hadCredential) {
    return {
      ...base, localCredentialDeleted: false,
      providerAction: "NOT_NEEDED_NO_CREDENTIAL", outboxRequired: false,
      instruction:
        "No credential was stored for this slot, so there is nothing to revoke at the provider.",
    };
  }
  if (input.adapterRegistered) {
    return {
      ...base, localCredentialDeleted: true,
      providerAction: "ADAPTER_REQUIRED_NOT_CONNECTED", outboxRequired: true,
      instruction:
        "Local credential deleted. A provider adapter is registered but provider-side revocation is not connected yet — revoke at the provider console too if the credential was ever live.",
    };
  }
  return {
    ...base, localCredentialDeleted: true,
    providerAction: "MANUAL_PROVIDER_CONSOLE", outboxRequired: true,
    instruction: input.wasProviderVerified
      ? "Local credential deleted. This credential was provider-verified (known live at the provider): revoke it at the provider console now — local deletion does not kill a copied token."
      : "Local credential deleted. Provider-side revocation is not connected yet — revoke at the provider console too if the credential was ever live.",
  };
}

/** Canonical future adapter contract (unifies R34-C revokeToken? and
 *  R34-E revokeAtProvider). Token material is presented only inside
 *  the vault boundary at call time, BEFORE local deletion. */
export interface ProviderRevocationAdapter {
  readonly connectionType: string;
  revokeAtProvider(input: {
    connectionId: string;
    tenantId: string | null;
    externalAccountId: string | null;
    accessToken?: string;
    refreshToken?: string;
    clientId?: string;
    clientSecret?: string;
  }): Promise<ProviderRevocationProof>;
}

export type ProviderRevocationProof =
  | { providerConfirmed: true; method: "provider_endpoint"; httpStatus: number }
  | { providerConfirmed: false; reason: string };

/** Gate between an adapter claim and providerRevoked:true. While the
 *  contract is implemented:false (every type today) ALL proof is
 *  rejected — an adapter returning success-shaped data can never
 *  manufacture provider revocation. Future flip requires contract
 *  implemented:true in reviewed code + the contract's successProof. */
export function validateProviderRevocationProof(
  contract: ProviderRevokeContract,
  proof: ProviderRevocationProof,
): { providerRevoked: false; reason: string } {
  void proof;
  return {
    providerRevoked: false,
    reason: contract.implemented
      ? "Proof shape not accepted by this gate version; providerRevoked remains false."
      : `Provider revoke for ${contract.connectionType} is not implemented/connected; adapter claims are not accepted as proof. providerRevoked remains false.`,
  };
}

/** Outbox event for the durable manual-action record. The notification
 *  processor must skip this type (it is not a notification). */
export const PROVIDER_REVOKE_OUTBOX_EVENT =
  "CONNECTION_PROVIDER_REVOKE_MANUAL_ACTION_REQUIRED";

export interface ProviderRevokeOutboxEvent {
  tenantId: string | null;
  aggregateType: "Connection";
  aggregateId: string;
  eventType: typeof PROVIDER_REVOKE_OUTBOX_EVENT;
  dedupeKey: string;
  payload: Record<string, unknown>;
}

/** Secret-free by construction: ids/type/flags/env NAME only — never
 *  token, credential, externalAccountId, label, reason or env value.
 *  dedupeKey pins the pre-revoke slot version, so one revoke
 *  occurrence enqueues once and a later reconnect+revoke (higher
 *  version) enqueues a fresh manual-action record. */
export function buildProviderRevokeOutboxEvent(input: {
  connectionId: string;
  tenantId: string | null;
  slotVersion: number;
  plan: ProviderRevocationPlan;
  /** R36-B: offboarding-created pending records pin member+version so
   *  they never collide with (and suppress) the later local-revoke
   *  record for the same slot. Default = revoke-occurrence key. */
  dedupeKeyOverride?: string;
  /** R36-B: provenance of the pending record (ids only, secret-free). */
  source?: "connection_revoke" | "member_offboarding";
  memberId?: string;
}): ProviderRevokeOutboxEvent {
  return {
    tenantId: input.tenantId,
    aggregateType: "Connection",
    aggregateId: input.connectionId,
    eventType: PROVIDER_REVOKE_OUTBOX_EVENT,
    dedupeKey: input.dedupeKeyOverride
      ?? `connection-provider-revoke:${input.connectionId}:v${input.slotVersion}`,
    payload: {
      type: input.plan.contract.connectionType,
      provider: input.plan.contract.provider,
      providerAction: input.plan.providerAction,
      providerRevoked: false,
      wasProviderVerified: input.plan.wasProviderVerified,
      contractMode: input.plan.contract.mode,
      endpointEnv: input.plan.contract.endpointEnv ?? null,
      endpointConfigured: input.plan.endpointConfigured,
      manualActionRequired: true,
      source: input.source ?? "connection_revoke",
      ...(input.memberId ? { memberId: input.memberId } : {}),
    },
  };
}

// --- R36-B manual-revoke closure -------------------------------------------
// The SA records that the provider-side revocation was done EXTERNALLY
// (provider console). This is an ASSERTION record, never provider
// proof: providerRevoked / systemProviderRevoked stay false forever on
// this path, and no field here may flip implemented/providerRevoked.
// Closing moves the manual-action outbox row PENDING -> DELIVERED
// (processedAt = recordedAt): DELIVERED here means only "manual-action
// record closed by SA assertion" — not delivered to, or confirmed by,
// the provider. The notification processor excludes this event type,
// so a closed record is never claimed as a notification either.
export interface ManualRevokeClosure {
  closureKind: "manual_external_assertion";
  /** SA who recorded the closure (server actor, never body-supplied). */
  recordedById: string;
  /** Who performed the external revocation (SA assertion). */
  performedBy: string;
  /** When the external revocation was performed (SA assertion). */
  performedAt: string;
  /** Server time the closure was recorded. */
  recordedAt: string;
  /** Evidence note (scrubbed by caller; never a secret). */
  evidenceNote: string;
  providerRevoked: false;
  systemProviderRevoked: false;
}

export function buildManualRevokeClosurePayload(
  existingPayload: Record<string, unknown>,
  closure: ManualRevokeClosure,
): Record<string, unknown> {
  return {
    ...existingPayload,
    manualActionRequired: false,
    // Assertion != provider proof, restated on the closed record.
    providerRevoked: false,
    closure: { ...closure },
  };
}

/** Read a stored closure back off a closed manual-action payload.
 *  Returns null unless the shape is exactly a closure this module
 *  wrote (fail closed: a foreign payload is never presented as one). */
export function readManualRevokeClosure(
  payload: unknown,
): ManualRevokeClosure | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return null;
  const c = (payload as Record<string, unknown>).closure;
  if (!c || typeof c !== "object" || Array.isArray(c)) return null;
  const r = c as Record<string, unknown>;
  if (r.closureKind !== "manual_external_assertion"
    || typeof r.recordedById !== "string" || !r.recordedById
    || typeof r.performedBy !== "string" || !r.performedBy
    || typeof r.performedAt !== "string" || Number.isNaN(Date.parse(r.performedAt))
    || typeof r.recordedAt !== "string" || Number.isNaN(Date.parse(r.recordedAt))
    || typeof r.evidenceNote !== "string" || !r.evidenceNote
    || r.providerRevoked !== false || r.systemProviderRevoked !== false)
    return null;
  return {
    closureKind: "manual_external_assertion",
    recordedById: r.recordedById, performedBy: r.performedBy,
    performedAt: r.performedAt, recordedAt: r.recordedAt,
    evidenceNote: r.evidenceNote,
    providerRevoked: false, systemProviderRevoked: false,
  };
}
