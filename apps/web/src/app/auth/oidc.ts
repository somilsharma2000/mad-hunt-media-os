// apps/web/src/app/auth/oidc.ts — Run19 Worker B; Run20 Worker C
// (sign-out, memory-only refresh, silent renew).
// Browser OIDC authorization-code + PKCE (S256) login against Keycloak,
// for the public client `agency-os-web` in the shipped realm
// (standard flow on, direct grants off, pkce.code.challenge.method=S256,
// redirectUris must include <origin>/auth/callback).
//
// Configuration (public values only — a client id and realm URL are not
// secrets; a token must NEVER come from NEXT_PUBLIC_*):
//   NEXT_PUBLIC_KEYCLOAK_URL       e.g. https://auth.example.com
//   NEXT_PUBLIC_KEYCLOAK_REALM     e.g. agency-os
//   NEXT_PUBLIC_KEYCLOAK_CLIENT_ID optional, default "agency-os-web"
// Sign-in is offered only when these AND NEXT_PUBLIC_API_BASE_URL are
// set; otherwise the demo preview (role self-selection) is unchanged.
//
// TOKEN STORAGE — Run20 decision (narrows F-357, does NOT close it):
// access, refresh and ID tokens live ONLY in module memory (access in
// lib/api/client.ts, refresh/ID below). Nothing token-shaped is written
// to sessionStorage/localStorage; the only web-storage item left is the
// single-use PKCE pending record (Run21 v2: verifier + SHA-256 hashes of
// state/nonce — never the plaintext — bound to issuer/client/redirect
// URI, 5-min TTL, consumed on callback whatever happens, cleared on
// sign-out). The verifier itself must remain recoverable for the token
// exchange, so it is stored as-is: encrypting it under a key that also
// lives in web storage would be theatre, and a non-extractable
// IndexedDB CryptoKey was assessed and rejected for now (a live XSS on
// this origin could still invoke the key to decrypt; it only stops
// offline storage scraping, at the cost of an async IDB dependency in
// the login path — revisit with the BFF, which removes the record from
// the browser entirely). A storage-scraping XSS
// can no longer exfiltrate a bearer/refresh token for later use; a
// live XSS on this origin can still ride the session while the tab
// lives. The proper fix remains a BFF (httpOnly cookie + tokens held
// server-side) — coordinator decision, not implemented or claimed here.
// Costs, stated plainly: full reload / new tab = sign in again (KC SSO
// may make it one click, unproven live); in-app navigation must stay
// client-side to keep module memory (callback + sign-out links do).
//
// REFRESH — silent renew via refresh_token grant, memory-only:
//  - Realm access-token lifespan is 300s; we renew ~60s before exp
//    (timer), on an expired-token read, and once after a 401
//    (client.ts), single-flight so parallel reads share one exchange.
//  - Rotation: if Keycloak returns a new refresh_token we replace the
//    held one and never reuse the old. Server-side enforcement
//    (realm revokeRefreshToken=true + refreshTokenMaxReuse=0) is NOT
//    set in the shipped realm.json and that file is outside this
//    worker's ownership — coordinator/realm change owed before anyone
//    claims rotation/reuse-detection. Until then a stolen refresh
//    token (only via live XSS memory access) is replayable until the
//    SSO session idle/max timeout (1800s/28800s in realm.json).
//  - invalid_grant / any HTTP error from the token endpoint clears the
//    whole session; a network error keeps the refresh token and
//    retries on a short timer (transient ≠ revoked).
//  - No offline_access scope is requested: refresh lifetime is bounded
//    by the SSO session, deliberately.
//
// SIGN-OUT — RP-initiated logout: clear memory + pending + legacy
// storage keys FIRST (capturing id_token_hint before clearing), then
// redirect to {issuer}/protocol/openid-connect/logout with client_id
// + post_logout_redirect_uri=<origin>/auth/login (+ id_token_hint when
// held; without it Keycloak may show its own confirmation page).
// Realm post.logout.redirect.uris is localhost-only today; production
// origin must be added exact, never wildcard (config owed, as Run19).
// Back-channel logout (API) remains the server-side revocation path
// when Keycloak ends the session.
import {
  accessTokenExpiresAtMs,
  purgeLegacyAccessTokenStorage,
  registerAccessTokenRefresher,
  registerSessionClearer,
  setAccessToken,
} from "../../lib/api/client";

