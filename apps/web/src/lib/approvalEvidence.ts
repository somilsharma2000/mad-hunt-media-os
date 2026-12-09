// Pure blind-approval guard (Run25-E, audit C-08 + synthesis Rank 6:
// decision without creative preview/version evidence). The rule lives
// here, not in JSX, so every approval surface enforces the same gate
// and it is unit-testable without a DOM.
//
// Rule: a decision (approve / request changes) is only offerable when
// the exact artefact version being decided on is previewable in front
// of the decider. Missing preview, missing version, or a preview whose
// version differs from the version under decision => decision blocked
// with a visible reason. Never a silent disabled button, never a
// decision recorded against an unseen version.

export type ArtefactKind = "image" | "video" | "document" | "link" | "none";

export interface ArtefactEvidence {
  kind: ArtefactKind;
  /** Previewable URL for image/video/document/link kinds. */
  previewUrl?: string | null;
  /** Version label of the artefact under decision, e.g. "v3". */
  version?: string | null;
  /** Version the preview actually shows, when known separately. */
  previewVersion?: string | null;
  makerName?: string | null;
  submittedAt?: string | null;
  /** R29-G: sha256 recorded for the version under decision. */
  sha256?: string | null;
  /** R29-G: sha256 the preview bytes actually hash to (server-verified). */
  previewSha256?: string | null;
  /** R29-G: honest storage label, e.g. "EPHEMERAL_LOCAL" — a local
   *  preview must never be presented as object storage. */
  storageLabel?: string | null;
}

export interface DecisionGate {
  canDecide: boolean;
  /** Visible reason when blocked; null when decision is allowed. */
  blockedReason: string | null;
}

export function decisionGate(evidence: ArtefactEvidence): DecisionGate {
  if (!evidence.version || evidence.version.trim() === "") {
    return {
      canDecide: false,
      blockedReason:
        "Cannot decide yet — the version under decision is not identified. Ask the maker to submit a numbered version.",
    };
  }
  if (evidence.kind === "none" || !evidence.previewUrl) {
    return {
      canDecide: false,
      blockedReason: `Cannot decide yet — no preview of ${evidence.version} is attached. Approving unseen work creates disputes with no proof of what was approved.`,
    };
  }
  if (
    evidence.previewVersion &&
    evidence.previewVersion.trim() !== evidence.version.trim()
  ) {
    return {
      canDecide: false,
      blockedReason: `Cannot decide yet — the preview shows ${evidence.previewVersion} but the version under decision is ${evidence.version}. The preview must match the exact version.`,
    };
  }
  // R29-G sha binding: when either hash is known, both must be present
  // and equal — a preview of different bytes is a blind approval even
  // when the version label matches.
  if (evidence.sha256 || evidence.previewSha256) {
    if (
      !evidence.sha256 ||
      !evidence.previewSha256 ||
      evidence.sha256.trim().toLowerCase() !==
        evidence.previewSha256.trim().toLowerCase()
    ) {
      return {
        canDecide: false,
        blockedReason: `Cannot decide yet — the preview bytes do not hash to the sha256 recorded for ${evidence.version}. The preview must be the exact submitted bytes.`,
      };
    }
  }
  return { canDecide: true, blockedReason: null };
}

/** Confirm-step sentence naming the exact version + maker (C-08 fix). */
export function confirmSentence(
  action: "approve" | "request-changes",
  evidence: ArtefactEvidence,
): string {
  const maker = evidence.makerName ? ` by ${evidence.makerName}` : "";
  return action === "approve"
    ? `Approve ${evidence.version ?? "this version"}${maker}? This records approval of exactly the version previewed above.`
    : `Request changes on ${evidence.version ?? "this version"}${maker}? The maker will see your note against this exact version.`;
}

// R28-A client-approval decision eligibility (merged here so the
// pure gate + eligibility share one module with no imports).
export interface ApprovalDecisionInput {
  /** NEXT_PUBLIC_API_BASE_URL configured for this deployment. */
  apiConfigured: boolean;
  /** Server-derived identity user id (GET /api/auth/me); null = unknown. */
  identityUserId: string | null;
  approval: {
    status: string;
    version: number;
    makerId: string;
    assignedApproverId?: string;
  };
  evidence: ArtefactEvidence;
}

export interface ApprovalDecisionEligibility {
  canDecide: boolean;
  /** Visible disabled-with-reason text; null when decision is offerable. */
  blockedReason: string | null;
}

