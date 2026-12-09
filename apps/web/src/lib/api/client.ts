// apps/web/src/lib/api/client.ts — Run 15 Worker E; Run 16 Worker D;
// Run20 Worker C (auth session hardening).
// GET transport for the Agency OS API, plus (Run23 Track D) one typed
// POST write path at the bottom of this file under the same contract.
//
// Configuration: NEXT_PUBLIC_API_BASE_URL (e.g. "https://api.example.com"
// or a same-origin "/api-proxy" style base WITHOUT a trailing slash; the
// paths passed in already include the server's "/api" global prefix).
// When it is unset — as on the current live deployment — every read
// resolves setup_pending WITHOUT a network request (and without any
// token refresh attempt), so the UI can say "setup pending" honestly
// instead of firing doomed fetches or, worse, pretending data loaded.
//
// Auth: the API is behind the Keycloak guard (actor identity comes from
// the verified token/session, never from caller role/tenant headers), so
// requests send cookies (credentials: "include") and this client invents
// no role header and no tenant header. A token must NEVER come from a
// NEXT_PUBLIC_* env var (that ships it to every visitor). A 401/403/503
// is surfaced as-is (after at most one silent refresh + retry on 401).
//
// TOKEN STORAGE — Run20 decision (narrows F-357, does not close it):
// the access token now lives ONLY in module memory (below), never in
// sessionStorage/localStorage. The refresh + ID tokens are likewise
// memory-only in app/auth/oidc.ts. Consequences, stated plainly:
//  - A storage-scraping XSS can no longer exfiltrate a bearer token for
//    later use elsewhere; an XSS running live on this origin can still
//    ride the session (call the API / hook fetch) while the tab lives.
//    Only a BFF/httpOnly-cookie tier removes that — still owed, F-357
//    stays open until then.
//  - A full page reload / new tab loses the session: the user signs in
//    again (Keycloak SSO may make that one click; unproven live).
//    In-app client-side navigation keeps module memory, so the OIDC
//    callback navigates client-side, never via window.location.
//  - Legacy Run19 sessionStorage tokens are purged on any set/clear
//    and are never read again.
// Expiry hygiene: getAccessToken() decodes the JWT exp (UNVERIFIED —
// local hygiene only; the API verifies signature/iss/aud/exp on every
// request) and refuses to hand out a token at/past expiry (5s skew).
// A non-JWT or exp-less value is refused too: Keycloak access tokens
// are JWTs with exp, anything else is not a session we should send.
// CSP note (Run21): src/middleware.ts now sets a full CSP — script-src
// 'self' 'unsafe-inline' (nonce mode prepared behind CSP_NONCE_MODE=1,
// blocked on dynamic rendering; static prerender carries no nonces),
// connect-src pinned to 'self' + configured Keycloak/API origins.
// Inline injection is therefore still not CSP-blocked; memory-only
// tokens + pinned connect-src reduce, not remove, the cost. F-357
// closes only with the BFF/httpOnly tier (run21/B-bff-csp.md).
import { apiError, setupPending, type ApiResult } from "./contracts";

const RAW_BASE = process.env.NEXT_PUBLIC_API_BASE_URL?.trim() ?? "";
const API_BASE = RAW_BASE.replace(/\/+$/, "");

export const isApiConfigured = (): boolean => API_BASE.length > 0;

/** Legacy Run19 storage key. Never read; purged whenever we set/clear. */
const LEGACY_ACCESS_TOKEN_KEY = "agency-os.access-token";

let memoryAccessToken: string | null = null;

/** Silent-refresh hook registered by app/auth/oidc.ts after a successful
 *  login/refresh. Returns a fresh access token or null. Registered ONLY
 *  when a refresh token is held in memory, so the unconfigured preview
 *  (no login ever happened) can never trigger a refresh fetch. */
type AccessTokenRefresher = () => Promise<string | null>;
let accessTokenRefresher: AccessTokenRefresher | null = null;
export function registerAccessTokenRefresher(fn: AccessTokenRefresher | null): void {
  accessTokenRefresher = fn;
}

/** Called when the access token is cleared externally (e.g. page.tsx
 *  "Sign in again") so oidc.ts drops refresh/ID tokens too — otherwise
 *  silent renew would resurrect a session the user just abandoned. */
type SessionClearer = () => void;
let sessionClearer: SessionClearer | null = null;
let clearingSession = false;
export function registerSessionClearer(fn: SessionClearer | null): void {
  sessionClearer = fn;
}

