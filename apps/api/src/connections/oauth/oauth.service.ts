// R32-B OAuth flow service — adapter slots, fail-closed NOT_CONNECTED.
//
// Flow (authorization_code providers): SA starts from the one connections
// section for an existing slot whose externalAccountId is PRE-PINNED to
// that client/agency -> state (hash-only at rest, single-use, 10 min,
// bound to actor+connection+tenant+type) + PKCE S256 where required ->
// provider redirect -> SA-authenticated callback consumes state exactly
// once -> adapter exchanges code server-side -> adapter VERIFIES the
// provider account id equals the slot's pinned id -> only then is a
// CONNECTED outcome produced, with the token bundle already encrypted
// (AES-256-GCM, AAD connection+tenant) for the caller to persist in the
// same tenant-pinned transaction as the state transition + audit.
//
// Default adapters are stubs that throw NOT_CONNECTED, so in
// production wiring CONNECTED is unreachable, by construction
// (durable pending store landed R33-D; adapters remain slots).
// Audit detail is secret-free: provider/type/tenant/result only — never
// code, state, verifier, token, client secret, label, or account id.
import {
  conflict, forbidden, unavailable, validation,
} from "../../domain/errors";
import {
  TokenEncryption, TokenEncryptionNotConfiguredError, tokenAadContext,
  type EncryptedTokenMaterial,
} from "../../security/token-encryption";
import {
  assertConnectionsStepUp, type ConnectionsActor,
} from "../connections.service";
import {
  resolveProviderRevokeEndpoint,
  type ProviderRevocationAdapter, type ProviderRevocationProof,
  type ProviderRevokeContract,
} from "../provider-revoke";
import {
  allProviderSlots, providerForType, providerSlotStatus,
  type ProviderDescriptor, type ProviderSlotStatus,
} from "./provider-registry";
import {
  OAUTH_STATE_TTL_MS, assertRedirectAllowed, assertScopesAllowed,
  generatePkce, generateState, hashState, stateMatches,
} from "./oauth-state";

/** Minimal slot identity, loaded by the caller from the DB (never trusted
 *  from request input): tenant/type/account pinning anchors. */
export interface OAuthSlotRef {
  id: string;
  tenantId: string | null;
  type: string;
  externalAccountId: string | null;
}

export interface PendingAuthorization {
  stateHash: string;
  connectionId: string;
  tenantId: string | null;
  connectionType: string;
  provider: string;
  actorId: string;
  redirectUri: string;
  scopes: string[];
  pkceApplied: boolean;
  /** Encrypted verifier material; null when PKCE not applied. */
  verifierCiphertext: Buffer | null;
  verifierNonce: Buffer | null;
  createdAt: Date;
  expiresAt: Date;
}

/** Durable pending-state store. Real impl needs a table (see report):
 *  consume MUST be atomic single-use (delete/consume in one statement)
 *  so a replayed callback can never exchange a code twice. */
export interface OAuthPendingStore {
  create(record: PendingAuthorization): Promise<void>;
  consumeByStateHash(stateHash: string): Promise<PendingAuthorization | null>;
}

/** Production default until the schema lands: refuse, never in-memory
 *  (multi-instance/restart would silently break single-use + binding). */
export class FailClosedPendingStore implements OAuthPendingStore {
  private refuse(): never {
    throw unavailable(
      "NOT_CONNECTED — durable OAuth pending-state store is not configured yet; authorization was NOT started.",
      "OAUTH_PENDING_STORE_NOT_CONFIGURED",
    );
  }
  async create(): Promise<void> { this.refuse(); }
  async consumeByStateHash(): Promise<PendingAuthorization | null> { this.refuse(); }
}

export type { ProviderRevocationProof };

export interface TokenBundle {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: Date | null;
  grantedScopes: string[];
}

/** One adapter per provider. exchange+verify are separate so a token
 *  alone can never mark a slot connected: verification of the pinned
 *  provider account id is the gate. Secrets stay inside the adapter. */
