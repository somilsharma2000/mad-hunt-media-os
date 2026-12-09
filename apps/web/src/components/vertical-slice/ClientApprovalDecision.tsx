"use client";
// R28-A client approve UI for one approval: exact version + sha256 +
// maker/approver shown first, artefact preview slot, then decision
// controls gated by lib/approvalEvidence eligibility
// (evidence-before-decision, maker != approver, named approver only,
// disabled-with-reason when the API is unconfigured). R29-G: evidence
// is fetched from the local artefact preview pipeline (exact
// version+sha256, server re-hashed); any non-READY result, fetch
// failure, or missing sha keeps the decision blocked — blind approval
// is never offered. A confirm step names the exact version before
// anything is sent. This component never shows success — the parent
// reports only server confirmation.
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ArtefactPreviewSlot } from "@/components/ui/ArtefactPreviewSlot";
import {
  approvalDecisionEligibility,
  evidenceFromServerPreview,
  type ServerArtefactEvidence,
} from "@/lib/approvalEvidence";
import {
  fetchArtefactPreviewObjectUrl,
  getArtefactEvidence,
} from "@/lib/api/artefact-preview";
import type { SliceApproval } from "@/lib/api/vertical-slice";

export type ApprovalDecision = "APPROVED" | "CHANGES_REQUESTED" | "REJECTED";

export function ClientApprovalDecision({
  approval,
  apiConfigured,
  identityUserId,
  busyDecision,
  onDecide,
}: {
  approval: SliceApproval;
  apiConfigured: boolean;
  identityUserId: string | null;
  busyDecision: ApprovalDecision | null;
  onDecide: (decision: ApprovalDecision, note: string) => void;
}) {
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState<ApprovalDecision | null>(null);
  const evidenceKey = `${apiConfigured}|${approval.clientId}|${approval.version}|${approval.artefactSha256}`;
  const [fetched, setFetched] = useState<{
    key: string; evidence: ServerArtefactEvidence | null; url: string | null;
  }>({ key: "", evidence: null, url: null });
  const serverEvidence = fetched.key === evidenceKey ? fetched.evidence : null;
  const previewObjectUrl = fetched.key === evidenceKey ? fetched.url : null;

  useEffect(() => {
    if (!apiConfigured || !approval.artefactSha256 || !approval.clientId) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    void (async () => {
      const result = await getArtefactEvidence({
        tenantId: approval.clientId,
        version: approval.version,
        sha256: approval.artefactSha256 as string,
      });
      if (cancelled || result.status !== "ok") return;
      setFetched({ key: evidenceKey, evidence: result.data, url: null });
      const previewUrl = result.data.evidence.previewUrl;
      if (result.data.state !== "PREVIEW_READY" || !previewUrl) return;
      const blob = await fetchArtefactPreviewObjectUrl(previewUrl);
      if (cancelled) {
        if (blob.status === "ok") URL.revokeObjectURL(blob.data);
        return;
      }
      if (blob.status === "ok") {
        objectUrl = blob.data;
        setFetched({ key: evidenceKey, evidence: result.data, url: blob.data });
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [apiConfigured, approval.clientId, approval.version, approval.artefactSha256, evidenceKey]);

  const evidence = {
    ...evidenceFromServerPreview(serverEvidence, {
      version: approval.version,
      sha256: approval.artefactSha256 ?? null,
      previewObjectUrl,
    }),
    makerName: approval.makerId || null,
  };
  const eligibility = approvalDecisionEligibility({
    apiConfigured,
    identityUserId,
    approval,
    evidence,
  });
  const noteRequired = confirming === "CHANGES_REQUESTED" || confirming === "REJECTED";
  const noteMissing = noteRequired && note.trim() === "";

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div className="mh-evidence-meta">
        <span>Exact version <strong>v{approval.version}</strong></span>
        <span>Revision {approval.revision}</span>
        <span>Status {approval.status}</span>
        <span>Maker {approval.makerId || "not returned"}</span>
        <span>
          Named approver {approval.assignedApproverId ?? "not recorded"}
        </span>
        {approval.decidedBy ? <span>Decided by {approval.decidedBy}</span> : null}
      </div>

      <ArtefactPreviewSlot
        versionLabel={`v${approval.version}`}
        sha256={approval.artefactSha256}
        evidence={evidence}
        blockedReason={serverEvidence?.blockedReason ?? null}
      />

      {approval.decisionNote ? (
        <p style={{ margin: 0 }}>Decision note: {approval.decisionNote}</p>
      ) : null}

      <div className="mh-field" style={{ margin: 0 }}>
        <label className="mh-field-label" htmlFor={`cad-note-${approval.id}`}>
          Decision note (required for changes / rejection)
        </label>
        <input
          id={`cad-note-${approval.id}`}
          className="mh-input"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>

      {confirming ? (
        <div className="mh-evidence-confirm">
          <p>
            {confirming === "APPROVED"
              ? `Approve v${approval.version}? This records approval of exactly the version identified above.`
              : confirming === "CHANGES_REQUESTED"
                ? `Request changes on v${approval.version}? The maker will see your note against this exact version.`
                : `Reject v${approval.version}? The maker will see your note against this exact version.`}
          </p>
          {noteMissing ? (
            <p role="status">Add a decision note first — nothing was sent.</p>
          ) : null}
          <div className="mh-evidence-actions">
            <Button
              variant={confirming === "APPROVED" ? "primary" : "danger"}
              pending={busyDecision === confirming}
              pendingLabel="Sending decision…"
              disabled={noteMissing}
              disabledReason={
                noteMissing ? "A note is required for this decision." : undefined
              }
              onClick={() => onDecide(confirming, note.trim())}
            >
              Confirm{" "}
              {confirming === "APPROVED"
                ? `approval of v${approval.version}`
                : confirming === "CHANGES_REQUESTED"
                  ? "changes request"
                  : "rejection"}
            </Button>
            <Button variant="ghost" onClick={() => setConfirming(null)}>
              Back
            </Button>
          </div>
        </div>
      ) : (
        <>
        {eligibility.blockedReason ? (
          <p className="mh-evidence-blocked" role="status">
            {eligibility.blockedReason}
          </p>
        ) : null}
        <div className="mh-evidence-actions">
          <Button
            variant="primary"
            disabledReason={eligibility.canDecide ? undefined : "Decision blocked — see above."}
            onClick={() => setConfirming("APPROVED")}
          >
            Approve v{approval.version}
          </Button>
          <Button
            variant="secondary"
            disabledReason={eligibility.canDecide ? undefined : "Decision blocked — see above."}
            onClick={() => setConfirming("CHANGES_REQUESTED")}
          >
            Request changes
          </Button>
          <Button
            variant="danger"
            disabledReason={eligibility.canDecide ? undefined : "Decision blocked — see above."}
            onClick={() => setConfirming("REJECTED")}
          >
            Reject
          </Button>
        </div>
        </>
      )}
    </div>
  );
}
