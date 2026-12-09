// apps/web/src/components/sections/ApprovalsSection.tsx
// RUN 23 TRACK B (F-B01/B06/B09/B10/B19/B20/B21): evidence slot before
// decision (honest preview-not-connected), status line + toolbar chips
// (no count cards/strips/column or group heads), single-open rows,
// notice directly above the list, publish disabled setup-pending (no
// fake published state), initialApprovalId auto-expand, no AM-contact
// block on this queue screen (contact route is Tickets/Home).
// RUN 12 VISUAL POLISH (Worker D) on the Run 11 build: light ivory/paper
// workspace for all roles, maroon accent-only, red urgency-only. Logic,
// role visibility and copy preserved.
// RUN 11 BUILD (Team C) — per SCREEN-C-APPROVALS-TICKETS.md §1.3 and
// DESIGN-SYSTEM-RUN11.md §1.3 (EC-02 row expand), §1.4 (table system),
// §1.5 (empty state), §2.3 (status vocabulary, one-red rule), §3 (R-07,
// R-08, R-13, R-14). Presentational only. Reads '@/lib/data'. No fetching,
// no API calls, no real auth. Dummy data only.
//
// VERSION LOCK: each item shows its version (vN, supersedes vN-1 when
// vN > 1). Only the APPROVED version can be published. Approver must differ
// from maker — self-approval is blocked in the UI (publish disabled +
// reason shown). The seed guarantees approver !== maker; the guard stays as
// defence, not as a claim about the seed.
//
// RUN 11 CHANGES vs run10:
// - Queue is a table (max 5 columns: title -> client -> figure -> state ->
//   expand), sorted waiting-first, longest-waiting first; then approved;
//   then changes-requested (AT-08). The old seed-order card list is gone.
// - Counts are clickable filters (AT-07); the active filter is marked and
//   clearable. "Published" count REMOVED (AT-01): no 'published' status
//   exists in the seed, so a Published card would be a hardcoded literal.
//   It returns only when the seed gains a published status.
// - Row expand is EC-02: the whole row is a real <button>, aria-expanded +
//   aria-controls, grid-rows 0fr -> 1fr 200ms, independent per row, never
//   accordion; expand state resets on role switch. Detail holds owner
//   (staff only), version-lock line, next step, the one action, and
//   cross-links (AT-10).
// - Approve / Publish stay DISABLED for every role (L-03): no decision is
//   recorded anywhere, so no button may look live. The reason is now VISIBLE
//   TEXT under the button, not only a hover title (AT-03 weakness — a title
//   tooltip is invisible on touch and to keyboard users).
// - "Needs a decision" strip above the counts, derived from the filtered
//   list; hidden when zero waiting.
// - Team refusal: primary button goes where the copy points — "Open my
//   tasks in Team" (AT-12) — plus secondary "Back to Dashboard".
// - Empty state per §1.5: calm line + next step + disabled action with an
//   honest label; the block never renders as a blank gap (DS-13).
// - ONE red accent in content: the longest-waiting row's waiting figure
//   (urgency red on paper). If nothing is waiting, no red is spent.
//   (The DUMMY DATA banner's red edge is pre-existing demo chrome, shared
//   by every section — it is not the content accent.)
// - Client rows: title / version / status ONLY — never the internal
//   filename (F-325), no maker/approver chips, no internal names, no other
//   client (F-304 / R-14). The client column and the people line are
//   removed, not hidden, for the client role.
// - No money on this screen in any form; no rupee string in this file (R-13).
// - Cross-links are checked against canViewSection(role, section) at render
//   (R-08): the Report link renders only for roles that can see Reports and
//   only on the one approval whose deliverable IS a report (APR-6, the
//   November report). No approval links to a ticket or a maker task — the
//   seed carries no such mapping, so no such link is invented (AT-10 gap,
//   seed work owed, not papered over here).
// - There is deliberately NO reject / request-changes button: "changes
//   requested" exists only as a seeded status, and a reject button that
//   recorded nothing would be the same dishonest button in reverse (AT-04
//   is real-build work: mandatory note + transition).
// - No asset preview, no version history view, no requested date: the seed
//   has no such fields (AT-02/AT-05/AT-06). Nothing is invented here.
import { useState } from "react";
import { StatusLine } from "@/components/ui/DemoDataChip";
import { StickyToolbar } from "@/components/ui/ListPrimitives";
import { ApprovalEvidence } from "@/components/ui/ApprovalEvidence";
import type { ReactNode } from "react";
import { approvals, reports, teamMembers, DEMO_CLIENT_ID, urgencyText, urgencyTint } from "@/lib/data";
import { canViewSection } from "@/lib/roles";
import { DEMO_IDS } from "@/components/shell/Sidebar";
import { theme } from "@/lib/theme";
import type { Approval } from "@/lib/data";


export type Role =
  | "super_admin"
  | "admin"
  | "team"
  | "client"
  | "account_manager";

