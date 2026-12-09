// apps/web/src/components/sections/TicketsSection.tsx
// RUN 23 TRACK B (F-B01/B06/B09/B11/B19/B20/B21): thread evidence slot
// before decision (honest not-connected + local replies labelled not
// sent), status line + toolbar chips + Raise, single-open rows, notice
// above list, initialTicketId auto-expand, no AM-contact block here.
// RUN 12 VISUAL POLISH (Worker D) on the Run 11 build: light ivory/paper
// workspace for all roles, maroon accent-only, red urgency-only. Logic,
// role visibility and copy preserved.
// RUN 11 BUILD (Team C) — per SCREEN-C-APPROVALS-TICKETS.md §2.3 and
// DESIGN-SYSTEM-RUN11.md §1.3 (EC-02 row expand), §1.4 (table system),
// §1.5 (empty state), §2.3 (status vocabulary, one-red rule), §3 (R-07,
// R-08, R-13, R-14). Presentational only. Reads '@/lib/data'. No fetching,
// no API calls. Dummy data only.
//
// SLA scale (D-06, chosen defaults): P1 4h / P2 24h / P3 72h /
// P4 5 business days — shown as the scale table in the header.
// GAP (do not paper over it): the dummy seed's Ticket has NO P-level and
// NO assignee — priority is 'low' | 'medium' | 'high', and the ticket
// carries `raisedBy`, `slaDue` and a `slaBreached` flag. This section shows
// exactly those fields and does NOT invent a P-level or an assignee for any
// ticket. If a P-level / assignee is required per ticket, the seed must add
// those fields — this component will then map them.
//
// RUN 11 CHANGES vs run10:
// - Queue is a table (max 5 columns: title -> client -> SLA due -> state ->
//   expand), sorted breached-open first, then soonest due, resolved last
//   (AT-22). The old seed-order card list is gone.
// - BREACH IS DERIVED AT RENDER (AT-18): an open ticket whose due time has
//   passed shows breached, even when the seed flag says false — TCK-101 was
//   due 18:00 IST and the seed flag was still false hours later. Derivation
//   is a plain calendar comparison against the due time; business-hours
//   awareness is real-build work (the seed has no P-level and no
//   business-hours calendar). A resolved ticket keeps the seed flag: it
//   breached and was resolved late.
// - Counts are split AND clickable filters (AT-23, AT-07): Total / Open /
//   Breached & open / Resolved late / High priority open. A resolved-late
//   ticket is NEVER counted as an open breach and NEVER surfaces in the
//   "needs you now" strip (TCK-104 pattern).
// - "Needs you now" strip (NEW): breached-open count + due-within-4h count,
//   derived; hidden when nothing is urgent.
// - Row expand is EC-02: the whole row is a real <button>, aria-expanded +
//   aria-controls, grid-rows 0fr -> 1fr 200ms, independent per row, never
//   accordion; expand state resets on role switch. Detail holds the SLA
//   line, raised-by, next step, the one action, and the client cross-link.
// - "Raise a ticket" primary action (AT-19) renders DISABLED with its
//   reason as visible text — the client cannot raise a ticket in this demo
//   and the button must not pretend otherwise. Same honest-disabled pattern
//   for Reply on open tickets. Resolved rows carry no action.
// - Team refusal: primary button goes where the copy points — "Open my
//   tasks in Team" (AT-26) — plus secondary "Back to Dashboard".
// - Empty state per §1.5: calm line + next step + disabled action with an
//   honest label; the block never renders as a blank gap (DS-13).
// - ONE red accent in content: the single most urgent breached-open row's
//   "SLA breached" pill. If no ticket is breached and open, no red is spent.
//   (The DUMMY DATA banner's red edge is pre-existing demo chrome, shared
//   by every section — it is not the content accent.)
// - Client rows: own tickets only (F-266 holds — filter runs before any
//   count or row renders). No internal names on client rows (R-14): the
//   client detail shows "Raised by <own organisation>", never the seed
//   contact string (F-324).
// - No money on this screen in any form; no rupee string in this file (R-13).
// - Cross-links are checked against canViewSection(role, section) at render
//   (R-08). The client link renders only for staff roles that can see
//   Clients; client rows carry no cross-link (own tickets, own org). No
//   ticket -> task / ticket -> report link exists: the seed carries no such
//   mapping, so none is invented (AT-10 gap, seed work owed).
// - Status is a pill, not the old plain "Status: open" text.
import { useEffect, useState } from "react";
import { StatusLine } from "@/components/ui/DemoDataChip";
import { StickyToolbar } from "@/components/ui/ListPrimitives";
import type { ReactNode } from "react";
import { tickets, teamMembers, clients, DEMO_CLIENT_ID, urgencyText, urgencyTint } from "@/lib/data";
import { canViewSection } from "@/lib/roles";
import { DEMO_IDS } from "@/components/shell/Sidebar";
import { theme } from "@/lib/theme";
import type { Ticket } from "@/lib/data";


export type Role =
  | "super_admin"
  | "admin"
  | "team"
  | "client"
  | "account_manager";

type Filter = "all" | "open" | "breached" | "resolvedLate" | "highOpen";

const PRIORITY_LABEL: Record<Ticket["priority"], string> = {
  high: "High priority",
  medium: "Medium priority",
  low: "Low priority",
};

const STATUS_LABEL: Record<Ticket["status"], string> = {
  open: "Open",
  in_progress: "In progress",
  resolved: "Resolved",
};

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