/** Remove the legacy sessionStorage access token if present. Exported
 *  for sign-out; storage is injectable for the local proof. */
export function purgeLegacyAccessTokenStorage(
  storage?: Pick<Storage, "removeItem">,
): void {
  try {
    const target =
      storage ?? (typeof window === "undefined" ? null : window.sessionStorage);
    target?.removeItem(LEGACY_ACCESS_TOKEN_KEY);
  } catch {
    // Storage unavailable: nothing persisted to purge.
  }
}

// Purge any legacy Run19 persisted token as soon as this module loads
// in a browser (preview included: storage-only, zero fetches). It is
// never read, but a stale bearer should not sit in storage either.
purgeLegacyAccessTokenStorage();

/** Store/clear the in-memory access token. Only the OIDC flow (or a
 *  developer in local mode) may call this — never with a token from env,
 *  and the value is never persisted to web storage. */
export function setAccessToken(token: string | null): void {
  memoryAccessToken = token?.trim() ? token.trim() : null;
  purgeLegacyAccessTokenStorage();
  if (memoryAccessToken === null && sessionClearer && !clearingSession) {
    clearingSession = true;
    try {
      sessionClearer();
    } finally {
      clearingSession = false;
    }
  }
}

/** Unverified JWT exp (ms epoch) or null when not a JWT / no numeric exp.
 *  Local expiry hygiene ONLY — never an authorization decision. */
export function accessTokenExpiresAtMs(token: string): number | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const json = atob(padded);
    const bytes = Uint8Array.from(json, (c) => c.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes)) as {
      exp?: unknown;
    };
    return typeof payload.exp === "number" && Number.isFinite(payload.exp)
      ? payload.exp * 1000
      : null;
  } catch {
    return null;
  }
}

const EXPIRY_SKEW_MS = 5_000;

export function getAccessToken(nowMs: number = Date.now()): string | null {
  if (!memoryAccessToken) return null;
  const expiresAt = accessTokenExpiresAtMs(memoryAccessToken);
  if (expiresAt === null || expiresAt <= nowMs + EXPIRY_SKEW_MS) {
    // Refuse to send a dead/malformed token. Deliberately do NOT run
    // the session clearer here: the refresh token may still renew it
    // (apiGet attempts that before fetching).
    memoryAccessToken = null;
    return null;
  }
  return memoryAccessToken;
}

/** Authenticated local mode = API configured AND a live token is held.
 *  Only in this mode may reads claim server-derived identity/scope.
 *  Note: an expired access token with a live refresh token reports
 *  false here until a read renews it — callers must not treat that as
 *  "preview mode" for authorization; the API still decides. */
export const isAuthenticatedMode = (): boolean =>
  isApiConfigured() && getAccessToken() !== null;

export const API_SETUP_PENDING_MESSAGE =
  "Workspace data connection is setup pending — no API is configured for this deployment yet.";

const DEFAULT_TIMEOUT_MS = 8000;

/** GET `path` (must start with "/api/") and validate the JSON body with
 *  `parse`. Returns setup_pending when unconfigured (zero fetches, zero
 *  refresh attempts); never throws.
 *  Session renewal (Run20): when no explicit opts.accessToken is given
 *  and a refresher is registered (memory refresh token held), an
 *  expired/absent access token is renewed BEFORE the fetch, and a 401
 *  triggers exactly one refresh + one retry. A second 401 (e.g. session
 *  revoked server-side — refresh mints a token for the same sid, the
 *  API still rejects it) is surfaced, never looped. */
