// apps/web/src/components/sections/TeamSection.tsx
// RUN 23 TRACK B (F-B12/B19/B20): picker only until a name is picked
// (discreet change-name after), own heading "Active tasks", craft line
// in empty states only, assign secondary (form primary when open),
// single-open members, reassign behind a per-task toggle, notice above
// the list. R42: status line is scope+demo only; the Support/Finance
// demo-fixture note lives in the staff table block footer.
// TRACK 3 — presentational only. Reads '@/lib/data' (Track 4). No fetching,
// no API calls. Dummy data only.
// RUN 11 BUILD (DESIGN-SYSTEM-RUN11 §4 + SCREEN-E):
// - Workload TABLE (§1.4, max 5 columns: Member | Role | Active |
//   Completed | expand) for Super Admin / Admin / Account Manager — all 8
//   members, counts counted from the tasks array, never hand-written.
//   Member row expand (EC-04): max 5 active tasks + "+N more" count line.
//   Below 768px the Role + Completed columns collapse (§1.4); the role
//   and completed count move into the expanded detail, so nothing is lost.
// - Team role: own-work CARD after picking own name — no hardcoded member
//   (F-309), nothing pre-selected (F-280). No other member's tasks, ever.
// - NO money anywhere on Team, in any form (R-13): no retainer column,
//   no totals, no rupee figure in any rendered output.
// - Client names on Team-role rows are plain text, never links (F-303 /
//   F-308). Staff roles keep the link into the client record.
// - RUN 12: calm ivory/paper workspace, maroon accent/action only, status
//   chips in fixed light-AA sage/brass/rose (no dark-theme assumptions).
// - No DUMMY DATA banner in content (R-16 — the label lives in the
//   sidebar footer chrome only).
// - DS-12: expanded-row state resets on every role switch.
// Member names/roles come from the roster in data.ts — never typed into
// copy here. Client assignments start empty (setup pending): no member is
// assumed assigned to any client until the roster says so.
// CALLER FILTER (role === 'team'): the screen shows ONLY the caller's own
// tasks. There is no login in this port, so the caller picks their own name
// from a "Viewing as" selector — NOTHING is pre-selected, and the view is
// never hardcoded to one person. Before a name is picked, no member's
// workload numbers are shown at all. Client accounts do not see internal
// workload in this section.
// Real data shape (from src/lib/data.ts): TeamMember { id, name, role,
// clients }; Task { id, title, clientId, clientName, assignee (person's
// first name), assigneeRole, status 'todo' | 'in_progress' | 'in_review' |
// 'done', dueDate }. Tasks are matched to a member by assignee name.
"use client";

import { Fragment, useEffect, useState } from "react";
import { StatusLine } from "@/components/ui/DemoDataChip";
import { teamMembers, tasks, clients } from "@/lib/data";
import { theme } from "@/lib/theme";
import type { TeamMember, Task } from "@/lib/data";


export type Role =
  | "super_admin"
  | "admin"
  | "team"
  | "client"
  | "account_manager";

// F-327: fonts from theme tokens only — no own literals.
const inter = theme.fonts.ui;

function isDone(status: Task["status"]): boolean {
  return status === "done";
}

/** One task line. Client name is a link for staff roles, plain text for
 * the Team role (F-303/F-308 — a link would open the full client detail,
 * which the Team role cannot open). */
// One status vocabulary across Approvals/Tickets/Team: amber = waiting
// (incl. in review), clay = in progress / changes requested, sage =
// approved/done/resolved, neutral = not started. Red is breach/urgency only.
const STATUS_CHIP: Record<Task["status"], React.CSSProperties> = {
  todo: { background: "var(--surface-raised)", color: "var(--text-secondary)", borderColor: "var(--border-strong)" },
  in_progress: { background: "var(--rose)", color: "var(--clay-deep)", borderColor: "var(--clay-deep)" },
  in_review: { background: "var(--warning-tint)", color: "var(--warning)", borderColor: "var(--warning)" },
  done: { background: "var(--success-tint)", color: "var(--success)", borderColor: "var(--success)" },
};
const STATUS_LABEL: Record<Task["status"], string> = {
  todo: "Todo",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
};

