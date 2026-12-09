// R26-D vault honesty (cluster 10, D-28): schema HAS VaultVersion.s3Key /
// sha256 / sizeBytes / mimeType and VaultDocument.currentVersion, so hash +
// OCC logic fits; but no object storage is connected and vault.service
// fabricates s3Key values with no bytes behind them. Until a presigned
// flow finalizes real bytes, every API response must say METADATA_ONLY.
// This module: (1) labels storage truth, (2) pure presigned-intent +
// finalize validation for when storage is connected (setup-pending until
// then — never a fake URL).
export interface VaultVersionLike {
  version: number; s3Key?: string | null; sha256?: string | null;
  sizeBytes?: number | null; mimeType?: string | null;
}
export type VaultStorageState =
  | "METADATA_ONLY_NO_BYTES"        // key recorded, no verified object behind it
  | "HASH_RECORDED_UNVERIFIED"      // caller hash present, bytes never checked server-side
  | "VERIFIED_BYTES";               // only after finalize checks pass (below)
export interface VaultStorageHonesty {
  state: VaultStorageState;
  downloadable: boolean;
  label: string;
}
export function vaultStorageHonesty(v: VaultVersionLike, opts?: { bytesVerified?: boolean }): VaultStorageHonesty {
  if (opts?.bytesVerified && isSha256(v.sha256) && (v.sizeBytes ?? 0) > 0)
    return { state: "VERIFIED_BYTES", downloadable: true,
      label: "Bytes verified against recorded SHA-256 at finalize." };
  if (isSha256(v.sha256))
    return { state: "HASH_RECORDED_UNVERIFIED", downloadable: false,
      label: "Metadata only: a hash is recorded but no object bytes have been verified in storage; not downloadable." };
  return { state: "METADATA_ONLY_NO_BYTES", downloadable: false,
    label: "Metadata only: no file bytes are stored yet (object storage setup-pending); not downloadable, not a secure-vault copy." };
}
export const isSha256 = (s?: string | null): s is string =>
  typeof s === "string" && /^[0-9a-f]{64}$/.test(s);

export const VAULT_MAX_BYTES = 50 * 1024 * 1024;
export const VAULT_MIME_ALLOWLIST = [
  "application/pdf", "image/png", "image/jpeg", "image/webp",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
] as const;

/** Presigned upload intent (design): server chooses key, binds tenant +
 *  expected currentVersion (OCC), declared hash/size/mime, short expiry.
 *  Without connected storage the result is SETUP_PENDING with no URL. */
export function planPresignedUpload(input: {
  tenantId: string; documentId: string;
  currentVersion: number; expectedCurrentVersion: number;
  declaredSha256: string; declaredSizeBytes: number; mimeType: string;
  storageConnected: boolean; now: Date; ttlMinutes?: number;
}): { ok: true; state: "SETUP_PENDING"; reason: string }
  | { ok: true; state: "INTENT_READY"; objectKey: string; expiresAt: string; nextVersion: number }
  | { ok: false; reason: string } {
  if (input.expectedCurrentVersion !== input.currentVersion)
    return { ok: false, reason: `OCC conflict: document is at version ${input.currentVersion}, caller expected ${input.expectedCurrentVersion}; reload before uploading.` };
  if (!isSha256(input.declaredSha256)) return { ok: false, reason: "Declared SHA-256 must be 64 lowercase hex chars." };
  if (!Number.isSafeInteger(input.declaredSizeBytes) || input.declaredSizeBytes <= 0 || input.declaredSizeBytes > VAULT_MAX_BYTES)
    return { ok: false, reason: `Size must be 1..${VAULT_MAX_BYTES} bytes.` };
  if (!(VAULT_MIME_ALLOWLIST as readonly string[]).includes(input.mimeType))
    return { ok: false, reason: `MIME ${input.mimeType} not in vault allowlist.` };
  if (!input.storageConnected)
    return { ok: true, state: "SETUP_PENDING",
      reason: "Object storage not connected; no presigned URL issued, no bytes accepted, nothing stored." };
  const ttl = Math.min(Math.max(input.ttlMinutes ?? 15, 1), 60);
  return { ok: true, state: "INTENT_READY",
    // Content-bound key: tenant-scoped, hash-addressed, versioned. A repeat
    // PUT of different bytes cannot silently replace the verified object.
    objectKey: `vault/${input.tenantId}/${input.documentId}/v${input.currentVersion + 1}/${input.declaredSha256}`,
    expiresAt: new Date(input.now.getTime() + ttl * 60_000).toISOString(),
    nextVersion: input.currentVersion + 1 };
}

/** Finalize: server-observed object must match the intent exactly, and the
 *  document must not have moved (OCC) since intent creation. */
export function verifyFinalize(input: {
  intent: { declaredSha256: string; declaredSizeBytes: number; expectedCurrentVersion: number };
  observed: { sha256: string | null; sizeBytes: number | null };
  currentVersionNow: number;
}): { ok: boolean; reason: string } {
  if (input.currentVersionNow !== input.intent.expectedCurrentVersion)
    return { ok: false, reason: "OCC conflict at finalize: a newer version landed first; this upload is not promoted." };
  if (!isSha256(input.observed.sha256) || input.observed.sha256 !== input.intent.declaredSha256)
    return { ok: false, reason: "Observed SHA-256 does not match declared hash; bytes rejected, version not created." };
  if (input.observed.sizeBytes !== input.intent.declaredSizeBytes)
    return { ok: false, reason: "Observed size does not match declared size; bytes rejected." };
  return { ok: true, reason: "Bytes verified; version may be created with this hash/size." };
}
