// R29-G local artefact preview pipeline (prod-blockage: artefact preview
// was a NOT_CONNECTED slot, so every approval was blind-blocked).
//
// Honesty law, same as the rest of this codebase:
// - Object storage / S3 is still NOT connected. This pipeline is LOCAL
//   ONLY and OFF by default: unless ARTEFACT_LOCAL_PREVIEW_ENABLED=true
//   is set in the process env, status is NOT_CONNECTED, uploads are
//   refused 503, and the approval evidence gate stays blocked. Nothing
//   here ever claims durable/cloud storage success.
// - When explicitly enabled, bytes live in process memory (default) or
//   a local directory (ARTEFACT_LOCAL_PREVIEW_DIR). Both are labelled
//   EPHEMERAL_LOCAL / durable:false on every record and status: lost on
//   restart/redeploy, single-instance only, NOT a system of record.
//   The approval record in Postgres (sha256-bound) remains the truth;
//   this store only lets the approver SEE the exact bytes.
// - Fail-closed integrity: sha256 is computed server-side from the
//   received bytes (a caller-supplied expectedSha256 that disagrees
//   refuses the upload and stores nothing), content type is verified
//   against magic bytes (no SVG/HTML — stored-XSS shapes are refused),
//   and bytes are re-hashed on every preview read. A hash mismatch at
//   read time is INTEGRITY_FAILED and the gate blocks; corrupted bytes
//   are never served as a preview.
// - Size cap fits the global 1 MiB Fastify body limit (base64 inflates
//   ~4/3): 700_000 raw bytes max. Larger artefacts stay NOT_CONNECTED
//   for preview until real object storage + presigned upload lands.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { decideAuthz, type CanonicalActor } from "../domain/authz";
import { conflict, forbidden, notFoundOpaque, unavailable, validation } from "../domain/errors";

export const ARTEFACT_LOCAL_PREVIEW_ENABLED_ENV = "ARTEFACT_LOCAL_PREVIEW_ENABLED";
export const ARTEFACT_LOCAL_PREVIEW_DIR_ENV = "ARTEFACT_LOCAL_PREVIEW_DIR";
export const ARTEFACT_PREVIEW_MAX_BYTES = 700_000;
const MAX_ENTRIES = 200;
const SHA256_RE = /^[0-9a-f]{64}$/i;

export type ArtefactPreviewKind = "image" | "video" | "document";
export type ArtefactStorageKind = "LOCAL_IN_MEMORY" | "LOCAL_FILESYSTEM";
export type ArtefactPreviewState =
  | "PREVIEW_READY" | "NOT_CONNECTED" | "NOT_FOUND"
  | "VERSION_MISMATCH" | "SHA_MISMATCH" | "INTEGRITY_FAILED";

export interface ArtefactPreviewMetadata {
  id: string;
  tenantId: string;
  fileId: string | null;
  /** Exact artefact version these bytes are (approval version sequence). */
  version: number;
  fileName: string;
  contentType: string;
  kind: ArtefactPreviewKind;
  sizeBytes: number;
  sha256: string;
  state: "STORED_LOCAL_PREVIEW_READY";
  storage: { kind: ArtefactStorageKind; label: "EPHEMERAL_LOCAL"; durable: false };
  uploadedById: string;
  createdAt: string;
}

export interface ArtefactPreviewStatus {
  state: "NOT_CONNECTED" | "LOCAL_PREVIEW_READY";
  storage: { kind: ArtefactStorageKind; label: "EPHEMERAL_LOCAL"; durable: false } | null;
  maxBytes: number;
  reason: string;
}

/** Evidence shape mirrors apps/web lib/approvalEvidence ArtefactEvidence
 *  (+ sha binding) so the web decisionGate consumes it unchanged. */
export interface ArtefactEvidence {
  kind: ArtefactPreviewKind | "none";
  previewUrl: string | null;
  version: string;
  previewVersion: string | null;
  sha256: string | null;
  previewSha256: string | null;
  storageLabel: "EPHEMERAL_LOCAL" | null;
}

export interface ArtefactEvidenceResult {
  state: ArtefactPreviewState;
  canDecide: boolean;
  blockedReason: string | null;
  evidence: ArtefactEvidence;
  metadata: ArtefactPreviewMetadata | null;
}