type ApprovalStatus = Approval["status"];
type Filter = "all" | "waiting" | "approved" | "changes_requested";

const inter = theme.fonts.ui;

// RUN 12 visual polish: one calm light workspace for every role (founder
// override of the dark-maroon staff canvas). Semantic vars only, with the
// locked Run 12 palette as fallback: ivory page, paper cards, raised/sunken
// warm neutrals, ink text, maroon as accent/action only, red urgency only.
// Role visibility is unchanged — only the surface changed.
function palette() {
  return {
    page: "var(--surface-page)",
    card: "var(--surface-card)",
    card2: "var(--surface-raised)",
    sunken: "var(--surface-sunken)",
    border: "var(--border)",
    borderStrong: "var(--border-strong)",
    hairline: "var(--border)",
    text: "var(--text-primary)",
    heading: "var(--text-primary)",
    secondary: "var(--text-secondary)",
    muted: "var(--text-muted)",
    faint: "var(--text-muted)",
    accent: "var(--surface-brand)",
    accentHover: "var(--surface-brand-hover)",
    onAccent: "var(--text-on-brand)",
    success: "var(--success)",
    successTint: "var(--success-tint)",
    warning: "var(--warning)",
    warningTint: "var(--warning-tint)",
    info: "var(--clay-deep)",
    infoTint: "var(--rose)",
    danger: urgencyText, // R31-B demo-calm
    dangerTint: urgencyTint,
    redText: urgencyText,
    light: true,
  };
}

const STATUS_LABEL: Record<ApprovalStatus, string> = {
  waiting: "Waiting for review",
  approved: "Approved",
  changes_requested: "Changes requested",
};

const FILTER_LABEL: Record<Exclude<Filter, "all">, string> = {
  waiting: "Waiting",
  approved: "Approved",
  changes_requested: "Changes requested",
};

/** Small inline SVG icons (Lucide path data, 1.5px stroke, outline only).
 * No icon package is installed in this repo; these are the Lucide paths,
 * drawn inline so status pills stay icon + word + colour, never colour-only
 * (DESIGN-SYSTEM-RUN11 §2.3). Zero emoji anywhere. */
function StatusIcon({ name }: { name: "clock" | "check" | "undo" | "chevron" }) {
  const paths: Record<string, ReactNode> = {
    clock: (
      <>
        <circle cx="12" cy="12" r="10" />
        <polyline points="12 6 12 12 16 14" />
      </>
    ),
    check: <polyline points="20 6 9 17 4 12" />,
    undo: (
      <>
        <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
        <path d="M3 3v5h5" />
      </>
    ),
    chevron: <path d="m6 9 6 6 6-6" />,
  };
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flexShrink: 0, verticalAlign: "-2px" }}
    >
      {paths[name]}
    </svg>
  );
}

function statusPill(status: ApprovalStatus, P: ReturnType<typeof palette>) {
  if (status === "approved") {
    return { color: P.success, icon: "check" as const, border: P.success, bg: P.successTint };
  }
  if (status === "changes_requested") {
    return { color: P.info, icon: "undo" as const, border: P.info, bg: P.infoTint };
  }
  return { color: P.warning, icon: "clock" as const, border: P.warning, bg: P.warningTint };
}

const SORT_RANK: Record<ApprovalStatus, number> = {
  waiting: 0,
  approved: 1,
  changes_requested: 2,
};

/** Triage order (AT-08): waiting first, longest-waiting first; then
 * approved; then changes-requested. */
function sortApprovals(list: Approval[]): Approval[] {
  return [...list].sort((a, b) => {
    const r = SORT_RANK[a.status] - SORT_RANK[b.status];
    if (r !== 0) return r;
    if (a.status === "waiting" && b.status === "waiting") {
      return b.waitingHours - a.waitingHours;
    }
    return a.id.localeCompare(b.id);
  });
}

