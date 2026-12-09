// R32-B OAuth state / PKCE / redirect-allowlist primitives.
// Laws: state is 32 random bytes, stored ONLY as SHA-256 hash, single-use,
// 10-minute expiry, bound to actor+connection+tenant+type (enforced by
// OAuthFlowService). PKCE is S256 only (RFC 7636); the verifier never
// leaves the server except to the provider token endpoint, and at rest it
// is encrypted like a token. Redirect URIs are exact-match allowlisted:
// no prefix/substring matching, no userinfo, no fragment, https only
// (http loopback allowed for local dev callbacks).
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { validation } from "../../domain/errors";
import { REDIRECT_ALLOWLIST_ENV } from "./provider-registry";

export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const b64url = (b: Buffer): string => b.toString("base64url");

export const generateState = (): string => b64url(randomBytes(32));
export const hashState = (state: string): string =>
  createHash("sha256").update(state).digest("hex");

/** Constant-time compare of a presented state against the stored hash. */
export function stateMatches(presented: string, storedHashHex: string): boolean {
  const a = Buffer.from(hashState(presented), "hex");
  const b = Buffer.from(storedHashHex, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface PkcePair { verifier: string; challenge: string; method: "S256" }
export function generatePkce(): PkcePair {
  const verifier = b64url(randomBytes(32)); // 43 chars, RFC 7636 range
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge, method: "S256" };
}
export const pkceChallengeFor = (verifier: string): string =>
  b64url(createHash("sha256").update(verifier).digest());

function parseRedirect(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch {
    throw validation("redirectUri must be an absolute URL", "OAUTH_REDIRECT");
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    throw validation("redirectUri must be https (http loopback only for local dev)", "OAUTH_REDIRECT");
  if (url.username || url.password)
    throw validation("redirectUri must not contain userinfo", "OAUTH_REDIRECT");
  if (url.hash)
    throw validation("redirectUri must not contain a fragment", "OAUTH_REDIRECT");
  return url;
}

/** Exact-match allowlist check. Returns the canonical allowlisted string
 *  (the value that must be sent to the provider), never caller variants. */
export function assertRedirectAllowed(
  redirectUri: unknown,
  env: Record<string, string | undefined>,
): string {
  if (typeof redirectUri !== "string" || !redirectUri.trim() || redirectUri.length > 512)
    throw validation("redirectUri is required (<=512 chars)", "OAUTH_REDIRECT");
  const wanted = redirectUri.trim();
  parseRedirect(wanted);
  const allowlist = (env[REDIRECT_ALLOWLIST_ENV] ?? "")
    .split(",").map((s) => s.trim()).filter(Boolean);
  for (const entry of allowlist) parseRedirect(entry); // bad config fails closed
  const match = allowlist.find((entry) => entry === wanted);
  if (!match)
    throw validation(
      "redirectUri is not on the exact-match allowlist (OAUTH_REDIRECT_URI_ALLOWLIST)",
      "OAUTH_REDIRECT_NOT_ALLOWLISTED",
    );
  return match;
}

/** Scope ceiling: requested/granted must be a non-empty subset. */
export function assertScopesAllowed(
  scopes: readonly string[], allowed: readonly string[], what: string,
): string[] {
  const unique = [...new Set(scopes.map((s) => s.trim()))];
  if (unique.length === 0 || unique.some((s) => !s || s.length > 256))
    throw validation(`${what} scopes must be a non-empty list`, "OAUTH_SCOPES");
  const extra = unique.filter((s) => !allowed.includes(s));
  if (extra.length > 0)
    throw validation(
      `${what} scopes exceed this provider slot's ceiling: ${extra.join(", ")}`,
      "OAUTH_SCOPES",
    );
  return unique;
}