const KIND_BY_CONTENT_TYPE: Record<string, ArtefactPreviewKind> = {
  "image/png": "image", "image/jpeg": "image", "image/webp": "image",
  "image/gif": "image", "video/mp4": "video", "video/webm": "video",
  "application/pdf": "document", "text/plain": "document",
};

/** Magic-byte check so a renamed HTML/SVG/executable cannot ride an
 *  image/pdf content type into the approver's browser. text/plain has
 *  no magic: it must decode as UTF-8 without NUL/control bytes and is
 *  served with nosniff + CSP sandbox by the controller. */
function magicMatches(contentType: string, b: Buffer): boolean {
  const starts = (...bytes: number[]) => bytes.every((v, i) => b[i] === v);
  const ascii = (s: string, off = 0) => b.subarray(off, off + s.length).toString("latin1") === s;
  switch (contentType) {
    case "image/png": return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case "image/jpeg": return starts(0xff, 0xd8, 0xff);
    case "image/gif": return ascii("GIF87a") || ascii("GIF89a");
    case "image/webp": return ascii("RIFF") && ascii("WEBP", 8);
    case "video/mp4": return ascii("ftyp", 4);
    case "video/webm": return starts(0x1a, 0x45, 0xdf, 0xa3);
    case "application/pdf": return ascii("%PDF-");
    case "text/plain": {
      if (b.includes(0)) return false;
      try { new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { return false; }
      return !/^\s*</.test(b.toString("utf8")); // no markup masquerading as text
    }
    default: return false;
  }
}

const sha256Hex = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

interface StoredArtefact { metadata: ArtefactPreviewMetadata; bytes?: Buffer }

interface ArtefactStore {
  readonly kind: ArtefactStorageKind;
  put(record: StoredArtefact, bytes: Buffer): Promise<void>;
  get(id: string): Promise<StoredArtefact | null>;
  find(tenantId: string, version: number, sha256: string): Promise<StoredArtefact | null>;
  readBytes(record: StoredArtefact): Promise<Buffer>;
}

class InMemoryArtefactStore implements ArtefactStore {
  readonly kind = "LOCAL_IN_MEMORY" as const;
  private readonly byId = new Map<string, StoredArtefact>();
  async put(record: StoredArtefact, bytes: Buffer): Promise<void> {
    // Bounded: evict oldest first. Eviction is visible later as
    // NOT_FOUND evidence (gate blocks), never as a fake preview.
    while (this.byId.size >= MAX_ENTRIES) {
      const oldest = this.byId.keys().next().value as string;
      this.byId.delete(oldest);
    }
    this.byId.set(record.metadata.id, { metadata: record.metadata, bytes: Buffer.from(bytes) });
  }
  async get(id: string): Promise<StoredArtefact | null> { return this.byId.get(id) ?? null; }
  async find(tenantId: string, version: number, sha256: string): Promise<StoredArtefact | null> {
    for (const r of this.byId.values())
      if (r.metadata.tenantId === tenantId && r.metadata.version === version && r.metadata.sha256 === sha256) return r;
    return null;
  }
  async readBytes(record: StoredArtefact): Promise<Buffer> {
    if (!record.bytes) throw unavailable("Local preview bytes are gone (ephemeral store).", "PREVIEW_BYTES_GONE");
    return record.bytes;
  }
}

/** Filesystem store: <dir>/<uuid>.bin + <uuid>.json sidecar. The file
 *  name is server-generated (uuid) — the caller's fileName is metadata
 *  only and never reaches a path, so traversal is unrepresentable.
 *  Writes are tmp+rename, then re-read + re-hashed before success is
 *  reported; any failure removes the partial files and throws. */
class FilesystemArtefactStore implements ArtefactStore {
  readonly kind = "LOCAL_FILESYSTEM" as const;
  private readonly index = new Map<string, ArtefactPreviewMetadata>();
  constructor(private readonly dir: string) {}
  private binPath(id: string): string { return join(this.dir, `${id}.bin`); }
  private metaPath(id: string): string { return join(this.dir, `${id}.json`); }
  async put(record: StoredArtefact, bytes: Buffer): Promise<void> {
    const id = record.metadata.id;
    const tmp = join(this.dir, `${id}.tmp-${randomUUID()}`);
    try {
      await mkdir(this.dir, { recursive: true });
      await writeFile(tmp, bytes);
      await rename(tmp, this.binPath(id));
      await writeFile(this.metaPath(id), JSON.stringify(record.metadata), "utf8");
      const back = await readFile(this.binPath(id));
      if (sha256Hex(back) !== record.metadata.sha256)
        throw new Error("local preview write verification failed");
    } catch (e) {
      await Promise.allSettled([unlink(tmp), unlink(this.binPath(id)), unlink(this.metaPath(id))]);
      throw unavailable(
        `Local artefact preview storage failed (${e instanceof Error ? e.message : "unknown"}); nothing was stored.`,
        "LOCAL_STORAGE_FAILED",
      );
    }
    this.index.set(id, record.metadata);
  }
  async get(id: string): Promise<StoredArtefact | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const cached = this.index.get(id);
    if (cached) return { metadata: cached };
    try {
      const metadata = JSON.parse(await readFile(this.metaPath(id), "utf8")) as ArtefactPreviewMetadata;
      if (metadata.id !== id) return null;
      this.index.set(id, metadata);
      return { metadata };
    } catch { return null; }
  }
  async find(tenantId: string, version: number, sha256: string): Promise<StoredArtefact | null> {
    for (const m of this.index.values())
      if (m.tenantId === tenantId && m.version === version && m.sha256 === sha256) return { metadata: m };
    return null; // index is per-process; pre-restart files are not claimed
  }
  async readBytes(record: StoredArtefact): Promise<Buffer> {
    try { return await readFile(this.binPath(record.metadata.id)); }
    catch { throw unavailable("Local preview bytes are gone (ephemeral store).", "PREVIEW_BYTES_GONE"); }
  }
}

