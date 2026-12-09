// apps/api/src/auth/oidc.ts
// OIDC/JWT validation core (Run16 Worker C). Pure of Nest/DB: the guard and
// the back-channel logout receiver supply config + a key set; tests supply a
// LOCAL test issuer (jose generateKeyPair + createLocalJWKSet) so every rule
// below is exercised without a live Keycloak. No new library: jose 6.3.0 is
// already a dependency (panva/jose, MIT, zero runtime deps, actively
// maintained — re-verified 2026-12-09).
//
// Keycloak facts this encodes (realm config still owed — see run16 report):
//  - Access tokens carry payload typ "Bearer"; ID tokens typ "ID". Only
//    "Bearer" may call the API.
//  - `amr` is emitted ONLY if the AMR protocol mapper is on the client scope
//    (access-token inclusion on) AND authenticator executions carry reference
//    values. Do NOT set the WebAuthn reference to "hwk" yet: Run18 proved a
//    SOFTWARE authenticator then receives amr=["hwk"] while
//    webAuthnPolicyAcceptableAaguids=[] (F-366 Critical). Until real hardware
//    enrolment + an AAGUID allowlist exist, amr stays [] and break-glass
//    fails closed — by design.
//  - `acr` is a level, not a method: it is NEVER merged into authMethods.
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { JWTPayload, JWTVerifyGetKey } from "jose";

export class AuthConfigError extends Error {}
export class AuthTokenError extends Error {}

export interface OidcConfig {
  issuer: string;
  /** Access-token audience (the API, e.g. "agency-os-api"). */
  audience?: string;
  /** Back-channel logout_token audience. Keycloak addresses the logout
   *  token to the CLIENT that owns the session ("agency-os-web" in the
   *  shipped realm, verified against a real logout_token in Run18), NOT
   *  to the API audience — verifying it against `audience` rejects every
   *  real logout. Falls back to `audience` only for legacy test configs. */
  logoutAudience?: string;
  /** Expected access-token `azp` (authorized party) — the WEB client
   *  that obtained the token ("agency-os-web"), pinned from
   *  KEYCLOAK_CLIENT_ID (R33-C, R32-E S1). Without this, a token minted
   *  for any other client in the same realm passes if it carries the
   *  API audience. When set, verifyAccessToken requires an exact match
   *  (missing/non-string azp fails closed). Production config always
   *  sets it; unset only in legacy/dev test configs. */
  authorizedParty?: string;
  algorithms: string[];
  /** Access-token lifetime cap (exp-iat). Chosen default 3600s; Keycloak's
   *  realm default access-token lifespan is far shorter. A longer-lived
   *  token than the cap is rejected even if correctly signed. */
  maxTokenLifetimeSec: number;
  clockToleranceSec: number;
}

const ASYMMETRIC_ALG = /^(RS|ES|PS)\d+$/;

/** Parse + validate Keycloak env. Throws AuthConfigError (→503) on any bad
 *  config: misconfiguration must never degrade into accepting tokens. */