export interface ProviderOAuthAdapter {
  readonly provider: string;
  exchangeCode(input: {
    code: string; redirectUri: string; codeVerifier: string | null;
    clientId: string; clientSecret: string;
  }): Promise<TokenBundle>;
  /** Returns the provider account id the token actually controls. */
  verifyAccount(input: { accessToken: string }): Promise<{ externalAccountId: string }>;
  /** Provider-side revocation slot (R35-C canonical contract,
   *  provider-revoke.ts ProviderRevocationAdapter). Optional and
   *  absent on every adapter today; even a success-shaped proof is
   *  rejected by validateProviderRevocationProof while the contract
   *  is implemented:false — no fake providerRevoked. */
  revokeAtProvider?: ProviderRevocationAdapter["revokeAtProvider"];
}

const notConnectedAdapter = (provider: string): ProviderOAuthAdapter => ({
  provider,
  async exchangeCode(): Promise<TokenBundle> {
    throw unavailable(
      `NOT_CONNECTED — ${provider} adapter is a slot only: no provider app verification has been implemented/approved yet.`,
      "PROVIDER_NOT_CONNECTED",
    );
  },
  async verifyAccount(): Promise<{ externalAccountId: string }> {
    throw unavailable(
      `NOT_CONNECTED — ${provider} adapter is a slot only: account verification not implemented yet.`,
      "PROVIDER_NOT_CONNECTED",
    );
  },
});

export type OAuthAuditDetail = Record<string, unknown>;
const auditDetail = (
  d: ProviderDescriptor, slot: OAuthSlotRef,
  result: string, extra: Record<string, unknown> = {},
): OAuthAuditDetail => ({
  provider: d.provider, type: slot.type, tenantId: slot.tenantId,
  flow: d.flow, result, ...extra,
});

/** Defence-in-depth: an audit detail must never contain a secret value. */
function assertSecretFree(detail: OAuthAuditDetail, secrets: (string | null | undefined)[]): void {
  const json = JSON.stringify(detail);
  for (const s of secrets) {
    if (s && s.length >= 8 && json.includes(s))
      throw new Error("Refusing to emit audit detail containing secret material.");
  }
}

export class OAuthFlowService {
  constructor(
    private readonly env: Record<string, string | undefined> = process.env,
    private readonly store: OAuthPendingStore = new FailClosedPendingStore(),
    private readonly adapters: ReadonlyMap<string, ProviderOAuthAdapter> = new Map(),
    private readonly now: () => number = Date.now,
  ) {}

  private assertSa(actor: ConnectionsActor): void {
    if (!actor?.id?.trim()) throw forbidden("No actor identity.", "AUTHZ");
    if (actor.isActive === false) throw forbidden("Inactive/offboarded user.", "AUTHZ");
    if (actor.isPreview)
      throw forbidden("Connections are Super Admin-only and unavailable in preview.", "AUTHZ");
    if (actor.role !== "SUPER_ADMIN")
      throw forbidden("Connections are Super Admin-only.", "AUTHZ");
  }

  private descriptor(slot: OAuthSlotRef): ProviderDescriptor {
    const d = providerForType(slot.type);
    if (!d)
      throw validation(
        `No OAuth/provider adapter slot for connection type ${slot.type}; it stays NOT_CONNECTED.`,
        "OAUTH_PROVIDER_UNSUPPORTED",
      );
    return d;
  }

  private encryption(): TokenEncryption {
    try {
      return TokenEncryption.fromEnv(this.env);
    } catch (e) {
      if (e instanceof TokenEncryptionNotConfiguredError)
        throw unavailable(
          "NOT_CONNECTED — token encryption vault is not configured; nothing was stored (no plaintext fallback).",
          "TOKEN_ENCRYPTION_NOT_CONFIGURED",
        );
      throw e;
    }
  }

  /** Slot catalogue for the SA section: honest NOT_CONNECTED + reason. */
  slots(actor: ConnectionsActor): ProviderSlotStatus[] {
    this.assertSa(actor);
    return allProviderSlots(this.env);
  }