// Honest per-craft queue: what this specialist's work queue will hold.
// No craft surface exists yet, so this names the queue + boundary instead
// of pretending the generic task list is a specialist portal.
const CRAFT_QUEUE: Record<string, string> = {
  "SEO": "SEO queue — keyword, audit and report inputs. No SEO surface is set up yet; assigned tasks appear here.",
  "Graphic Designer": "Design queue — briefs, versions and revision feedback. Upload/version tools are not set up yet; assigned tasks appear here.",
  "Content": "Content queue — drafts, captions and scripts. No draft editor is set up yet; assigned tasks appear here.",
  "Shoot": "Shoot queue — shoot calendar, call times and shot lists. None is set up yet; assigned tasks appear here.",
  "Paid Ads": "Paid Ads queue — campaigns and pacing. No campaign/pacing surface (and no spend figures) is shown here yet; assigned tasks appear here.",
  "Website": "Website queue — sites, pages and change requests. No site surface is set up yet; client website tickets do not reach you here yet.",
  "Branding": "Branding queue — brand assets and guidelines. No asset library is set up yet; assigned tasks appear here.",
  "Account Manager": "Account Manager queue — client assignments and handoffs.",
};

function TaskLine({
  t,
  role,
  onOpenClient,
  action,
}: {
  t: Task;
  role: Role;
  onOpenClient?: (clientId: string) => void;
  action?: React.ReactNode;
}) {
  return (
    <li
      style={{
        padding: "10px 0",
        borderBottom: "1px solid var(--border)",
        display: "flex",
        justifyContent: "space-between",
        alignItems: "flex-start",
        gap: 12,
        flexWrap: "wrap",
      }}
    >
      <span style={{ minWidth: 0 }}>
        <span style={{ fontWeight: 650, color: "var(--text-primary)" }}>{t.title}</span>{" "}
        <span style={{ color: "var(--text-secondary)" }}>
          —{" "}
          {onOpenClient && role !== "team" ? (
            <button
              type="button"
              onClick={() => onOpenClient(t.clientId)}
              aria-label={`Open ${t.clientName}`}
              className="team-client-link"
              style={{
                fontFamily: inter,
                fontSize: 13,
                background: "none",
                border: "none",
                padding: "6px 0",
                minHeight: 44,
                display: "inline-flex",
                alignItems: "center",
                color: "var(--accent)",
                fontWeight: 600,
                cursor: "pointer",
                textDecoration: "underline",
                textUnderlineOffset: 3,
              }}
            >
              {t.clientName}
            </button>
          ) : (
            t.clientName
          )}
          {t.dueDate ? ` · due ${t.dueDate}` : ""}
        </span>
      </span>
      <span
        style={{
          ...STATUS_CHIP[t.status],
          fontSize: 12,
          fontWeight: 650,
          padding: "4px 10px",
          borderRadius: 999,
          border: "1px solid",
          whiteSpace: "nowrap",
        }}
      >
        {STATUS_LABEL[t.status]}
      </span>
      {action ? <span style={{ flex: "1 1 100%" }}>{action}</span> : null}
    </li>
  );
}

