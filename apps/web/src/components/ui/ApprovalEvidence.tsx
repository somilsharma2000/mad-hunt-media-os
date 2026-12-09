// Blind-approval evidence block (Run25-E, audit C-08 + synthesis
// Rank 6). Ready-to-wire into ApprovalsSection / client portal once
// Run24 WIP lands — deliberately NOT wired here (that file is owned by
// Run24 in this run).
//
// Contract:
// - Preview of the EXACT version + version + maker are shown before any
//   decision control is enabled (lib/approvalEvidence.decisionGate).
// - Blocked state is honest and specific: what is missing and why.
// - Decision needs a confirm step naming the exact version. Callbacks
//   fire only from confirm; this component never shows success — the
//   caller shows Button successLabel only after server confirmation.
// - pending locks both actions (double-decision guard).
"use client";

import { useState } from "react";
import { Button } from "./Button";
import {
  confirmSentence,
  decisionGate,
  type ArtefactEvidence,
} from "@/lib/approvalEvidence";

export function ApprovalEvidence({
  evidence,
  title,
  pending = false,
  actions = true,
  onApprove,
  onRequestChanges,
}: {
  evidence: ArtefactEvidence;
  title: string;
  pending?: boolean;
  /** False = evidence + blocked reason only (viewer is not the decider). */
  actions?: boolean;
  onApprove?: () => void;
  onRequestChanges?: () => void;
}) {
  const gate = decisionGate(evidence);
  const [confirming, setConfirming] = useState<
    "approve" | "request-changes" | null
  >(null);

  return (
    <section aria-label={`Evidence for ${title}`} className="mh-evidence">
      <div className="mh-evidence-meta">
        <span>
          Version <strong>{evidence.version ?? "not identified"}</strong>
        </span>
        {evidence.makerName ? <span>Maker {evidence.makerName}</span> : null}
        {evidence.submittedAt ? (
          <span>Submitted {evidence.submittedAt}</span>
        ) : null}
      </div>

      {gate.canDecide && evidence.previewUrl ? (
        <div className="mh-evidence-preview">
          {evidence.kind === "image" ? (
            // Plain img: artefact URLs are external/unknown hosts;
            // next/image remote config is a separate decision.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={evidence.previewUrl}
              alt={`Preview of ${title}, ${evidence.version}`}
            />
          ) : evidence.kind === "video" ? (
            <video src={evidence.previewUrl} controls preload="metadata" />
          ) : (
            <a href={evidence.previewUrl} target="_blank" rel="noreferrer">
              Open {evidence.version} preview
            </a>
          )}
        </div>
      ) : (
        <p className="mh-evidence-blocked" role="status">
          {gate.blockedReason}
        </p>
      )}

      {!actions ? null : confirming ? (
        <div className="mh-evidence-confirm">
          <p>{confirmSentence(confirming, evidence)}</p>
          <div className="mh-evidence-actions">
            <Button
              variant={confirming === "approve" ? "primary" : "danger"}
              pending={pending}
              pendingLabel={
                confirming === "approve" ? "Approving…" : "Sending…"
              }
              onClick={() =>
                confirming === "approve" ? onApprove?.() : onRequestChanges?.()
              }
            >
              {confirming === "approve" ? "Confirm approval" : "Confirm request"}
            </Button>
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => setConfirming(null)}
            >
              Back
            </Button>
          </div>
        </div>
      ) : (
        <div className="mh-evidence-actions">
          <Button
            variant="primary"
            disabled={!gate.canDecide || pending}
            disabledReason={
              gate.canDecide ? undefined : "Decision blocked — see above."
            }
            onClick={() => setConfirming("approve")}
          >
            Approve {evidence.version ?? ""}
          </Button>
          <Button
            variant="secondary"
            disabled={!gate.canDecide || pending}
            disabledReason={
              gate.canDecide ? undefined : "Decision blocked — see above."
            }
            onClick={() => setConfirming("request-changes")}
          >
            Request changes
          </Button>
        </div>
      )}
    </section>
  );
}