function isClosed(status: Ticket["status"]): boolean {
  return status === "resolved";
}

/** Parse a seed due string "2026-12-07 18:00 IST" to epoch ms.
 * IST is UTC+05:30, so UTC time = IST time minus 5h30m. Returns NaN when
 * the string does not match the seed format — callers treat NaN as
 * "no computable due time" and fall back to the seed flag only. */
function parseIstDue(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}) IST$/.exec(s);
  if (!m) return Number.NaN;
  const [, y, mo, d, h, mi] = m;
  return Date.UTC(+y, +mo - 1, +d, +h - 5, +mi - 30);
}

/** Small inline SVG icons (Lucide path data, 1.5px stroke, outline only).
 * No icon package is installed in this repo; these are the Lucide paths,
 * drawn inline so pills stay icon + word + colour, never colour-only
 * (DESIGN-SYSTEM-RUN11 §2.3). Zero emoji anywhere. */
function StatusIcon({
  name,
}: {
  name: "clock" | "check" | "alert" | "minus" | "down" | "refresh" | "chevron";
}) {
  const paths: Record<string, ReactNode> = {
    clock: (
      <>
        <circle cx="12" cy="12" r="10" />
        <polyline points="12 6 12 12 16 14" />
      </>
    ),
    check: <polyline points="20 6 9 17 4 12" />,
    alert: (
      <>
        <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
        <path d="M12 9v4" />
        <path d="M12 17h.01" />
      </>
    ),
    minus: <path d="M5 12h14" />,
    down: (
      <>
        <path d="M12 5v14" />
        <path d="m19 12-7 7-7-7" />
      </>
    ),
    refresh: (
      <>
        <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
        <path d="M21 3v5h-5" />
        <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
        <path d="M8 16H3v5" />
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

function statusPill(status: Ticket["status"], P: ReturnType<typeof palette>) {
  if (status === "resolved") return { color: P.success, icon: "check" as const, border: P.success, bg: P.successTint };
  if (status === "in_progress") return { color: P.info, icon: "refresh" as const, border: P.info, bg: P.infoTint };
  return { color: P.warning, icon: "clock" as const, border: P.warning, bg: P.warningTint };
}

const PRIORITY_RANK: Record<Ticket["priority"], number> = {
  high: 0,
  medium: 1,
  low: 2,
};

export default function TicketsSection({
  role,
  teamMemberId = "",
  onOpenClient,
  onNavigate,
  initialTicketId,
}: {
  role: Role;
  /** Run18: Team member picked in the shell — the support specialist
   *  sees only tickets assigned to them; other specialists keep the
   *  refusal panel. Empty = nobody picked, fail closed. */
  teamMemberId?: string;
  // Optional cross-link (passed by page.tsx): the client name opens that
  // client's detail. Without it the name renders as plain text.
  onOpenClient?: (clientId: string) => void;
  // Optional back-link for the refusal panel (passed by page.tsx).
  onNavigate?: (section: string) => void;
  // Exact-object landing: validated ticket id (?ticket=) auto-expands.
  initialTicketId?: string | null;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  // Local-state actions only: no backend persistence yet, so results are
  // labelled setup-pending and never claimed saved or sent.
  const [raisedLocal, setRaisedLocal] = useState<Ticket[]>([]);
  const [statusOverride, setStatusOverride] = useState<Record<string, Ticket["status"]>>({});
  const [replies, setReplies] = useState<Record<string, { by: string; text: string }[]>>({});
  const [resolutionNotes, setResolutionNotes] = useState<Record<string, string>>({});
  const [assignees, setAssignees] = useState<Record<string, string>>({});
  const [escalatedIds, setEscalatedIds] = useState<ReadonlySet<string>>(new Set());
  const [panelFor, setPanelFor] = useState<{ id: string; kind: "reply" | "resolve" } | null>(null);
  const [draft, setDraft] = useState("");
  const [raiseOpen, setRaiseOpen] = useState(false);
  const [raiseTitle, setRaiseTitle] = useState("");
  const [raiseClientId, setRaiseClientId] = useState("");
  const [notice, setNotice] = useState("");
  const [seenInitialId, setSeenInitialId] = useState<string | null>(null);
  // Breach clock (AT-18): state, not a render-time Date.now() read;
  // refreshed each minute so an open screen ages breaches honestly.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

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
    setRaiseOpen(false);
  }

  // Run18 support persona: a picked Support specialist opens their OWN
  // assigned queue below; every other Team member (or no pick) keeps the
  // refusal panel — never a silent empty list, never the full queue.
  const supportMember =
    role === "team"
      ? teamMembers.find((m) => m.id === teamMemberId && /support/i.test(m.role))
      : undefined;
  if (role === "team" && !supportMember) {
    return (
      <section
        data-theme="light"
        className="tik-section"
        aria-label="Tickets"
        style={{ background: "transparent", color: P.text, fontFamily: inter }}
      >
        {/* R-16 / DS-D-10: no DUMMY DATA banner in content — the label lives
            in the sidebar footer only. */}
        <style>{`
          .tik-section button { transition: background-color 150ms ease-out, border-color 150ms ease-out, transform 150ms ease-out; }
          .tik-section button:focus-visible { outline: 2px solid ${P.accent}; outline-offset: 2px; }
          .tik-primary:hover { background: ${P.accentHover} !important; border-color: ${P.accentHover} !important; }
          .tik-primary:active, .tik-secondary:active { transform: translateY(1px); }
          .tik-secondary:hover { background: ${P.card2} !important; border-color: ${P.borderStrong} !important; }
        `}</style>
        <div
          role="alert"
          style={{ background: P.card, border: `1px solid ${P.hairline}`, borderLeft: `3px solid ${P.accent}`, borderRadius: 12, padding: 18, fontSize: body, lineHeight: 1.5 }}
        >
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 650 }}>Tickets are not shown to team accounts.</h2>
          <p style={{ margin: "8px 0 0" }}>
            Tickets are raised by clients and handled by Support / Admin /
            the Account Manager. Only the support specialist sees their own
            assigned queue here — your assigned work lives in Dashboard → Team.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
          {onNavigate ? (
            <button
              type="button"
              onClick={() => onNavigate("team")}
              className="tik-secondary"
              style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "9px 16px", minHeight: 44, borderRadius: 9, border: `1px solid ${P.border}`, background: P.card, color: P.text, cursor: "pointer" }}
            >
              Go to my tasks
            </button>
          ) : null}
          {onNavigate ? (
            <button
              type="button"
              onClick={() => onNavigate("dashboard")}
              className="tik-secondary"
              style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "9px 16px", minHeight: 44, borderRadius: 9, border: `1px solid ${P.border}`, background: P.card, color: P.text, cursor: "pointer" }}
            >
              ← Back to Dashboard
            </button>
          ) : null}
        </div>
      </section>
    );
  }

  // F-266: filter FIRST, then count. A client must never see another
  // client's tickets — counts included.
  // RUN 10 (D-RS-10): the Account Manager sees assigned clients only.
  const amClients =
    teamMembers.find((m) => m.id === DEMO_IDS.accountManagerId)?.clients ?? [];
  const allTickets = [...raisedLocal, ...tickets].map((t) =>
    statusOverride[t.id] ? { ...t, status: statusOverride[t.id] } : t,
  );
  const visibleTickets =
    role === "client"
      ? allTickets.filter((t) => t.clientId === DEMO_CLIENT_ID)
      : role === "account_manager"
        ? allTickets.filter((t) => amClients.includes(t.clientId))
        : supportMember
          ? allTickets.filter((t) => t.assignee === supportMember.name)
          : allTickets;
  const raiseClients = isClient
    ? clients.filter((c) => c.id === DEMO_CLIENT_ID)
    : role === "account_manager"
      ? clients.filter((c) => amClients.includes(c.id))
      : supportMember
        ? []
        : clients;

  // AT-18: breach is DERIVED at render from the due time against the wall
  // clock — never trusted from the static seed flag alone for open tickets.
  // A resolved ticket keeps the seed flag: it breached and was resolved
  // late, which is a recorded fact, not a live state.
  const withBreach = visibleTickets.map((t) => {
    const dueMs = parseIstDue(t.slaDue);
    const breachedOpen =
      !isClosed(t.status) && (t.slaBreached || (!Number.isNaN(dueMs) && now > dueMs));
    const resolvedLate = isClosed(t.status) && t.slaBreached;
    return { t, dueMs, breachedOpen, resolvedLate };
  });
  const open = withBreach.filter(({ t }) => !isClosed(t.status)).length;
  const breachedOpenList = withBreach.filter((x) => x.breachedOpen);
  const breachedOpen = breachedOpenList.length;
  const resolvedLate = withBreach.filter((x) => x.resolvedLate).length;
  const highOpen = withBreach.filter(
    ({ t }) => t.priority === "high" && !isClosed(t.status),
  ).length;
  const counts: { key: Filter; label: string; n: number }[] = [
    { key: "open", label: "Open", n: open },
    { key: "breached", label: "Breached & open", n: breachedOpen },
    { key: "resolvedLate", label: "Resolved late", n: resolvedLate },
    { key: "highOpen", label: "High priority open", n: highOpen },
  ];

  const statusFiltered =
    filter === "all"
      ? withBreach
      : filter === "open"
        ? withBreach.filter(({ t }) => !isClosed(t.status))
        : filter === "breached"
          ? withBreach.filter((x) => x.breachedOpen)
          : filter === "resolvedLate"
            ? withBreach.filter((x) => x.resolvedLate)
            : withBreach.filter(({ t }) => t.priority === "high" && !isClosed(t.status));
  const filtered = isClient || !search.trim()
    ? statusFiltered
    : statusFiltered.filter(({ t }) =>
        `${t.title} ${t.clientName} ${t.id}`.toLowerCase().includes(search.trim().toLowerCase()),
      );

  // Triage order (AT-22): breached-open first (soonest due), then open /
  // in-progress by soonest due, then resolved last.
  const rows = [...filtered].sort((a, b) => {
    const rank = (x: { t: Ticket; breachedOpen: boolean }) =>
      x.breachedOpen ? 0 : isClosed(x.t.status) ? 2 : 1;
    const r = rank(a) - rank(b);
    if (r !== 0) return r;
    const d = (Number.isNaN(a.dueMs) ? Infinity : a.dueMs) - (Number.isNaN(b.dueMs) ? Infinity : b.dueMs);
    if (d !== 0) return d;
    return PRIORITY_RANK[a.t.priority] - PRIORITY_RANK[b.t.priority];
  });

  const toggle = (id: string) =>
    setExpanded((prev) => (prev === id ? null : id));

  const hasAny = visibleTickets.length > 0;
  const canRaise = raiseClients.length > 0;
  const filterLabel: Record<Filter, string> = {
    all: "all",
    open: "open",
    breached: "breached & open",
    resolvedLate: "resolved late",
    highOpen: "high priority open",
  };
  if (initialTicketId && initialTicketId !== seenInitialId) {
    setSeenInitialId(initialTicketId);
    if (visibleTickets.some((t) => t.id === initialTicketId)) {
      setExpanded(initialTicketId);
      setFilter("all");
      setSearch("");
    }
  }
  const noticeBlock = notice ? (
    <p role="status" style={{ margin: "0 0 12px", fontSize: 13, fontWeight: 600, color: P.heading, background: P.successTint, border: `1px solid ${P.hairline}`, borderRadius: 10, padding: "10px 14px" }}>{notice}</p>
  ) : null;

  return (
    <section
      data-theme="light"
      className="tik-section"
      aria-label="Tickets"
      style={{ background: "transparent", color: P.text, fontFamily: inter }}
    >
      <style>{`
        /* R42: StickyToolbar sticks under the 56px shell topbar.
           --mh-topbar-height is never set globally, so scope it here;
           without it the toolbar slides under the topbar (z 5 < 45). */
        .tik-section { --mh-topbar-height: 56px; }
        .tik-section .mh-sticky-toolbar { margin-bottom: 12px; }
        @media (max-width: 767px) {
          .tik-search-wrap { flex-basis: 100% !important; max-width: none !important; }
          .tik-chip-row { flex: 1 1 auto; min-width: 0; flex-wrap: wrap !important; overflow-x: visible; padding-bottom: 2px; }
          .tik-chip { flex: 0 0 auto; }
          .tik-raise-wrap { margin-left: 0 !important; flex: 0 0 auto; }
          .tik-row-btn { gap: 6px !important; padding: 12px !important; align-items: start !important; }
          .tik-title { white-space: normal !important; overflow: visible !important; text-overflow: clip !important; font-size: 14px !important; line-height: 1.35; }
          .tik-row-btn { grid-template-columns: minmax(0, 1fr) 28px !important; }
          .tik-pill { grid-column: 1; justify-self: start; width: max-content; max-width: 100% !important; font-size: 11px !important; padding: 3px 8px !important; white-space: nowrap !important; text-align: center; }
          .tik-chev { grid-column: 2; grid-row: 1; }
          .tik-detail-body { padding: 2px 12px 14px !important; }
          .tik-actions > button { flex: 1 1 100% !important; }
          .tik-raise-btn { width: auto !important; }
        }
        .tik-root button, .tik-section button { transition: background-color 150ms ease-out, border-color 150ms ease-out, color 150ms ease-out, box-shadow 150ms ease-out, transform 150ms ease-out; }
        .tik-root button:focus-visible, .tik-section button:focus-visible { outline: 2px solid ${P.accent}; outline-offset: 2px; }
        .tik-row-btn:focus-visible { outline-offset: -2px; }
        .tik-row-btn[aria-expanded="true"] .tik-chev { transform: rotate(180deg); color: ${P.accent}; }
        .tik-detail { display: grid; grid-template-rows: 0fr; transition: grid-template-rows 200ms ease-out; }
        .tik-detail[data-open="true"] { grid-template-rows: 1fr; }
        .tik-detail-inner { overflow: hidden; opacity: 0; visibility: hidden; transition: opacity 150ms ease-out, visibility 0s linear 150ms; }
        .tik-detail[data-open="true"] .tik-detail-inner { opacity: 1; visibility: visible; transition: opacity 150ms ease-out; }
        .tik-chev { transition: transform 200ms ease-out, color 150ms ease-out; }
        .tik-row-btn:hover { background: color-mix(in srgb, ${P.card2} 48%, ${P.card}); }
        .tik-row-btn[aria-expanded="true"] { background: color-mix(in srgb, ${P.card2} 38%, ${P.card}); }
        .tik-row-btn:active { background: color-mix(in srgb, ${P.sunken} 55%, ${P.card}); }
        .tik-chip:hover { background: color-mix(in srgb, ${P.card2} 55%, ${P.card}) !important; border-color: ${P.borderStrong} !important; transform: translateY(-1px); }
        .tik-chip:active { transform: translateY(0); background: ${P.card2} !important; }
        .tik-chip[aria-pressed="true"] { background: ${P.card2} !important; border-color: ${P.accent} !important; box-shadow: inset 0 0 0 1px ${P.accent}; }
        .tik-chip[aria-pressed="true"]:hover { background: color-mix(in srgb, ${P.sunken} 62%, ${P.card}) !important; }
        .tik-primary:hover:not(:disabled) { background: ${P.accentHover} !important; border-color: ${P.accentHover} !important; }
        .tik-primary:active:not(:disabled) { transform: translateY(1px); }
        .tik-secondary:hover:not(:disabled) { background: ${P.card2} !important; border-color: ${P.borderStrong} !important; }
        .tik-secondary:active:not(:disabled) { transform: translateY(1px); background: ${P.sunken} !important; }
        .tik-link:hover { color: ${P.accentHover} !important; text-decoration-thickness: 2px; }
        .tik-root button:disabled, .tik-section button:disabled { box-shadow: none !important; transform: none !important; opacity: 0.55; cursor: not-allowed; }
      `}</style>
      <div className="tik-root">
        {/* R-16 / DS-D-10: no DUMMY DATA banner in content — the label lives
            in the sidebar footer only. */}
        {/* F-B09: ONE status line (SLA/scope + demo), then ONE toolbar
            (search + status chips + Raise). No queue H2, breach strip,
            count cards, sorted line, column head or priority line. */}
        {hasAny ? (
          <div style={{ marginBottom: 12 }}>
            {/* Run24: shared StatusLine is the screen's only demo
                label — ticket rows carry no chip. */}
            {/* R43 answer-first: breached/open counts lead; SLA targets
                follow. Demo stated once by the chip. */}
            <StatusLine demo={visibleTickets.some((t) => t.demo?.dataOrigin === "demo_seed")}>
              {breachedOpen > 0
                ? `${breachedOpen} breached · ${open} open. `
                : open > 0
                  ? `${open} open · none breached. `
                  : "No open tickets. "}
              {supportMember
                ? `Only tickets assigned to you (${supportMember.role}).`
                : isClient
                  ? "Your tickets with the agency."
                  : "Response targets — P1 4 hours · P2 24 hours · P3 72 hours · P4 5 business days (09:00–19:00 IST, Mon–Sat)."}
            </StatusLine>
          </div>
        ) : (
          <h2 style={{ margin: "0 0 12px", fontSize: 15, fontWeight: 650, color: P.heading }}>
            {role === "account_manager" && amClients.length === 0 ? "No clients assigned yet" : "No tickets yet"}
          </h2>
        )}
        {/* R42 (Run41 law 2/6): search + chips + Raise stay directly
            above the queue they filter/act on, reachable mid-scroll.
            Status line (evidence/scope) stays above, outside the bar.
            The disabled-Raise reason sits below the bar (aria-describedby)
            so it stays visible without permanently inflating sticky height. */}
        <StickyToolbar label="Filter tickets">
          {!isClient && hasAny ? (
            <span className="tik-search-wrap" style={{ flex: "1 1 220px", maxWidth: 360 }}>
              <label htmlFor="tik-search" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>Search tickets</label>
              <form role="search" onSubmit={(e) => e.preventDefault()}><input id="tik-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search title, client or ticket ID" style={{ fontFamily: inter, fontSize: 14, minHeight: 44, width: "100%", padding: "9px 12px", borderRadius: 9, border: `1px solid ${P.border}`, background: P.card, color: P.text }} /></form>
            </span>
          ) : null}
          {hasAny ? (
            <span className="tik-chip-row" role="group" aria-label="Filter tickets. Sorted breached and open first, then soonest due, resolved last." style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
              {counts.filter(({ key, n }) => n > 0 || filter === key).map(({ key, label, n }) => (
                <button key={key} type="button" className="tik-chip" aria-pressed={filter === key}
                  onClick={() => setFilter(filter === key ? "all" : key)}
                  style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, minHeight: 44, padding: "8px 14px", borderRadius: 999, border: `1px solid ${P.hairline}`, background: P.card, color: P.text, cursor: "pointer" }}>
                  {label} · <span style={{ fontVariantNumeric: "tabular-nums" }}>{n}</span>
                </button>
              ))}
            </span>
          ) : null}
          {filter !== "all" ? (
            <button type="button" onClick={() => setFilter("all")} className="tik-link"
              style={{ fontFamily: inter, fontSize: 12, background: "none", border: "none", padding: "6px 0", minHeight: 44, display: "inline-flex", alignItems: "center", color: P.accent, cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
              Clear filter — show all
            </button>
          ) : null}
          {!supportMember ? (
            <span className="tik-raise-wrap" style={{ marginLeft: "auto", display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <button type="button" className="tik-secondary tik-raise-btn"
                aria-expanded={raiseOpen} disabled={!canRaise}
                aria-describedby={!canRaise ? "tik-raise-reason" : undefined}
                onClick={() => { setRaiseOpen(!raiseOpen); if (!raiseOpen) setExpanded(null); }}
                style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "9px 16px", minHeight: 44, borderRadius: 9, border: `1px solid ${P.border}`, background: !canRaise ? P.sunken : P.card, color: !canRaise ? P.secondary : P.text, cursor: canRaise ? "pointer" : "not-allowed" }}>
                {isClient ? "Raise a ticket" : "Raise for a client"}
              </button>
            </span>
          ) : null}
        </StickyToolbar>
        {!supportMember && !canRaise ? (
          <p id="tik-raise-reason" style={{ margin: "8px 0 12px", fontSize: 13, color: P.secondary }}>
            No clients assigned yet — a ticket can be raised here once assignment setup is complete.
          </p>
        ) : null}
          {raiseOpen ? (
            <form style={{ margin: "0 0 12px", background: P.card, border: `1px solid ${P.hairline}`, borderRadius: 12, padding: 16 }} onSubmit={(e) => { e.preventDefault(); const client = isClient ? raiseClients[0] : raiseClients.find((c) => c.id === (raiseClientId || raiseClients[0]?.id)); if (!client || !raiseTitle.trim()) return; const id = `LOCAL-${raisedLocal.length + 1}`; setRaisedLocal((prev) => [{ id, title: raiseTitle.trim(), clientId: client.id, clientName: client.name, raisedBy: isClient ? client.name : "Agency team", status: "open", priority: "medium", slaDue: "To be confirmed", slaBreached: false }, ...prev]); setRaiseTitle(""); setRaiseOpen(false); setFilter("all"); setNotice(`Ticket ${id} added in this workspace view — setup pending, not saved or sent yet.`); }}>
              <p style={{ margin: "0 0 12px", color: P.secondary, fontSize: body, lineHeight: 1.55 }}>
                Setup pending — this ticket will not be saved or sent yet.
              </p>
              {!isClient && raiseClients.length > 0 ? (
                <div style={{ marginBottom: 12 }}>
                  <label htmlFor="tik-raise-client" style={{ display: "block", fontSize: 12, fontWeight: 650, marginBottom: 6 }}>Client</label>
                  <select id="tik-raise-client" value={raiseClientId || raiseClients[0]?.id || ""} onChange={(e) => setRaiseClientId(e.target.value)}
                    style={{ fontFamily: inter, fontSize: 14, minHeight: 44, width: "100%", maxWidth: 360, padding: "9px 12px", borderRadius: 9, border: `1px solid ${P.border}`, background: P.card, color: P.text }}>
                    {raiseClients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
              ) : null}
              <label htmlFor="tik-raise-title" style={{ display: "block", fontSize: 12, fontWeight: 650, marginBottom: 6 }}>What do you need help with? (required)</label>
              <input id="tik-raise-title" type="text" value={raiseTitle} onChange={(e) => setRaiseTitle(e.target.value)}
                style={{ fontFamily: inter, fontSize: 14, minHeight: 44, width: "100%", padding: "9px 12px", borderRadius: 9, border: `1px solid ${P.border}`, background: P.card, color: P.text }} />
              <div className="tik-actions" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
                <button type="submit" className="tik-primary" disabled={!raiseTitle.trim() || raiseClients.length === 0}
                  style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "9px 16px", minHeight: 44, borderRadius: 9, border: `1px solid ${raiseTitle.trim() ? P.accent : P.border}`, background: raiseTitle.trim() ? P.accent : P.sunken, color: raiseTitle.trim() ? P.onAccent : P.secondary, cursor: raiseTitle.trim() ? "pointer" : "not-allowed" }}>
                  Add ticket
                </button>
                <button type="button" className="tik-secondary" onClick={() => setRaiseOpen(false)}
                  style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "9px 16px", minHeight: 44, borderRadius: 9, border: `1px solid ${P.border}`, background: P.card, color: P.text, cursor: "pointer" }}>Cancel</button>
              </div>
              {!raiseTitle.trim() ? <p style={{ margin: "8px 0 0", color: P.muted, fontSize: 12 }}>Add a short title first — a ticket without one cannot be added.</p> : null}
            </form>
          ) : null}
        {noticeBlock}
        {visibleTickets.length === 0 ? (
          <div
            style={{ background: `color-mix(in srgb, ${P.card2} 42%, ${P.card})`, border: `1px solid ${P.hairline}`, borderRadius: 14, padding: 20 }}
          >
            <p style={{ margin: 0, color: P.secondary, fontSize: body, lineHeight: 1.55 }}>
              {role === "account_manager" && amClients.length === 0
                ? "Tickets appear here once clients are assigned to you."
                : isClient
                  ? "If you need help, raise a ticket above — setup is pending, so it will not be saved or sent yet."
                  : "New tickets appear here when a client raises one. Triage sits with Support / Admin / the Account Manager."}
            </p>
          </div>
        ) : rows.length === 0 ? (
          <div
            style={{ background: `color-mix(in srgb, ${P.card2} 42%, ${P.card})`, border: `1px solid ${P.hairline}`, borderRadius: 14, padding: 20 }}
          >
            <p style={{ margin: "0 0 4px", fontSize: 15, fontWeight: 600 }}>
              {search.trim() ? `No tickets match “${search.trim()}”.` : `No ${filterLabel[filter]} tickets.`}
            </p>
            <p style={{ margin: "0 0 14px", color: P.secondary, fontSize: body, lineHeight: 1.55 }}>
              {search.trim() ? "Nothing in this queue matches that search — the tickets themselves are unchanged." : "The filter hides every ticket in this view."}
            </p>
            <button
              type="button"
              onClick={() => { setFilter("all"); setSearch(""); }}
              className="tik-primary"
              style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "9px 16px", minHeight: 44, borderRadius: 9, border: `1px solid ${P.accent}`, background: P.accent, color: P.onAccent, cursor: "pointer" }}
            >
              {search.trim() ? "Clear search — show all" : "Clear filter — show all"}
            </button>
          </div>
        ) : (
          <div>
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 10 }}>
              {rows.map(({ t, breachedOpen: isBreachedOpen, resolvedLate: isResolvedLate }) => {
                const isOpen = expanded === t.id;
                const detailId = `tik-detail-${t.id}`;
                const sp = statusPill(t.status, P);
                const nextStep = isBreachedOpen
                  ? "Next step: the handler responds to the client and resolves the cause. The breach is already flagged — it is not waiting on a timer."
                  : isClosed(t.status)
                    ? isResolvedLate
                      ? "Next step: none — resolved. It breached its SLA and was resolved late; that is recorded, not hidden."
                      : "Next step: none — resolved."
                    : t.status === "in_progress"
                      ? "Next step: the handler resolves with a note."
                      : "Next step: reply before the SLA due time above.";
                return (
                  <li
                    key={t.id}
                    style={{ background: P.card, border: `1px solid ${P.hairline}`, borderRadius: 10, overflow: "hidden", boxShadow: "0 1px 2px rgba(43, 32, 36, 0.035)" }}
                  >
                    {/* EC-02: the whole row is a real <button>. */}
                    <button
                      type="button"
                      className="tik-row-btn"
                      aria-expanded={isOpen}
                      aria-controls={detailId}
                      onClick={() => toggle(t.id)}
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
                        <span className="tik-title mh-title-2line" style={{ fontSize: 15, fontWeight: 650, color: P.heading }}>
                          {t.title}
                        </span>
                        <span style={{ display: "block", marginTop: 3, fontSize: 12, color: P.secondary, fontVariantNumeric: "tabular-nums", lineHeight: 1.45 }}>
                          {t.id}{!isClient ? ` · ${t.clientName}` : ""} · due {t.slaDue}
                          {t.priority === "high" ? " · High priority" : ""}
                          {isBreachedOpen ? <span style={{ color: P.redText, fontWeight: 700 }}> · SLA breached</span> : null}
                          {isResolvedLate ? " · SLA breached — resolved late" : ""}
                          {assignees[t.id] && !isClient ? ` · Assigned to ${assignees[t.id]}` : ""}
                          {escalatedIds.has(t.id) ? " · Escalated (this view)" : ""}
                        </span>
                      </span>
                      <span
                        className="tik-pill"
                        style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 700, padding: "4px 10px", borderRadius: 999, border: `1px solid ${sp.border}`, background: sp.bg, color: sp.color, whiteSpace: "nowrap" }}
                      >
                        <StatusIcon name={sp.icon} />
                        {STATUS_LABEL[t.status]}
                      </span>
                      <span className="tik-chev" aria-hidden="true" style={{ display: "inline-flex", color: P.muted }}>
                        <StatusIcon name="chevron" />
                      </span>
                    </button>

                    {/* EC-02 detail: grid-rows 0fr -> 1fr, independent per row. */}
                    <div id={detailId} className="tik-detail" data-open={isOpen} inert={!isOpen ? true : undefined}>
                      <div className="tik-detail-inner">
                        <div className="tik-detail-body" style={{ padding: "2px 16px 16px", borderTop: `1px solid ${P.hairline}`, background: `color-mix(in srgb, ${P.sunken} 32%, ${P.card})` }}>
                          {/* F-B01 evidence before decision: honest empty
                              thread slot; local replies live here in
                              order, labelled not sent. */}
                          <div style={{ marginTop: 12, border: `1px dashed ${P.borderStrong}`, borderRadius: 10, padding: "12px 14px", background: P.card }}>
                            <p style={{ margin: 0, fontSize: body, fontWeight: 650, color: P.heading }}>Original message not connected</p>
                            <p style={{ margin: "4px 0 0", fontSize: body, color: P.secondary, lineHeight: 1.55 }}>
                              No ticket description or thread is stored in this view yet. {PRIORITY_LABEL[t.priority]} · SLA due <span style={{ fontVariantNumeric: "tabular-nums" }}>{t.slaDue}</span>{isBreachedOpen ? " — due time has passed, so this ticket shows breached." : "."}
                            </p>
                            {(replies[t.id] ?? []).map((r, i) => (
                              <p key={i} style={{ margin: "8px 0 0", fontSize: body, color: P.secondary, lineHeight: 1.55 }}><strong>{r.by} (this view only — not sent):</strong> {r.text}</p>
                            ))}
                            {resolutionNotes[t.id] ? <p style={{ margin: "8px 0 0", fontSize: body, color: P.secondary, lineHeight: 1.55 }}>Resolution note (this view only): {resolutionNotes[t.id]}</p> : null}
                          </div>
                          {!isClosed(t.status) ? (
                            <div style={{ marginTop: 12 }}>
                              <div className="tik-actions" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                <button type="button" className={panelFor?.id === t.id ? "tik-secondary" : "tik-primary"} aria-expanded={panelFor?.id === t.id && panelFor.kind === "reply"}
                                  onClick={() => { setPanelFor(panelFor?.id === t.id && panelFor.kind === "reply" ? null : { id: t.id, kind: "reply" }); setDraft(""); }} style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "9px 16px", minHeight: 44, borderRadius: 9, border: `1px solid ${panelFor?.id === t.id ? P.border : P.accent}`, background: panelFor?.id === t.id ? P.card : P.accent, color: panelFor?.id === t.id ? P.text : P.onAccent, cursor: "pointer" }}>{isClient ? "Add information" : "Reply"}</button>
                                {!isClient ? (
                                  <button type="button" className="tik-secondary" aria-expanded={panelFor?.id === t.id && panelFor.kind === "resolve"}
                                    onClick={() => { setPanelFor(panelFor?.id === t.id && panelFor.kind === "resolve" ? null : { id: t.id, kind: "resolve" }); setDraft(""); }} style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "9px 16px", minHeight: 44, borderRadius: 9, border: `1px solid ${P.border}`, background: P.card, color: P.text, cursor: "pointer" }}>Resolve with note</button>
                                ) : null}
                              </div>
                              {panelFor?.id === t.id ? (
                                <div style={{ marginTop: 12 }}>
                                  <label htmlFor={`tik-draft-${t.id}`} style={{ display: "block", fontSize: 12, fontWeight: 650, marginBottom: 6 }}>
                                    {panelFor.kind === "reply" ? (isClient ? "Add information (required)" : "Reply to the client (required)") : "Resolution note (required)"}
                                  </label>
                                  <textarea id={`tik-draft-${t.id}`} value={draft} onChange={(e) => setDraft(e.target.value)} rows={3}
                                    style={{ fontFamily: inter, fontSize: 14, width: "100%", padding: "9px 12px", borderRadius: 9, border: `1px solid ${P.border}`, background: P.card, color: P.text }} />
                                  <div className="tik-actions" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                                    <button type="button" className="tik-primary" disabled={!draft.trim()}
                                      onClick={() => {
                                        if (panelFor.kind === "reply") {
                                          setReplies((prev) => ({ ...prev, [t.id]: [...(prev[t.id] ?? []), { by: isClient ? t.clientName : "Agency team", text: draft.trim() }] }));
                                          setNotice(`${isClient ? "Information" : "Reply"} added to ${t.id} in this workspace view — setup pending, not saved or sent yet.`);
                                        } else {
                                          setStatusOverride((prev) => ({ ...prev, [t.id]: "resolved" }));
                                          setResolutionNotes((prev) => ({ ...prev, [t.id]: draft.trim() }));
                                          setNotice(`${t.id} marked resolved in this workspace view — setup pending, not saved yet.`);
                                        }
                                        setPanelFor(null); setDraft("");
                                      }}
                                      style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "9px 16px", minHeight: 44, borderRadius: 9, border: `1px solid ${draft.trim() ? P.accent : P.border}`, background: draft.trim() ? P.accent : P.sunken, color: draft.trim() ? P.onAccent : P.secondary, cursor: draft.trim() ? "pointer" : "not-allowed" }}>
                                      {panelFor.kind === "reply" ? (isClient ? "Add information (not sent)" : "Add reply (not sent)") : "Mark resolved (this view)"}
                                    </button>
                                    <button type="button" className="tik-secondary" onClick={() => setPanelFor(null)} style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "9px 16px", minHeight: 44, borderRadius: 9, border: `1px solid ${P.border}`, background: P.card, color: P.text, cursor: "pointer" }}>Cancel</button>
                                  </div>
                                  {!draft.trim() ? <p style={{ margin: "8px 0 0", color: P.muted, fontSize: 12 }}>{panelFor.kind === "reply" ? "Write the reply first — an empty reply cannot be added." : "Add a resolution note first — a ticket cannot be resolved without one."}</p> : null}
                                </div>
                              ) : null}
                              {!isClient ? (
                                <div style={{ marginTop: 16 }}>
                                  <div>
                                    <label htmlFor={`tik-assign-${t.id}`} style={{ display: "block", fontSize: 12, fontWeight: 650, marginBottom: 6 }}>Assign to</label>
                                    <select id={`tik-assign-${t.id}`} value={assignees[t.id] ?? ""}
                                      onChange={(e) => { if (!e.target.value) return; setAssignees((prev) => ({ ...prev, [t.id]: e.target.value })); setNotice(`${t.id} assigned to ${e.target.value} in this workspace view — setup pending, not saved yet.`); }}
                                      style={{ fontFamily: inter, fontSize: 14, minHeight: 44, padding: "9px 12px", borderRadius: 9, border: `1px solid ${P.border}`, background: P.card, color: P.text }}>
                                      <option value="">Choose a team member</option>
                                      {teamMembers.map((m) => <option key={m.id} value={m.name}>{m.name} — {m.role}</option>)}
                                    </select>
                                  </div>
                                  <div style={{ marginTop: 14, paddingTop: 10, borderTop: `1px solid ${P.border}` }}>
                                  <button type="button" className="tik-link" disabled={escalatedIds.has(t.id)}
                                    onClick={() => { setEscalatedIds((prev) => new Set(prev).add(t.id)); setNotice(`${t.id} marked escalated in this workspace view — setup pending, nobody was notified yet.`); }}
                                    style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, padding: "6px 0", minHeight: 44, background: "none", border: "none", color: escalatedIds.has(t.id) ? P.secondary : P.accent, cursor: escalatedIds.has(t.id) ? "not-allowed" : "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>
                                    {escalatedIds.has(t.id) ? "Escalated (this view)" : "Escalate"}
                                  </button>
                                  {escalatedIds.has(t.id) ? <span style={{ marginLeft: 8, fontSize: 12, color: P.muted }}>Already escalated in this view — nobody was notified.</span> : null}
                                  </div>
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                          <p style={{ margin: "10px 0 0", fontSize: body, color: P.secondary, lineHeight: 1.55 }}>
                            Raised by {t.raisedBy}{assignees[t.id] && !isClient ? ` · Assigned to ${assignees[t.id]}` : ""}
                          </p>
                          <p style={{ margin: "6px 0 0", fontSize: body, color: P.secondary, lineHeight: 1.55 }}>{nextStep}</p>
                          {/* Cross-link (R-08): the client link renders only
                              for staff roles that can see Clients. Client
                              rows carry no cross-link. */}
                          {!isClient && onOpenClient && canViewSection(role, "clients") ? (
                            <p style={{ margin: "10px 0 0", fontSize: 12, color: P.muted }}>
                              <button
                                type="button"
                                onClick={() => onOpenClient(t.clientId)}
                                aria-label={`Open ${t.clientName}`}
                                className="tik-link"
                                style={{ fontFamily: inter, fontSize: 12, background: "none", border: "none", padding: "6px 0", minHeight: 44, display: "inline-flex", alignItems: "center", color: P.accent, cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}
                              >
                                Open {t.clientName} →
                              </button>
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