export function oidcConfigFromEnv(env: NodeJS.ProcessEnv = process.env): OidcConfig {
  const url = env.KEYCLOAK_URL?.trim();
  const realm = env.KEYCLOAK_REALM?.trim();
  if (!url || !realm) {
    throw new AuthConfigError("Auth is not configured (KEYCLOAK_URL/KEYCLOAK_REALM missing).");
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new AuthConfigError("Auth is not configured (KEYCLOAK_URL is not a URL).");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new AuthConfigError("Auth is not configured (KEYCLOAK_URL must be http/https).");
  }
  // R44-C: credentials/query/fragment in the issuer base would be
  // baked into the issuer + JWKS URL string — refuse the config
  // rather than derive a surprising issuer from it.
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new AuthConfigError("Auth is not configured (KEYCLOAK_URL must not carry credentials, query or fragment).");
  }
  if (!/^[A-Za-z0-9._-]+$/.test(realm)) {
    throw new AuthConfigError("Auth is not configured (KEYCLOAK_REALM is invalid).");
  }
  const clientId = env.KEYCLOAK_CLIENT_ID?.trim() || undefined;
  if (clientId && !/^[A-Za-z0-9._-]+$/.test(clientId)) {
    throw new AuthConfigError("Auth is not configured (KEYCLOAK_CLIENT_ID is invalid).");
  }
  if (env.NODE_ENV === "production") {
    if (!env.KEYCLOAK_AUDIENCE?.trim()) {
      throw new AuthConfigError("Auth is not configured (KEYCLOAK_AUDIENCE missing in production).");
    }
    // R33-C: KEYCLOAK_CLIENT_ID is mandatory in production in its own
    // right — it pins the access-token azp (and defaults the logout
    // audience). KEYCLOAK_LOGOUT_AUDIENCE alone no longer suffices:
    // that left azp unpinned (R32-E S1).
    if (!clientId) {
      throw new AuthConfigError("Auth is not configured (KEYCLOAK_CLIENT_ID missing in production; access-token azp pin + back-channel logout_token audience).");
    }
    // azp is the web client that obtained the token; the audience is
    // the API. Equal values mean the operator copied the API client id
    // into KEYCLOAK_CLIENT_ID — every real web token would then fail
    // the azp pin. Fail at config time with a clear cause, not as
    // opaque 401s (the old .env.example invited exactly this).
    if (clientId === env.KEYCLOAK_AUDIENCE.trim()) {
      throw new AuthConfigError("Auth is not configured (KEYCLOAK_CLIENT_ID must be the web client id pinned as azp, not the KEYCLOAK_AUDIENCE API client).");
    }
    if (parsed.protocol !== "https:") {
      throw new AuthConfigError("Auth is not configured (KEYCLOAK_URL must be https in production).");
    }
  }
  // Algorithm allowlist pinned asymmetric-only: "none"/HMAC are never
  // accepted against a JWKS, whatever the env says.
  const algorithms = (env.KEYCLOAK_JWT_ALGS ?? "RS256")
    .split(",").map((a) => a.trim()).filter((a) => ASYMMETRIC_ALG.test(a));
  if (algorithms.length === 0) {
    throw new AuthConfigError("Auth is not configured (no valid JWT algorithm).");
  }
  const maxTokenLifetimeSec = Number(env.KEYCLOAK_MAX_TOKEN_LIFETIME_SEC ?? 3600);
  if (!Number.isFinite(maxTokenLifetimeSec) || maxTokenLifetimeSec < 60 || maxTokenLifetimeSec > 86400) {
    throw new AuthConfigError("Auth is not configured (KEYCLOAK_MAX_TOKEN_LIFETIME_SEC invalid).");
  }
  const clockToleranceSec = Number(env.KEYCLOAK_CLOCK_TOLERANCE_SEC ?? 5);
  if (!Number.isFinite(clockToleranceSec) || clockToleranceSec < 0 || clockToleranceSec > 60) {
    throw new AuthConfigError("Auth is not configured (KEYCLOAK_CLOCK_TOLERANCE_SEC invalid).");
  }
  return {
    issuer: `${url.replace(/\/$/, "")}/realms/${realm}`,
    audience: env.KEYCLOAK_AUDIENCE?.trim() || undefined,
    // No silent default: production must set KEYCLOAK_CLIENT_ID (or
    // KEYCLOAK_LOGOUT_AUDIENCE) explicitly (enforced above); local dev
    // must set it too or logout_tokens (aud = client id) are rejected.
    // Unset falls back to `audience` in verifyLogoutToken only so legacy
    // test configs keep their meaning.
    logoutAudience:
      env.KEYCLOAK_LOGOUT_AUDIENCE?.trim() ||
      clientId ||
      undefined,
    // Pin azp whenever the client id is configured, any environment;
    // production requires it above, so production is always pinned.
    authorizedParty: clientId,
    algorithms,
    maxTokenLifetimeSec,
    clockToleranceSec,
  };
}

const remoteJwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/** Remote JWKS for an issuer (Keycloak certs endpoint), cached per issuer.
 *  jose handles kid matching, key rotation refetch and cooldown. */
