// R29-G local artefact preview callers. Same honesty contract as
// client.ts: API unconfigured => setup_pending with ZERO fetches; only
// a validated 2xx body is "ok". Evidence is READY only when the server
// re-hashed local bytes to the exact version+sha256; every other state
// keeps the approval decision blocked (lib/approvalEvidence).
import { apiGet, getAccessToken, isApiConfigured, API_SETUP_PENDING_MESSAGE } from "./client";
import { apiError, setupPending, type ApiResult } from "./contracts";
import type { ServerArtefactEvidence } from "../approvalEvidence";

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL?.trim() ?? "").replace(/\/+$/, "");

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const strOrNull = (v: unknown): string | null =>
  typeof v === "string" && v.length > 0 ? v : null;

function parseEvidence(v: unknown): ServerArtefactEvidence | null {
  if (!isRecord(v) || typeof v.state !== "string" || typeof v.canDecide !== "boolean")
    return null;
  const e = v.evidence;
  if (!isRecord(e) || typeof e.kind !== "string" || typeof e.version !== "string")
    return null;
  if (!["image", "video", "document", "link", "none"].includes(e.kind)) return null;
  return {
    state: v.state,
    canDecide: v.canDecide,
    blockedReason: strOrNull(v.blockedReason),
    evidence: {
      kind: e.kind as ServerArtefactEvidence["evidence"]["kind"],
      previewUrl: strOrNull(e.previewUrl),
      version: e.version,
      previewVersion: strOrNull(e.previewVersion),
      sha256: strOrNull(e.sha256),
      previewSha256: strOrNull(e.previewSha256),
      storageLabel: strOrNull(e.storageLabel),
    },
  };
}

export function getArtefactEvidence(input: {
  tenantId: string; version: number; sha256: string;
}): Promise<ApiResult<ServerArtefactEvidence>> {
  const q = new URLSearchParams({
    version: String(input.version), sha256: input.sha256,
  });
  return apiGet(
    `/api/artefacts/tenants/${encodeURIComponent(input.tenantId)}/previews/evidence?${q}`,
    parseEvidence,
  );
}

/** Fetch preview bytes as a blob object URL for rendering. The content
 *  route needs the bearer token, which an <img>/<video> cannot send.
 *  Caller owns the object URL and must revoke it. Any failure is an
 *  honest error result — never a placeholder image. */
export async function fetchArtefactPreviewObjectUrl(
  previewUrl: string,
): Promise<ApiResult<string>> {
  if (!isApiConfigured()) return setupPending(API_SETUP_PENDING_MESSAGE);
  const previewId = previewUrl.startsWith("/api/artefacts/previews/") && previewUrl.endsWith("/content")
    ? previewUrl.slice("/api/artefacts/previews/".length, -"/content".length) : "";
  if (!previewId || previewId.includes("/"))
    return apiError("invalid_response", "Refusing non-artefact preview path.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const token = getAccessToken();
    const res = await fetch(`${API_BASE}/api/artefacts/previews/${encodeURIComponent(previewId)}/content`, {
      method: "GET",
      credentials: "include",
      headers: token ? { authorization: `Bearer ${token}` } : {},
      signal: controller.signal,
      cache: "no-store",
    });
    if (!res.ok)
      return apiError("http_error", `Preview bytes could not be loaded (HTTP ${res.status}).`, res.status);
    const blob = await res.blob();
    if (blob.size === 0)
      return apiError("invalid_response", "Preview response was empty — nothing is shown.");
    return { status: "ok", data: URL.createObjectURL(blob) };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError")
      return apiError("timeout", "Preview load timed out — nothing is shown.");
    return apiError("network_error", "Preview could not be reached — nothing is shown.");
  } finally {
    clearTimeout(timer);
  }
}