export default function TeamSection({
  role,
  viewingAsId: viewingAsIdProp,
  onViewingAsChange,
  onNavigate,
  onOpenClient,
}: {
  role: Role;
  // Optional cross-linking (passed by page.tsx). viewingAsId is lifted so
  // the Team dashboard home and this section share one selection: picking
  // a name in either place picks it in both. When the parent does not
  // control it, the section keeps its own local state. onNavigate powers
  // the empty-state "Back to Dashboard" links; onOpenClient powers the
  // client names inside task lines. Without them those render as plain
  // text, never as dead buttons.
  viewingAsId?: string;
  onViewingAsChange?: (id: string) => void;
  onNavigate?: (section: string) => void;
  onOpenClient?: (clientId: string) => void;
}) {
  // Hooks FIRST, before any early return (role changes must not reorder hooks).
  // No default: the caller must pick their own name. Pre-selecting any
  // member would be the hardcoded-person defect.
  const [localViewingAsId, setLocalViewingAsId] = useState<string>("");
  const viewingAsId = viewingAsIdProp ?? localViewingAsId;
  const setViewingAsId = onViewingAsChange ?? setLocalViewingAsId;
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showAllFor, setShowAllFor] = useState<ReadonlySet<string>>(new Set());
  // Local-state actions only: no backend persistence yet, so results are
  // labelled setup-pending and never claimed saved.
  const [statusOverride, setStatusOverride] = useState<Record<string, Task["status"]>>({});
  const [assigneeOverride, setAssigneeOverride] = useState<Record<string, string>>({});
  const [assignedLocal, setAssignedLocal] = useState<Task[]>([]);
  const [assignFor, setAssignFor] = useState<string | null>(null);
  const [assignTitle, setAssignTitle] = useState("");
  const [assignClientId, setAssignClientId] = useState("");
  const [notice, setNotice] = useState("");
  const [reassignFor, setReassignFor] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  // DS-12: expanded rows reset on every role switch.
  const [prevRole, setPrevRole] = useState(role);
  if (prevRole !== role) {
    setPrevRole(role);
    setExpanded(null);
  }
  // Member deep-link (?member=…): for staff roles the linked member's row
  // expands and highlights; an unknown id gets an explicit notice instead
  // of silently rendering the plain list.
  const linkedMember = viewingAsId
    ? teamMembers.find((m) => m.id === viewingAsId)
    : undefined;
  const invalidMemberLink = Boolean(viewingAsId) && !linkedMember;
  const linkedKey = `${role}:${viewingAsId ?? ""}`;
  const [prevLinkedKey, setPrevLinkedKey] = useState<string | null>(null);
  if (prevLinkedKey !== linkedKey) {
    setPrevLinkedKey(linkedKey);
    if (role !== "team" && role !== "client" && linkedMember) {
      setExpanded(linkedMember.id);
    }
  }
  useEffect(() => {
    if (role === "team" || role === "client" || !linkedMember) return;
    const el = document.getElementById(`team-row-${linkedMember.id}`);
    el?.scrollIntoView({ block: "center" });
  }, [linkedMember, role]);

  const amClients =
    teamMembers.find((m) => m.role === "Account Manager")?.clients ?? [];
  const assignClients =
    role === "account_manager" ? clients.filter((c) => amClients.includes(c.id)) : clients;
  const effectiveTasks = [...assignedLocal, ...tasks].map((t) => ({
    ...t,
    status: statusOverride[t.id] ?? t.status,
    assignee: assigneeOverride[t.id] ?? t.assignee,
  }));
  // AM assignment scope: task lines and counts cover assigned clients only.
  const scopedTasks =
    role === "account_manager"
      ? effectiveTasks.filter((t) => amClients.includes(t.clientId))
      : effectiveTasks;
  const scopedTasksFor = (member: TeamMember) =>
    scopedTasks.filter((t) => t.assignee.trim() === member.name.trim());
  const ownAction = (t: Task) => {
    if (t.status === "todo" || t.status === "in_progress") {
      const next = t.status === "todo" ? "in_progress" : "in_review";
      const label = t.status === "todo" ? "Start" : "Submit for review";
      return (
        <button type="button" onClick={() => { setStatusOverride((prev) => ({ ...prev, [t.id]: next })); setNotice(`“${t.title}” moved to ${next === "in_progress" ? "in progress" : "in review"} in this workspace view — setup pending, not saved yet.`); }}
          style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, minHeight: 44, padding: "9px 16px", borderRadius: 9, border: "1px solid var(--border)", background: "var(--surface-card)", color: "var(--text-primary)", cursor: "pointer" }}>
          {label}
        </button>
      );
    }
    if (t.status === "in_review") return <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>With reviewer — no action for you right now.</span>;
    return null;
  };
  const reassignControl = (t: Task) =>
    t.status === "done" ? null : reassignFor !== t.id ? (
      <button type="button" aria-expanded={false} onClick={() => setReassignFor(t.id)}
        style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, minHeight: 44, padding: "6px 0", background: "none", border: "none", color: "var(--accent)", cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
        Reassign…
      </button>
    ) : (
      <span style={{ display: "inline-flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <label htmlFor={`team-reassign-${t.id}`} style={{ fontSize: 12, fontWeight: 650 }}>Reassign to</label>
        <select id={`team-reassign-${t.id}`} value={t.assignee}
          onChange={(e) => { setAssigneeOverride((prev) => ({ ...prev, [t.id]: e.target.value })); setReassignFor(null); setNotice(`“${t.title}” reassigned to ${e.target.value} in this workspace view — setup pending, not saved yet.`); }}
          style={{ fontFamily: inter, fontSize: 14, minHeight: 44, padding: "9px 12px", borderRadius: 9, border: "1px solid var(--border)", background: "var(--surface-card)", color: "var(--text-primary)" }}>
          {teamMembers.map((m) => <option key={m.id} value={m.name}>{m.name}</option>)}
        </select>
        <button type="button" onClick={() => setReassignFor(null)}
          style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, minHeight: 44, padding: "6px 0", background: "none", border: "none", color: "var(--text-secondary)", cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>Cancel</button>
      </span>
    );
  const isTeam = role === "team";
  const isClient = role === "client";
  const selfMember = isTeam
    ? teamMembers.find((m) => m.id === viewingAsId && m.role !== "Account Manager")
    : undefined;

  const toggleMember = (id: string) =>
    setExpanded((prev) => (prev === id ? null : id));

  // Client accounts never see internal workload: explicit refusal panel,
  // never a silent empty list. No demo note here — internal framing must
  // not leak onto a client view (RP-14 class).
  if (isClient) {
    return (
      <section
        aria-label="Team workload"
        className="team-root"
        style={{
          background: "transparent",
          color: "var(--text-primary)",
          fontFamily: inter,
        }}
      >
        <style>{`.team-root button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; } .team-root button:hover { border-color: var(--accent) !important; }`}</style>
        <div
          role="alert"
          style={{
            background: "var(--surface-raised)",
            border: "1px solid var(--border)",
            borderLeft: "3px solid var(--surface-brand)",
            borderRadius: 8,
            padding: 16,
            fontSize: 14,
            lineHeight: 1.5,
          }}
        >
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 650 }}>Internal team workload is not shown to client accounts.</h2>
          <p style={{ margin: "8px 0 0" }}>
            Your work lives in Dashboard — your invoices, reports and tickets.
          </p>
        </div>
        {onNavigate ? (
          <button
            type="button"
            onClick={() => onNavigate("dashboard")}
            style={{ fontFamily: inter, fontSize: 13, fontWeight: 600, minHeight: 44, padding: "8px 14px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface-card)", color: "var(--text-primary)", cursor: "pointer", marginTop: 12 }}
          >
            ← Back to Dashboard
          </button>
        ) : null}
      </section>
    );
  }

  return (
    <section
      aria-label="Team workload"
      style={{
        background: "transparent",
        color: "var(--text-primary)",
        fontFamily: inter,
      }}
    >
      <style>{`
        @media (max-width: 768px) {
          .team-col-opt { display: none !important; }
          .team-detail-meta { display: block !important; }
        }
        .team-detail-meta { display: none; }
        .team-root button, .team-root select { transition: background-color 150ms ease-out, border-color 150ms ease-out, color 150ms ease-out; }
        .team-root button:focus-visible, .team-root select:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
        .team-root button:hover:not(:disabled) { border-color: var(--accent) !important; }
        .team-root button:active:not(:disabled) { transform: translateY(1px); }
        .team-member-btn:hover { color: var(--accent) !important; }
        .team-client-link:hover { color: var(--surface-brand-hover) !important; text-decoration-thickness: 2px; }
        .team-root tbody > tr:hover { background: var(--surface-raised); }
      `}</style>
      <div className="team-root">
        {/* F-B12/R42 status line: scope + demo only, once — short enough
            that workload evidence stays in the first phone viewport.
            Fixture detail is the table footer below. Run24: shared
            StatusLine is the screen's only demo label. */}
        <div style={{ marginBottom: 12 }}>
        {/* R43 answer-first: active/overdue totals lead for staff;
            demo stated once by the chip. */}
        <StatusLine demo={scopedTasks.some((t) => t.demo?.dataOrigin === "demo_seed") || teamMembers.some((m) => m.demo?.dataOrigin === "demo_seed" && m.clients.length > 0)}>
          {!isTeam && scopedTasks.length > 0
            ? `${scopedTasks.filter((t) => !isDone(t.status)).length} active · ${scopedTasks.filter((t) => !isDone(t.status) && t.dueDate && t.dueDate < new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date())).length} overdue. `
            : null}
          {isTeam
            ? "Your assigned work only — your teammates' tasks are never shown to you."
            : role === "account_manager"
              ? "Tasks for your assigned clients only."
              : "Workload by member."}
          {role === "account_manager" && amClients.length === 0 ? " No clients are assigned to you yet — assignment setup is pending." : null}
          {!isTeam && scopedTasks.length === 0 ? " No tasks assigned yet." : null}
        </StatusLine>
        </div>
        {invalidMemberLink ? (
          <p role="status" style={{ margin: "0 0 12px", fontSize: 13, fontWeight: 600, background: "var(--surface-raised)", border: "1px solid var(--border)", borderRadius: 10, padding: "10px 14px" }}>
            That member link doesn&rsquo;t match anyone on this roster — showing the full team instead.
          </p>
        ) : null}
        {isTeam && (!selfMember || pickerOpen) ? (
          <div
            style={{
              background: "var(--surface-card)",
              border: "1px solid var(--border)",
              borderRadius: 12,
              padding: 16,
              marginBottom: 12,
            }}
          >
            <label htmlFor="team-viewing-as" style={{ display: "block", fontSize: 13, fontWeight: 650, marginBottom: 6 }}>
              Viewing as — pick your own name to see only your tasks
            </label>
            <select
              id="team-viewing-as"
              value={viewingAsId}
              onChange={(e) => { setViewingAsId(e.target.value); if (e.target.value) setPickerOpen(false); }}
              style={{
                fontFamily: inter,
                fontSize: 14,
                minHeight: 44,
                padding: "8px 10px",
                borderRadius: 8,
                border: "1px solid var(--border-strong)",
                background: "var(--surface-card)",
                color: "var(--text-primary)",
                width: "100%",
                maxWidth: 320,
              }}
            >
              <option value="">— Choose your name —</option>
              {teamMembers.filter((m) => m.role !== "Account Manager").map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} — {m.role}
                </option>
              ))}
            </select>
            {!selfMember ? (
              <p style={{ margin: "8px 0 0", color: "var(--text-secondary)", fontSize: 13 }}>
                No name picked yet, so no workload is shown. Your teammates&rsquo;
                tasks are never shown to you.
              </p>
            ) : null}
          </div>
        ) : null}
        {isTeam && selfMember && !pickerOpen ? (
          <p style={{ margin: "0 0 12px" }}>
            <button type="button" onClick={() => setPickerOpen(true)}
              style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, minHeight: 44, padding: "6px 0", background: "none", border: "none", color: "var(--accent)", cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
              Pick a different name
            </button>
          </p>
        ) : null}
        {notice ? (
          <p role="status" style={{ margin: "0 0 12px", fontSize: 13, fontWeight: 600, background: "#EEF0E6", border: "1px solid var(--border)", borderRadius: 10, padding: "10px 14px" }}>{notice}</p>
        ) : null}

        {isTeam && !selfMember ? (
          <div style={{ background: "var(--surface-raised)", border: "1px dashed var(--border-strong)", borderRadius: 12, padding: 20 }}>
            <p style={{ color: "var(--text-secondary)", marginTop: 0 }}>
              Pick your name above to see your workload.
            </p>
            {/* L-16/TM-02: the pre-pick empty state is no longer a dead
                end in-screen — the Dashboard is one tap away. */}
            {onNavigate ? (
              <button
                type="button"
                onClick={() => onNavigate("dashboard")}
                style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, minHeight: 44, padding: "8px 14px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface-card)", color: "var(--text-primary)", cursor: "pointer" }}
              >
                ← Back to Dashboard
              </button>
            ) : null}
          </div>
        ) : isTeam && selfMember ? (
          /* ---- TEAM ROLE: one calm own-work card ---- */
          <article
            style={{
              background: "var(--surface-card)",
              border: "1px solid var(--border)",
              borderRadius: 12,
              padding: 16,
            }}
          >
            <h3 style={{ margin: 0, fontSize: theme.type.section.size, fontWeight: 650 }}>Active tasks</h3>
            {(() => {
              const mine = effectiveTasks.filter((t) => t.assignee.trim() === selfMember.name.trim());
              const active = mine.filter((t) => !isDone(t.status));
              const done = mine.filter((t) => isDone(t.status));
              return (
                <>
                  {mine.length > 0 ? (
                  <p style={{ margin: "8px 0 0", display: "flex", gap: 6, flexWrap: "wrap", fontSize: 13 }}>
                    <span style={{ background: "var(--surface-raised)", border: "1px solid var(--border)", borderRadius: 999, padding: "4px 12px" }}>Active · <strong style={{ fontVariantNumeric: "tabular-nums" }}>{active.length}</strong></span>
                    <span style={{ background: "#EEF0E6", border: "1px solid var(--border)", borderRadius: 999, padding: "4px 12px" }}>Completed · <strong style={{ fontVariantNumeric: "tabular-nums" }}>{done.length}</strong></span>
                  </p>
                  ) : null}
                  {active.length === 0 ? (
                    <p style={{ margin: "8px 0 0", color: "var(--text-secondary)", fontSize: 13 }}>
                      No active tasks. {CRAFT_QUEUE[selfMember.role] ?? "Your assigned tasks appear here."}
                      {selfMember.clients.length === 0
                        ? " No clients assigned yet — assignment setup is pending."
                        : null}
                    </p>
                  ) : (
                    <>
                      <ul style={{ margin: "8px 0 0", padding: 0, listStyle: "none", fontSize: 13 }}>
                        {(showAllFor.has(selfMember.id) ? active : active.slice(0, 5)).map((t) => (
                          <TaskLine key={t.id} t={t} role={role} onOpenClient={onOpenClient} action={ownAction(t)} />
                        ))}
                      </ul>
                      {active.length > 5 ? (
                        <button type="button" aria-expanded={showAllFor.has(selfMember.id)}
                          onClick={() => setShowAllFor((prev) => { const n = new Set(prev); if (n.has(selfMember.id)) n.delete(selfMember.id); else n.add(selfMember.id); return n; })}
                          style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, minHeight: 44, padding: "9px 0", background: "none", border: "none", color: "var(--accent)", cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
                          {showAllFor.has(selfMember.id) ? "Show fewer tasks" : `Show all ${active.length} tasks`}
                        </button>
                      ) : null}
                    </>
                  )}
                </>
              );
            })()}
          </article>
        ) : teamMembers.length === 0 ? (
          <div style={{ background: "var(--surface-raised)", border: "1px dashed var(--border-strong)", borderRadius: 12, padding: 20 }}>
            <p style={{ color: "var(--text-secondary)", marginTop: 0 }}>
              No team members yet.
            </p>
            {onNavigate ? (
              <button
                type="button"
                onClick={() => onNavigate("dashboard")}
                style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, minHeight: 44, padding: "8px 14px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface-card)", color: "var(--text-primary)", cursor: "pointer" }}
              >
                ← Back to Dashboard
              </button>
            ) : null}
          </div>
        ) : (
          /* ---- STAFF ROLES: workload table, all 8 members ---- */
          <>
          <div style={{ overflowX: "auto", background: "var(--surface-card)", border: "1px solid var(--border)", borderRadius: 12, padding: "4px 14px" }} tabIndex={0} role="region" aria-label="Scrollable team table">
            <table className="mh-card-table" style={{ width: "100%", minWidth: 340, borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: "left", background: "var(--surface-sunken)", borderBottom: "1px solid var(--border)" }}>
                  <th scope="col" style={{ padding: "10px 8px 10px 12px", fontSize: 11, fontWeight: 500, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--text-secondary)" }}>Member</th>
                  <th scope="col" className="team-col-opt" style={{ padding: "10px 8px", fontSize: 11, fontWeight: 500, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--text-secondary)" }}>Role</th>
                  {scopedTasks.length > 0 ? (<>
                  <th scope="col" style={{ padding: "10px 8px", textAlign: "right", fontSize: 11, fontWeight: 500, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--text-secondary)" }}>Active</th>
                  <th scope="col" style={{ padding: "10px 8px", textAlign: "right", fontSize: 11, fontWeight: 500, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--text-secondary)" }}>Overdue</th>
                  <th scope="col" className="team-col-opt" style={{ padding: "10px 8px", textAlign: "right", fontSize: 11, fontWeight: 500, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--text-secondary)" }}>Completed</th>
                  </>) : (
                  <th scope="col" style={{ padding: "10px 8px", fontSize: 11, fontWeight: 500, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--text-secondary)" }}>Queue</th>
                  )}
                  <th scope="col" style={{ padding: "10px 12px 10px 8px", width: 32 }} ><span className="sr-only">Expand</span></th>
                </tr>
              </thead>
              <tbody>
                {teamMembers.map((m) => {
                  const mine = scopedTasksFor(m);
                  const active = mine.filter((t) => !isDone(t.status));
                  const done = mine.filter((t) => isDone(t.status));
                  const overdue = active.filter((t) => t.dueDate && t.dueDate < new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date())).length;
                  const isOpen = expanded === m.id;
                  return (
                    <Fragment key={m.id}>
                      <tr id={`team-row-${m.id}`} onClick={() => toggleMember(m.id)} style={{ borderBottom: "1px solid var(--border)", cursor: "pointer", background: linkedMember?.id === m.id ? "var(--surface-raised)" : undefined, boxShadow: linkedMember?.id === m.id ? "inset 3px 0 0 var(--surface-brand)" : undefined }}>
                        <td style={{ padding: "12px 8px 12px 0" }}>
                          <button
                            type="button"
                            className="team-member-btn"
                            onClick={(e) => { e.stopPropagation(); toggleMember(m.id); }}
                            aria-expanded={isOpen}
                            aria-label={`${isOpen ? "Hide" : "Show"} ${m.name} workload`}
                            aria-controls={`team-detail-${m.id}`}
                            style={{
                              fontFamily: inter,
                              fontSize: 13,
                              fontWeight: 650,
                              background: "none",
                              border: "none",
                              padding: "6px 0",
                              width: "100%",
                              color: "var(--text-primary)",
                              cursor: "pointer",
                              textAlign: "left",
                              minHeight: 44,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 6,
                            }}
                          >
                            <span
                              aria-hidden="true"
                              style={{
                                display: "inline-block",
                                transition: "transform 200ms cubic-bezier(0.2,0,0,1)",
                                transform: isOpen ? "rotate(90deg)" : "rotate(0deg)",
                              }}
                            >
                              ▸
                            </span>
                            {m.name}
                          </button>
                        </td>
                        <td data-label="Role" className="team-col-opt" style={{ padding: "8px 12px", color: "var(--text-secondary)" }}>{m.role}</td>
                        {scopedTasks.length > 0 ? (<>
                        <td data-label="Active" style={{ padding: "8px 12px", textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 700 }}>{active.length}</td>
                        <td data-label="Overdue" style={{ padding: "8px 12px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{overdue}</td>
                        <td data-label="Completed" className="team-col-opt" style={{ padding: "8px 12px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{done.length}</td>
                        </>) : (
                        <td style={{ padding: 12, color: "var(--text-secondary)" }}>No tasks yet</td>
                        )}
                        <td style={{ padding: "12px 0 12px 8px" }} aria-hidden="true" />
                      </tr>
                      <tr style={{ borderBottom: "1px solid var(--border)" }}>
                        <td colSpan={6} style={{ padding: 0 }}>
                          <div
                            id={`team-detail-${m.id}`}
                            style={{
                              display: "grid",
                              gridTemplateRows: isOpen ? "1fr" : "0fr",
                              transition: "grid-template-rows 200ms ease-out",
                            }}
                          >
                            <div inert={!isOpen ? true : undefined} style={{ overflow: "hidden", opacity: isOpen ? 1 : 0, visibility: isOpen ? "visible" : "hidden", transition: "opacity 150ms ease-out" }}>
                              <div style={{ padding: "4px 12px 12px" }}>
                                {/* Below 768px the Role + Completed columns
                                    collapse (§1.4) — they move here, into the
                                    expanded detail, so nothing is lost. */}
                                <p className="team-detail-meta" style={{ margin: "8px 0 0", fontSize: 13, color: "var(--text-secondary)" }}>
                                  {m.role}{scopedTasks.length > 0 ? ` · Completed: ${done.length}` : ""}
                                </p>
                                <div style={{ marginTop: 10 }}>
                                  <button type="button" aria-expanded={assignFor === m.id}
                                    onClick={() => { setAssignFor(assignFor === m.id ? null : m.id); setAssignTitle(""); }}
                                    style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, minHeight: 44, padding: "9px 16px", borderRadius: 9, border: "1px solid var(--border)", background: "var(--surface-card)", color: "var(--text-primary)", cursor: "pointer" }}>
                                    Assign task to {m.name}
                                  </button>
                                  {assignFor === m.id && assignClients.length === 0 ? (
                                    <div style={{ marginTop: 12 }}>
                                      <p style={{ margin: "0 0 12px", fontSize: 13, color: "var(--text-secondary)" }}>
                                        No clients assigned yet — a task can be assigned here once assignment setup is complete.
                                      </p>
                                      <button type="button" onClick={() => setAssignFor(null)}
                                        style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, minHeight: 44, padding: "9px 16px", borderRadius: 9, border: "1px solid var(--border)", background: "var(--surface-card)", color: "var(--text-primary)", cursor: "pointer" }}>Close</button>
                                    </div>
                                  ) : assignFor === m.id ? (
                                    <form style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); const client = assignClients.find((c) => c.id === (assignClientId || assignClients[0]?.id)); if (!client || !assignTitle.trim()) return; setAssignedLocal((prev) => [{ id: `TASK-LOCAL-${prev.length + 1}`, title: assignTitle.trim(), clientId: client.id, clientName: client.name, assignee: m.name, assigneeRole: m.role, status: "todo", dueDate: "" }, ...prev]); setAssignFor(null); setAssignTitle(""); setNotice(`Task assigned to ${m.name} in this workspace view — setup pending, not saved yet.`); }}>
                                      <label htmlFor={`team-assign-client-${m.id}`} style={{ display: "block", fontSize: 12, fontWeight: 650, marginBottom: 6 }}>Client</label>
                                      <select id={`team-assign-client-${m.id}`} value={assignClientId || assignClients[0]?.id || ""} onChange={(e) => setAssignClientId(e.target.value)}
                                        style={{ fontFamily: inter, fontSize: 14, minHeight: 44, width: "100%", maxWidth: 360, padding: "9px 12px", borderRadius: 9, border: "1px solid var(--border)", background: "var(--surface-card)", color: "var(--text-primary)", marginBottom: 12 }}>
                                        {assignClients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                                      </select>
                                      <label htmlFor={`team-assign-title-${m.id}`} style={{ display: "block", fontSize: 12, fontWeight: 650, marginBottom: 6 }}>Task (required)</label>
                                      <input id={`team-assign-title-${m.id}`} type="text" value={assignTitle} onChange={(e) => setAssignTitle(e.target.value)}
                                        style={{ fontFamily: inter, fontSize: 14, minHeight: 44, width: "100%", padding: "9px 12px", borderRadius: 9, border: "1px solid var(--border)", background: "var(--surface-card)", color: "var(--text-primary)" }} />
                                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
                                        <button type="submit" disabled={!assignTitle.trim() || assignClients.length === 0}
                                          style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, minHeight: 44, padding: "9px 16px", borderRadius: 9, border: "1px solid var(--border)", background: assignTitle.trim() ? "var(--surface-brand)" : "var(--surface-sunken)", color: assignTitle.trim() ? "var(--surface-page)" : "var(--text-secondary)", cursor: assignTitle.trim() ? "pointer" : "not-allowed" }}>
                                          Add task
                                        </button>
                                        <button type="button" onClick={() => setAssignFor(null)}
                                          style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, minHeight: 44, padding: "9px 16px", borderRadius: 9, border: "1px solid var(--border)", background: "var(--surface-card)", color: "var(--text-primary)", cursor: "pointer" }}>Cancel</button>
                                      </div>
                                      {!assignTitle.trim() ? <p style={{ margin: "8px 0 0", fontSize: 12, color: "var(--text-secondary)" }}>Add a task title first — a task without one cannot be assigned.</p> : null}
                                    </form>
                                  ) : null}
                                </div>
                                {active.length === 0 ? (
                                  <p style={{ margin: "8px 0 0", color: "var(--text-secondary)", fontSize: 13 }}>
                                    No active tasks. {CRAFT_QUEUE[m.role] ?? "Assigned tasks appear here."}
                                    {m.clients.length === 0
                                      ? " No clients assigned yet — assignment setup is pending."
                                      : null}
                                  </p>
                                ) : (
                                  <>
                                    <ul style={{ margin: "8px 0 0", padding: 0, listStyle: "none", fontSize: 13 }}>
                                      {(showAllFor.has(m.id) ? active : active.slice(0, 5)).map((t) => (
                                        <TaskLine key={t.id} t={t} role={role} onOpenClient={onOpenClient} action={reassignControl(t)} />
                                      ))}
                                    </ul>
                                    {active.length > 5 ? (
                                      <button type="button" aria-expanded={showAllFor.has(m.id)}
                                        onClick={() => setShowAllFor((prev) => { const n = new Set(prev); if (n.has(m.id)) n.delete(m.id); else n.add(m.id); return n; })}
                                        style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, minHeight: 44, padding: "9px 0", background: "none", border: "none", color: "var(--accent)", cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
                                        {showAllFor.has(m.id) ? "Show fewer tasks" : `Show all ${active.length} tasks`}
                                      </button>
                                    ) : null}
                                  </>
                                )}
                              </div>
                            </div>
                          </div>
                        </td>
                      </tr>
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          {/* R42 footnote: fixture honesty demoted from the status line
              to the table block footer — Answer -> Evidence -> footnote. */}
          <p style={{ margin: "10px 2px 0", fontSize: 13, lineHeight: 1.55, color: "var(--text-secondary)" }}>
            Support here is a demo fixture only — no real Support or Finance member is on this roster yet; unassigned ticket triage stays with Admin / the Account Manager, and billing stays with the Super Admin.
          </p>
          </>
        )}
      </div>
    </section>
  );
}