export function remoteJwksForIssuer(issuer: string): ReturnType<typeof createRemoteJWKSet> {
  let jwks = remoteJwksCache.get(issuer);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/protocol/openid-connect/certs`));
    remoteJwksCache.set(issuer, jwks);
  }
  return jwks;
}

export interface VerifiedIdentity {
  /** Keycloak subject — the ONLY identity-mapping key (→ User.keycloakId).
   *  Email/preferred_username are never used to link accounts. */
  subject: string;
  sessionId: string | null;
  jwtId: string | null;
  /** amr claim verbatim (strings only). [] when Keycloak emits none. */
  authMethods: string[];
  acr: string | null;
  /** auth_time (seconds) — when the user actually authenticated; step-up
   *  freshness for break-glass is judged from this, not iat. */
  authTimeSec: number | null;
  issuedAtSec: number;
  expiresAtSec: number;
  authorizedParty: string | null;
  payload: JWTPayload;
}

function stringClaim(payload: JWTPayload, name: string): string | null {
  const v = payload[name];
  return typeof v === "string" && v.length > 0 ? v : null;
}

/** Verify a Keycloak ACCESS token. Throws AuthTokenError on any failure —
 *  callers map to 401 without leaking which check failed. */
export async function verifyAccessToken(
  token: string,
  config: OidcConfig,
  keySet: JWTVerifyGetKey,
  now: Date = new Date(),
): Promise<VerifiedIdentity> {
  if (!token || token.split(".").length !== 3) throw new AuthTokenError("Malformed token.");
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, keySet, {
      issuer: config.issuer,
      algorithms: config.algorithms,
      clockTolerance: config.clockToleranceSec,
      currentDate: now,
      // exp+iat mandatory: jose validates exp only when present, so a token
      // without exp would otherwise never expire, and without iat the
      // offboarding watermark cannot be checked.
      requiredClaims: ["exp", "iat", "sub"],
      ...(config.audience ? { audience: config.audience } : {}),
    }));
  } catch {
    throw new AuthTokenError("Invalid or expired token.");
  }
  // Access tokens only, strictly: Keycloak sets typ "Bearer" on access
  // tokens and "ID" on ID tokens. Absent typ is not a Keycloak access token.
  if (payload.typ !== "Bearer") throw new AuthTokenError("Not an access token.");
  // R33-C azp pin (R32-E S1): audience alone does not prove the token
  // was issued to OUR web client — another realm client can carry the
  // API audience. When configured (always, in production), azp must
  // match exactly; missing/non-string fails closed. Unpinned legacy
  // configs still enforce the OIDC rule that a multi-audience token
  // must carry azp.
  const authorizedParty = stringClaim(payload, "azp");
  if (config.authorizedParty) {
    if (authorizedParty !== config.authorizedParty) {
      throw new AuthTokenError("Token authorized party mismatch.");
    }
  } else if (Array.isArray(payload.aud) && payload.aud.length > 1 && !authorizedParty) {
    throw new AuthTokenError("Token authorized party missing for multi-audience token.");
  }
  const subject = stringClaim(payload, "sub");
  if (!subject || subject.length > 512) throw new AuthTokenError("Token has no subject.");
  const iat = payload.iat as number;
  const exp = payload.exp as number;
  // R44-C: never let a non-numeric iat/exp reach the comparisons
  // below, where NaN would make every check read as "pass".
  if (typeof iat !== "number" || !Number.isFinite(iat) ||
      typeof exp !== "number" || !Number.isFinite(exp)) {
    throw new AuthTokenError("Token timestamps are malformed.");
  }
  if (exp <= iat) throw new AuthTokenError("Token expiry is not after issue time.");
  if (exp - iat > config.maxTokenLifetimeSec) throw new AuthTokenError("Token lifetime exceeds cap.");
  if (iat * 1000 > now.getTime() + config.clockToleranceSec * 1000) {
    throw new AuthTokenError("Token issued in the future.");
  }
  const sessionId = stringClaim(payload, "sid");
  const jwtId = stringClaim(payload, "jti");
  // Revocation must be checkable on every request.
  if (!sessionId && !jwtId) throw new AuthTokenError("Token carries no session id.");
  if ((sessionId && sessionId.length > 512) || (jwtId && jwtId.length > 512)) {
    throw new AuthTokenError("Token session id is malformed.");
  }
  let authMethods: string[] = [];
  if (payload.amr !== undefined) {
    if (!Array.isArray(payload.amr) || payload.amr.some((v) => typeof v !== "string")) {
      throw new AuthTokenError("Malformed amr claim.");
    }
    authMethods = [...payload.amr];
  }
  const authTimeSec = typeof payload.auth_time === "number" && Number.isFinite(payload.auth_time)
    ? payload.auth_time
    : null;
  if (authTimeSec !== null && authTimeSec * 1000 > now.getTime() + config.clockToleranceSec * 1000) {
    throw new AuthTokenError("auth_time is in the future.");
  }
  return {
    subject,
    sessionId,
    jwtId,
    authMethods,
    acr: stringClaim(payload, "acr"),
    authTimeSec,
    issuedAtSec: iat,
    expiresAtSec: exp,
    authorizedParty,
    payload,
  };
}

export const BACKCHANNEL_LOGOUT_EVENT = "http://schemas.openid.net/event/backchannel-logout";

export interface VerifiedLogout {
  subject: string | null;
  sessionId: string | null;
  jwtId: string | null;
  /** iat (seconds). The sub-only revocation watermark is pinned to this,
   *  so replaying the same logout_token cannot kill a later login. */
  issuedAtSec: number;
}

/** Verify an OIDC back-channel logout_token (OpenID Connect Back-Channel
 *  Logout 1.0 §2.6): signature/iss/aud, events claim present, NO nonce,
 *  sub and/or sid present, iat fresh. Throws AuthTokenError otherwise. */
export async function verifyLogoutToken(
  token: string,
  config: OidcConfig,
  keySet: JWTVerifyGetKey,
  now: Date = new Date(),
): Promise<VerifiedLogout> {
  if (!token || token.split(".").length !== 3) throw new AuthTokenError("Malformed logout token.");
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, keySet, {
      issuer: config.issuer,
      algorithms: config.algorithms,
      clockTolerance: config.clockToleranceSec,
      currentDate: now,
      requiredClaims: ["iat", "events"],
      // exp is validated by jose when present (Keycloak sends it); iat
      // freshness below bounds replay even if a token omitted exp.
      ...((config.logoutAudience ?? config.audience)
        ? { audience: config.logoutAudience ?? config.audience }
        : {}),
    }));
  } catch {
    throw new AuthTokenError("Invalid logout token.");
  }
  const events = payload.events;
  if (!events || typeof events !== "object" || !(BACKCHANNEL_LOGOUT_EVENT in (events as Record<string, unknown>))) {
    throw new AuthTokenError("Logout token has no back-channel logout event.");
  }
  if (payload.nonce !== undefined) throw new AuthTokenError("Logout token must not carry a nonce.");
  const subject = stringClaim(payload, "sub");
  const sessionId = stringClaim(payload, "sid");
  if (!subject && !sessionId) throw new AuthTokenError("Logout token names no subject or session.");
  if ((subject && subject.length > 512) || (sessionId && sessionId.length > 512) ||
      typeof payload.iat !== "number" || !Number.isFinite(payload.iat)) {
    throw new AuthTokenError("Logout token is malformed.");
  }
  // Replay bound: a logout token is a momentary signal, not a credential.
  const iatMs = (payload.iat as number) * 1000;
  if (iatMs > now.getTime() + config.clockToleranceSec * 1000 || now.getTime() - iatMs > 5 * 60 * 1000) {
    throw new AuthTokenError("Logout token is stale.");
  }
  return {
    subject,
    sessionId,
    jwtId: stringClaim(payload, "jti"),
    issuedAtSec: payload.iat as number,
  };
}

/** Step-up freshness: hardware-MFA claim present AND authentication recent.
 *  Used by break-glass request + approval. Missing auth_time fails closed. */
export function hasFreshHardwareMfa(
  authMethods: readonly string[] | undefined,
  authTimeSec: number | null | undefined,
  now: Date = new Date(),
  maxAgeSec = 600,
): boolean {
  if (!authMethods?.includes("hwk")) return false;
  if (typeof authTimeSec !== "number" || !Number.isFinite(authTimeSec)) return false;
  const ageSec = now.getTime() / 1000 - authTimeSec;
  return ageSec >= -60 && ageSec <= maxAgeSec;
}
