// apps/web/src/components/shell/RoleSwitcher.tsx
// TRACK 1 — demo preview role switcher (prototype only).
// DS-D-02 (run11): the topbar role chip is the ONLY role switcher in the
// product. The old sidebar vertical picker is deleted; this file now holds
// the switcher PANEL content (the five role rows + Team member picker) that
// Shell renders inside the chip's dropdown (desktop) or bottom sheet
// (mobile). Same content, same order, same audit logging — only the
// container changes. FIVE roles only: Super Admin, Admin, Team, Client,
// Account Manager. Vendor is deliberately ABSENT — Vendor is an external
// party, never a login (F-125 / F-173).
// Every switch is reported to the parent via onRoleChange /
// onPickTeamMember; the parent (page.tsx) writes the audit line
// "Role switched to X (demo preview)" into the audit log area.
"use client";

import { useState } from "react";
import type { Role } from "@/lib/theme";
import { ROLE_SCOPE_LINE } from "@/lib/roles";
import { teamMembers } from "@/lib/data";

export const ROLE_ORDER: Role[] = [
  "super_admin",
  "admin",
  "team",
  "client",
  "account_manager",
];

export const ROLE_LABELS: Record<Role, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  team: "Team",
  client: "Client",
  account_manager: "Account Manager",
};

/** Identity shown for each role in the switcher rows. Client is FIXED to
 *  SkillUpLemon (the evidenced house client); Team shows the picked member or
 *  "Pick your name" — never a hardcoded person (F-280/F-309). */
export function identityLabelFor(role: Role, teamMemberId: string): string {
  if (role === "client") return "SkillUpLemon";
  if (role === "team") {
    const m = teamMembers.find((x) => x.id === teamMemberId);
    return m ? `${m.name} — ${m.role}` : "Pick your name";
  }
  if (role === "account_manager") return "Priya — Account Manager";
  if (role === "super_admin") return "Founder";
  return "Admin";
}