export async function apiGet<T>(
  path: string,
  parse: (body: unknown) => T | null,
  opts?: { timeoutMs?: number; signal?: AbortSignal; accessToken?: string },
): Promise<ApiResult<T>> {
  if (!isApiConfigured()) return setupPending(API_SETUP_PENDING_MESSAGE);
  if (!path.startsWith("/api/")) {
    return apiError("invalid_response", `Refusing non-API path: ${path}`);
  }

  const controller = new AbortController();
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onOuterAbort = () => controller.abort();
  opts?.signal?.addEventListener("abort", onOuterAbort, { once: true });

  const attempt = async (
    accessToken: string | undefined,
  ): Promise<ApiResult<T>> => {
    const res = await fetch(`${API_BASE}${path}`, {
      method: "GET",
      credentials: "include",
      headers: {
        accept: "application/json",
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      signal: controller.signal,
      cache: "no-store",
    });

    if (res.status === 401) {
      return apiError("unauthorized", "Sign-in is required to load workspace data.", 401);
    }
    if (res.status === 403) {
      return apiError("forbidden", "Your role cannot read this workspace data.", 403);
    }
    if (res.status === 404) {
      return apiError("not_found", "This workspace data was not found.", 404);
    }
    if (res.status === 503) {
      // Auth/identity/DB not configured or unavailable on the API: that is
      // setup pending on the server side, not empty data.
      return apiError("http_error", "Workspace data service is not ready yet — setup pending on the server.", 503);
    }
    if (!res.ok) {
      return apiError("http_error", `Workspace data request failed (HTTP ${res.status}).`, res.status);
    }

    let body: unknown;
    try {
      body = await res.json();
    } catch {
      return apiError("invalid_response", "Workspace data response was not valid JSON.", res.status);
    }
    const data = parse(body);
    if (data === null) {
      return apiError(
        "invalid_response",
        "Workspace data response did not match the expected shape — nothing was shown from it.",
        res.status,
      );
    }
    return { status: "ok", data };
  };

  try {
    let accessToken = opts?.accessToken ?? getAccessToken() ?? undefined;
    const mayRefresh = !opts?.accessToken && accessTokenRefresher !== null;
    if (!accessToken && mayRefresh) {
      accessToken = (await accessTokenRefresher!().catch(() => null)) ?? undefined;
    }
    let result = await attempt(accessToken);
    if (
      result.status === "error" &&
      result.httpStatus === 401 &&
      mayRefresh &&
      accessToken
    ) {
      const renewed = await accessTokenRefresher!().catch(() => null);
      if (renewed && renewed !== accessToken) {
        result = await attempt(renewed);
      }
    }
    return result;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      // Caller-initiated abort (unmount / role switch) is not a user-facing
      // failure, but it is still not data — report it as a timeout-class
      // error and let the caller ignore it via its own mounted check.
      return apiError("timeout", "Workspace data request did not complete in time.");
    }
    return apiError("network_error", "Workspace data could not be reached.");
  } finally {
    clearTimeout(timer);
    opts?.signal?.removeEventListener("abort", onOuterAbort);
  }
}

// ---------------------------------------------------------------------------
// Run23 Track D — first write transport. Same honesty contract as apiGet:
// unconfigured => setup_pending with ZERO fetches (nothing was sent, the
// caller must say so and keep the user's text); only a validated 2xx body
// is "ok" (server ack) — there is no optimistic/local success path here.
// Idempotency: the caller supplies a stable key per user intent and it
// rides in the JSON body (backend Command.idempotencyKey), so a retry
// after a timeout cannot create a duplicate record server-side.
// ---------------------------------------------------------------------------
type ApiWriteOpts<T> = {
    timeoutMs?: number;
    signal?: AbortSignal;
    accessToken?: string;
    /** R31-B: some routes answer a non-2xx with a full domain report
     *  the UI must show (import commit blocked = 409 + report, nothing
     *  written). When this returns non-null for that status, the
     *  validated report resolves as "ok" and the CALLER renders its
     *  committed/blocked truth — never a success claim. */
    parseErrorBody?: (httpStatus: number, body: unknown) => T | null;
  };

