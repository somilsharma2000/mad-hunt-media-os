"use client";
// R28-A artefact preview slot, R29-G local pipeline: when the server
// returns PREVIEW_READY evidence for the exact version+sha256 and the
// caller fetched the bytes as a blob object URL, this renders the real
// preview labelled EPHEMERAL_LOCAL. In every other state it shows the
// honest NOT_CONNECTED/blocked state and renders NO bytes, NO
// placeholder image, NO fake thumbnail. Object storage / signed URLs
// remain setup pending either way.
import {
  ARTEFACT_PREVIEW_NOT_CONNECTED,
  type ArtefactEvidence,
} from "@/lib/approvalEvidence";

export function ArtefactPreviewSlot({
  versionLabel,
  sha256,
  fileName,
  evidence,
  blockedReason,
}: {
  /** Exact version the preview must show, e.g. "v3". */
  versionLabel: string;
  sha256?: string;
  fileName?: string;
  /** Gate evidence; preview renders only for a READY exact-version
   *  preview (kind + previewUrl + matching previewVersion). */
  evidence?: ArtefactEvidence;
  /** Server/gate blocked reason when known (more specific than the
   *  generic NOT_CONNECTED text). */
  blockedReason?: string | null;
}) {
  const ready =
    evidence && evidence.kind !== "none" && evidence.previewUrl &&
    evidence.previewVersion === versionLabel
      ? evidence
      : null;

  if (ready?.previewUrl) {
    return (
      <div style={{ display: "grid", gap: 6 }}>
        <strong>
          Preview of {versionLabel}
          {ready.storageLabel ? ` — ${ready.storageLabel} (local, not durable)` : ""}
        </strong>
        {ready.kind === "image" ? (
          // Blob object URL fetched with the bearer token; next/image
          // cannot render authenticated blobs.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={ready.previewUrl}
            alt={`Preview of ${versionLabel}`}
            style={{ maxWidth: "100%" }}
          />
        ) : ready.kind === "video" ? (
          <video src={ready.previewUrl} controls preload="metadata" style={{ maxWidth: "100%" }} />
        ) : (
          <a href={ready.previewUrl} target="_blank" rel="noreferrer">
            Open {versionLabel} document preview before deciding
          </a>
        )}
        {fileName ? <span>File: {fileName}</span> : null}
        {sha256 ? (
          <span style={{ overflowWrap: "anywhere" }}>
            Submitted bytes sha256: {sha256} (preview verified against it)
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className="mh-evidence-blocked"
      role="status"
      aria-label={`Preview of ${versionLabel} not connected`}
      style={{ display: "grid", gap: 6 }}
    >
      <strong>Preview of {versionLabel} — NOT_CONNECTED</strong>
      <span>{blockedReason ?? ARTEFACT_PREVIEW_NOT_CONNECTED}</span>
      {fileName ? <span>File: {fileName}</span> : null}
      {sha256 ? (
        <span style={{ overflowWrap: "anywhere" }}>
          Submitted bytes sha256: {sha256}
        </span>
      ) : (
        <span>No artefact sha256 was returned for this version.</span>
      )}
      <span>
        Pipeline: upload exact-version bytes to the local preview store
        (EPHEMERAL_LOCAL, when enabled) or object storage (setup
        pending) → server verifies sha256 → render here. Nothing is
        shown until the exact bytes are verified.
      </span>
    </div>
  );
}