export interface ArtefactPreviewConfig {
  enabled: boolean;
  dir: string | null;
}

export function artefactPreviewConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): ArtefactPreviewConfig {
  return {
    enabled: env[ARTEFACT_LOCAL_PREVIEW_ENABLED_ENV]?.trim().toLowerCase() === "true",
    dir: env[ARTEFACT_LOCAL_PREVIEW_DIR_ENV]?.trim() || null,
  };
}

/** Pure approval evidence gate (API mirror of web decisionGate, stricter:
 *  sha binding is mandatory). Blind approval stays blocked unless the
 *  preview is READY, shows the exact version, and its bytes hash to the
 *  exact sha256 recorded for the version under decision. */
export function artefactDecisionGate(input: {
  state: ArtefactPreviewState;
  expectedVersion: number;
  expectedSha256: string | null | undefined;
  metadata: ArtefactPreviewMetadata | null;
}): { canDecide: boolean; blockedReason: string | null } {
  const block = (blockedReason: string) => ({ canDecide: false, blockedReason });
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1)
    return block("Cannot decide yet — the version under decision is not identified.");
  if (!input.expectedSha256 || !SHA256_RE.test(input.expectedSha256))
    return block(`Cannot decide yet — no artefact sha256 is recorded for v${input.expectedVersion}, so the preview cannot be bound to the submitted bytes.`);
  if (input.state === "NOT_CONNECTED")
    return block(`Cannot decide yet — artefact preview is NOT_CONNECTED (local preview not enabled, object storage setup pending), so v${input.expectedVersion} cannot be shown. Approving unseen work creates disputes with no proof of what was approved.`);
  if (input.state === "INTEGRITY_FAILED")
    return block(`Cannot decide yet — the stored preview bytes for v${input.expectedVersion} no longer hash to the submitted sha256. Re-upload the exact version.`);
  if (!input.metadata || input.state !== "PREVIEW_READY")
    return block(`Cannot decide yet — no preview of v${input.expectedVersion} with the submitted sha256 exists in the local preview store. Upload the exact version first.`);
  if (input.metadata.version !== input.expectedVersion)
    return block(`Cannot decide yet — the preview shows v${input.metadata.version} but the version under decision is v${input.expectedVersion}.`);
  if (input.metadata.sha256 !== input.expectedSha256.toLowerCase())
    return block(`Cannot decide yet — the preview bytes do not hash to the sha256 recorded for v${input.expectedVersion}.`);
  return { canDecide: true, blockedReason: null };
}

