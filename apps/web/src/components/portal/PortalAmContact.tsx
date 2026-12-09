// apps/web/src/components/portal/PortalAmContact.tsx
// Client portal — account manager contact strip.
// Run 16 U2 (run16/19 §2.7, run16/22): no disabled WhatsApp button as the
// contact offer, no repeated setup state. Assigned: named AM + working
// Tickets route. Unassigned: one honest sentence naming nobody — the AM
// name shows ONLY when actually assigned to the client in the roster.
// WhatsApp appears only when a real connection exists (none today), so
// it is not rendered at all rather than rendered dead.

import { teamMembers, DEMO_CLIENT_ID } from "@/lib/data";
import { DemoDataChip } from "@/components/ui/DemoDataChip";
import { theme } from "@/lib/theme";
import { DEMO_IDS } from "@/components/shell/Sidebar";

const inter = theme.fonts.ui;


/** Visible marker for demo-seed records (run16/24 step 3). */

export default function PortalAmContact({ onNavigate }: { onNavigate?: (section: string) => void } = {}) {
  const am = teamMembers.find((m) => m.id === DEMO_IDS.accountManagerId);
  const assigned = Boolean(am?.clients.includes(DEMO_CLIENT_ID));

  return (
    <section
      aria-label={assigned ? "Your account manager" : "Account manager"}
      className="pac-card"
      style={{
        background: "var(--surface-card)",
        border: "1px solid var(--border)",
        borderRadius: 14,
        boxShadow: "0 1px 2px rgb(43 32 36 / 0.05)",
        padding: 20,
        fontFamily: inter,
      }}
    >
      <style>{`
        .pac-card { box-sizing: border-box; }
        .pac-card button:focus-visible { outline: 2px solid var(--surface-brand); outline-offset: 2px; }
        @media (max-width: 640px) { .pac-card { padding: 16px !important; } }
      `}</style>
      <h2
        style={{
          margin: "0 0 12px",
          fontSize: 15,
          fontWeight: 650,
          color: "var(--text-primary)",
        }}
      >
        Your account manager
      </h2>
      {assigned && am ? (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            <span
              aria-hidden="true"
              style={{
                flex: "0 0 auto",
                width: 44,
                height: 44,
                borderRadius: "50%",
                background: "var(--surface-raised)",
                border: "1px solid var(--border)",
                color: "var(--surface-brand)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 16,
                fontWeight: 600,
              }}
            >
              {am.name.trim().charAt(0)}
            </span>
            <div style={{ minWidth: 0 }}>
              <p style={{ margin: 0, fontSize: 15, fontWeight: 600, letterSpacing: "-0.01em", color: "var(--text-primary)" }}>
                {am.name}
              </p>
              <p style={{ margin: "3px 0 0", fontSize: 13, lineHeight: 1.55, color: "var(--text-secondary)" }}>
                {am.role}
              </p>
              {am.demo?.dataOrigin === "demo_seed" ? (
                <p style={{ margin: "8px 0 0", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 13, color: "var(--text-secondary)" }}>
                  <DemoDataChip /><span>This assignment is demo data.</span>
                </p>
              ) : null}
            </div>
          </div>
          {onNavigate ? (
            <>
              <button
                type="button"
                onClick={() => onNavigate("tickets")}
                style={{
                  fontFamily: inter,
                  minHeight: 44,
                  marginTop: 16,
                  padding: "10px 16px",
                  borderRadius: 10,
                  border: "1px solid var(--border-strong)",
                  background: "var(--surface-card)",
                  color: "var(--text-primary)",
                  fontSize: 14,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Ask in Tickets
              </button>
              <p style={{ margin: "8px 0 0", fontSize: 13, lineHeight: 1.55, color: "var(--text-secondary)" }}>
                Opens Tickets — no message is sent until you raise one there.
              </p>
            </>
          ) : null}
        </>
      ) : (
        <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.6, color: "var(--text-secondary)" }}>
          Your account manager is being assigned by Mad Hunt Media. Their name
          and contact route will appear here once confirmed.
        </p>
      )}
    </section>
  );
}