export interface WebOidcConfig {
  issuer: string;
  clientId: string;
}

const PENDING_KEY = "agency-os.oidc.pending";
/** Run21: 5 minutes (was 10). Covers password-manager + MFA on the
 *  Keycloak pages; longer only widens the replay window. A user who
 *  exceeds it restarts sign-in — fail-closed, no silent extension. */
const PENDING_TTL_MS = 5 * 60 * 1000;

export class OidcError extends Error {}

/** Read + validate public OIDC config. Returns null when unset or
 *  invalid — callers render setup-pending, never a half-built login. */
export function webOidcConfig(): WebOidcConfig | null {
  // Literal process.env accesses: Next inlines NEXT_PUBLIC_* at build.
  const url = process.env.NEXT_PUBLIC_KEYCLOAK_URL?.trim() ?? "";
  const realm = process.env.NEXT_PUBLIC_KEYCLOAK_REALM?.trim() ?? "";
  const clientId =
    process.env.NEXT_PUBLIC_KEYCLOAK_CLIENT_ID?.trim() || "agency-os-web";
  if (!url || !realm) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (!/^[A-Za-z0-9._-]+$/.test(realm)) return null;
  if (!/^[A-Za-z0-9._-]+$/.test(clientId)) return null;
  return {
    issuer: `${url.replace(/\/+$/, "")}/realms/${realm}`,
    clientId,
  };
}

export const isOidcConfigured = (): boolean => webOidcConfig() !== null;

/** Only same-origin absolute paths may be a post-login destination.
 *  Rejects protocol-relative //host, backslashes, control characters
 *  and the auth routes themselves (login loop). */