async function apiWrite<T>(
  method: "POST" | "PATCH" | "DELETE",
  path: string,
  body: Record<string, unknown> | null,
  parse: (body: unknown) => T | null,
  opts?: ApiWriteOpts<T>,
): Promise<ApiResult<T>> {
  if (!isApiConfigured()) return setupPending(API_SETUP_PENDING_MESSAGE);
  if (!path.startsWith("/api/")) {
    return apiError("invalid_response", `Refusing non-API path: ${path}`);
  }

  const controller = new AbortController();
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onOuterAbort = () => controller.abort();
  opts?.signal?.addEventListener("abort", onOuterAbort, { once: true });

  const attempt = async (
    accessToken: string | undefined,
  ): Promise<ApiResult<T>> => {
    const res = await fetch(`${API_BASE}${path}`, {
      method,
      credentials: "include",
      headers: {
        accept: "application/json",
        ...(body === null ? {} : { "content-type": "application/json" }),
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      ...(body === null ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
      cache: "no-store",
    });

    if (res.status === 401) {
      return apiError("unauthorized", "Sign-in is required to send this.", 401);
    }
    if (res.status === 403) {
      return apiError("forbidden", "Your role cannot send this.", 403);
    }
    if (res.status === 404) {
      return apiError("not_found", "This could not be sent — the record was not found.", 404);
    }
    if (res.status === 503) {
      return apiError("http_error", "Workspace data service is not ready yet — setup pending on the server. Nothing was sent.", 503);
    }
    if (!res.ok) {
      if (opts?.parseErrorBody) {
        const errBody: unknown = await res.json().catch(() => null);
        const report = errBody === null ? null : opts.parseErrorBody(res.status, errBody);
        if (report !== null) return { status: "ok", data: report };
      }
      return apiError("http_error", `Sending failed (HTTP ${res.status}). Nothing was confirmed.`, res.status);
    }

    let responseBody: unknown;
    try {
      responseBody = await res.json();
    } catch {
      return apiError("invalid_response", "The server reply was not valid JSON — nothing was confirmed.", res.status);
    }
    const data = parse(responseBody);
    if (data === null) {
      return apiError(
        "invalid_response",
        "The server reply did not match the expected shape — nothing was confirmed.",
        res.status,
      );
    }
    return { status: "ok", data };
  };

  try {
    let accessToken = opts?.accessToken ?? getAccessToken() ?? undefined;
    const mayRefresh = !opts?.accessToken && accessTokenRefresher !== null;
    if (!accessToken && mayRefresh) {
      accessToken = (await accessTokenRefresher!().catch(() => null)) ?? undefined;
    }
    let result = await attempt(accessToken);
    if (
      result.status === "error" &&
      result.httpStatus === 401 &&
      mayRefresh &&
      accessToken
    ) {
      const renewed = await accessTokenRefresher!().catch(() => null);
      if (renewed && renewed !== accessToken) {
        // Same body, same idempotency key — a retry cannot duplicate.
        result = await attempt(renewed);
      }
    }
    return result;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return apiError("timeout", "Sending did not complete in time — nothing was confirmed.");
    }
    return apiError("network_error", "Workspace data could not be reached — nothing was sent.");
  } finally {
    clearTimeout(timer);
    opts?.signal?.removeEventListener("abort", onOuterAbort);
  }
}

export function apiPost<T>(
  path: string,
  body: Record<string, unknown>,
  parse: (body: unknown) => T | null,
  opts?: ApiWriteOpts<T>,
): Promise<ApiResult<T>> {
  return apiWrite("POST", path, body, parse, opts);
}

/** R32-A: PATCH twin of apiPost, same honesty contract (unconfigured
 *  => setup_pending, zero fetches; only validated 2xx is "ok"). */
export function apiPatch<T>(
  path: string,
  body: Record<string, unknown>,
  parse: (body: unknown) => T | null,
  opts?: ApiWriteOpts<T>,
): Promise<ApiResult<T>> {
  return apiWrite("PATCH", path, body, parse, opts);
}

/** R35-A: DELETE twin, same honesty contract. No request body;
 *  only a validated 2xx ack is "ok" — never optimistic removal. */
export function apiDelete<T>(
  path: string,
  parse: (body: unknown) => T | null,
  opts?: ApiWriteOpts<T>,
): Promise<ApiResult<T>> {
  return apiWrite("DELETE", path, null, parse, opts);
}

/** Server ack for POST /api/domain/tickets (TicketView subset the UI
 *  may quote back). Only fields validated from the response body. */
export type CreatedTicketAck = {
  id: string;
  clientId: string;
  title: string;
  status: string;
};

const parseCreatedTicketAck = (body: unknown): CreatedTicketAck | null => {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return null;
  const b = body as Record<string, unknown>;
  if (
    typeof b.id !== "string" || !b.id ||
    typeof b.clientId !== "string" || !b.clientId ||
    typeof b.title !== "string" || !b.title ||
    typeof b.status !== "string" || !b.status
  )
    return null;
  return { id: b.id, clientId: b.clientId, title: b.title, status: b.status };
};

/** ONE real write path (Run23 Track D): client "Ask in Tickets" creates
 *  a ticket via the existing backend route (audit row server-side).
 *  Priority P3 = normal client question (backend SLA table P1..P4).
 *  Unconfigured deployments resolve setup_pending without any fetch. */
export function createTicketQuestion(input: {
  clientId: string;
  title: string;
  idempotencyKey: string;
}): Promise<ApiResult<CreatedTicketAck>> {
  return apiPost(
    "/api/domain/tickets",
    {
      clientId: input.clientId,
      title: input.title,
      priority: "P3",
      idempotencyKey: input.idempotencyKey,
    },
    parseCreatedTicketAck,
  );
}