export class ArtefactPreviewService {
  private readonly store: ArtefactStore | null;
  constructor(
    private readonly config: ArtefactPreviewConfig,
    store?: ArtefactStore,
  ) {
    this.store = !config.enabled ? null
      : store ?? (config.dir ? new FilesystemArtefactStore(config.dir) : new InMemoryArtefactStore());
  }

  static fromEnv(env: Record<string, string | undefined> = process.env): ArtefactPreviewService {
    return new ArtefactPreviewService(artefactPreviewConfigFromEnv(env));
  }

  status(): ArtefactPreviewStatus {
    if (!this.store) return {
      state: "NOT_CONNECTED", storage: null, maxBytes: ARTEFACT_PREVIEW_MAX_BYTES,
      reason: `Artefact preview NOT_CONNECTED: ${ARTEFACT_LOCAL_PREVIEW_ENABLED_ENV} is not "true" and object storage/signed URLs are setup pending. No preview bytes exist; blind approval stays blocked.`,
    };
    return {
      state: "LOCAL_PREVIEW_READY",
      storage: { kind: this.store.kind, label: "EPHEMERAL_LOCAL", durable: false },
      maxBytes: ARTEFACT_PREVIEW_MAX_BYTES,
      reason: `Local ${this.store.kind === "LOCAL_FILESYSTEM" ? "filesystem" : "in-memory"} preview enabled (EPHEMERAL_LOCAL, not durable, single-instance, lost on restart/redeploy). Object storage is still NOT connected.`,
    };
  }

  private requireStore(): ArtefactStore {
    if (!this.store) throw unavailable(this.status().reason, "NOT_CONNECTED");
    return this.store;
  }

  /** Upload exact-version bytes. Staff-in-scope only (maker side);
   *  clients decide, they do not supply the artefact. Returns metadata
   *  only after the store confirms + verifies the write. */
  async upload(actor: CanonicalActor, input: {
    tenantId: string; fileId?: string | null; version: number;
    fileName: string; contentType: string; bytes: Buffer;
    expectedSha256?: string | null;
  }): Promise<ArtefactPreviewMetadata> {
    const store = this.requireStore();
    if (!decideAuthz(actor, "file:read", input.tenantId).allow) throw notFoundOpaque();
    if (actor.role === "CLIENT") throw forbidden("Clients cannot upload approval artefacts; the maker uploads the exact version.");
    if (!Number.isSafeInteger(input.version) || input.version < 1)
      throw validation("version must be a positive integer (exact artefact version)", "VERSION");
    const fileName = input.fileName?.trim();
    if (!fileName || fileName.length > 255 || [...fileName].some((c) => c.charCodeAt(0) < 32 || c === "/" || c === "\\"))
      throw validation("fileName is required (max 255 chars, no path separators)", "FILE_NAME");
    const contentType = input.contentType?.trim().toLowerCase();
    const kind = KIND_BY_CONTENT_TYPE[contentType];
    if (!kind)
      throw validation(
        `contentType ${contentType || "(missing)"} has no safe local preview (allowed: ${Object.keys(KIND_BY_CONTENT_TYPE).join(", ")}). Nothing was stored; the approval gate stays blocked for this artefact.`,
        "PREVIEW_UNSUPPORTED",
      );
    if (!Buffer.isBuffer(input.bytes) || input.bytes.length === 0)
      throw validation("artefact bytes are required and must be non-empty", "BYTES");
    if (input.bytes.length > ARTEFACT_PREVIEW_MAX_BYTES)
      throw validation(
        `artefact is ${input.bytes.length} bytes; local preview cap is ${ARTEFACT_PREVIEW_MAX_BYTES} bytes (global 1 MiB body limit). Larger artefacts need object storage (setup pending). Nothing was stored.`,
        "TOO_LARGE",
      );
    if (!magicMatches(contentType, input.bytes))
      throw validation("artefact bytes do not match the declared contentType (magic-byte check); nothing was stored.", "CONTENT_TYPE_MISMATCH");
    const sha256 = sha256Hex(input.bytes);
    if (input.expectedSha256 !== undefined && input.expectedSha256 !== null) {
      if (!SHA256_RE.test(input.expectedSha256))
        throw validation("expectedSha256 must be 64 hex chars", "HASH");
      if (input.expectedSha256.toLowerCase() !== sha256)
        throw conflict(
          "Uploaded bytes do not hash to expectedSha256; nothing was stored. The preview must bind the exact submitted bytes.",
          "SHA_MISMATCH",
        );
    }
    const metadata: ArtefactPreviewMetadata = {
      id: randomUUID(), tenantId: input.tenantId, fileId: input.fileId?.trim() || null,
      version: input.version, fileName, contentType, kind,
      sizeBytes: input.bytes.length, sha256, state: "STORED_LOCAL_PREVIEW_READY",
      storage: { kind: store.kind, label: "EPHEMERAL_LOCAL", durable: false },
      uploadedById: actor.id, createdAt: new Date().toISOString(),
    };
    await store.put({ metadata }, input.bytes);
    return metadata;
  }

