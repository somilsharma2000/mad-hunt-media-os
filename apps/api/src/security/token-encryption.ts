// R27-E token encryption at rest — AES-256-GCM via node:crypto only.
// Fits the existing EncryptedToken table (ciphertext Bytes + nonce Bytes,
// no authTag/keyVersion columns): ciphertext is a self-describing envelope
//   [version:1 byte][authTag:16 bytes][ciphertext...]
// and nonce is the 12-byte GCM IV. Key comes from env, NEVER from the DB,
// NEVER logged. Fail-closed: absent/malformed key throws — there is no
// plaintext fallback, no derived-from-secret fallback, no dev default key.
// AAD binds ciphertext to its row context (connection+tenant) so a copied
// ciphertext cannot be replayed under another connection.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const TOKEN_ENCRYPTION_KEY_ENV = "TOKEN_ENCRYPTION_KEY";
export const TOKEN_ENCRYPTION_KEY_PREVIOUS_ENV = "TOKEN_ENCRYPTION_KEY_PREVIOUS";
const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const ENVELOPE_VERSION = 1;

export class TokenEncryptionNotConfiguredError extends Error {
  readonly code = "TOKEN_ENCRYPTION_NOT_CONFIGURED";
  constructor(message: string) { super(message); this.name = "TokenEncryptionNotConfiguredError"; }
}
export class TokenDecryptionError extends Error {
  readonly code = "TOKEN_DECRYPTION_FAILED";
  constructor(message = "Token decryption failed (tampered, wrong key, or wrong context).") {
    super(message); this.name = "TokenDecryptionError";
  }
}

/** Parse a 32-byte key from base64 (44 chars) or hex (64 chars). Anything
 *  else throws a value-free error — the key material is never echoed. */
export function parseTokenEncryptionKey(raw: string | undefined, envName: string): Buffer {
  const value = raw?.trim();
  if (!value) {
    throw new TokenEncryptionNotConfiguredError(
      `${envName} is not set: token encryption is NOT_CONFIGURED and refusing to store or read tokens (no plaintext fallback).`,
    );
  }
  let key: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(value)) key = Buffer.from(value, "hex");
  else if (/^[A-Za-z0-9+/]{43}=$/.test(value)) key = Buffer.from(value, "base64");
  if (!key || key.length !== KEY_BYTES) {
    throw new TokenEncryptionNotConfiguredError(
      `${envName} must be a 32-byte key encoded as base64 (44 chars) or hex (64 chars); refusing to proceed (value withheld).`,
    );
  }
  return key;
}

export interface EncryptedTokenMaterial {
  /** Envelope bytes for EncryptedToken.ciphertext. */
  ciphertext: Buffer;
  /** 12-byte GCM nonce for EncryptedToken.nonce. */
  nonce: Buffer;
}

export class TokenEncryption {
  private readonly keys: readonly Buffer[]; // [current, previous?]
  constructor(currentKey: Buffer, previousKey?: Buffer) {
    for (const k of [currentKey, previousKey]) {
      if (k && k.length !== KEY_BYTES)
        throw new TokenEncryptionNotConfiguredError("Token encryption key must be exactly 32 bytes (AES-256).");
    }
    if (!currentKey) throw new TokenEncryptionNotConfiguredError("Token encryption key is required; no plaintext fallback.");
    this.keys = previousKey ? [currentKey, previousKey] : [currentKey];
  }

  /** Fail-closed construction from env. Throws when the key is absent or
   *  malformed — callers must surface NOT_CONFIGURED, never store plaintext. */
  static fromEnv(env: Record<string, string | undefined> = process.env): TokenEncryption {
    const current = parseTokenEncryptionKey(env[TOKEN_ENCRYPTION_KEY_ENV], TOKEN_ENCRYPTION_KEY_ENV);
    const previousRaw = env[TOKEN_ENCRYPTION_KEY_PREVIOUS_ENV]?.trim();
    const previous = previousRaw
      ? parseTokenEncryptionKey(previousRaw, TOKEN_ENCRYPTION_KEY_PREVIOUS_ENV)
      : undefined;
    return new TokenEncryption(current, previous);
  }

  /** Honest status for health/ops surfaces. Never includes key material. */
  static status(env: Record<string, string | undefined> = process.env):
    { state: "CONFIGURED" | "NOT_CONFIGURED"; reason: string } {
    try {
      TokenEncryption.fromEnv(env);
      return { state: "CONFIGURED", reason: `${TOKEN_ENCRYPTION_KEY_ENV} present and well-formed (value withheld).` };
    } catch (err) {
      return { state: "NOT_CONFIGURED", reason: err instanceof Error ? err.message : "Token encryption not configured." };
    }
  }

  encrypt(plaintext: string, aadContext: string): EncryptedTokenMaterial {
    if (!plaintext) throw new Error("Refusing to encrypt an empty token.");
    if (!aadContext?.trim()) throw new Error("AAD context (connection+tenant) is required for token encryption.");
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.keys[0], nonce, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(aadContext, "utf8"));
    const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const ciphertext = Buffer.concat([Buffer.from([ENVELOPE_VERSION]), cipher.getAuthTag(), body]);
    return { ciphertext, nonce };
  }

  decrypt(material: EncryptedTokenMaterial, aadContext: string): string {
    if (!aadContext?.trim()) throw new TokenDecryptionError("AAD context is required for token decryption.");
    const { ciphertext, nonce } = material ?? ({} as EncryptedTokenMaterial);
    if (!Buffer.isBuffer(ciphertext) || !Buffer.isBuffer(nonce) || nonce.length !== NONCE_BYTES
      || ciphertext.length <= 1 + TAG_BYTES || ciphertext[0] !== ENVELOPE_VERSION) {
      throw new TokenDecryptionError("Stored token material is malformed or an unsupported envelope version.");
    }
    const tag = ciphertext.subarray(1, 1 + TAG_BYTES);
    const body = ciphertext.subarray(1 + TAG_BYTES);
    // Current key first, previous key only as rotation fallback. GCM tag
    // verification decides — a wrong key can never yield plaintext.
    for (const key of this.keys) {
      try {
        const decipher = createDecipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
        decipher.setAAD(Buffer.from(aadContext, "utf8"));
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
      } catch { /* try next key; final failure throws below */ }
    }
    throw new TokenDecryptionError();
  }
}

/** Canonical AAD for an EncryptedToken row. Tenant null = agency-level. */
export const tokenAadContext = (connectionId: string, tenantId: string | null): string =>
  `encrypted-token:v1:connection=${connectionId}:tenant=${tenantId ?? "AGENCY"}`;