  /** Honest provider-revoke slot for one connection type: reports
   *  implemented:false + manual-console guidance; never revokes and
   *  never claims revoked. Local credential deletion stays with the
   *  connections service revoke path. */
  providerRevokeStatus(actor: ConnectionsActor, slot: OAuthSlotRef): {
    provider: string; implemented: false; providerRevoked: false;
    mode: "not_implemented" | "manual_console_only"; note: string;
    contract: ProviderRevokeContract;
    endpointConfigured: boolean;
  } {
    this.assertSa(actor);
    const d = this.descriptor(slot);
    // Endpoint value is never exposed (env-pinned values withheld);
    // configured boolean + contract env NAME only. Configured does
    // NOT mean implemented — providerRevoked stays false.
    const endpoint = resolveProviderRevokeEndpoint(
      d.providerRevoke.contract, this.env,
    );
    return {
      provider: d.provider, implemented: d.providerRevoke.implemented,
      providerRevoked: false,
      mode: d.providerRevoke.mode, note: d.providerRevoke.note,
      contract: d.providerRevoke.contract,
      endpointConfigured: endpoint.configured,
    };
  }

  async start(actor: ConnectionsActor, slot: OAuthSlotRef, input: {
    redirectUri: unknown; scopes?: string[];
    /** Reconnect/rotation of an existing grant. Google then sends
     *  prompt=consent so a fresh refresh token is issued (refresh
     *  tokens come only on first authorization otherwise). Providers
     *  without a verified reconnect param get none invented. */
    reconnect?: boolean;
  }): Promise<{
    status: "NOT_CONNECTED"; authorizationUrl: string; expiresAt: string;
    audit: { action: string; detail: OAuthAuditDetail };
  }> {
    this.assertSa(actor);
    // R33-A step-up before any pending state is created.
    assertConnectionsStepUp(actor, "starting a provider authorization");
    const d = this.descriptor(slot);
    if (d.flow !== "authorization_code")
      throw unavailable(
        `NOT_CONNECTED — ${d.label} does not use an authorization redirect (${d.flow}); connect via its verified ${d.flow === "api_key" ? "API-key" : "Embedded Signup"} path in the Super Admin section. ${d.verification}`,
        "OAUTH_FLOW_NOT_REDIRECT",
      );
    if (!slot.externalAccountId?.trim())
      throw conflict(
        "Pin the provider externalAccountId on this slot before connecting: verification must prove the token controls exactly that account for this client/agency (data never mixes).",
        "OAUTH_ACCOUNT_NOT_PINNED",
      );
    const status = providerSlotStatus(d, this.env);
    if (status.missingConfig.length > 0)
      throw unavailable(status.reason, "PROVIDER_NOT_CONFIGURED");
    const encryption = this.encryption(); // gate before any state exists
    const redirectUri = assertRedirectAllowed(input.redirectUri, this.env);
    const scopes = assertScopesAllowed(
      input.scopes ?? d.defaultScopes, d.allowedScopes, "requested",
    );
    const endpoint = d.env.authorizationEndpoint
      ? this.env[d.env.authorizationEndpoint] as string
      : d.env.defaultAuthorizationEndpoint as string;
    let authUrl: URL;
    try { authUrl = new URL(endpoint); } catch {
      throw unavailable(
        `NOT_CONNECTED — ${d.label} authorization endpoint is misconfigured (value withheld).`,
        "PROVIDER_NOT_CONFIGURED",
      );
    }
    if (authUrl.protocol !== "https:")
      throw unavailable(
        `NOT_CONNECTED — ${d.label} authorization endpoint must be https (value withheld).`,
        "PROVIDER_NOT_CONFIGURED",
      );

    const state = generateState();
    const pkce = d.pkce === "s256_required" ? generatePkce() : null;
    const verifierMaterial = pkce
      ? encryption.encrypt(pkce.verifier, `oauth-pending:${slot.id}:${slot.tenantId ?? "AGENCY"}`)
      : null;
    const createdAt = new Date(this.now());
    await this.store.create({
      stateHash: hashState(state),
      connectionId: slot.id, tenantId: slot.tenantId,
      connectionType: slot.type, provider: d.provider, actorId: actor.id,
      redirectUri, scopes, pkceApplied: pkce !== null,
      verifierCiphertext: verifierMaterial?.ciphertext ?? null,
      verifierNonce: verifierMaterial?.nonce ?? null,
      createdAt, expiresAt: new Date(createdAt.getTime() + OAUTH_STATE_TTL_MS),
    });

    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", this.env[d.env.clientId as string] as string);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("scope", scopes.join(" "));
    authUrl.searchParams.set("state", state);
    if (pkce) {
      authUrl.searchParams.set("code_challenge", pkce.challenge);
      authUrl.searchParams.set("code_challenge_method", pkce.method);
    }
    // Registry-declared params only (R34-C): Google access_type=offline
    // always, prompt=consent on reconnect. Meta-family config_id is
    // sent only when the SA pinned it in env (required config above);
    // its exact dialog shape is unverified official, so granted scopes
    // are ceiling-checked at complete() whatever the configuration
    // actually grants.
    for (const [k, v] of Object.entries(d.authorizationParams ?? {}))
      authUrl.searchParams.set(k, v);
    const reconnectParams = input.reconnect === true
      ? d.reconnectAuthorizationParams : undefined;
    for (const [k, v] of Object.entries(reconnectParams ?? {}))
      authUrl.searchParams.set(k, v);
    const configId = d.env.configId ? this.env[d.env.configId]?.trim() : undefined;
    if (configId) authUrl.searchParams.set("config_id", configId);

    const detail = auditDetail(d, slot, "AUTHORIZATION_STARTED", {
      pkceApplied: pkce !== null, scopeCount: scopes.length, stepUpVerified: true,
      reconnect: input.reconnect === true,
      reconnectParamsApplied: reconnectParams !== undefined,
      configIdPinned: configId !== undefined,
    });
    assertSecretFree(detail, [state, pkce?.verifier,
      this.env[d.env.clientSecretEnvName as string]]);
    return {
      status: "NOT_CONNECTED", // until callback verification, always
      authorizationUrl: authUrl.toString(),
      expiresAt: new Date(createdAt.getTime() + OAUTH_STATE_TTL_MS).toISOString(),
      audit: { action: "CONNECTION_OAUTH_STARTED", detail },
    };
  }

