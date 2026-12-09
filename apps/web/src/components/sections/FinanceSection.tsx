// FinanceSection — Mad Hunt Media OS (Run 11 build, roster-adapted).
// Real named roster with an empty invoice register: finance renders the
// setup-pending empty state, never zero-rupee totals. Presentational:
// reads '@/lib/data', no fetching, no API calls.
//
// MONEY — CRITICAL RULE (SPEED-GUARDRAILS §1, Run 6 defect):
// Every figure derives from the invoice register at render time. December
// billed / collected come from the scoped invoices (issued in the selected
// month = billed; only status 'paid' counts as collected); all-time figures
// are sums over the scoped register. NOTHING here hardcodes a money figure
// and NOTHING copies one figure into another row. A client's invoice total
// is a RETAINER (base + GST) — it is NOT collections and must never appear
// as collected. Outstanding is derived: billed - collected.
// SCOPE FIRST, THEN COMPUTE (F-310, D-RS-10): the client role's summary +
// register are its own invoices only; the Account Manager's are their
// ASSIGNED clients only (am.clients — never the agency-wide
// decemberTotals()); Super Admin sees all. No agency totals for AM, no
// other-client money for the client (D-RS-01).
// REFUSALS (D-RS-04): Team and Admin get an explicit refusal panel naming
// their world and where their work lives — never a silent empty list.
// SURFACE (Run 12): every role renders on the calm ivory/paper canvas;
// maroon is accent/action only, red is urgency only. The client role
// renders in the
// client's language ("My invoices", "What you owe"), with no Client column
// (CF-13) and no agency figures. The demo pill lives in the shell
// footer only (R-16) — this file renders no demo pill line and no build ID.
// NO OPTIMISTIC MONEY STATE: there is no backend, so no control here
// records a payment or marks an invoice paid. The chase list carries
// plain-text guidance instead of a fake button (CF-09) — a button that
// pretends to move money is worse than no button.
"use client";

import { useState } from "react";
import { DemoDataChip } from "@/components/ui/DemoDataChip";
import {
  clients,
  invoices,
  teamMembers,
  DEMO_CLIENT_ID,
  DEMO_MONTH_PREFIX,
  DEMO_SEED_ACTIVE,
  urgencyText,
  urgencyTint,
} from "@/lib/data";
import { DEMO_IDS } from "@/components/shell/Sidebar";
import { theme, type Role } from "@/lib/theme";
import { canViewSection, clientScopeFor, filterByClientScope } from "@/lib/roles";
import PortalAmContact from "@/components/portal/PortalAmContact";
import { Form, SearchInput } from "@/components/ui/Form";
import { Pagination } from "@/components/ui/ListPrimitives";
import { paginate } from "@/lib/pagination";
import { homeClock, invoiceDescriptionLabel } from "./homeHelpers";
import type { Client, Invoice } from "@/lib/data";


const inr = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

// Roster contract (real named clients): status may be 'setup_pending',
// retainer/contact fields may be null, and relationship / evidence /
// services / setup fields are optional. Read them defensively so the UI
// never invents money or a contact for a real client (no zero-rupee
// retainer, no fake totals) whatever exact optional fields data.ts sets.
type RosterClient = Omit<
  Client,
  "status" | "retainerBase" | "retainerTax" | "retainerTotal" | "contactName" | "gstin" | "phone" | "email" | "niche"
> & {
  status: string;
  retainerBase?: number | null;
  retainerTax?: number | null;
  retainerTotal?: number | null;
  contactName?: string | null;
  gstin?: string | null;
  phone?: string | null;
  email?: string | null;
  niche?: string | null;
  [key: string]: unknown;
};
const asRoster = (c: Client): RosterClient => c as unknown as RosterClient;
const isSetupPending = (c: Client) => asRoster(c).status === "setup_pending";
// Client role is SkillUp only: trust DEMO_CLIENT_ID, but if it does not
// resolve in the roster, fall back to the SkillUp-named client rather
// than opening any other real client.
function ownClientOf(list: Client[]): Client | undefined {
  return (
    list.find((c) => c.id === DEMO_CLIENT_ID) ??
    list.find((c) => c.name.toLowerCase().replace(/[^a-z]/g, "").includes("skillup"))
  );
}



// Run 12 visual polish — locked palette via semantic vars (shared worker
// owns the token values; fallbacks are the locked hexes so this section is
// correct even before that pass lands). Ivory page, paper cards, maroon as
// accent/action only, red for urgency only. No gradients/glass/heavy shadow.
const V = {
  page: "var(--surface-page)",
  card: "var(--surface-card)",
  raised: "var(--surface-raised)",
  sunken: "var(--surface-sunken)",
  ink: "var(--text-primary)",
  secondary: "var(--text-secondary)",
  muted: "var(--text-muted)",
  inverse: "var(--surface-inverse)",
  onInverse: "var(--text-on-inverse)",
  accent: "var(--accent, var(--surface-brand))",
  onAccent: "var(--text-on-accent)",
  border: "var(--border)",
  borderStrong: "var(--border-strong)",
  danger: urgencyText, // R31-B: amber while demo, red only for real urgency
  dangerTint: urgencyTint,
  success: "var(--success)",
  successTint: "var(--success-tint, var(--mh-success-tint-light))",
  warning: "var(--warning)",
  warningTint: "var(--warning-tint, var(--mh-warning-tint-light))",
  clay: "var(--clay)",
  brass: "var(--brass)",
} as const;

// Run 15 one-clock fix (F-347 residual): due-date urgency is measured
// from the real current Asia/Kolkata calendar day — the same single
// homeClock() reading Home uses — never from a frozen seed date.
// Setup-pending roster entries have no invoices/tasks, so no urgency
// renders for them; urgency appears only where a real due date exists.
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_FULL = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function parseDay(s: string): number {
  const [y, m, d] = s.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}