export default function ApprovalsSection({
  role,
  onOpenClient,
  onNavigate,
  onOpenReport,
  initialApprovalId,
}: {
  role: Role;
  // Optional cross-link (passed by page.tsx): the client name opens that
  // client's detail. Without it the name renders as plain text.
  onOpenClient?: (clientId: string) => void;
  // Optional back-link for the refusal panel (passed by page.tsx).
  onNavigate?: (section: string) => void;
  // Exact-object cross-link: opens that report's detail in Reports
  // (page.tsx handleReportChange), never the Reports list door.
  onOpenReport?: (reportId: string) => void;
  // Exact-object landing: when page.tsx passes the validated approval id
  // (?approval=), that row auto-expands. Optional until page.tsx wires it.
  initialApprovalId?: string | null;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  // Local-state decisions only: no backend persistence exists yet, so every
  // result is labelled setup-pending in the UI and never claimed saved/live.
  const [statusOverride, setStatusOverride] = useState<Record<string, ApprovalStatus>>({});
  const [changeNotes, setChangeNotes] = useState<Record<string, string>>({});
  const [changeDraftFor, setChangeDraftFor] = useState<string | null>(null);
  const [changeDraft, setChangeDraft] = useState("");
  const [notice, setNotice] = useState("");
  const [seenInitialId, setSeenInitialId] = useState<string | null>(null);

  // Per-role surface (F-314): the palette is computed before the Team
  // refusal return so no render path uses the dark staff surface for a
  // client. Roomy client density (DS §2.4): 20px section padding, 14px body.
  const P = palette();
  const isClient = role === "client";
  const body = isClient ? 14 : 13;

  // Expansion + filter are per-role state: a role switch is a room change,
  // so the new room renders in its default state (DS-12).
  const [prevRole, setPrevRole] = useState(role);
  if (prevRole !== role) {
    setPrevRole(role);
    setExpanded(null);
    setFilter("all");
    setSearch("");
  }

  // RUN 10 (D-RS-04) — the Team role never opens approvals: deliverables
  // are reviewed by the Account Manager, not by their makers. A refusal
  // panel, never a silent empty list.
  if (role === "team") {
    return (
      <section
        data-theme="light"
        className="appr-section"
        aria-label="Approvals queue"
        style={{ background: "transparent", color: P.text, fontFamily: inter }}
      >
        {/* R-16 / DS-D-10: no DUMMY DATA banner in content — the label lives
            in the sidebar footer only. */}
        <style>{`
          .appr-section button { transition: background-color 150ms ease-out, border-color 150ms ease-out, transform 150ms ease-out; }
          .appr-section button:focus-visible { outline: 2px solid ${P.accent}; outline-offset: 2px; }
          .appr-primary:hover { background: ${P.accentHover} !important; border-color: ${P.accentHover} !important; }
          .appr-primary:active, .appr-secondary:active { transform: translateY(1px); }
          .appr-secondary:hover { background: ${P.card2} !important; border-color: ${P.borderStrong} !important; }

        `}</style>
        <div
          role="alert"
          style={{ background: P.card, border: `1px solid ${P.hairline}`, borderLeft: `3px solid ${P.accent}`, borderRadius: 12, padding: 18, fontSize: body, lineHeight: 1.5 }}
        >
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 650 }}>Approvals are not shown to team accounts.</h2>
          <p style={{ margin: "8px 0 0" }}>
            Your deliverables are reviewed by the Account Manager. Approval
            outcomes and change notes are not shown back to makers yet —
            that feedback loop is setup pending, so check your task list in
            Dashboard → Team and ask the Account Manager for the outcome.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
          {onNavigate ? (
            <button
              type="button"
              onClick={() => onNavigate("team")}
              className="appr-secondary"
              style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "9px 16px", minHeight: 44, borderRadius: 9, border: `1px solid ${P.border}`, background: P.card, color: P.text, cursor: "pointer" }}
            >
              Go to my tasks
            </button>
          ) : null}
          {onNavigate ? (
            <button
              type="button"
              onClick={() => onNavigate("dashboard")}
              className="appr-secondary"
              style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "9px 16px", minHeight: 44, borderRadius: 9, border: `1px solid ${P.border}`, background: P.card, color: P.text, cursor: "pointer" }}
            >
              ← Back to Dashboard
            </button>
          ) : null}
        </div>
      </section>
    );
  }

  // NOTE (run9, L-03): there is no `canApprove` in this port. The real
  // build grants Approve to Super Admin / Admin / Account Manager, but
  // here EVERY button is disabled for every role — no decision is recorded
  // anywhere, so no role may see an enabled button.
  // F-267: filter FIRST, then count. A client must never see another
  // client's deliverables, filenames, makers or approvers — counts included.
  // RUN 10 (D-RS-10): the Account Manager sees assigned clients only.
  const amClients =
    teamMembers.find((m) => m.id === DEMO_IDS.accountManagerId)?.clients ?? [];
  const scopedApprovals =
    role === "client"
      ? approvals.filter((a) => a.clientId === DEMO_CLIENT_ID)
      : role === "account_manager"
        ? approvals.filter((a) => amClients.includes(a.clientId))
        : approvals;
  const visibleApprovals = scopedApprovals.map((a) =>
    statusOverride[a.id] ? { ...a, status: statusOverride[a.id] } : a,
  );
  const waitingList = visibleApprovals.filter((a) => a.status === "waiting");
  const waiting = waitingList.length;
  const approved = visibleApprovals.filter((a) => a.status === "approved").length;
  const changes = visibleApprovals.filter((a) => a.status === "changes_requested").length;
  // Longest-waiting item — the screen's one red accent goes on this row's
  // waiting figure, and only this row. Nothing waiting = no red spent.
  const longestWait =
    waitingList.length > 0
      ? waitingList.reduce((m, a) => (a.waitingHours > m.waitingHours ? a : m))
      : null;

  const counts: { key: Exclude<Filter, "all">; label: string; n: number }[] = [
    { key: "waiting", label: "Waiting", n: waiting },
    { key: "approved", label: "Approved", n: approved },
    { key: "changes_requested", label: "Changes requested", n: changes },
  ];

  const statusFiltered =
    filter === "all"
      ? visibleApprovals
      : visibleApprovals.filter((a) => a.status === filter);
  const filtered = isClient || !search.trim()
    ? statusFiltered
    : statusFiltered.filter((a) =>
        `${a.title} ${a.clientName}`.toLowerCase().includes(search.trim().toLowerCase()),
      );
  // Narrowed once here so FILTER_LABEL is never indexed with "all".
  const activeFilter: Exclude<Filter, "all"> | null =
    filter === "all" ? null : filter;
  const rows = sortApprovals(filtered);

  // Exact-object landing: a validated initialApprovalId expands its row
  // and clears filters that would hide it. Unknown/out-of-scope ids are
  // ignored (page.tsx validates scope before passing).
  if (initialApprovalId && initialApprovalId !== seenInitialId) {
    setSeenInitialId(initialApprovalId);
    if (scopedApprovals.some((a) => a.id === initialApprovalId)) {
      setExpanded(initialApprovalId);
      setFilter("all");
      setSearch("");
    }
  }
  const noticeBlock = notice ? (
    <p role="status" style={{ margin: "0 0 12px", fontSize: 13, fontWeight: 600, color: P.heading, background: P.successTint, border: `1px solid ${P.hairline}`, borderRadius: 10, padding: "10px 14px" }}>{notice}</p>
  ) : null;

  // Single-open accordion (F-B19): two expanded rows would show two
  // maroon decision primaries at once.
  const toggle = (id: string) =>
    setExpanded((prev) => (prev === id ? null : id));

  const hasAny = visibleApprovals.length > 0;
  const amUnassigned = role === "account_manager" && amClients.length === 0;
  const emptyLine = amUnassigned
    ? "No clients assigned yet."
    : "No approvals yet.";
  const emptyNext = amUnassigned
    ? "Approvals appear here once clients are assigned to you — assignment setup is pending."
    : isClient
      ? "Your deliverables will appear here once the agency submits them."
      : "No deliverables have been submitted yet. New deliverables appear here when a maker submits them.";

  return (
    <section
      data-theme="light"
      className="appr-section"
      aria-label="Approvals queue"
      style={{ background: "transparent", color: P.text, fontFamily: inter }}
    >
      <style>{`
        /* R42: StickyToolbar sticks under the 56px shell topbar.
           --mh-topbar-height is never set globally, so scope it here;
           without it the toolbar slides under the topbar (z 5 < 45). */
        .appr-section { --mh-topbar-height: 56px; }
        .appr-section .mh-sticky-toolbar { margin-bottom: 12px; }
        @media (max-width: 767px) {
          .appr-search-wrap { flex-basis: 100% !important; max-width: none !important; }
          .appr-chip-row { flex-wrap: wrap !important; overflow-x: visible; max-width: 100%; padding-bottom: 2px; }
          .appr-chip { flex: 0 0 auto; }
          .appr-row-btn { gap: 6px !important; padding: 12px !important; align-items: start !important; }
          .appr-meta { white-space: normal !important; overflow: visible !important; text-overflow: clip !important; line-height: 1.45; }
          .appr-title { white-space: normal !important; overflow: visible !important; text-overflow: clip !important; font-size: 14px !important; line-height: 1.35; }
          .appr-row-btn { grid-template-columns: minmax(0, 1fr) 28px !important; }
          .appr-pill { grid-column: 1; justify-self: start; width: max-content; max-width: 100% !important; font-size: 11px !important; padding: 3px 8px !important; white-space: nowrap !important; text-align: center; }
          .appr-chev { grid-column: 2; grid-row: 1; }
          .appr-detail-body { padding: 2px 12px 14px !important; }
          .appr-actions > button { flex: 1 1 100% !important; }
        }
        .appr-root button, .appr-section button { transition: background-color 150ms ease-out, border-color 150ms ease-out, color 150ms ease-out, box-shadow 150ms ease-out, transform 150ms ease-out; }
        .appr-root button:focus-visible, .appr-section button:focus-visible { outline: 2px solid ${P.accent}; outline-offset: 2px; }
        .appr-row-btn:focus-visible { outline-offset: -2px; }
        .appr-row-btn[aria-expanded="true"] .appr-chev { transform: rotate(180deg); color: ${P.accent}; }
        .appr-detail { display: grid; grid-template-rows: 0fr; transition: grid-template-rows 200ms ease-out; }
        .appr-detail[data-open="true"] { grid-template-rows: 1fr; }
        .appr-detail-inner { overflow: hidden; opacity: 0; visibility: hidden; transition: opacity 150ms ease-out, visibility 0s linear 150ms; }
        .appr-detail[data-open="true"] .appr-detail-inner { opacity: 1; visibility: visible; transition: opacity 150ms ease-out; }
        .appr-chev { transition: transform 200ms ease-out, color 150ms ease-out; }
        .appr-row-btn:hover { background: color-mix(in srgb, ${P.card2} 48%, ${P.card}); }
        .appr-row-btn[aria-expanded="true"] { background: color-mix(in srgb, ${P.card2} 38%, ${P.card}); }
        .appr-row-btn:active { background: color-mix(in srgb, ${P.sunken} 55%, ${P.card}); }
        .appr-chip:hover { background: color-mix(in srgb, ${P.card2} 55%, ${P.card}) !important; border-color: ${P.borderStrong} !important; transform: translateY(-1px); }
        .appr-chip:active { transform: translateY(0); background: ${P.card2} !important; }
        .appr-chip[aria-pressed="true"] { background: ${P.card2} !important; border-color: ${P.accent} !important; box-shadow: inset 0 0 0 1px ${P.accent}; }
        
        .appr-primary:hover:not(:disabled) { background: ${P.accentHover} !important; border-color: ${P.accentHover} !important; }
        .appr-primary:active:not(:disabled) { transform: translateY(1px); }
        .appr-secondary:hover:not(:disabled) { background: ${P.card2} !important; border-color: ${P.borderStrong} !important; }
        .appr-secondary:active:not(:disabled) { transform: translateY(1px); background: ${P.sunken} !important; }
        .appr-link:hover { color: ${P.accentHover} !important; text-decoration-thickness: 2px; }
        .appr-root button:disabled, .appr-section button:disabled { box-shadow: none !important; transform: none !important; opacity: 0.55; cursor: not-allowed; }
      `}</style>
      <div className="appr-root">
        {/* R-16 / DS-D-10: no DUMMY DATA banner in content — the label lives
            in the sidebar footer only. */}
        {/* No section <h2> here: the shell top bar already titles this
            screen "Approvals" — repeating it read as a duplicate heading
            (founder screenshot 2026-12-08). One concise rule line instead;
            the full version-lock meaning (binds to file version, newer
            upload invalidates) stays in each row's expanded detail. */}
        {/* F-B09: ONE status line (rule/scope + demo), then ONE toolbar
            row (search + status chips with counts). No queue H2, waiting
            strip, count cards, sorted line, column head or group heads. */}
        {hasAny ? (
          <div style={{ marginBottom: 12 }}>
            {/* Run24: shared StatusLine is the screen's only demo
                label — approval rows carry no chip. */}
            {/* R43 answer-first: the queue answer (waiting count +
                longest wait) leads; the version-lock rule follows.
                Demo is stated once by the chip — no repeated sentence. */}
            <StatusLine demo={visibleApprovals.some((a) => a.demo?.dataOrigin === "demo_seed")}>
              {waiting > 0
                ? `${waiting} waiting${longestWait ? ` · longest ${longestWait.waitingHours}h` : ""}. `
                : "Nothing waiting. "}
              {isClient
                ? "Deliverables with the agency for review."
                : "Version lock: only the approved version can be published, and the approver can’t be the maker."}
            </StatusLine>
          </div>
        ) : (
          <h2 style={{ margin: "0 0 12px", fontSize: 15, fontWeight: 650, color: P.heading }}>{emptyLine}</h2>
        )}
        {hasAny ? (
          /* R42 (Run41 law 2/6): search + chips stay directly above the
             queue they filter and remain reachable mid-scroll. Status
             line (evidence/scope) stays above, outside the sticky bar. */
          <StickyToolbar label="Filter approvals">
            {!isClient ? (
              <span className="appr-search-wrap" style={{ flex: "1 1 220px", maxWidth: 360 }}>
                <label htmlFor="appr-search" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>Search approvals</label>
                <form role="search" onSubmit={(e) => e.preventDefault()}><input id="appr-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search title or client" style={{ fontFamily: inter, fontSize: 14, minHeight: 44, width: "100%", padding: "9px 12px", borderRadius: 9, border: `1px solid ${P.border}`, background: P.card, color: P.text }} /></form>
              </span>
            ) : null}
            <span className="appr-chip-row" role="group" aria-label="Filter approvals by status. Sorted waiting first, longest waiting first." style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
              {counts.filter(({ key, n }) => n > 0 || filter === key).map(({ key, label, n }) => (
                <button key={key} type="button" className="appr-chip" aria-pressed={filter === key}
                  onClick={() => setFilter(filter === key ? "all" : key)}
                  style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, minHeight: 44, padding: "8px 14px", borderRadius: 999, border: `1px solid ${P.hairline}`, background: P.card, color: P.text, cursor: "pointer" }}>
                  {label} · <span style={{ fontVariantNumeric: "tabular-nums" }}>{n}</span>
                </button>
              ))}
            </span>
            {filter !== "all" ? (
              <button type="button" onClick={() => setFilter("all")} className="appr-link"
                style={{ fontFamily: inter, fontSize: 12, background: "none", border: "none", padding: "6px 0", minHeight: 44, display: "inline-flex", alignItems: "center", color: P.accent, cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
                Clear filter — show all
              </button>
            ) : null}
          </StickyToolbar>
        ) : null}
        {noticeBlock}
        {visibleApprovals.length === 0 ? (
          <div
            style={{ background: `color-mix(in srgb, ${P.card2} 42%, ${P.card})`, border: `1px solid ${P.hairline}`, borderRadius: 14, padding: 20 }}
          >
            <p style={{ margin: 0, color: P.secondary, fontSize: body, lineHeight: 1.55 }}>{emptyNext}</p>
          </div>
        ) : rows.length === 0 ? (
          <div
            style={{ background: `color-mix(in srgb, ${P.card2} 42%, ${P.card})`, border: `1px solid ${P.hairline}`, borderRadius: 14, padding: 20 }}
          >
            <p style={{ margin: "0 0 4px", fontSize: 15, fontWeight: 600 }}>
              {search.trim()
                ? `No approvals match “${search.trim()}”.`
                : `No ${activeFilter ? FILTER_LABEL[activeFilter].toLowerCase() : ""} approvals.`}
            </p>
            <p style={{ margin: "0 0 14px", color: P.secondary, fontSize: body, lineHeight: 1.55 }}>
              {search.trim()
                ? "Nothing in this queue matches that search — the approvals themselves are unchanged."
                : "The filter hides every item in this view."}
            </p>
            <button
              type="button"
              onClick={() => { setFilter("all"); setSearch(""); }}
              className="appr-primary"
              style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "9px 16px", minHeight: 44, borderRadius: 9, border: `1px solid ${P.accent}`, background: P.accent, color: P.onAccent, cursor: "pointer" }}
            >
              {search.trim() ? "Clear search — show all" : "Clear filter — show all"}
            </button>
          </div>
        ) : (
          <div>
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 10 }}>
              {rows.map((a) => {
                const selfApproval = a.approver.trim() === a.maker.trim();
                // In the real build this is the publish gate: only an approved
                // version whose approver differs from the maker is publishable.
                // Here the Publish button is disabled for every role (L-03),
                // so this value only feeds the reason text below.
                const publishReason = selfApproval
                  ? "Publish locked — approver is the maker (self-approval blocked)."
                  : a.status === "approved"
                    ? ""
                    : `Publish locked — version v${a.version} is ${STATUS_LABEL[a.status].toLowerCase()}; only an approved version can be published.`;
                const isOpen = expanded === a.id;
                const detailId = `appr-detail-${a.id}`;
                const pill = statusPill(a.status, P);
                // The screen's one red accent: the longest-waiting row's
                // waiting figure only. Every other waiting figure is muted.
                const isLongestWait = longestWait !== null && a.id === longestWait.id;
                // Report cross-link (AT-10): only a deliverable that IS a
                // report, and only for roles that can see Reports (R-08).
                // Approval carries no reportId, so the target is only
                // exact when the client has exactly one report; with
                // several, guessing a month would land on the wrong
                // record, so no link renders until the data carries
                // the mapping. (Current seed titles never match
                // /report/i, so this link is unreachable today.)
                const clientReports = reports.filter(
                  (r) => r.clientId === a.clientId,
                );
                const reportTarget =
                  clientReports.length === 1 ? clientReports[0] : null;
                const showReportLink =
                  !isClient &&
                  /report/i.test(a.title) &&
                  onOpenReport !== undefined &&
                  reportTarget !== null &&
                  canViewSection(role, "reports");
                // Client cross-link (R-08): every role that reaches this
                // list can see Clients, but the check is explicit, not
                // assumed from reachability.
                const showClientLink =
                  !isClient &&
                  onOpenClient !== undefined &&
                  canViewSection(role, "clients");
                const isApprover = role === "account_manager";
                const showPublishGate =
                  (role === "super_admin" || role === "account_manager") &&
                  a.status === "approved";
                const nextStep =
                  a.status === "waiting"
                    ? isApprover
                      ? "Next step: review this version, then approve it or request changes with a note."
                      : isClient
                        ? "Next step: the agency reviews this version."
                        : `Next step: waiting on ${a.approver} to review this version.`
                    : a.status === "approved"
                      ? "Approved — publishing is setup pending, so this version has not gone live."
                      : isClient
                        ? "Next step: the agency revises and resubmits as a new version; this version cannot be approved."
                        : "Next step: waiting on the maker to revise and resubmit as a new version; this version cannot be approved.";
                return (
                  <li
                    key={a.id}
                    style={{ background: P.card, border: `1px solid ${P.hairline}`, borderRadius: 10, overflow: "hidden", boxShadow: "0 1px 2px rgba(43, 32, 36, 0.035)" }}
                  >
                    {/* EC-02: the whole row is a real <button>. */}
                    <button
                      type="button"
                      className="appr-row-btn"
                      aria-expanded={isOpen}
                      aria-controls={detailId}
                      onClick={() => toggle(a.id)}
                      style={{
                        fontFamily: inter,
                        display: "grid",
                        gridTemplateColumns: "minmax(0, 1fr) auto 28px",
                        gap: 12,
                        alignItems: "center",
                        width: "100%",
                        textAlign: "left",
                        background: "none",
                        border: "none",
                        borderRadius: 14,
                        padding: "14px 16px",
                        color: P.text,
                        cursor: "pointer",
                      }}
                    >
                      <span style={{ minWidth: 0 }}>
                        <span className="appr-title mh-title-2line" style={{ fontSize: 15, fontWeight: 650, color: P.heading }}>
                          {a.title}
                        </span>
                        <span className="appr-meta" style={{ display: "block", marginTop: 3, fontSize: 12, color: P.secondary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {isClient ? `v${a.version}` : `${a.clientName} · v${a.version}`}
                          {a.status === "waiting" ? (
                            <>{" · Waiting "}<span style={{ fontVariantNumeric: "tabular-nums", color: isLongestWait && !isClient ? P.redText : P.muted, fontWeight: isLongestWait && !isClient ? 700 : 400 }}>{a.waitingHours}h</span></>
                          ) : null}
                        </span>
                      </span>
                      <span
                        className="appr-pill"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          fontSize: 12,
                          fontWeight: 700,
                          padding: "4px 10px",
                          borderRadius: 999,
                          border: `1px solid ${pill.border}`,
                          background: pill.bg,
                          color: pill.color,
                          whiteSpace: "nowrap",
                        }}
                      >
                        <StatusIcon name={pill.icon} />
                        {STATUS_LABEL[a.status]}
                      </span>
                      <span className="appr-chev" aria-hidden="true" style={{ display: "inline-flex", color: P.muted }}>
                        <StatusIcon name="chevron" />
                      </span>
                    </button>

                    {/* EC-02 detail: grid-rows 0fr -> 1fr, independent per row. */}
                    <div id={detailId} className="appr-detail" data-open={isOpen} inert={!isOpen ? true : undefined}>
                      <div className="appr-detail-inner">
                        <div className="appr-detail-body" style={{ padding: "2px 16px 16px", borderTop: `1px solid ${P.hairline}`, background: `color-mix(in srgb, ${P.sunken} 32%, ${P.card})` }}>
                          {/* Run26-C: blind-approval evidence gate wired
                              (lib/approvalEvidence). No preview in seed =>
                              decision blocked with visible reason; approve
                              is no longer an enabled blind primary. Client
                              sees evidence only (no maker/filename leak). */}
                          <div style={{ marginTop: 12 }}>
                            <ApprovalEvidence
                              title={a.title}
                              evidence={{
                                kind: "none",
                                version: `v${a.version}`,
                                makerName: isClient ? null : a.maker,
                                submittedAt: isClient ? null : `waiting ${a.waitingHours}h`,
                              }}
                              actions={a.status === "waiting" && isApprover && !selfApproval}
                              onApprove={() => { setStatusOverride((prev) => ({ ...prev, [a.id]: "approved" })); setChangeDraftFor(null); setNotice(`Approved v${a.version} of “${a.title}” in this workspace view — setup pending, not saved yet.`); }}
                              onRequestChanges={() => { setChangeDraftFor(a.id); setChangeDraft(""); }}
                            />
                            {!isClient ? (
                              <p style={{ margin: "8px 0 0", fontSize: body, color: P.secondary, lineHeight: 1.55 }}>
                                File: {a.fileName} · v{a.version}.
                                {a.version > 1
                                  ? ` Supersedes v${a.version - 1}; this approval binds to v${a.version} only and a newer upload invalidates it.`
                                  : " First version; this approval binds to v1 only and a newer upload invalidates it."}
                              </p>
                            ) : null}
                            {selfApproval && a.status === "waiting" ? <p style={{ margin: "8px 0 0", color: P.muted, fontSize: 12 }}>Approve is unavailable — the approver is the maker, so self-approval is blocked.</p> : null}
                          </div>
                          {a.status === "waiting" && isApprover ? (
                            <div style={{ marginTop: 12 }}>
                              {changeDraftFor === a.id ? (
                                <form style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); if (!changeDraft.trim()) return; setStatusOverride((prev) => ({ ...prev, [a.id]: "changes_requested" })); setChangeNotes((prev) => ({ ...prev, [a.id]: changeDraft.trim() })); setChangeDraftFor(null); setNotice(`Changes requested on “${a.title}” in this workspace view — setup pending, not saved or sent yet.`); }}>
                                  <label htmlFor={`appr-note-${a.id}`} style={{ display: "block", fontSize: 12, fontWeight: 650, marginBottom: 6 }}>What must change? (required)</label>
                                  <textarea id={`appr-note-${a.id}`} value={changeDraft} onChange={(e) => setChangeDraft(e.target.value)} rows={3}
                                    style={{ fontFamily: inter, fontSize: 14, width: "100%", padding: "9px 12px", borderRadius: 9, border: `1px solid ${P.border}`, background: P.card, color: P.text }} />
                                  <div className="appr-actions" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                                    <button type="submit" className="appr-primary" disabled={!changeDraft.trim()}
                                      style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "9px 16px", minHeight: 44, borderRadius: 9, border: `1px solid ${changeDraft.trim() ? P.accent : P.border}`, background: changeDraft.trim() ? P.accent : P.sunken, color: changeDraft.trim() ? P.onAccent : P.secondary, cursor: changeDraft.trim() ? "pointer" : "not-allowed" }}>Record change request (not sent)</button>
                                    <button type="button" className="appr-secondary" onClick={() => setChangeDraftFor(null)} style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "9px 16px", minHeight: 44, borderRadius: 9, border: `1px solid ${P.border}`, background: P.card, color: P.text, cursor: "pointer" }}>Cancel</button>
                                  </div>
                                  {!changeDraft.trim() ? <p style={{ margin: "8px 0 0", color: P.muted, fontSize: 12 }}>Add a note first — a change request without one cannot be recorded.</p> : null}
                                </form>
                              ) : null}
                            </div>
                          ) : a.status === "waiting" ? (
                            <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                              <span style={{ fontSize: body, fontWeight: 650, color: P.heading }}>{isClient ? "With the agency for review" : `Waiting on ${a.approver} · ${a.waitingHours}h`}</span>
                              {!isClient ? <button type="button" className="appr-secondary"
                                onClick={() => setNotice(`Nudge noted for ${a.approver} in this workspace view — setup pending, nothing was sent.`)}
                                style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "9px 16px", minHeight: 44, borderRadius: 9, border: `1px solid ${P.border}`, background: P.card, color: P.text, cursor: "pointer" }}>Note a nudge for {a.approver} (not sent)</button> : null}
                            </div>
                          ) : null}
                          {!isClient ? (
                            <p style={{ margin: "10px 0 0", fontSize: body, color: P.secondary, lineHeight: 1.55 }}>
                              Maker: {a.maker} · Approver: {a.approver} · File: {a.fileName}
                              {selfApproval ? " · Self-approval — publish blocked" : ""}
                            </p>
                          ) : null}
                          <p style={{ margin: "6px 0 0", fontSize: body, color: P.secondary, lineHeight: 1.55 }}>{nextStep}</p>
                          {changeNotes[a.id] ? <p style={{ margin: "6px 0 0", fontSize: body, color: P.secondary, lineHeight: 1.55 }}>Change note: {changeNotes[a.id]}</p> : null}
                          {/* Publish gate: setup pending, disabled with
                              reason — no local "published" state exists. */}
                          {showPublishGate ? (
                            <div style={{ marginTop: 16, paddingTop: 14, borderTop: `1px solid ${P.border}` }}>
                              <button type="button" className="appr-secondary" disabled aria-describedby={`appr-publish-${a.id}`}
                                style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "9px 16px", minHeight: 44, borderRadius: 9, border: `1px solid ${P.border}`, background: P.sunken, color: P.secondary, cursor: "not-allowed" }}>
                                Publish approved version — setup pending
                              </button>
                              <p id={`appr-publish-${a.id}`} style={{ margin: "8px 0 0", color: P.muted, fontSize: 12 }}>
                                {selfApproval ? publishReason : "Publishing is not connected yet, so nothing can go live from here."}
                              </p>
                            </div>
                          ) : null}

                          {/* Cross-links (AT-10): only where the target
                              exists and the role may see it. Client rows
                              carry no cross-links (title/file/version/status
                              only). */}
                          {!isClient && (showReportLink || showClientLink) ? (
                            <p style={{ margin: "10px 0 0", fontSize: 12, color: P.muted }}>
                              {showClientLink ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenClient?.(a.clientId)}
                                  aria-label={`Open ${a.clientName}`}
                                  className="appr-link"
                                  style={{ fontFamily: inter, fontSize: 12, background: "none", border: "none", padding: "6px 0", minHeight: 44, display: "inline-flex", alignItems: "center", color: P.accent, cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}
                                >
                                  Open {a.clientName} →
                                </button>
                              ) : null}
                              {showReportLink ? (
                                <>
                                  {showClientLink ? " · " : ""}
                                  <button
                                    type="button"
                                    onClick={() => reportTarget && onOpenReport?.(reportTarget.id)}
                                    aria-label={`Open ${a.clientName} report (${reportTarget?.month})`}
                                    className="appr-link"
                                    style={{ fontFamily: inter, fontSize: 12, background: "none", border: "none", padding: "6px 0", minHeight: 44, display: "inline-flex", alignItems: "center", color: P.accent, cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}
                                  >
                                    Open {a.clientName} report ({reportTarget?.month}) →
                                  </button>
                                </>
                              ) : null}
                            </p>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
