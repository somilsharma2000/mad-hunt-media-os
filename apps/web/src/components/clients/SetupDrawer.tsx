"use client";
// SetupDrawer — client setup panel (Run16 fix U3, run16/17 §6/§8).
// Honest pre-backend behaviour: the drawer always opens (the primary
// action is real navigation), fields are disabled, and one line states
// plainly that saving is not connected yet and nothing entered is
// stored. No field is prefilled with an invented value; known roster
// facts are shown read-only where they exist.
import { useEffect, useRef, useState } from "react";
import { theme } from "@/lib/theme";
import type { SetupStep, SetupStepId } from "@/lib/clientDetailModel";

export type DrawerStep = SetupStepId | "relationship";

const FIELDS: Record<DrawerStep, { label: string; placeholder: string; type?: string }[]> = {
  relationship: [],
  contact: [
    { label: "Contact name", placeholder: "Full name" },
    { label: "Phone", placeholder: "Phone number", type: "tel" },
    { label: "Email", placeholder: "Email address", type: "email" },
  ],
  services: [{ label: "Services", placeholder: "e.g. Social media, Paid ads" }],
  team: [
    { label: "Account manager", placeholder: "Choose account manager" },
    { label: "Team members", placeholder: "Choose team members" },
  ],
  retainer: [
    { label: "Monthly retainer (before GST)", placeholder: "Amount in rupees", type: "number" },
    { label: "Billing terms", placeholder: "e.g. Due on the 5th each month" },
  ],
  integrations: [{ label: "Accounts to connect", placeholder: "Choose accounts during connection setup" }],
  portal: [{ label: "Invite email", placeholder: "Client email for portal access", type: "email" }],
  documents: [{ label: "Document", placeholder: "Agreement or onboarding document" }],
};