export function sanitizeReturnTo(value: string | null | undefined): string {
  if (!value) return "/";
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  // Control characters (incl. DEL) and backslashes are never valid here.
  if (value.includes("\\") || [...value].some((ch) => { const n = ch.charCodeAt(0); return n <= 0x1f || n === 0x7f; })) return "/";
  const path = value.split(/[?#]/)[0];
  if (path === "/auth/login" || path === "/auth/callback" || path === "/auth/logout") return "/";
  return value;
}

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

/** PKCE S256 challenge for a verifier (exported for the local proof). */
export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return base64Url(new Uint8Array(digest));
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Run21 pending record v2. state/nonce are stored only as SHA-256
 *  hashes (base64url): a leaked record yields neither the CSRF state
 *  nor the nonce. issuer/clientId/redirectUri bind the record to the
 *  exact login attempt that minted it — a record transplanted across
 *  config/origin is rejected. There is deliberately no MAC: no secret
 *  exists in the browser to key one with, so a checksum would only
 *  detect accidental corruption while looking like integrity. Real
 *  integrity arrives with the BFF (server-held pending state). */
interface PendingLogin {
  v: 2;
  verifier: string;
  stateHash: string;
  nonceHash: string;
  issuer: string;
  clientId: string;
  redirectUri: string;
  returnTo: string;
  createdAt: number;
  expiresAt: number;
}

async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return base64Url(new Uint8Array(digest));
}

/** 32 random bytes, base64url, unpadded = exactly 43 chars. */
const TOKEN_43 = /^[A-Za-z0-9_-]{43}$/;

function defaultStorage(): StorageLike {
  return window.sessionStorage;
}

/** Start login: mint verifier/state/nonce, stash them single-use in
 *  sessionStorage, and return the Keycloak authorize URL for the
 *  caller to navigate to. Throws OidcError when unconfigured. */
export async function beginLogin(opts?: {
  returnTo?: string | null;
  storage?: StorageLike;
  origin?: string;
  now?: number;
}): Promise<string> {
  const config = webOidcConfig();
  if (!config) throw new OidcError("Sign-in is not configured for this deployment.");
  const origin = opts?.origin ?? window.location.origin;
  const state = randomToken(32);
  const nonce = randomToken(32);
  const createdAt = opts?.now ?? Date.now();
  const pending: PendingLogin = {
    v: 2,
    verifier: randomToken(32),
    stateHash: await sha256Base64Url(state),
    nonceHash: await sha256Base64Url(nonce),
    issuer: config.issuer,
    clientId: config.clientId,
    redirectUri: `${origin}/auth/callback`,
    returnTo: sanitizeReturnTo(opts?.returnTo),
    createdAt,
    expiresAt: createdAt + PENDING_TTL_MS,
  };
  // A fresh attempt overwrites any previous record: only the latest
  // login can complete, older state values are dead.
  (opts?.storage ?? defaultStorage()).setItem(PENDING_KEY, JSON.stringify(pending));
  const params = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: pending.redirectUri,
    scope: "openid",
    state,
    nonce,
    code_challenge: await pkceChallenge(pending.verifier),
    code_challenge_method: "S256",
  });
  return `${config.issuer}/protocol/openid-connect/auth?${params.toString()}`;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function decodeJwtPart(part: string): Record<string, unknown> {
  const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const json = atob(padded);
  const bytes = Uint8Array.from(json, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
}

/** Verify the ID token properly in-browser: RS256 signature against the
 *  realm JWKS (kid-matched), iss, aud = client id, exp, nonce. Identity
 *  for API calls still comes from the API verifying the ACCESS token
 *  (GET /api/auth/me); this binds the browser flow to the login we
 *  started and refuses a substituted token response. */
async function verifyIdToken(
  idToken: string,
  config: WebOidcConfig,
  expectedNonceHash: string | null,
  fetchFn: typeof fetch,
  nowMs: number,
): Promise<void> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new OidcError("Sign-in response was malformed.");
  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = decodeJwtPart(parts[0]);
    payload = decodeJwtPart(parts[1]);
  } catch {
    throw new OidcError("Sign-in response was malformed.");
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string") {
    throw new OidcError("Sign-in response used an unexpected signing method.");
  }
  let jwks: { keys?: Record<string, unknown>[] };
  try {
    const res = await fetchFn(`${config.issuer}/protocol/openid-connect/certs`, {
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    if (!res.ok) throw new Error("jwks http");
    jwks = (await res.json()) as typeof jwks;
  } catch {
    throw new OidcError("Could not verify the sign-in response. Try again.");
  }
  const jwk = (jwks.keys ?? []).find(
    (k) => k.kid === header.kid && k.kty === "RSA" && typeof k.n === "string" && typeof k.e === "string",
  );
  if (!jwk) throw new OidcError("Could not verify the sign-in response. Try again.");
  let valid: boolean;
  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: "RSA", n: jwk.n as string, e: jwk.e as string, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const sigB64 = parts[2].replace(/-/g, "+").replace(/_/g, "/");
    const sigPadded = sigB64 + "=".repeat((4 - (sigB64.length % 4)) % 4);
    const signature = Uint8Array.from(atob(sigPadded), (c) => c.charCodeAt(0));
    valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      signature,
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
  } catch {
    valid = false;
  }
  if (!valid) throw new OidcError("Sign-in response signature did not verify.");
  const nowSec = Math.floor(nowMs / 1000);
  const aud = payload.aud;
  const audOk =
    aud === config.clientId ||
    (Array.isArray(aud) && aud.includes(config.clientId));
  if (
    payload.iss !== config.issuer ||
    !audOk ||
    typeof payload.exp !== "number" ||
    payload.exp <= nowSec ||
    // Refresh responses carry no nonce binding to check (OIDC Core
    // §12.2: nonce validation applies to the authentication response);
    // signature/iss/aud/exp above still apply.
    (expectedNonceHash !== null && typeof payload.nonce !== "string")
  ) {
    throw new OidcError("Sign-in response did not match this login attempt.");
  }
  if (expectedNonceHash !== null) {
    // Only the hash of the nonce was stored (Run21); hash the claim and
    // compare timing-safely.
    const presentedHash = await sha256Base64Url(payload.nonce as string);
    if (!timingSafeEqual(presentedHash, expectedNonceHash)) {
      throw new OidcError("Sign-in response did not match this login attempt.");
    }
  }
}