  async complete(actor: ConnectionsActor, slot: OAuthSlotRef, input: {
    code?: unknown; state?: unknown; providerError?: unknown;
  }): Promise<{
    status: "CONNECTED"; providerVerified: true;
    encryptedToken: EncryptedTokenMaterial;
    tokenExpiresAt: Date | null; grantedScopes: string[];
    audit: { action: string; detail: OAuthAuditDetail };
  }> {
    this.assertSa(actor);
    // R33-A step-up BEFORE consuming state: a stolen bearer must not
    // burn the legitimate SA's single-use authorization either.
    assertConnectionsStepUp(actor, "completing a provider authorization");
    const d = this.descriptor(slot);
    const state = typeof input.state === "string" ? input.state.trim() : "";
    if (state.length < 32 || state.length > 256)
      throw validation("OAuth callback state is missing/malformed; nothing was connected.", "OAUTH_STATE");
    // Consume FIRST, exactly once: replay/expiry/mismatch all burn it.
    const pending = await this.store.consumeByStateHash(hashState(state));
    if (!pending || !stateMatches(state, pending.stateHash))
      throw validation("OAuth callback state is unknown or already used; nothing was connected.", "OAUTH_STATE");
    if (pending.expiresAt.getTime() <= this.now())
      throw validation("OAuth authorization expired (10 minutes); start again from the Super Admin section.", "OAUTH_STATE_EXPIRED");
    // Tenant/actor pinning: the callback must land on the exact slot,
    // tenant, type, provider and SA who started it — nothing re-pointable.
    if (pending.connectionId !== slot.id || pending.tenantId !== slot.tenantId
      || pending.connectionType !== slot.type || pending.provider !== d.provider
      || pending.actorId !== actor.id)
      throw forbidden("OAuth callback does not match the slot/tenant/Super Admin who started it; nothing was connected.", "OAUTH_BINDING_MISMATCH");
    if (typeof input.providerError === "string" && input.providerError.trim())
      throw unavailable(
        "NOT_CONNECTED — provider returned an authorization error; nothing was connected.",
        "OAUTH_PROVIDER_ERROR",
      );
    const code = typeof input.code === "string" ? input.code.trim() : "";
    if (code.length < 8 || code.length > 2048)
      throw validation("OAuth callback code is missing/malformed; nothing was connected.", "OAUTH_CODE");
    if (!slot.externalAccountId?.trim())
      throw conflict("Slot has no pinned externalAccountId; verification cannot prove tenant mapping.", "OAUTH_ACCOUNT_NOT_PINNED");

    const encryption = this.encryption();
    const codeVerifier = pending.verifierCiphertext && pending.verifierNonce
      ? encryption.decrypt(
        { ciphertext: pending.verifierCiphertext, nonce: pending.verifierNonce },
        `oauth-pending:${slot.id}:${slot.tenantId ?? "AGENCY"}`,
      )
      : null;
    const adapter = this.adapters.get(d.provider) ?? notConnectedAdapter(d.provider);
    const clientId = this.env[d.env.clientId as string];
    const clientSecret = this.env[d.env.clientSecretEnvName as string];
    if (!clientId?.trim() || !clientSecret?.trim())
      throw unavailable(providerSlotStatus(d, this.env).reason, "PROVIDER_NOT_CONFIGURED");

    const bundle = await adapter.exchangeCode({
      code, redirectUri: pending.redirectUri, codeVerifier, clientId, clientSecret,
    });
    if (!bundle.accessToken?.trim())
      throw unavailable("NOT_CONNECTED — provider exchange returned no token; nothing was connected.", "PROVIDER_NOT_CONNECTED");
    const grantedScopes = assertScopesAllowed(bundle.grantedScopes, d.allowedScopes, "granted");
    // Google sync slots: access-token-only is NOT_CONNECTED, never
    // silently stored (refresh token only on first authorization /
    // prompt=consent reconnect — R33-E/R34-C).
    if (d.requiresRefreshToken && !bundle.refreshToken?.trim())
      throw unavailable(
        "NOT_CONNECTED — provider exchange returned no refresh token; reconnect with consent (prompt=consent) so offline sync can be issued. Nothing was stored.",
        "OAUTH_REFRESH_TOKEN_MISSING",
      );
    const verified = await adapter.verifyAccount({ accessToken: bundle.accessToken });
    if (verified.externalAccountId !== slot.externalAccountId)
      throw conflict(
        "Provider account does not match this slot's pinned external account; token was NOT stored and the slot stays NOT_CONNECTED (data never mixes).",
        "OAUTH_ACCOUNT_MISMATCH",
      );

    const encryptedToken = encryption.encrypt(
      JSON.stringify({
        accessToken: bundle.accessToken,
        ...(bundle.refreshToken ? { refreshToken: bundle.refreshToken } : {}),
        grantedScopes,
      }),
      tokenAadContext(slot.id, slot.tenantId),
    );
    const detail = auditDetail(d, slot, "PROVIDER_VERIFIED", {
      pkceApplied: pending.pkceApplied, scopeCount: grantedScopes.length, stepUpVerified: true,
    });
    assertSecretFree(detail, [state, code, codeVerifier,
      bundle.accessToken, bundle.refreshToken, clientSecret]);
    return {
      status: "CONNECTED", providerVerified: true, encryptedToken,
      tokenExpiresAt: bundle.expiresAt ?? null, grantedScopes,
      audit: { action: "CONNECTION_OAUTH_VERIFIED", detail },
    };
  }
}