function daysUntil(due: string, todayIst: string): number {
  return Math.round((parseDay(due) - parseDay(todayIst)) / 86400000);
}
function fmtDay(s: string): string {
  const [, m, d] = s.split("-").map(Number);
  return `${d} ${MONTHS_SHORT[m - 1]}`;
}
function fmtMonthYear(prefix: string): string {
  const [y, m] = prefix.split("-").map(Number);
  return `${MONTHS_FULL[m - 1]} ${y}`;
}
function dueUrgency(due: string, todayIst: string): string {
  const n = daysUntil(due, todayIst);
  if (n < 0) return n === -1 ? "Overdue by 1 day" : `Overdue by ${-n} days`;
  if (n === 0) return "Due today";
  if (n === 1) return "Due tomorrow";
  return `Due in ${n} days`;
}
function prettyStatus(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Status tokens (icon + word + colour). Run 12: one light-surface
// vocabulary for every role — sage / brass / danger tints on paper.
const STATUS_TOKEN = {
  paid: { text: V.success, tint: V.successTint },
  // R39: pending (not yet due) is routine — neutral; amber/red stay for
  // overdue urgency, which the Due column also words.
  pending: { text: V.secondary, tint: V.raised },
  overdue: { text: V.danger, tint: V.dangerTint },
} as const;

function StatusIcon({ kind }: { kind: "paid" | "pending" | "overdue" }): React.ReactElement {
  const common = {
    width: 13,
    height: 13,
    viewBox: "0 0 14 14",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    style: { flexShrink: 0 },
    "aria-hidden": true,
  };
  if (kind === "paid")
    return (
      <svg {...common}>
        <circle cx="7" cy="7" r="5.5" />
        <path d="M4.6 7.2l1.7 1.7 3.1-3.6" />
      </svg>
    );
  if (kind === "pending")
    return (
      <svg {...common}>
        <circle cx="7" cy="7" r="5.5" />
        <path d="M7 4v3.2l2.2 1.4" />
      </svg>
    );
  return (
    <svg {...common}>
      <path d="M7 1.8L13 12H1L7 1.8z" />
      <path d="M7 5.4v3" />
      <path d="M7 10.2v.1" />
    </svg>
  );
}

function StatusPill({
  status,
  redAllowed = true,
}: {
  status: "paid" | "pending" | "overdue";
  redAllowed?: boolean;
  // Kept for call-site compatibility; Run 12 has one light surface.
  light?: boolean;
}): React.ReactElement {
  const base: React.CSSProperties = {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    fontFamily: theme.fonts.ui,
    fontSize: 12,
    fontWeight: 600,
    lineHeight: 1.35,
    padding: "3px 10px",
    borderRadius: 999,
    whiteSpace: "nowrap",
  };
  if (status === "overdue" && redAllowed) {
    // The screen's single red accent; later overdue pills use the tint.
    return (
      <span style={{ ...base, backgroundColor: V.danger, color: V.onAccent, border: `1px solid ${V.danger}` }}>
        <StatusIcon kind="overdue" />
        Overdue
      </span>
    );
  }
  const tok = STATUS_TOKEN[status];
  return (
    <span style={{ ...base, backgroundColor: tok.tint, color: tok.text, border: `1px solid ${status === "pending" ? V.border : tok.text}` }}>
      <StatusIcon kind={status} />
      {prettyStatus(status)}
    </span>
  );
}

// One calm surface for every role (Run 12): ivory page, paper cards,
// raised/sunken for inset grouping, ink text. Maroon is accent/action
// only; it is never the canvas.
function palette(_role: Role) {
  return {
    page: V.page,
    card: V.card,
    raised: V.raised,
    sunken: V.sunken,
    border: V.border,
    borderStrong: V.borderStrong,
    hairline: V.border,
    text: V.ink,
    secondary: V.secondary,
    muted: V.muted,
    heading: V.ink,
    accent: V.accent,
    light: true,
  };
}

type Filter = "all" | "paid" | "pending" | "overdue";
type SortKey = "due" | "total" | "issued";

export default function FinanceSection({
  role,
  onOpenClient,
  onNavigate,
  initialInvoiceId,
}: {
  role: Role;
  // Optional cross-link (passed by page.tsx): the Client cell opens that
  // client's detail. Without it the name renders as plain text.
  onOpenClient?: (clientId: string) => void;
  // Optional back-link for the refusal panel (passed by page.tsx).
  onNavigate?: (section: string) => void;
  // Exact-object deep link (?invoice=, page-validated): the register
  // opens on that invoice's month with filters cleared so its
  // data-invoice-id row exists for the shell to focus/outline.
  initialInvoiceId?: string | null;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [month, setMonth] = useState<string>(DEMO_MONTH_PREFIX);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "due", dir: 1 });
  // R27-F register pagination: manual page is keyed by the exact view
  // (role/filter/query/month/sort); any change falls back to page 1 — or
  // to the deep-linked invoice's page, so ?invoice= still lands on a
  // rendered row for the shell focus probe.
  const [manualPage, setManualPage] = useState<{ page: number; key: string } | null>(null);

  // DS-12 (F-319): filter / month / sort state is per-role — a role switch
  // resets it to defaults, so the new room never opens in the old room's
  // filtered month or sort.
  const [prevRole, setPrevRole] = useState(role);
  if (prevRole !== role) {
    setPrevRole(role);
    setFilter("all"); setQuery("");
    setMonth(DEMO_MONTH_PREFIX);
    setSort({ key: "due", dir: 1 });
  }

  // Deep-linked invoice: land on its issued month (a prior-month
  // overdue row is otherwise absent from the register and the shell's
  // [data-invoice-id] focus probe finds nothing).
  const [prevInitialInvoiceId, setPrevInitialInvoiceId] =
    useState<string | null>(null);
  if (prevInitialInvoiceId !== (initialInvoiceId ?? null)) {
    setPrevInitialInvoiceId(initialInvoiceId ?? null);
    const target = initialInvoiceId
      ? invoices.find((i) => i.id === initialInvoiceId)
      : undefined;
    if (target) {
      setFilter("all"); setQuery("");
        setMonth(target.issuedDate.slice(0, 7));
    }
  }

  const P = palette(role);
  // One clock reading per render (same homeClock as Home): every
  // due/overdue judgement below derives from this IST day.
  const todayIst = homeClock().todayIst;
  const isClient = role === "client";

  // RUN 10 (F-302/F-307, D-RS-04) — Finance is refused outright for Team
  // (no money on any Team view) and for Admin (workload role, no money).
  // A refusal panel, never a silent empty list. Super Admin, Account
  // Manager (assigned clients only) and Client (own invoices only) pass.
  if (role === "team" || role === "admin") {
    return (
      <section aria-label="Finance" style={S.screen(P)}>
        <style>{css}</style>
        <div style={S.refusal(P)} role="alert">
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 650 }}>
            {role === "team"
              ? "Invoices and money are not shown to team accounts."
              : "Finance is not part of the Admin view."}
          </h2>
          <p style={{ margin: "8px 0 0" }}>
            {role === "team"
              ? "Your work is tasks, not money — your assigned work lives in Dashboard → Team."
              : "Admin is team and workload: approvals, tickets and clients. A Finance role is not set up yet, so money stays with the Super Admin (Account Manager sees assigned clients only)."}
          </p>
        </div>
        {onNavigate ? (
          <button type="button" onClick={() => onNavigate("dashboard")} className="mh-f-link" style={S.back(P)}>
            ← Back to Dashboard
          </button>
        ) : null}
      </section>
    );
  }

  // RUN 10 FIX (F-310, D-RS-10): scope FIRST, then compute. The client
  // role's summary + register are its own invoices only; the Account
  // Manager's are their ASSIGNED clients only (from am.clients — never
  // the agency-wide decemberTotals()); Super Admin sees all.
  const amClients = (
    teamMembers.find((m) => m.id === DEMO_IDS.accountManagerId)?.clients ?? []
  ).filter((id) => clients.some((c) => c.id === id));
  const ownClientId = ownClientOf(clients)?.id ?? DEMO_CLIENT_ID;
  const scopedInvoices = filterByClientScope(
    invoices,
    clientScopeFor(role, { assignedClientIds: amClients, ownClientId }),
  );

  // CF-02 fix — month navigation, derived from the months present in the
  // scoped register. The month switcher governs the summary, the chase
  // list and the register together.
  const months = Array.from(
    new Set(scopedInvoices.map((i) => i.issuedDate.slice(0, 7))),
  ).sort();
  const activeMonth = months.includes(month) ? month : months[months.length - 1] ?? DEMO_MONTH_PREFIX;
  const monthInvoices = scopedInvoices.filter((i) => i.issuedDate.startsWith(activeMonth));
  // Run16 X1 (P3): search scopes the WHOLE screen — headline figures,
  // chase list and register — across ALL months, not just the register
  // rows of the active month. A prior-month overdue/variance story
  // (PROPIL/TR scenarios) must surface in the headline when searched,
  // not hide below an unchanged "0 overdue" month summary. Status and
  // reconciliation words are searchable so "overdue"/"variance" work.
  const searchQuery = isClient ? "" : query.trim().toLowerCase();
  const searching = searchQuery.length > 0;
  const searchMatches = searching
    ? scopedInvoices.filter((i) =>
        `${i.id} ${i.clientName} ${i.description} ${i.status} ${
          i.reconciliation === "variance_flagged"
            ? "reconciliation variance flagged"
            : ""
        }`
          .toLowerCase()
          .includes(searchQuery),
      )
    : null;
  const effectiveInvoices = searchMatches ?? monthInvoices;
  const searchOverdue = effectiveInvoices.filter((i) => i.status === "overdue").length;
  const searchVariance = effectiveInvoices.filter(
    (i) => i.reconciliation === "variance_flagged",
  ).length;
  const monthBilled = effectiveInvoices.reduce((s, i) => s + i.total, 0);
  const monthCollected = effectiveInvoices
    .filter((i) => i.status === "paid")
    .reduce((s, i) => s + i.total, 0);
  const monthOutstanding = monthBilled - monthCollected;
  const monthPaid = effectiveInvoices.filter((i) => i.status === "paid").length;
  const monthPending = effectiveInvoices.filter((i) => i.status === "pending").length;
  const monthOverdue = effectiveInvoices.filter((i) => i.status === "overdue").length;

  // All-time figures (CF-01 fix — they belong on the money screen, not
  // only on the Super Admin home): sums over the scoped register, so AM
  // sees assigned clients' lifetime only, never agency totals.
  const allBilled = scopedInvoices.reduce((s, i) => s + i.total, 0);
  const allCollected = scopedInvoices
    .filter((i) => i.status === "paid")
    .reduce((s, i) => s + i.total, 0);
  const allOutstanding = allBilled - allCollected;
  const allOverdue = scopedInvoices.filter((i) => i.status === "overdue").length;
  const paidCount = scopedInvoices.filter((i) => i.status === "paid").length;

  // Unpaid invoices, earliest due first — the client hero and the
  // register's unpaid-first sort both derive from this ordering.
  const unpaidMonth = [...effectiveInvoices.filter((i) => i.status !== "paid")].sort((a, b) =>
    a.dueDate.localeCompare(b.dueDate),
  );

  // Register (F-B13): month/search scope, status chips, column-head sort.
  // Client filtering is search's job — no unbounded client-chip row.
  const sortRows = (rows: Invoice[]): Invoice[] => {
    const dir = sort.dir;
    const sorted = [...rows];
    if (sort.key === "due")
      sorted.sort(
        (a, b) =>
          Number(a.status === "paid") - Number(b.status === "paid") ||
          dir * a.dueDate.localeCompare(b.dueDate),
      );
    else if (sort.key === "total") sorted.sort((a, b) => dir * (a.total - b.total));
    else sorted.sort((a, b) => dir * a.issuedDate.localeCompare(b.issuedDate));
    return sorted;
  };
  const shownStaff = sortRows(
    effectiveInvoices.filter((i) => filter === "all" || i.status === filter),
  );
  const firstOverdueId = shownStaff.find((i) => i.status === "overdue")?.id;
  const shownTotal = shownStaff.reduce((s, i) => s + i.total, 0);
  const REGISTER_PAGE_SIZE = 25;
  const pageKey = `${role}|${filter}|${query}|${activeMonth}|${sort.key}${sort.dir}`;
  const deepLinkIndex = initialInvoiceId
    ? shownStaff.findIndex((i) => i.id === initialInvoiceId)
    : -1;
  const registerPage =
    manualPage?.key === pageKey
      ? manualPage.page
      : deepLinkIndex >= 0
        ? Math.floor(deepLinkIndex / REGISTER_PAGE_SIZE) + 1
        : 1;
  const registerSlice = paginate(shownStaff, registerPage, REGISTER_PAGE_SIZE);
  // R-04 — ONE red accent per screen: the first overdue register row
  // gets the red fill; later overdue pills render as outlines.
  const shownMonthTotal = monthInvoices.reduce((s, i) => s + i.total, 0);

  // Client-role copy (CF-11 fix): derived from the linked client record,
  // never a hardcoded name.
  const linkedClient = ownClientOf(clients);
  const canClients = canViewSection(role, "clients");

  const toggleSort = (key: SortKey) => {
    setSort((prev) =>
      prev.key === key ? { key, dir: prev.dir === 1 ? -1 : 1 } : { key, dir: 1 },
    );
  };

  return (
    <section aria-label="Finance" style={S.screen(P)}>
      <style>{css}</style>
      {/* Status line (F-B13): demo + scope stated once, here.
          Run24: shared StatusLine; register rows carry no chip. The
          Money block head, shown totals and the client hero keep one
          block-level chip each (money surfaces). */}
      {role === "account_manager" || isClient ? (
        <p style={{ ...S.note(P), margin: "0 0 10px" }}>
          {isClient ? `Your invoices — ${linkedClient ? linkedClient.name : "your organisation"} only.` : "Assigned clients only."}
        </p>
      ) : null}

      {/* R41 placement order: scope note -> month (summary scope) ->
          money decision -> outstanding/chase -> register, where search,
          status filter and pagination live with the list they control.
          Search is never a hero element above the answer. */}
      {scopedInvoices.length > 0 ? (
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginBottom: 2, borderBottom: `1px solid ${P.border}` }}>
          <div style={{ ...S.monthRow, margin: 0, borderBottom: "none" }} className="mh-f-monthrow" role="group" aria-label="Choose a month">
            {months.map((m) => {
              const n = scopedInvoices.filter((i) => i.issuedDate.startsWith(m)).length;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => { setMonth(m); setQuery(""); }}
                  aria-pressed={activeMonth === m}
                  className="mh-f-month" style={activeMonth === m ? S.monthChipActive(P) : S.monthChip(P)}
                >
                  {fmtMonthYear(m)} ({n})
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {monthInvoices.length === 0 ? (
        <div style={S.empty(P)}>
          <h2 style={{ margin: "0 0 6px", fontSize: 15, fontWeight: 650 }}>
            {scopedInvoices.length === 0
              ? role === "account_manager" && amClients.length === 0
                ? "No clients assigned to you yet"
                : isClient
                  ? "Nothing to pay right now"
                  : "No retainers or invoices yet"
              : `No invoices issued in ${fmtMonthYear(activeMonth)}`}
          </h2>
          <p style={{ margin: 0 }}>
            {scopedInvoices.length === 0
              ? role === "account_manager" && amClients.length === 0
                ? "The Super Admin assigns clients, and their finance will appear here."
                : isClient
                  ? DEMO_SEED_ACTIVE
                    ? "No demo invoices exist for SkillUpLemon: as Mad Hunt Media's house brand it carries no invoice story in this preview, so there is nothing to pay here and no amount is owed. Real invoices will appear here when issued."
                    : "No invoices have been issued to you yet. They will appear here when issued."
                  : `Next step: the Super Admin adds retainers and invoices (${clients.filter(isSetupPending).length} of ${clients.length} clients are still in setup). A Finance role is not set up yet, so billing stays with the Super Admin. Figures appear here only once real invoices exist — no zero totals are shown.`
              : "Pick another month above."}
          </p>
        </div>
      ) : searching && effectiveInvoices.length === 0 ? (
        <div style={S.empty(P)} role="status">
          <h2 style={{ margin: "0 0 6px", fontSize: 15, fontWeight: 650 }}>
            No invoices match “{query.trim()}” in any month.
          </h2>
          <p style={{ margin: 0 }}>The register itself is unchanged — clear the search to return to the month view.</p>
          <p style={{ margin: "10px 0 0" }}>
            <button type="button" onClick={() => setQuery("")} className="mh-f-link" style={S.inlineLink(P)}>
              Clear search
            </button>
          </p>
        </div>
      ) : isClient ? (
        <ClientMoney
          P={P}
          monthLabel={fmtMonthYear(activeMonth)}
          monthInvoices={monthInvoices}
          unpaid={unpaidMonth}
          paidSoFar={scopedInvoices
            .filter((i) => i.status === "paid")
            .reduce((s, i) => s + i.total, 0)}
          paidInvoices={paidCount}
          shownMonthTotal={shownMonthTotal}
          todayIst={todayIst}
        />
      ) : (
        <>
          {/* Money strip (one subject, one surface — §1.3): the month row
              first, then the all-time row. Figures are Inter 28px/600
              tabular, final value in the DOM from t=0 — never count-up. */}
          {searching ? (
            <p role="status" style={{ margin: "0 0 10px", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 13, fontWeight: 600 }}>
              <span>
                {effectiveInvoices.length} invoice{effectiveInvoices.length === 1 ? "" : "s"} match “{query.trim()}” across all months
                {searchOverdue > 0 ? ` · ${searchOverdue} overdue` : ""}
                {searchVariance > 0 ? ` · ${searchVariance} reconciliation variance flagged` : ""}
                . Figures below are for these matches only.
              </span>
              <button type="button" onClick={() => setQuery("")} className="mh-f-link" style={S.inlineLink(P)}>
                Clear search
              </button>
            </p>
          ) : null}
          <h2 style={{ ...S.h3(P), margin: "16px 0 10px", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span>Money — {searching ? "search matches" : fmtMonthYear(activeMonth)}</span>
            {scopedInvoices.some((i) => i.demo?.dataOrigin === "demo_seed") ? <><DemoDataChip /><span style={{ fontSize: 12, fontWeight: 500, color: P.secondary }}>Demo figures — not amounts owed.</span></> : null}
          </h2>
          <div style={S.strip(P)}>
            <div style={S.stripRow(P)} className="mh-strip-row">
              <MoneyFigure label="Billed" value={monthBilled} note={searching ? "Matching invoices only" : "Issued this month"} P={P} />
              <MoneyFigure
                label="Collected"
                value={monthCollected}
                note={`Paid invoices only — ${monthPaid} of ${effectiveInvoices.length} paid`}
                P={P}
              />
              <MoneyFigure
                emphasis
                label="Still to collect"
                value={monthOutstanding}
                note="Billed minus collected"
                P={P}
              />
            </div>
            {/* Outstanding/chase decision row: who needs chasing and by
                when, inside the money surface — before the register.
                Counts derive from the same effective (month/search)
                scope as the figures above; money scope unchanged. */}
            <div style={{ display: "flex", gap: "6px 24px", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", borderTop: `1px solid ${P.border}`, paddingTop: 12, marginTop: 2 }}>
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55, color: P.secondary, fontVariantNumeric: "tabular-nums" }}>
                {unpaidMonth.length > 0 ? (
                  <><strong style={{ color: P.text, fontWeight: 650 }}>Needs chasing</strong>{" — "}{monthPending} pending · {monthOverdue} overdue · earliest due {fmtDay(unpaidMonth[0].dueDate)} ({dueUrgency(unpaidMonth[0].dueDate, todayIst).toLowerCase()})</>
                ) : (
                  <><strong style={{ color: P.text, fontWeight: 650 }}>Nothing to chase</strong>{" — every invoice in this view is paid."}</>
                )}
              </p>
              <p style={{ ...S.note(P), margin: 0 }}>
                {role === "account_manager" ? "Your clients — all time" : "All time"}: billed {inr.format(allBilled)} · collected {inr.format(allCollected)} · outstanding {inr.format(allOutstanding)}{allOverdue > 0 ? ` · ${allOverdue} overdue` : ""}.
              </p>
            </div>
          </div>
        </>
      )}

      {/* ---------- REGISTER ---------- */}
      {monthInvoices.length > 0 && (effectiveInvoices.length > 0 || searching) && !isClient ? (
        <>
          <h2 style={{ ...S.h3(P), margin: "26px 0 6px" }}>Invoice register{searching ? ` — search “${query.trim()}”, all months` : ""}<span style={{ fontSize: 12, fontWeight: 500, color: P.secondary }}> · unpaid first</span></h2>
          {/* Register toolbar: search + status filter control this list;
              unavailable register actions sit at the far end, demoted
              below the money decision. Sort lives on the column heads. */}
          <div className="mh-f-toolbar" style={{ display: "flex", gap: "4px 16px", flexWrap: "wrap", alignItems: "center", marginBottom: 6 }}>
            <Form role="search" onSubmit={() => {}} className="mh-f-search" style={{ flex: "1 1 260px", maxWidth: 300, display: "flex" }}><SearchInput label="Search invoices" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search invoices — all months" style={{ flex: "1 1 220px", borderRadius: 10 }} /></Form>
            <div style={{ ...S.filters, margin: 0 }} role="group" aria-label="Filter invoices by status">
              {(["all", "paid", "pending", "overdue"] as Filter[]).map((f) => {
                const n =
                  f === "all"
                    ? effectiveInvoices.length
                    : effectiveInvoices.filter((i) => i.status === f).length;
                if (n === 0 && filter !== f) return null;
                return (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setFilter(f)}
                    aria-pressed={filter === f}
                    className="mh-f-chip" style={filter === f ? S.chipActive(P) : S.chip(P)}
                  >
                    {f === "all" ? "All" : prettyStatus(f)} ({n})
                  </button>
                );
              })}
            </div>
          </div>
          {shownStaff.length === 0 ? (
            <div style={S.empty(P)}>
              <p style={{ margin: 0 }}>
                {query.trim() ? `No invoices match “${query.trim()}” — clear the search to see the full register.` : `No ${filter === "all" ? "" : `${filter} `}invoices in ${fmtMonthYear(activeMonth)} — clear the filter to see the full register.`}
              </p>
              <p style={{ margin: "10px 0 0" }}>
                <button
                  type="button"
                  onClick={() => {
                    setFilter("all");
                    setQuery("");
                  }}
                  className="mh-f-link" style={S.inlineLink(P)}
                >
                  {query.trim() ? "Clear search and filters" : "Clear filters"}
                </button>
              </p>
            </div>
          ) : (
            <>
              <div style={S.tableWrap}>
                <table style={S.table} className="mh-table mh-f-table">
                  <thead>
                    <tr>
                      <th style={S.th} aria-sort={sort.key === "issued" ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
                        <button type="button" onClick={() => toggleSort("issued")} className="mh-f-sort" style={S.thBtn(P)}>Invoice{sort.key === "issued" ? (sort.dir === 1 ? " ↑" : " ↓") : ""}</button>
                      </th>
                      <th style={S.th}>Client</th>
                      <th style={S.thNum} aria-sort={sort.key === "total" ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
                        <button type="button" onClick={() => toggleSort("total")} className="mh-f-sort" style={S.thBtn(P)}>Amount{sort.key === "total" ? (sort.dir === 1 ? " ↑" : " ↓") : ""}</button>
                      </th>
                      <th style={S.th}>Status</th>
                      <th style={S.th} aria-sort={sort.key === "due" ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
                        <button type="button" onClick={() => toggleSort("due")} className="mh-f-sort" style={S.thBtn(P)}>Due{sort.key === "due" ? (sort.dir === 1 ? " ↑" : " ↓") : ""}</button>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {registerSlice.items.map((inv) => {
                      const reconciles = inv.base + inv.tax === inv.total;
                      return (
                        <tr key={inv.id} style={S.tr(P)} data-invoice-id={inv.id} tabIndex={-1}>
                          <td style={S.td} data-label="Invoice">
                            <span style={S.tdMain}>{inv.id}</span>
                            {!reconciles && (
                              <span style={S.reconcileFlag}> Does not reconcile</span>
                            )}
                            {inv.reconciliation === "variance_flagged" ? (
                              <span style={S.reconcileFlag}> Reconciliation variance flagged</span>
                            ) : null}
                          </td>
                          <td style={S.td} data-label="Client">
                            {onOpenClient && canClients ? (
                              <button
                                type="button"
                                onClick={() => onOpenClient(inv.clientId)}
                                className="mh-f-link" style={{ ...S.inlineLink(P), color: P.text, fontWeight: 600, padding: "10px 0", minHeight: 44, display: "inline-flex", alignItems: "center" }}
                                aria-label={`Open ${inv.clientName}`}
                              >
                                {inv.clientName}
                              </button>
                            ) : (
                              inv.clientName
                            )}
                          </td>
                          <td style={S.tdNum} data-label="Amount" title={`Base ${inr.format(inv.base)} + GST ${inr.format(inv.tax)}`}>
                            <span style={S.tdMain}>{inr.format(inv.total)}</span>
                          </td>
                          <td style={S.td} data-label="Status">
                            <StatusPill
                              status={inv.status}
                              redAllowed={inv.id === firstOverdueId}
                              light={P.light}
                            />
                          </td>
                          <td style={S.td} data-label="Due">
                            <span style={S.tdMain}>{fmtDay(inv.dueDate)}</span>
                            {inv.status !== "paid" ? (
                              <span style={{ display: "block", fontSize: 12, color: P.secondary }}>{dueUrgency(inv.dueDate, todayIst)}</span>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {/* CF-04 fix — the shown total is a visible line below the
                  table, NOT a table footer: it stays visible at every
                  width, including ≤480px, where the old tfoot was hidden. */}
              <p style={S.shownTotal}>
                Shown total ({shownStaff.length} invoices{registerSlice.totalPages > 1 ? ", all pages" : ""}) {inr.format(shownTotal)}
                {shownStaff.some((i) => i.demo?.dataOrigin === "demo_seed") ? <>{" "}<DemoDataChip /></> : null}
              </p>
              <Pagination slice={registerSlice} onPageChange={(page) => setManualPage({ page, key: pageKey })} label="Invoice register pages" />
              {shownStaff.some((i) => /mechanics fixture/i.test(i.description)) ? (
                <p style={S.note(P)}>Fixture rows are demo-scale mechanics fixtures — not retainers or amounts owed. Amounts include GST (hover an amount for the base + GST split).</p>
              ) : null}
              {/* R44: disabled register actions demoted below the register
                  they would act on — search/filter alone in the toolbar
                  above the rows, never a disabled trio as hero. */}
              <div className="mh-f-actions" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
                {role === "super_admin" ? <button type="button" disabled aria-disabled="true" style={S.disabledBtn(P)}>Issue invoice</button> : null}
                <button type="button" disabled aria-disabled="true" style={S.disabledBtn(P)}>Send reminders</button>
                {role === "super_admin" ? <button type="button" disabled aria-disabled="true" style={S.disabledBtn(P)}>Record payments</button> : null}
                <button type="button" disabled aria-disabled="true" style={S.disabledBtn(P)}>Download invoices / receipts</button>
              </div>
              <p style={{ ...S.note(P), margin: "6px 0 0" }}>
                Setup pending — issuing, reminders, payment recording and downloads aren&apos;t available yet, so nothing will be sent or recorded here.
              </p>
            </>
          )}
        </>
      ) : null}
      {/* F-326 (RP-15): the Account Manager contact strip, at the bottom of
          the client view — the same strip as on every client screen. */}
      {isClient ? (
        <div style={{ marginTop: 16 }}>
          <PortalAmContact onNavigate={onNavigate} />
        </div>
      ) : null}
    </section>
  );
}

// Client variant (§6.3): "What you owe" hero first — the client's only
// money question, answered in one glance — then paid history separated by
// a "Paid" heading rather than a filter. No chase list, no agency figures,
// no other client anywhere.
function ClientMoney({
  P,
  monthLabel,
  monthInvoices,
  unpaid,
  paidSoFar,
  paidInvoices,
  shownMonthTotal,
  todayIst,
}: {
  P: ReturnType<typeof palette>;
  monthLabel: string;
  monthInvoices: Invoice[];
  unpaid: Invoice[];
  paidSoFar: number;
  paidInvoices: number;
  shownMonthTotal: number;
  todayIst: string;
}): React.ReactElement {
  const firstUnpaid = unpaid[0] ?? null;
  const paid = [...monthInvoices.filter((i) => i.status === "paid")].sort((a, b) =>
    b.issuedDate.localeCompare(a.issuedDate),
  );
  return (
    <>
      <div style={S.stripHero(P)}>
        <h2 style={S.heroTitle(P)}>What you owe</h2>
        {monthInvoices.some((i) => i.demo?.dataOrigin === "demo_seed") ? <p style={{ margin: "8px 0 0" }}><DemoDataChip /></p> : null}
        {firstUnpaid ? (
          <>
            <p style={S.heroAmount}>{inr.format(firstUnpaid.total)}</p>
            <p style={S.heroLine}>
              {invoiceDescriptionLabel(firstUnpaid.description)} — due {fmtDay(firstUnpaid.dueDate)} (
              {dueUrgency(firstUnpaid.dueDate, todayIst).toLowerCase()}).
            </p>
            <p style={{ margin: "8px 0 0" }}>
              <StatusPill status={firstUnpaid.status} light={P.light} />
            </p>
            {unpaid.length > 1 ? (
              <p style={S.note(P)}>
                Plus {unpaid.length - 1} more unpaid invoice
                {unpaid.length > 2 ? "s" : ""} in {monthLabel}.
              </p>
            ) : null}
            <div style={{ marginTop: 12 }}>
              <button type="button" disabled aria-disabled="true" style={S.disabledBtn(P)}>Pay invoice</button>
              <p style={S.note(P)}>Setup pending — online payment isn't available yet, so no money will move here. Pay by {fmtDay(firstUnpaid.dueDate)} using the payment details on your invoice email.</p>
            </div>
          </>
        ) : (
          <p style={S.heroLine}>
            Nothing owed for {monthLabel} — all invoices paid.
          </p>
        )}
        <p style={S.stripContext}>
          {paidInvoices > 0
            ? `Paid so far: ${inr.format(paidSoFar)} across ${paidInvoices} paid invoices.`
            : "No paid invoices yet."}
        </p>
      </div>

      <h2 style={S.h3(P)}>Your invoices — {monthLabel}</h2>
      {unpaid.length > 0 ? (
        <ul style={S.invoiceList} className="mh-f-invoices">
          {unpaid.map((inv) => (
            <li key={inv.id} style={S.invoiceRow(P)} data-invoice-id={inv.id} tabIndex={-1}>
              <span style={S.tdMain}>{invoiceDescriptionLabel(inv.description)}</span>
              <span style={S.muted}>
                {inv.id} · Issued {fmtDay(inv.issuedDate)} · Due {fmtDay(inv.dueDate)} ·{" "}
                {dueUrgency(inv.dueDate, todayIst)}
              </span>
              <span style={S.invoiceAmount}>
                {inr.format(inv.total)}{" "}
                {/* Hero above spends the screen's single red (R-04); list
                    pills keep the word on an outline. */}
                <StatusPill status={inv.status} redAllowed={false} light={P.light} />
              </span>
              <button type="button" disabled aria-disabled="true" style={S.disabledBtn(P)}>Download invoice</button>
            </li>
          ))}
        </ul>
      ) : null}
      {paid.length > 0 ? (
        <>
          <p style={{ ...S.h3(P), margin: "18px 0 8px" }}>Paid</p>
          <ul style={S.invoiceList} className="mh-f-invoices">
            {paid.map((inv) => (
              <li key={inv.id} style={S.invoiceRow(P)} data-invoice-id={inv.id} tabIndex={-1}>
                <span style={S.tdMain}>{invoiceDescriptionLabel(inv.description)}</span>
                <span style={S.muted}>
                  {inv.id} · Issued {fmtDay(inv.issuedDate)}
                </span>
                <span style={S.invoiceAmount}>{inr.format(inv.total)}</span>
                <button type="button" disabled aria-disabled="true" style={S.disabledBtn(P)}>Download receipt</button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {monthInvoices.length === 0 || shownMonthTotal <= 0 ? null : (
        <p style={S.shownTotal}>
          Shown total ({monthInvoices.length} invoices) {inr.format(shownMonthTotal)}
          {monthInvoices.some((i) => i.demo?.dataOrigin === "demo_seed") ? <>{" "}<DemoDataChip /></> : null}
        </p>
      )}
    </>
  );
}

function MoneyFigure({
  label,
  value,
  note,
  P,
  emphasis = false,
}: {
  label: string;
  value: number;
  note: string;
  P: ReturnType<typeof palette>;
  // Visual only: the still-to-collect figure carries the maroon accent.
  emphasis?: boolean;
}): React.ReactElement {
  return (
    <span style={S.figure} className="mh-money-fig">
      <span style={S.figureLabel}>{label}</span>
      <span className="mh-fig-value" style={emphasis ? S.figureValueAccent(P) : S.figureValue(P)}>{inr.format(value)}</span>
      <span style={S.figureNote}>{note}</span>
    </span>
  );
}

const css = `
  .mh-table { border-collapse: collapse; width: 100%; }
  .mh-f-table tbody tr { transition: background-color 140ms ease; }
  .mh-f-table thead th:first-child { border-top-left-radius: 14px; }
  .mh-f-table thead th:last-child { border-top-right-radius: 14px; }
  .mh-f-table tbody tr:hover { background-color: var(--surface-raised); }
  .mh-strip-row > .mh-money-fig + .mh-money-fig { border-left: 1px solid var(--border); padding-left: 24px; }
  .mh-f-invoices li:first-child { border-top: none; }
  .mh-f-chip, .mh-f-month, .mh-f-sort { transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease; }
  .mh-f-chip[aria-pressed="false"]:hover { color: var(--text-primary); }
  .mh-f-month[aria-pressed="false"]:hover { color: var(--text-primary); }
  .mh-f-sort[aria-pressed="false"]:hover { color: var(--text-primary); }
  .mh-f-chip:active, .mh-f-sort:active { background-color: var(--surface-sunken); }
  .mh-f-link { transition: color 140ms ease; }
  .mh-f-link:hover { color: var(--text-primary); text-decoration: underline; text-underline-offset: 3px; }
  section[aria-label="Finance"] button:focus-visible {
    outline: 2px solid var(--accent, var(--surface-brand));
    outline-offset: 2px;
  }
  @media (prefers-reduced-motion: reduce) {
    .mh-f-table tbody tr, .mh-f-chip, .mh-f-month, .mh-f-sort, .mh-f-link { transition: none; }
  }
  @media (max-width: 768px) {
    .mh-f-search { flex-basis: 100% !important; max-width: none !important; }
    .mh-f-actions { margin-left: 0 !important; gap: 6px !important; }
    .mh-f-actions button { padding: 10px 6px !important; font-size: 12px !important; }
    .mh-strip-row { grid-template-columns: repeat(3, minmax(0, 1fr)) !important; gap: 0 12px !important; }
    .mh-strip-row > .mh-money-fig { padding: 10px 0; }
    .mh-strip-row > .mh-money-fig + .mh-money-fig { border-left: none; padding-left: 0; }
    .mh-strip-row .mh-fig-value { font-size: 19px !important; }
    .mh-f-month { flex: 0 1 auto !important; }
    .mh-table thead { display: none; }
    .mh-table, .mh-table tbody, .mh-table tr, .mh-table td { display: block; width: 100%; }
    .mh-table tr { border-top: 1px solid var(--border); padding: 10px 14px; box-sizing: border-box; }
    .mh-table tbody tr:first-child { border-top: none; }
    .mh-table td { border: none !important; padding: 2px 0 !important; text-align: left !important; white-space: normal !important; }
    .mh-table td::before {
      content: attr(data-label) ": ";
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      color: var(--text-muted);
    }
  }
`;

const S = {
  screen: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    color: P.text,
    fontFamily: theme.fonts.ui,
  }),
  h3: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    fontFamily: theme.fonts.ui,
    fontWeight: 650,
    fontSize: 15,
    margin: "22px 0 10px",
    color: P.heading,
  }),
  thBtn: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    background: "none", border: "none", padding: "12px 0", minHeight: 44,
    fontFamily: theme.fonts.ui, fontSize: 12, fontWeight: 700,
    letterSpacing: "0.05em", textTransform: "uppercase", color: P.secondary,
    cursor: "pointer",
  }),
  sub: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    margin: "0 0 14px",
    fontSize: 13,
    lineHeight: 1.5,
    color: P.secondary,
    fontVariantNumeric: "tabular-nums",
  }),
  disabledBtn: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    backgroundColor: P.sunken, color: P.secondary, border: `1px solid ${P.borderStrong}`,
    borderRadius: 10, padding: "10px 14px", minHeight: 44, fontFamily: theme.fonts.ui,
    fontSize: 13, fontWeight: 700, cursor: "not-allowed",
  }),
  back: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    background: "none",
    border: "none",
    padding: "12px 0",
    minHeight: 44,
    marginTop: 12,
    color: P.accent,
    fontFamily: theme.fonts.ui,
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
    textDecoration: "none",
  }),
  refusal: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    backgroundColor: P.card,
    border: `1px solid ${P.border}`,
    borderLeft: `3px solid ${V.clay}`,
    borderRadius: 12,
    padding: "16px 18px",
    fontSize: 14,
    lineHeight: 1.55,
    color: P.text,
  }),
  empty: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    backgroundColor: P.card,
    border: `1px solid ${P.border}`,
    borderRadius: 14,
    padding: "22px 20px",
    fontSize: 13,
    lineHeight: 1.55,
    color: P.secondary,
  }),
  // Month switcher: one sunken segmented track; the active month is the
  // maroon action. Filter chips below stay quieter (charcoal when active).
  monthRow: {
    display: "flex",
    gap: 18,
    flexWrap: "wrap",
    maxWidth: "100%",
    boxSizing: "border-box",
    borderBottom: `1px solid ${V.border}`,
    margin: "0 0 16px",
  } as React.CSSProperties,
  monthChip: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    backgroundColor: "transparent",
    color: P.secondary,
    border: "none",
    borderBottom: "2px solid transparent",
    borderRadius: 0,
    padding: "12px 2px",
    minHeight: 44,
    marginBottom: -1,
    fontFamily: theme.fonts.ui,
    fontSize: 13,
    fontWeight: 500,
    cursor: "pointer",
    fontVariantNumeric: "tabular-nums",
  }),
  monthChipActive: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    backgroundColor: "transparent",
    color: P.text,
    border: "none",
    borderBottom: `2px solid ${P.accent}`,
    borderRadius: 0,
    padding: "12px 2px",
    minHeight: 44,
    marginBottom: -1,
    fontFamily: theme.fonts.ui,
    fontSize: 13,
    fontWeight: 700,
    cursor: "pointer",
    fontVariantNumeric: "tabular-nums",
  }),
  chip: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    backgroundColor: "transparent",
    color: P.secondary,
    border: "none",
    borderBottom: "2px solid transparent",
    borderRadius: 0,
    padding: "12px 2px",
    minHeight: 44,
    fontFamily: theme.fonts.ui,
    fontSize: 13,
    fontWeight: 500,
    cursor: "pointer",
    fontVariantNumeric: "tabular-nums",
  }),
  chipActive: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    backgroundColor: "transparent",
    color: P.text,
    border: "none",
    borderBottom: `2px solid ${P.accent}`,
    borderRadius: 0,
    padding: "12px 2px",
    minHeight: 44,
    fontFamily: theme.fonts.ui,
    fontSize: 13,
    fontWeight: 700,
    cursor: "pointer",
    fontVariantNumeric: "tabular-nums",
  }),
  strip: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    backgroundColor: P.card,
    border: `1px solid ${P.border}`,
    borderTop: `3px solid ${P.accent}`,
    borderRadius: 14,
    padding: "6px 20px 18px",
    marginBottom: 4,
  }),
  stripHero: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    backgroundColor: P.card,
    border: `1px solid ${P.border}`,
    borderLeft: `3px solid ${P.accent}`,
    borderRadius: 14,
    padding: "18px 20px",
    margin: "14px 0 4px",
  }),
  stripRow: (_P: ReturnType<typeof palette>): React.CSSProperties => ({
    display: "grid",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: 24,
    padding: "14px 0",
  }),
  stripRowAlt: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    display: "grid",
    gridTemplateColumns: "110px repeat(3, minmax(0, 1fr))",
    gap: 16,
    padding: "14px 14px",
    margin: "0 -14px",
    backgroundColor: P.raised,
    borderRadius: 10,
  }),
  stripRowLabel: {
    fontFamily: theme.fonts.ui,
    fontSize: 12,
    fontWeight: 700,
    letterSpacing: "0.05em",
    textTransform: "uppercase",
    color: V.secondary,
    alignSelf: "center",
  } as React.CSSProperties,
  stripContext: {
    fontSize: 12,
    color: V.secondary,
    lineHeight: 1.55,
    margin: "10px 0 0",
    fontVariantNumeric: "tabular-nums",
  } as React.CSSProperties,
  figure: {
    display: "flex",
    flexDirection: "column",
    gap: 3,
    minWidth: 0,
  } as React.CSSProperties,
  figureLabel: {
    fontSize: 11,
    fontWeight: 700,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    color: V.muted,
  } as React.CSSProperties,
  figureValue: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    fontSize: theme.type.kpi.size,
    fontWeight: 600,
    lineHeight: 1.1,
    color: P.heading,
    fontVariantNumeric: "tabular-nums",
    overflowWrap: "anywhere",
  }),
  figureValueAccent: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    fontSize: theme.type.kpi.size,
    fontWeight: 600,
    lineHeight: 1.1,
    color: P.accent,
    fontVariantNumeric: "tabular-nums",
    overflowWrap: "anywhere",
  }),
  figureNote: { fontSize: 12, lineHeight: 1.45, color: V.muted, fontVariantNumeric: "tabular-nums" } as React.CSSProperties,
  heroTitle: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    fontFamily: theme.fonts.ui,
    fontSize: 12,
    fontWeight: 700,
    letterSpacing: "0.07em",
    textTransform: "uppercase",
    margin: "0 0 8px",
    color: P.secondary,
  }),
  heroAmount: {
    fontSize: theme.type.kpi.size,
    fontWeight: 600,
    lineHeight: 1.1,
    margin: "0 0 6px",
    color: V.ink,
    fontVariantNumeric: "tabular-nums",
  } as React.CSSProperties,
  heroLine: {
    fontSize: 13,
    lineHeight: 1.55,
    margin: "0 0 4px",
    color: V.secondary,
    fontVariantNumeric: "tabular-nums",
  } as React.CSSProperties,
  filters: { display: "flex", gap: 18, flexWrap: "wrap", margin: "0 0 6px" } as React.CSSProperties,
  sortRow: {
    display: "flex",
    gap: 8,
    flexWrap: "wrap",
    alignItems: "center",
    margin: "2px 0 14px",
  } as React.CSSProperties,
  sortLabel: { fontSize: 12, fontWeight: 600, color: V.muted } as React.CSSProperties,
  sortBtn: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    backgroundColor: "transparent",
    color: P.secondary,
    border: "none",
    borderBottom: "2px solid transparent",
    borderRadius: 0,
    padding: "12px 2px",
    minHeight: 44,
    fontFamily: theme.fonts.ui,
    fontSize: 12,
    fontWeight: 500,
    cursor: "pointer",
  }),
  sortActive: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    backgroundColor: "transparent",
    color: P.text,
    border: "none",
    borderBottom: `2px solid ${P.accent}`,
    borderRadius: 0,
    padding: "12px 2px",
    minHeight: 44,
    fontFamily: theme.fonts.ui,
    fontSize: 12,
    fontWeight: 700,
    cursor: "pointer",
  }),
  tableWrap: {
    overflowX: "auto",
    backgroundColor: V.card,
    border: `1px solid ${V.border}`,
    borderRadius: 14,
  } as React.CSSProperties,
  table: { fontSize: 13, color: V.ink } as React.CSSProperties,
  th: {
    textAlign: "left",
    padding: "10px 14px",
    backgroundColor: V.raised,
    borderBottom: `1px solid ${V.border}`,
    fontSize: 11,
    fontWeight: 700,
    textTransform: "uppercase",
    letterSpacing: "0.06em",
    color: V.muted,
    whiteSpace: "nowrap",
  } as React.CSSProperties,
  thNum: {
    textAlign: "right",
    padding: "10px 14px",
    backgroundColor: V.raised,
    borderBottom: `1px solid ${V.border}`,
    fontSize: 11,
    fontWeight: 700,
    textTransform: "uppercase",
    letterSpacing: "0.06em",
    color: V.muted,
    whiteSpace: "nowrap",
  } as React.CSSProperties,
  tr: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    borderTop: `1px solid ${P.hairline}`,
  }),
  td: { padding: "11px 14px", verticalAlign: "middle", lineHeight: 1.45 } as React.CSSProperties,
  tdNum: {
    padding: "11px 14px",
    textAlign: "right",
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
    verticalAlign: "middle",
    lineHeight: 1.45,
  } as React.CSSProperties,
  tdMain: { display: "block", fontWeight: 600, color: V.ink, fontVariantNumeric: "tabular-nums" } as React.CSSProperties,
  tdSub: {
    display: "block",
    fontSize: 12,
    color: V.muted,
    marginTop: 2,
    lineHeight: 1.45,
    fontVariantNumeric: "tabular-nums",
  } as React.CSSProperties,
  shownTotal: {
    fontSize: 13,
    fontWeight: 700,
    color: V.ink,
    textAlign: "right",
    margin: "12px 2px 0",
    fontVariantNumeric: "tabular-nums",
  } as React.CSSProperties,
  reconcileFlag: { color: V.warning, fontSize: 12, fontWeight: 700 } as React.CSSProperties,
  note: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    fontSize: 12,
    lineHeight: 1.55,
    color: P.secondary,
    margin: "10px 0 0",
    fontVariantNumeric: "tabular-nums",
  }),
  inlineLink: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    background: "none",
    border: "none",
    padding: "12px 0",
    minHeight: 44,
    color: P.accent,
    fontFamily: theme.fonts.ui,
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
    textDecoration: "none",
  }),
  muted: { fontSize: 12, lineHeight: 1.45, color: V.muted, fontVariantNumeric: "tabular-nums" } as React.CSSProperties,
  invoiceList: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    backgroundColor: V.card,
    border: `1px solid ${V.border}`,
    borderRadius: 14,
    overflow: "hidden",
  } as React.CSSProperties,
  invoiceRow: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    display: "flex",
    flexDirection: "column",
    gap: 3,
    padding: "12px 16px",
    borderTop: `1px solid ${P.hairline}`,
    fontSize: 13,
    color: P.text,
  }),
  invoiceAmount: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    fontWeight: 700,
    color: V.ink,
    fontVariantNumeric: "tabular-nums",
  } as React.CSSProperties,
};