  /** Evidence for one approval version. Never throws for missing
   *  preview — the blocked state IS the answer the gate renders.
   *  Cross-tenant probing is opaque (NOT_FOUND shape, no metadata). */
  async evidence(actor: CanonicalActor, input: {
    tenantId: string; version: number; sha256?: string | null;
  }): Promise<ArtefactEvidenceResult> {
    const base: ArtefactEvidence = {
      kind: "none", previewUrl: null, version: `v${input.version}`,
      previewVersion: null, sha256: input.sha256?.toLowerCase() ?? null,
      previewSha256: null, storageLabel: null,
    };
    const result = (
      state: ArtefactPreviewState, metadata: ArtefactPreviewMetadata | null,
      evidence: ArtefactEvidence = base,
    ): ArtefactEvidenceResult => ({
      state, metadata, evidence,
      ...artefactDecisionGate({
        state, expectedVersion: input.version, expectedSha256: input.sha256, metadata,
      }),
    });
    if (!this.store) return result("NOT_CONNECTED", null);
    if (!decideAuthz(actor, "approval:read", input.tenantId).allow)
      return result("NOT_FOUND", null);
    if (!input.sha256 || !SHA256_RE.test(input.sha256)) return result("SHA_MISMATCH", null);
    const found = await this.store.find(input.tenantId, input.version, input.sha256.toLowerCase());
    if (!found) return result("NOT_FOUND", null);
    // Re-hash on read: evidence is only READY if the bytes still are
    // exactly the submitted bytes.
    let bytes: Buffer;
    try { bytes = await this.store.readBytes(found); }
    catch { return result("NOT_FOUND", null); }
    if (sha256Hex(bytes) !== found.metadata.sha256) return result("INTEGRITY_FAILED", null);
    const m = found.metadata;
    return result("PREVIEW_READY", m, {
      kind: m.kind, previewUrl: `/api/artefacts/previews/${m.id}/content`,
      version: `v${input.version}`, previewVersion: `v${m.version}`,
      sha256: input.sha256.toLowerCase(), previewSha256: m.sha256,
      storageLabel: "EPHEMERAL_LOCAL",
    });
  }

  /** Preview bytes for rendering. Tenant scope re-checked against the
   *  stored metadata (opaque 404 outside scope); integrity re-verified
   *  before a single byte is returned. */
  async content(actor: CanonicalActor, id: string): Promise<{
    metadata: ArtefactPreviewMetadata; bytes: Buffer;
  }> {
    const store = this.requireStore();
    const found = await store.get(id);
    if (!found || !decideAuthz(actor, "approval:read", found.metadata.tenantId).allow)
      throw notFoundOpaque();
    const bytes = await store.readBytes(found);
    if (sha256Hex(bytes) !== found.metadata.sha256)
      throw conflict(
        "Stored preview bytes no longer hash to the submitted sha256; refusing to serve a corrupted preview.",
        "INTEGRITY_FAILED",
      );
    return { metadata: found.metadata, bytes };
  }
}