export function RoleSwitchPanel({
  role,
  teamMemberId,
  onRoleChange,
  onPickTeamMember,
  onClose,
}: {
  role: Role;
  teamMemberId: string;
  onRoleChange: (r: Role) => void;
  /** Picking a member IS the switch to Team (F-280: no pre-selection). */
  onPickTeamMember: (memberId: string) => void;
  onClose: () => void;
}) {
  // Team row expands in place (accordion, 200ms) into the member picker.
  const [teamExpanded, setTeamExpanded] = useState(false);
  return (
    // Run16 U1: header + Cancel footer are fixed, only the role list
    // scrolls — Cancel can never clip below the panel fold again
    // (audits 14 P1-6 / 23-4). Shell panel is flex + overflow hidden.
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        maxHeight: "inherit",
      }}
    >
      <div style={{ padding: "4px 10px 8px", flex: "0 0 auto" }}>
        <h2
          className="font-display"
          style={{ margin: 0, fontSize: 20, fontWeight: 600, lineHeight: 1.35 }}
        >
          Workspace access
        </h2>
        <p style={{ margin: "2px 0 0", fontSize: 12, color: "var(--text-secondary)" }}>
          Choose a workspace view. Sign-in setup is pending; changes are
          kept for this session.
        </p>
      </div>
      <div
        role="list"
        aria-label="Workspace views"
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 2,
          overflowY: "auto",
          minHeight: 0,
          padding: "2px 2px 6px",
          scrollbarGutter: "stable",
        }}
      >
        {ROLE_ORDER.map((r) => {
          const active = r === role;
          if (r === "team") {
            return (
              <div key={r} role="listitem">
                <button
                  type="button"
                  data-autofocus={active ? true : undefined}
                  aria-expanded={teamExpanded}
                  aria-controls="mh-team-picker"
                  onClick={() => setTeamExpanded((v) => !v)}
                  className={`mh-role-row${active ? " is-active" : ""}`}
                  style={rowStyle(active)}
                >
                  <span style={rowNameStyle}>
                    <span style={rowTitleStyle}>
                      {ROLE_LABELS[r]}
                      {active ? <span aria-hidden> ✓</span> : null}
                    </span>
                    <span style={rowScopeStyle}>
                      {ROLE_SCOPE_LINE[r]} · {identityLabelFor(r, teamMemberId)}
                    </span>
                  </span>
                  <span
                    aria-hidden
                    style={{
                      fontSize: 12,
                      color: "var(--text-secondary)",
                      display: "inline-block",
                      transform: teamExpanded ? "rotate(180deg)" : "rotate(0deg)",
                      transition: "transform var(--motion-fast) var(--ease-move)",
                    }}
                  >
                    ▾
                  </span>
                </button>
                <div
                  id="mh-team-picker"
                  style={{
                    display: "grid",
                    gridTemplateRows: teamExpanded ? "1fr" : "0fr",
                    visibility: teamExpanded ? "visible" : "hidden",
                    transition: teamExpanded
                      ? "grid-template-rows var(--motion-base) var(--ease-move), visibility 0s"
                      : "grid-template-rows var(--motion-base) var(--ease-move), visibility 0s linear var(--motion-base)",
                  }}
                >
                  <div style={{ overflow: "hidden", minHeight: 0 }}>
                    <div
                      style={{
                        opacity: teamExpanded ? 1 : 0,
                        transition:
                          "opacity var(--motion-fast) var(--ease-move)",
                        padding: "2px 4px 6px 12px",
                        display: "flex",
                        flexDirection: "column",
                        gap: 2,
                      }}
                    >
                      <p
                        style={{
                          margin: "4px 0 6px",
                          fontSize: 12,
                          color: "var(--text-secondary)",
                        }}
                      >
                        Pick your own name — picking a name switches to Team.
                      </p>
                      {teamMembers.map((m) => {
                        const picked = teamMemberId === m.id && active;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            aria-current={picked ? "true" : undefined}
                            onClick={() => onPickTeamMember(m.id)}
                            className={`mh-role-row${picked ? " is-active" : ""}`}
                            style={{
                              ...rowStyle(false),
                              minHeight: 44,
                              paddingLeft: 10,
                            }}
                          >
                            <span style={rowNameStyle}>
                              <span style={rowTitleStyle}>
                                {m.name} — {m.role}
                                {picked ? (
                                  <span aria-hidden> ✓</span>
                                ) : null}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            );
          }
          return (
            <div key={r} role="listitem">
              <button
                type="button"
                data-autofocus={active ? true : undefined}
                aria-current={active ? "true" : undefined}
                onClick={() => {
                  if (r !== role) onRoleChange(r);
                  else onClose();
                }}
                className={`mh-role-row${active ? " is-active" : ""}`}
                style={rowStyle(active)}
              >
                <span style={rowNameStyle}>
                  <span style={rowTitleStyle}>
                    {ROLE_LABELS[r]}
                    {active ? <span aria-hidden> ✓</span> : null}
                  </span>
                  <span style={rowScopeStyle}>
                    {ROLE_SCOPE_LINE[r]}
                    {r === "client" ? " · SkillUpLemon" : ""}
                    {r === "account_manager" ? " · Priya" : ""}
                  </span>
                </span>
              </button>
            </div>
          );
        })}
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          padding: "10px 10px 4px",
          flex: "0 0 auto",
          borderTop: "1px solid var(--border)",
        }}
      >
        <span aria-hidden />
        <button
          type="button"
          onClick={onClose}
          className="mh-btn"
          style={{ minHeight: 44, minWidth: 44, padding: "6px 16px", fontSize: 13 }}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

// Run12: background/border/hover live in globals (.mh-role-row) — active
// is a soft rose tint with ink text, never a solid maroon block.
const rowStyle = (active: boolean): React.CSSProperties => ({
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
  width: "100%",
  minHeight: 48,
  padding: "9px 12px",
  borderRadius: 10,
  color: "var(--text-primary)",
  fontFamily: "var(--font-sans)",
  fontSize: 14,
  fontWeight: active ? 700 : 500,
  textAlign: "left",
  cursor: "pointer",
});

const rowNameStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 2,
  minWidth: 0,
};

const rowTitleStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  flexWrap: "nowrap",
  whiteSpace: "nowrap",
};

const rowScopeStyle: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 400,
  color: "var(--text-secondary)",
};