/** Complete the callback: validate state, exchange the code at the
 *  token endpoint with the PKCE verifier, verify the ID token, hold
 *  access/refresh/ID tokens in memory only, and return the sanitized
 *  destination.
 *  The pending record is consumed before the exchange so a replayed or
 *  double-mounted callback cannot exchange twice. */
export async function completeCallback(
  search: string,
  opts?: {
    storage?: StorageLike;
    fetchFn?: typeof fetch;
    origin?: string;
    now?: number;
    storeAccessToken?: (token: string | null) => void;
  },
): Promise<{ returnTo: string }> {
  const config = webOidcConfig();
  if (!config) throw new OidcError("Sign-in is not configured for this deployment.");
  const storage = opts?.storage ?? defaultStorage();
  const fetchFn = opts?.fetchFn ?? fetch;
  const origin = opts?.origin ?? window.location.origin;
  const now = opts?.now ?? Date.now();

  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const rawPending = storage.getItem(PENDING_KEY);
  storage.removeItem(PENDING_KEY); // single-use, whatever happens next

  const error = params.get("error");
  if (error) {
    throw new OidcError(
      error === "access_denied"
        ? "Sign-in was cancelled."
        : "Sign-in did not complete. Try again.",
    );
  }
  const code = params.get("code");
  const state = params.get("state");
  if (!code || !state) throw new OidcError("Sign-in response was incomplete.");
  let pending: PendingLogin | null;
  try {
    pending = rawPending ? (JSON.parse(rawPending) as PendingLogin) : null;
  } catch {
    pending = null;
  }
  // Strict v2 shape + binding + expiry. Legacy v1 records (plaintext
  // state/nonce, pre-Run21) are rejected: an in-flight login across the
  // deploy restarts once, fail-closed. Exact key set — extra/missing
  // fields mean the record was not minted by beginLogin.
  const PENDING_KEYS = [
    "v", "verifier", "stateHash", "nonceHash", "issuer", "clientId",
    "redirectUri", "returnTo", "createdAt", "expiresAt",
  ];
  const shapeOk =
    pending !== null &&
    typeof pending === "object" &&
    Object.keys(pending).length === PENDING_KEYS.length &&
    PENDING_KEYS.every((k) => k in pending) &&
    pending.v === 2 &&
    typeof pending.verifier === "string" && TOKEN_43.test(pending.verifier) &&
    typeof pending.stateHash === "string" && TOKEN_43.test(pending.stateHash) &&
    typeof pending.nonceHash === "string" && TOKEN_43.test(pending.nonceHash) &&
    pending.issuer === config.issuer &&
    pending.clientId === config.clientId &&
    pending.redirectUri === `${origin}/auth/callback` &&
    typeof pending.returnTo === "string" &&
    sanitizeReturnTo(pending.returnTo) === pending.returnTo &&
    typeof pending.createdAt === "number" && Number.isFinite(pending.createdAt) &&
    typeof pending.expiresAt === "number" && Number.isFinite(pending.expiresAt) &&
    pending.expiresAt - pending.createdAt === PENDING_TTL_MS &&
    now <= pending.expiresAt &&
    pending.createdAt <= now + 30_000;
  if (!shapeOk || !pending) {
    throw new OidcError("This sign-in link has expired or does not match. Start again.");
  }
  const presentedStateHash = await sha256Base64Url(state);
  if (!timingSafeEqual(presentedStateHash, pending.stateHash)) {
    throw new OidcError("This sign-in link has expired or does not match. Start again.");
  }

  let body: Record<string, unknown>;
  try {
    const res = await fetchFn(`${config.issuer}/protocol/openid-connect/token`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: config.clientId,
        code,
        redirect_uri: pending.redirectUri,
        code_verifier: pending.verifier,
      }).toString(),
      cache: "no-store",
    });
    body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const code2 = typeof body.error === "string" && /^[a-z_]+$/.test(body.error)
        ? ` (${body.error})`
        : "";
      throw new OidcError(`Sign-in exchange failed${code2}. Try again.`);
    }
  } catch (err) {
    if (err instanceof OidcError) throw err;
    throw new OidcError("Could not reach the sign-in service. Try again.");
  }

  const accessToken = body.access_token;
  const idToken = body.id_token;
  if (
    typeof accessToken !== "string" || !accessToken ||
    typeof body.token_type !== "string" ||
    body.token_type.toLowerCase() !== "bearer" ||
    typeof idToken !== "string" || !idToken
  ) {
    throw new OidcError("Sign-in response was malformed.");
  }
  await verifyIdToken(idToken, config, pending.nonceHash, fetchFn, now);
  const refreshToken =
    typeof body.refresh_token === "string" && body.refresh_token
      ? body.refresh_token
      : null;
  establishSession(
    { accessToken, refreshToken, idToken },
    { storeAccessToken: opts?.storeAccessToken, now },
  );
  return { returnTo: sanitizeReturnTo(pending.returnTo) };
}