export default function SetupDrawer({
  clientName,
  steps,
  initialStep,
  relationshipGate,
  knownFacts,
  onClose,
}: {
  clientName: string;
  steps: SetupStep[];
  initialStep: DrawerStep;
  relationshipGate: boolean;
  /** Read-only known facts per step (real roster data only). */
  knownFacts: Partial<Record<DrawerStep, string>>;
  onClose: () => void;
}) {
  const [step, setStep] = useState<DrawerStep>(initialStep);
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab" && panelRef.current) {
        const focusables = panelRef.current.querySelectorAll<HTMLElement>(
          "button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex='-1'])",
        );
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault(); last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault(); first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, [onClose]);

  const nav: { id: DrawerStep; label: string; state?: string }[] = [
    ...(relationshipGate
      ? [{ id: "relationship" as DrawerStep, label: "Confirm relationship", state: "Needs confirmation" }]
      : []),
    ...steps.map((s) => ({
      id: s.id as DrawerStep,
      label: s.label,
      state: s.state === "done" ? "Done" : s.state === "blocked" ? s.blockedReason : "Not started",
    })),
  ];
  const current = steps.find((s) => s.id === step);
  const title =
    step === "relationship" ? "Confirm relationship" : current?.label ?? "Setup";

  return (
    <div className="mh-setup-overlay" onClick={onClose}>
      <style>{drawerCss}</style>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Complete setup for ${clientName}`}
        className="mh-setup-panel"
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <h3 style={{ margin: 0, fontFamily: theme.fonts.display, fontSize: 20, fontWeight: 600, color: "var(--text-primary)" }}>
              Complete setup
            </h3>
            <p style={{ margin: "4px 0 0", fontSize: 13, color: "var(--text-secondary)" }}>
              {clientName} · one step at a time
            </p>
          </div>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close setup panel" className="mh-setup-close">
            ✕
          </button>
        </div>

        <p role="status" className="mh-setup-honest">
          Saving is not connected yet — nothing entered here is stored. Review each
          step and its owner; fields unlock when saving is connected.
        </p>

        <div className="mh-setup-body">
          <nav aria-label="Setup steps" className="mh-setup-nav">
            {nav.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => setStep(n.id)}
                aria-current={step === n.id ? "step" : undefined}
                className={step === n.id ? "mh-setup-navbtn is-current" : "mh-setup-navbtn"}
              >
                <span>{n.label}</span>
                <span className="mh-setup-navstate">{n.state}</span>
              </button>
            ))}
          </nav>

          <div className="mh-setup-form">
            <h4 style={{ margin: "0 0 6px", fontSize: 15, fontWeight: 700, color: "var(--text-primary)" }}>
              {title}
            </h4>
            {step === "relationship" ? (
              <>
                <p style={bodyText}>
                  How is {clientName} related to Mad Hunt Media? Source: website
                  logo roster — placement to confirm.
                </p>
                <p style={bodyText}>
                  Options to record once saving is connected: client, partner,
                  association, or not a client. Nothing is prefilled.
                </p>
              </>
            ) : current ? (
              <>
                <p style={bodyText}>
                  Done when: {current.doneWhen.charAt(0).toLowerCase()}
                  {current.doneWhen.slice(1)}. Owner: {current.owner}.
                </p>
                {current.state === "blocked" && current.blockedReason ? (
                  <p style={bodyText}>{current.blockedReason}.</p>
                ) : null}
                {knownFacts[step] ? (
                  <p style={bodyText}>On record: {knownFacts[step]}</p>
                ) : null}
                {FIELDS[step].map((f) => (
                  <label key={f.label} className="mh-setup-field">
                    <span>{f.label}</span>
                    <input type={f.type ?? "text"} placeholder={f.placeholder} disabled />
                  </label>
                ))}
              </>
            ) : null}
            <div style={{ display: "flex", gap: 10, marginTop: 18, flexWrap: "wrap" }}>
              <button type="button" disabled className="mh-setup-save" aria-describedby="mh-setup-save-note">
                Save step
              </button>
              <button type="button" onClick={onClose} className="mh-setup-cancel">
                Close
              </button>
            </div>
            <p id="mh-setup-save-note" style={{ ...bodyText, fontSize: 12 }}>
              Save unlocks when saving is connected — closing now loses nothing,
              because nothing was entered or stored.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

const bodyText: React.CSSProperties = {
  margin: "0 0 10px",
  fontSize: 13,
  lineHeight: 1.55,
  color: "var(--text-secondary)",
};

const drawerCss = `
  .mh-setup-overlay { position: fixed; inset: 0; z-index: 60; background: rgb(43 32 36 / 0.42);
    display: flex; justify-content: flex-end; font-family: ${theme.fonts.ui}; }
  .mh-setup-panel { background: var(--surface-card); width: min(560px, 100vw); height: 100dvh;
    overflow-y: auto; padding: 22px; box-sizing: border-box; border-left: 1px solid var(--border);
    animation: mh-setup-in 200ms ease; }
  @keyframes mh-setup-in { from { transform: translateX(16px); opacity: 0; } to { transform: none; opacity: 1; } }
  .mh-setup-close { width: 44px; height: 44px; flex: 0 0 auto; border-radius: 10px; cursor: pointer;
    border: 1px solid var(--border); background: var(--surface-card);
    color: var(--text-primary); font-size: 15px; }
  .mh-setup-honest { margin: 16px 0; padding: 10px 12px; border-radius: 10px; font-size: 13px; line-height: 1.55;
    background: var(--surface-raised); border-left: 3px solid var(--brass);
    color: var(--text-primary); }
  .mh-setup-body { display: grid; grid-template-columns: 168px minmax(0,1fr); gap: 18px; align-items: start; }
  .mh-setup-nav { display: flex; flex-direction: column; gap: 4px; }
  .mh-setup-navbtn { display: flex; flex-direction: column; align-items: flex-start; gap: 1px;
    min-height: 44px; padding: 8px 10px; border-radius: 10px; cursor: pointer; text-align: left;
    border: 1px solid transparent; background: transparent; font-family: ${theme.fonts.ui};
    font-size: 13px; font-weight: 600; color: var(--text-secondary); }
  .mh-setup-navbtn:hover { background: var(--surface-raised); }
  .mh-setup-navbtn.is-current { background: var(--surface-raised);
    border-color: var(--border); color: var(--text-primary); }
  .mh-setup-navstate { font-size: 11px; font-weight: 500; color: var(--text-muted); }
  .mh-setup-field { display: block; margin: 0 0 12px; font-size: 13px; font-weight: 600;
    color: var(--text-primary); }
  .mh-setup-field span { display: block; margin-bottom: 5px; }
  .mh-setup-field input { width: 100%; box-sizing: border-box; height: 44px; padding: 0 12px;
    border-radius: 10px; border: 1px dashed var(--border-strong);
    background: var(--surface-sunken); color: var(--text-secondary);
    font-family: ${theme.fonts.ui}; font-size: 13px; cursor: not-allowed; }
  .mh-setup-save { min-height: 44px; padding: 10px 18px; border-radius: 10px; cursor: not-allowed;
    border: 1px dashed var(--border-strong); background: var(--surface-sunken);
    color: var(--text-secondary); font-family: ${theme.fonts.ui}; font-size: 13px; font-weight: 700; }
  .mh-setup-cancel { min-height: 44px; padding: 10px 18px; border-radius: 10px; cursor: pointer;
    border: 1px solid var(--border-strong); background: var(--surface-card);
    color: var(--text-primary); font-family: ${theme.fonts.ui}; font-size: 13px; font-weight: 700; }
  .mh-setup-panel button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (max-width: 640px) {
    .mh-setup-overlay { align-items: flex-end; }
    .mh-setup-panel { width: 100vw; height: auto; max-height: 88dvh; border-left: none;
      border-top: 1px solid var(--border); border-radius: 16px 16px 0 0; padding: 18px 16px; }
    .mh-setup-body { grid-template-columns: 1fr; }
    .mh-setup-nav { flex-direction: row; overflow-x: auto; padding-bottom: 4px; }
    .mh-setup-navbtn { flex: 0 0 auto; }
  }
`;