export function approvalDecisionEligibility(
  input: ApprovalDecisionInput,
): ApprovalDecisionEligibility {
  const { approval } = input;
  if (!input.apiConfigured) {
    return {
      canDecide: false,
      blockedReason:
        "Not sent — setup pending: no API is configured for this deployment, so no decision can be recorded.",
    };
  }
  if (approval.status !== "PENDING") {
    return {
      canDecide: false,
      blockedReason: `Already decided — this approval is ${approval.status}; v${approval.version} cannot be decided again.`,
    };
  }
  if (!input.identityUserId) {
    return {
      canDecide: false,
      blockedReason:
        "Cannot decide yet — your signed-in identity is not loaded, so the maker/approver check cannot be shown. Sign in again; the server decides identity, never this page.",
    };
  }
  if (approval.makerId && approval.makerId === input.identityUserId) {
    return {
      canDecide: false,
      blockedReason:
        "You made this work — the maker can never approve their own submission. The named approver must decide.",
    };
  }
  if (
    approval.assignedApproverId &&
    approval.assignedApproverId !== input.identityUserId
  ) {
    return {
      canDecide: false,
      blockedReason:
        "Only the named approver for this exact version can decide it. You are not that approver.",
    };
  }
  if (!approval.assignedApproverId) {
    return {
      canDecide: false,
      blockedReason:
        "Cannot decide yet — no named approver is recorded for this version.",
    };
  }
  const gate = decisionGate(input.evidence);
  if (!gate.canDecide) {
    return { canDecide: false, blockedReason: gate.blockedReason };
  }
  return { canDecide: true, blockedReason: null };
}

/** Artefact preview pipeline state. Object storage / signed URLs are
 *  still NOT connected. R29-G adds a LOCAL preview pipeline on the API
 *  (EPHEMERAL_LOCAL in-memory/filesystem, off unless explicitly
 *  enabled): evidence may carry a preview only when the server says
 *  PREVIEW_READY for the exact version+sha256. Every other state is
 *  honestly NOT_CONNECTED/blocked and carries no bytes. Never fabricate
 *  a previewUrl here. */
export const ARTEFACT_PREVIEW_NOT_CONNECTED =
  "Artefact preview: NOT_CONNECTED — object storage and signed preview URLs are setup pending, and no local preview of this exact version exists, so it cannot be shown here yet. No preview bytes exist for this version.";

export function notConnectedEvidence(version: number): ArtefactEvidence {
  return { kind: "none", previewUrl: null, version: `v${version}`, previewVersion: null };
}

/** Server evidence wire shape (GET /api/artefacts/tenants/:id/previews/
 *  evidence). previewObjectUrl is the authenticated blob URL the caller
 *  fetched for rendering — the server previewUrl itself needs a bearer
 *  token an <img> cannot send, so it is never rendered directly. */
export interface ServerArtefactEvidence {
  state: string;
  canDecide: boolean;
  blockedReason: string | null;
  evidence: {
    kind: ArtefactKind;
    previewUrl: string | null;
    version: string;
    previewVersion: string | null;
    sha256: string | null;
    previewSha256: string | null;
    storageLabel: string | null;
  };
}

/** Build gate evidence from a server result. Fail-closed: anything but
 *  PREVIEW_READY + server canDecide + a fetched object URL + matching
 *  version/sha yields notConnectedEvidence (decision blocked). The web
 *  decisionGate then re-checks version+sha independently — the server
 *  saying READY is necessary, not sufficient. */
export function evidenceFromServerPreview(
  server: ServerArtefactEvidence | null,
  input: { version: number; sha256?: string | null; previewObjectUrl?: string | null },
): ArtefactEvidence {
  const blocked = {
    ...notConnectedEvidence(input.version),
    sha256: input.sha256 ?? null,
  };
  if (!server || server.state !== "PREVIEW_READY" || !server.canDecide) return blocked;
  const e = server.evidence;
  if (
    e.kind === "none" || !e.previewUrl || !input.previewObjectUrl ||
    e.version !== `v${input.version}` || e.previewVersion !== `v${input.version}` ||
    !input.sha256 || !e.sha256 || !e.previewSha256 ||
    e.sha256.toLowerCase() !== input.sha256.toLowerCase() ||
    e.previewSha256.toLowerCase() !== input.sha256.toLowerCase()
  ) return blocked;
  return {
    kind: e.kind,
    previewUrl: input.previewObjectUrl,
    version: e.version,
    previewVersion: e.previewVersion,
    sha256: e.sha256,
    previewSha256: e.previewSha256,
    storageLabel: e.storageLabel,
  };
}