// ---------------------------------------------------------------------
// Run20 session lifecycle: memory-only refresh/ID tokens, silent renew,
// sign-out. See header for the decision record and its limits.
// ---------------------------------------------------------------------

let memoryRefreshToken: string | null = null;
let memoryIdToken: string | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let refreshInFlight: Promise<string | null> | null = null;

const REFRESH_EARLY_MS = 60_000;
const REFRESH_RETRY_MS = 30_000;

function cancelRefreshTimer(): void {
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

function scheduleRefresh(accessToken: string, nowMs: number): void {
  cancelRefreshTimer();
  if (!memoryRefreshToken) return;
  const expiresAt = accessTokenExpiresAtMs(accessToken);
  if (expiresAt === null) return;
  const delay = Math.min(
    Math.max(expiresAt - nowMs - REFRESH_EARLY_MS, 1_000),
    2_147_483_647,
  );
  refreshTimer = setTimeout(() => {
    void refreshSession();
  }, delay);
  // Node (local proof) must not be kept alive by a session timer.
  (refreshTimer as { unref?: () => void }).unref?.();
}

function scheduleRefreshRetry(): void {
  cancelRefreshTimer();
  if (!memoryRefreshToken) return;
  refreshTimer = setTimeout(() => {
    void refreshSession();
  }, REFRESH_RETRY_MS);
  (refreshTimer as { unref?: () => void }).unref?.();
}

/** Drop refresh/ID tokens + timer + client hooks. Does not touch the
 *  access token (callers decide); idempotent. */
function clearSessionInternal(): void {
  memoryRefreshToken = null;
  memoryIdToken = null;
  cancelRefreshTimer();
  registerAccessTokenRefresher(null);
  registerSessionClearer(null);
}

/** Hold a freshly issued token set in memory only and arm silent
 *  renew. storeAccessToken is a proof-injection seam; production uses
 *  client.ts setAccessToken (also memory-only). */
function establishSession(
  tokens: {
    accessToken: string;
    refreshToken: string | null;
    idToken: string | null;
  },
  opts?: {
    storeAccessToken?: (token: string | null) => void;
    now?: number;
  },
): void {
  memoryRefreshToken = tokens.refreshToken;
  memoryIdToken = tokens.idToken;
  (opts?.storeAccessToken ?? setAccessToken)(tokens.accessToken);
  if (memoryRefreshToken) {
    registerAccessTokenRefresher(() => refreshSession());
    registerSessionClearer(() => clearSessionInternal());
    scheduleRefresh(tokens.accessToken, opts?.now ?? Date.now());
  } else {
    // No refresh token issued: session ends at access-token expiry.
    // Still register the clearer so an external clear drops the ID
    // token used as id_token_hint.
    registerAccessTokenRefresher(null);
    registerSessionClearer(() => clearSessionInternal());
    cancelRefreshTimer();
  }
}

/** True when a refresh or ID token is held in memory (this tab, this
 *  page load). False in the preview and after reload/sign-out. */
export function hasMemorySession(): boolean {
  return memoryRefreshToken !== null || memoryIdToken !== null;
}

/** Clear the whole local session: memory tokens, refresh timer, PKCE
 *  pending record and the legacy Run19 sessionStorage access token.
 *  Safe when unconfigured / in preview (no fetch, storage best-effort).
 *  Does NOT end the Keycloak SSO session — beginSignOut does that. */
export function clearSession(opts?: { storage?: StorageLike }): void {
  clearSessionInternal();
  setAccessToken(null);
  try {
    const storage = opts?.storage ?? defaultStorage();
    storage.removeItem(PENDING_KEY);
    purgeLegacyAccessTokenStorage(storage);
  } catch {
    // No window/storage (SSR, private mode): memory is already clear.
  }
}

/** Silent renew: exchange the memory refresh token for a new access
 *  token, rotating the held refresh token when Keycloak returns one
 *  (the old value is never sent again by this client). Single-flight.
 *  Returns the new access token, or null when there is no refresh
 *  token / renewal failed. HTTP failure (e.g. invalid_grant) clears
 *  the session; network failure keeps it and retries on a timer. */
export function refreshSession(opts?: {
  fetchFn?: typeof fetch;
  now?: number;
}): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;
  const config = webOidcConfig();
  const presented = memoryRefreshToken;
  if (!config || !presented) return Promise.resolve(null);
  const fetchFn = opts?.fetchFn ?? fetch;
  const now = opts?.now ?? Date.now();

  const flight = (async (): Promise<string | null> => {
    let body: Record<string, unknown>;
    try {
      const res = await fetchFn(`${config.issuer}/protocol/openid-connect/token`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: config.clientId,
          refresh_token: presented,
        }).toString(),
        cache: "no-store",
      });
      body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        // invalid_grant & friends: the SSO/refresh session is dead.
        clearSession();
        return null;
      }
    } catch {
      // Network-level failure: transient until proven otherwise.
      scheduleRefreshRetry();
      return null;
    }
    const accessToken = body.access_token;
    if (
      typeof accessToken !== "string" || !accessToken ||
      typeof body.token_type !== "string" ||
      body.token_type.toLowerCase() !== "bearer"
    ) {
      clearSession();
      return null;
    }
    const idToken =
      typeof body.id_token === "string" && body.id_token ? body.id_token : null;
    if (idToken) {
      try {
        await verifyIdToken(idToken, config, null, fetchFn, now);
      } catch {
        clearSession();
        return null;
      }
    }
    // A sign-out / clear may have landed while the exchange was in
    // flight; never resurrect a session the user just ended.
    if (memoryRefreshToken !== presented) return null;
    establishSession(
      {
        accessToken,
        refreshToken:
          typeof body.refresh_token === "string" && body.refresh_token
            ? body.refresh_token
            : presented,
        idToken: idToken ?? memoryIdToken,
      },
      { now },
    );
    return accessToken;
  })();
  refreshInFlight = flight;
  void flight.finally(() => {
    // Identity check: a clear + fresh login during this flight must
    // not have its own in-flight refresh nulled by the old one.
    if (refreshInFlight === flight) refreshInFlight = null;
  });
  return flight;
}

/** RP-initiated logout URL, or null when OIDC is unconfigured (caller
 *  renders setup-pending; no redirect is invented). id_token_hint is
 *  included only when an ID token is held in memory — after a reload
 *  it is absent and Keycloak may show its own confirmation page. */
export function buildEndSessionUrl(opts?: { origin?: string }): string | null {
  const config = webOidcConfig();
  if (!config) return null;
  const origin = opts?.origin ?? window.location.origin;
  const params = new URLSearchParams({
    client_id: config.clientId,
    post_logout_redirect_uri: `${origin}/auth/login`,
  });
  if (memoryIdToken) params.set("id_token_hint", memoryIdToken);
  return `${config.issuer}/protocol/openid-connect/logout?${params.toString()}`;
}

/** Begin sign-out: capture the end-session URL (with id_token_hint)
 *  BEFORE clearing, clear every local artifact, and return the URL
 *  for the caller to navigate to. Null when unconfigured — local
 *  artifacts are still cleared and the caller shows setup-pending. */
export function beginSignOut(opts?: {
  origin?: string;
  storage?: StorageLike;
}): string | null {
  const url = buildEndSessionUrl({ origin: opts?.origin });
  clearSession({ storage: opts?.storage });
  return url;
}
