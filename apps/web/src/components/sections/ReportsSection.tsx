// apps/web/src/components/sections/ReportsSection.tsx
// TRACK 3 — presentational only. Reads '@/lib/data' (Track 4). No fetching,
// no API calls. Dummy data only.
// RUN 11 BUILD (SCREEN-E / DESIGN-SYSTEM-RUN11):
// - Fixed 6-section order (CLIENT-PRESENTATION D-CP-01): (1) Verdict,
//   human-written, signed by the Account Manager by name (D-RS-02 — the
//   one staff name a client is meant to see); (2) KPI scorecard, max 5
//   KPIs, each with this month + last month + target + status (RP-01);
//   (3) What we did; (4) What the numbers did, per channel; (5) What did
//   not work + what we change (REQUIRED — a report with it empty must not
//   be sent); (6) Next month + what we need from you. Appendix holds raw
//   tables (the client's invoices for the report month, from the register)
//   + one-line definitions of every metric (RP-05).
// - Staff desk (SA/AM): report LIST first (client, month, version, status,
//   published date, publish-gate ticks), then the report detail with a
//   "← Back to Reports" link (NV-04), then the publish-gate panel (RP-02).
//   The client sees ONLY their own published snapshot — no list, no gate,
//   no versions (SCREEN-E §6).
// - KPI scorecard: last-month figures are DERIVED from the invoice
//   register (previous month, same client), never typed in. Target /
//   status / version / publish fields do not exist on the seed types yet —
//   they are read as optional extensions and the data.ts edit that adds
//   them (with real seed values) is reported to Team F0. Until it lands,
//   Target renders "Not set" and Status is derived only where the register
//   proves it (collected in full / every invoice paid).
// - Publish gate (AM actionable, SA read-only): Verdict written + signed,
//   bad-news section filled, KPI targets present, AM sign-off. Publishing
//   freezes the snapshot; the seeded report predates the gate (published
//   4 Dec 2026 per the audit log) and the panel says so.
// - Client portal ("My report"): cream surface via theme tokens (RP-09 —
//   the old hardcoded maroon wrapper is gone), roomy density, plain
//   language, zero Hunt words, no count-up, no staff names except the AM
//   verdict signature, no other client, no demo banner (R-16 — the DUMMY
//   DATA label lives in the sidebar footer chrome only), one primary
//   action: Print / save PDF (window.print — light cream + maroon ink, RP-03).
//   Secondary text links at §6: Ask a question (→ Tickets) · Approve next
//   month's plan (→ Approvals; needs "approvals" in the client nav —
//   roles.ts edit reported to Team F0).
// - F-270 FIX (run9): tenant filtering in code, BEFORE any report is
//   seeded. The client preview sees ONLY reports whose clientId is the
//   linked client (DEMO_CLIENT_ID — SkillUpLemon); AM sees assigned
//   clients only (D-RS-10, none assigned yet). The filter runs on
//   clientId, never on the display name.
// - ROSTER CONTRACT (run14): the only report is the SkillUpLemon website
//   case-study summary. Its figures are WEBSITE CLAIMS, not live
//   analytics and not a monthly performance report — labelled as such in
//   the list, the detail, the scorecard and the appendix, with no
//   publish gate, no invoice appendix and no "Published" claim.
// - DS-12: list selection, detail view and appendix state reset on every
//   role switch, so no expanded state carries into the next room.
"use client";

import { useEffect, useRef, useState } from "react";
import { DemoDataChip, StatusLine } from "@/components/ui/DemoDataChip";
import { theme } from "@/lib/theme";
import {
  reports,
  invoices,
  teamMembers,
  DEMO_CLIENT_ID,
  reportPublishGate,
  urgencyText,
} from "@/lib/data";
import { DEMO_IDS } from "@/components/shell/Sidebar";
import type { Report, ReportFigure, ReportSection } from "@/lib/data";
import PortalAmContact from "@/components/portal/PortalAmContact";
import { filterVisibleReports } from "@/lib/roles";
import { formatLongDate } from "@/components/portal/portalDates";
import { Pagination } from "@/components/ui/ListPrimitives";
import { paginate } from "@/lib/pagination";

export type Role =
  | "super_admin"
  | "admin"
  | "team"
  | "client"
  | "account_manager";

// RP-01 / RP-02 — optional extensions until the data.ts edit lands.
// No value is invented here: absent fields render as "Not set" or are
// derived from the invoice register (see lastMonthValue / figureStatus).
type FigureEx = ReportFigure & {
  target?: string;
  lastMonth?: string;
  status?: string;
};
type ReportEx = Report;

// Fixed order (D-CP-01). Sections 1 (Verdict) and 2 (KPI scorecard) are
// rendered as their own blocks above this list; the list below is sections
// 3–6. Matching is by key, with a heading-text fallback, so the rendered
// order never depends on the order the data arrives in.
const SECTION_ORDER: { key: string; heading: string; required?: boolean }[] = [
  { key: "work", heading: "What we did" },
  { key: "numbers", heading: "What the numbers did, per channel" },
  { key: "not_working", heading: "What did not work + what we change", required: true },
  { key: "next", heading: "Next month + what we need from you" },
];

const MONTH_NUM: Record<string, string> = {
  January: "01", February: "02", March: "03", April: "04", May: "05",
  June: "06", July: "07", August: "08", September: "09", October: "10",
  November: "11", December: "12",
};

// "November 2026" -> "2026-11" (invoice issuedDate prefix), or "" if unparseable.
function monthPrefix(month: string): string {
  const [name, year] = month.split(" ");
  const num = name ? MONTH_NUM[name] : undefined;
  return num && year ? `${year}-${num}` : "";
}

// "2026-11" -> "2026-10" (previous month, year-aware).
function prevMonthPrefix(prefix: string): string {
  const parts = prefix.split("-").map((p) => Number(p));
  const [y, m] = parts as [number, number];
  if (!y || !m || m < 1 || m > 12) return "";
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

const inr = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

// RUN 12: the whole section is a calm ivory/paper workspace (staff and
// client alike); maroon is accent/action only, red is urgency only.
// Status colours below are fixed light-workspace values (sage/brass/red,
// AA on paper + raised) — no data-theme="dark" variants remain, so a dark
// shell can never wash them out. Semantic vars carry locked fallbacks.
const C = {
  paper: "var(--surface-card)",
  paperInk: "var(--text-primary)",
  paperMuted: "var(--text-secondary)",
  primary: "var(--surface-brand)",
  onAccent: "var(--surface-page)",
  raised: "var(--surface-raised)",
  sunken: "var(--surface-sunken)",
  paperBorder: "var(--border)",
  borderStrong: "var(--border-strong)",
  sage: "var(--sage)",
  brass: "var(--warning)",
  brassTint: "var(--warning-tint)",
  danger: urgencyText, // R31-B demo-calm
} as const;

const inter = theme.fonts.ui;
const fraunces = theme.fonts.display;

// Demo labelling is never stripped: copy renders verbatim, so a demo
// record's "Demo seed — assumed, not measured" source line and any
// demo invoice id stay visible exactly as seeded (run16/24 step 1).
function text(v: unknown): string {
  if (v === undefined || v === null || v === "") return "—";
  return String(v);
}

function isDemoReport(report: ReportEx): boolean {
  return report.demo?.dataOrigin === "demo_seed";
}

function findSection(
  sections: ReportSection[],
  wanted: { key: string; heading: string },
): ReportSection | undefined {
  const byKey = sections.find(
    (s) => s.key && s.key.toLowerCase().includes(wanted.key),
  );
  if (byKey) return byKey;
  // Heading fallback: match on the heading's distinctive phrase, not its
  // first word — "What we did", "What the numbers did" and "What did not
  // work" all start with "What" and must never match each other.
  const h = (s: ReportSection) => (s.heading ?? "").toLowerCase();
  if (wanted.key === "work") return sections.find((s) => /what we did/i.test(h(s)));
  if (wanted.key === "numbers") return sections.find((s) => /per channel|numbers did/i.test(h(s)));
  if (wanted.key === "not_working") return sections.find((s) => /not working|did not work/i.test(h(s)));
  if (wanted.key === "next") return sections.find((s) => /next month/i.test(h(s)));
  return undefined;
}

/** Last month's value for a KPI, derived from the invoice register
 * (previous month, same client). No figure is typed in by hand. */
function lastMonthValue(report: ReportEx, figure: FigureEx): string {
  if (figure.lastMonth) return figure.lastMonth;
  const prev = prevMonthPrefix(monthPrefix(report.month));
  if (!prev) return "—";
  const rows = invoices.filter(
    (i) => i.clientId === report.clientId && i.issuedDate.startsWith(prev),
  );
  if (rows.length === 0) return "—";
  if (/collect/i.test(figure.label)) {
    return inr.format(
      rows.filter((i) => i.status === "paid").reduce((s, i) => s + i.total, 0),
    );
  }
  if (/invoic/i.test(figure.label)) {
    return inr.format(rows.reduce((s, i) => s + i.total, 0));
  }
  if (/paid/i.test(figure.label)) {
    const paid = rows.filter((i) => i.status === "paid").length;
    return `${paid} of ${rows.length}`;
  }
  return "—";
}

/** Status for a KPI. Only derived where the register proves it: the
 * month's money collected in full, or every invoice paid. Otherwise "—"
 * (no target exists in the seed to judge against — never invented). */
function figureStatus(report: ReportEx, figure: FigureEx): string | null {
  if (figure.status) return figure.status;
  const rows = invoices.filter(
    (i) =>
      i.clientId === report.clientId &&
      monthPrefix(report.month) !== "" &&
      i.issuedDate.startsWith(monthPrefix(report.month)),
  );
  if (rows.length === 0) return null;
  const invoiced = rows.reduce((s, i) => s + i.total, 0);
  const collected = rows
    .filter((i) => i.status === "paid")
    .reduce((s, i) => s + i.total, 0);
  if (/collect/i.test(figure.label) && collected === invoiced) return "Paid in full";
  if (/paid/i.test(figure.label) && rows.every((i) => i.status === "paid")) {
    return "Paid in full";
  }
  return null;
}

/** Publish-gate checks for one report (RP-02). Delegates to the shared
 * reportPublishGate so sign-off requires an Account Manager attribution
 * in verdictBy — any non-empty verdictBy is NOT a sign-off. Unassigned
 * clients' draft demo reports therefore show sign-off failing. */
function gateChecks(report: ReportEx): {
  verdict: boolean;
  badNews: boolean;
  targets: boolean;
  signoff: boolean;
} {
  const gate = reportPublishGate(report);
  return {
    verdict: gate.verdictSigned,
    badNews: gate.badNews,
    targets: gate.targetsPresent,
    signoff: gate.amSignoff,
  };
}

/** Website case-study claims (run14 roster contract): the SkillUpLemon
 * summary, or any report whose figures/sections cite the website. These
 * figures must never render as live analytics or a published monthly
 * report. */
function isWebsiteClaimReport(report: ReportEx): boolean {
  // Demo reports are never the website-claim report, even for
  // SkillUpLemon: its demo reports render as demo reports, visibly
  // separate from the claim report. Claim classification keys off the
  // explicit claim record id only — never the client name.
  if (isDemoReport(report)) return false;
  return report.id === "skilluplemon-seo-journey";
}

export default function ReportsSection({
  role,
  onOpenClient,
  onNavigate,
  initialReportId,
  onReportChange,
}: {
  role: Role;
  // Optional cross-links (passed by page.tsx). Without them the report
  // renders with plain-text names and no onward link — never a dead button.
  onOpenClient?: (clientId: string) => void;
  onNavigate?: (section: string) => void;
  // F-317 — URL is the source of truth for the detail view: page.tsx
  // passes the id from `?report=` and writes it back via onReportChange.
  // ReportsSection never touches window.history itself.
  initialReportId?: string | null;
  onReportChange?: (reportId: string | null) => void;
}) {
  // Hooks FIRST, before any early return (role changes must not reorder hooks).
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [view, setView] = useState<"list" | "detail">("list");
  // null = default (open for staff, closed for the client); a tap sets it.
  const [appendixOpen, setAppendixOpen] = useState<boolean | null>(null);
  // R27-F staff report-list pagination (10/page); reset on role switch below.
  const [listPage, setListPage] = useState(1);
  // F-270: filter FIRST, then pick. A client must never see another
  // client's report — verdict, money and bad-news section included.
  // Staff roles see all seeded reports (in this dummy seed every team
  // member is assigned to both clients, so staff-wide visibility matches
  // assignment visibility; the real build restricts by login + assignment).
  // RUN 10 (D-RS-10): the Account Manager sees assigned clients only.
  // Computed before the refusal return so the sync below can use it
  // without changing hook order.
  const amClients =
    teamMembers.find((m) => m.id === DEMO_IDS.accountManagerId)?.clients ?? [];
  const visibleReports = filterVisibleReports(role, reports, {
    assignedClientIds: amClients,
    ownClientId: DEMO_CLIENT_ID,
  });
  // F-317 rule 1: initialReportId is the SOURCE OF TRUTH, not a one-time
  // seed — sync selectedId/view from it on EVERY change, so browser
  // Back/Forward moves the view too. Render-adjust keyed on
  // role + initialReportId (not an effect): the sync lands before commit,
  // so a restored detail never flashes the list first. An id the role
  // cannot see falls back to the list, never another client's detail
  // (F-270 filter first — rule 4). Local clicks set the same state and
  // report via onReportChange; the parent echo re-syncs identical values.
  const syncKey = `${role}:${initialReportId ?? ""}`;
  const [prevSyncKey, setPrevSyncKey] = useState<string | null>(null);
  if (prevSyncKey !== syncKey) {
    const roleChanged =
      prevSyncKey !== null && !prevSyncKey.startsWith(`${role}:`);
    setPrevSyncKey(syncKey);
    // DS-12: a genuine role switch lands on the list even if the id is
    // visible in the new room (the effect below drops it from the URL).
    if (
      !roleChanged &&
      initialReportId &&
      visibleReports.some((r) => r.id === initialReportId)
    ) {
      setSelectedId(initialReportId);
      setView("detail");
    } else {
      setSelectedId(null);
      setView("list");
    }
  }
  // DS-12: a role switch resets the appendix — expanded state never
  // carries into the next room. (Selection/view reset via the sync above:
  // page.tsx clears its own selectedReportId in handleRoleChange, so the
  // sync key changes and lands on the list.)
  const [prevRole, setPrevRole] = useState(role);
  if (prevRole !== role) {
    setPrevRole(role);
    setAppendixOpen(null);
    setListPage(1);
  }
  // DS-12 / F-317 rule 3: a role switch also drops a stale `?report=`
  // from the URL via onReportChange(null). This must fire ONLY on a REAL
  // role change, never on mount — on mount initialReportId (`?report=`)
  // is the source of truth and an unconditional clear would wipe the
  // restored detail. prevRoleRef starts null = "not mounted yet"; the
  // first run only records the role. The callback identity changes on
  // every parent render, so the effect re-runs often, but the ref guard
  // makes every run except a genuine switch a no-op.
  const prevRoleRef = useRef<Role | null>(null);
  useEffect(() => {
    if (prevRoleRef.current === null) {
      prevRoleRef.current = role;
      return;
    }
    if (prevRoleRef.current === role) return;
    prevRoleRef.current = role;
    onReportChange?.(null);
  }, [role, onReportChange]);

  const isClient = role === "client";
  const isStaff = role === "super_admin" || role === "account_manager";
  // Roomy client density (§2.4): 20px padding, 14px body, 52–56px rows.
  const pad = isClient ? 20 : 16;
  const bodySize = isClient ? 14 : 13;

  // RUN 10 (D-RS-04) — Reports are a Super Admin / Account Manager /
  // Client surface. Admin (workload role) and Team (my work only) get a
  // refusal, not the client report. A refusal panel, never a silent empty.
  if (role === "admin" || role === "team") {
    return (
      <section
        aria-label="Monthly report"
        className="rep-root"
        style={{
          color: "var(--text-primary)",
          fontFamily: inter,
          padding: 0,
        }}
      >
        <style>{`.rep-root button:focus-visible { outline: 2px solid var(--surface-brand); outline-offset: 2px; } .rep-root button:hover { border-color: var(--border-strong) !important; }`}</style>
        <div
          role="alert"
          style={{
            background: "var(--surface-raised)",
            border: "1px solid var(--border)",
            borderLeft: "4px solid var(--border-strong)",
            borderRadius: 8,
            padding: 16,
            fontSize: 14,
            lineHeight: 1.5,
          }}
        >
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 650 }}>Reports are not part of the {role === "team" ? "Team" : "Admin"} view.</h2>
          <p style={{ margin: "8px 0 0" }}>
            Monthly reports are written by the Account Manager and shared with
            the client. Specialist figures and notes are not collected here
            yet — your world is {role === "team" ? "your assigned work in Dashboard → Team" : "team workload, approvals and tickets"}.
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

  // Run16 X1 (P3): the client landing is the published monthly (demo)
  // report, never the website case-study claim that happens to sit
  // first in the register. The claim stays reachable in the switcher
  // below, labelled as website claims with no Demo chip; the demo
  // report carries its chip in the first viewport.
  const clientDefaultReport =
    visibleReports.find(
      (r) => r.status === "published" && !isWebsiteClaimReport(r as ReportEx),
    ) ?? visibleReports[0];
  const report = (
    visibleReports.find((r) => r.id === selectedId) ??
    (isClient ? clientDefaultReport : visibleReports[0])
  ) as ReportEx | undefined;
  const showList = isStaff && view === "list";
  const sections = report?.sections ?? [];
  const figures = (report?.figures ?? []) as FigureEx[];
  // Appendix (D-CP-01): raw tables — the client's invoices for the report
  // month, derived from the invoice register, never hand-written.
  const appendixInvoices = report
    ? invoices.filter(
        (i) =>
          i.clientId === report.clientId &&
          monthPrefix(report.month) !== "" &&
          i.issuedDate.startsWith(monthPrefix(report.month)),
      )
    : [];
  const appendixShown = appendixOpen ?? !isClient;
  // Theme rule: amber pills max 2 per screen. If more than two sections are
  // missing, only the first two missing-section warnings get the amber
  // treatment; the rest render on a neutral panel with the same wording.
  const missingAmberKeys = new Set(
    SECTION_ORDER.filter((w) => !findSection(sections, w))
      .slice(0, 2)
      .map((w) => w.key),
  );
  // Cover line (RP-02): version + publish date. The seed carries no
  // version/publish fields yet, so v1 + the verdict date stand in: the
  // audit log records this report published 4 Dec 2026.
  const version = report ? report.version : 1;
  const publishedAt = report?.publishedAt ?? "";
  const dataAsOf = figures[0]?.asOf ?? report?.verdictDate ?? "";
  const reportStatus = report?.status;
  const websiteClaim = report ? isWebsiteClaimReport(report) : false;
  const coverLine = report
    ? websiteClaim
      ? "Website case-study claims · Source: Mad Hunt Media website · Not live analytics"
      : reportStatus === "published"
      ? `v${version} · Published ${publishedAt ? formatLongDate(publishedAt) : ""} · Data as of ${formatLongDate(dataAsOf)}`
      : `v${version} · ${reportStatus === "draft" ? "Draft — not shared with the client" : reportStatus} · Data as of ${formatLongDate(dataAsOf)}`
    : "";
  const gate = report ? gateChecks(report) : null;
  const gatePass =
    gate !== null && gate.verdict && gate.badNews && gate.targets && gate.signoff;
  const verdictLineOf = (r: ReportEx): string | null =>
    r.verdict && !/^Draft — month in progress/.test(r.verdict) && !isWebsiteClaimReport(r)
      ? r.verdict.includes(". ")
        ? `${r.verdict.split(". ")[0]}.`
        : r.verdict
      : null;
  const gateFailing: string[] = [];
  if (gate && !gate.verdict) gateFailing.push("Verdict missing");
  if (gate && !gate.badNews) gateFailing.push("Bad-news section missing");
  if (gate && !gate.targets) gateFailing.push("KPI targets missing");
  if (gate && !gate.signoff) gateFailing.push("AM sign-off missing");

  return (
    <section
      aria-label="Monthly report"
      style={{
        color: "var(--text-primary)",
        fontFamily: inter,
        padding: 0,
      }}
    >
      <style>{`
        @media (max-width: 768px) {
          .rep-col-opt { display: none !important; }
        }
        @media (max-width: 480px) {
          .rep-meta { flex-direction: column !important; align-items: flex-start !important; }
        }
        @media print {
          .rep-noprint { display: none !important; }
          .rep-article { border: none !important; }
          .rep-print-only { display: block !important; }
        }
        .rep-pill { font-size: 12px; font-weight: 650; padding: 4px 11px; border-radius: 999px; border: 1px solid var(--border-strong); background: var(--surface-raised); color: var(--text-secondary); white-space: nowrap; }
        .rep-ok { color: var(--sage); font-weight: 700; }
        .rep-bad { color: ${urgencyText}; font-weight: 700; }
        .rep-draft { background: var(--warning-tint); color: var(--warning); border-color: var(--warning); }
        /* R39: draft is routine (neutral), published earns sage; amber
           on every draft row was repetition, not urgency. */
        .rep-published { background: var(--success-tint); color: var(--success); border-color: var(--sage); }
        .rep-chevron { color: var(--text-muted); font-size: 18px; line-height: 1; transition: color 150ms ease-out, transform 150ms ease-out; }
        .rep-list-btn:hover .rep-chevron { color: var(--surface-brand); transform: translateX(2px); }
        .rep-list-btn:active { transform: translateY(1px); }
        .rep-root button { transition: background-color 150ms ease-out, border-color 150ms ease-out, color 150ms ease-out; }
        .rep-root button:focus-visible { outline: 2px solid var(--surface-brand); outline-offset: 2px; }
        .rep-root button:hover:not(:disabled) { border-color: var(--border-strong) !important; }
        .rep-root button:active:not(:disabled) { transform: translateY(1px); }
        .rep-list-btn:hover { background: var(--surface-raised) !important; }
        .rep-chooser { scrollbar-width: thin; -webkit-overflow-scrolling: touch; }
        .rep-chooser > button { flex: 0 0 auto; white-space: nowrap; }
        .rep-text-link:hover { color: var(--surface-brand) !important; text-decoration: underline; text-underline-offset: 3px; }
        .rep-primary:hover { background: var(--surface-brand-hover) !important; }
        .rep-article tbody tr:hover { background: var(--surface-raised); }
        @media (max-width: 640px) { .rep-article { padding: 16px !important; } }
      `}</style>
      <div className="rep-root">
        {!showList && report ? (
          <h2 style={{ fontFamily: fraunces, fontSize: 20, margin: "0 auto 4px", fontWeight: 600, maxWidth: 880 }}>
            {websiteClaim
              ? isClient
                ? "Your website case-study summary"
                : `${report.client} — website case-study claims`
              : isClient
                ? `Your ${report.month} report`
                : `${report.client} — ${report.month}`}
          </h2>
        ) : null}
        {showList && visibleReports.some((r) => isDemoReport(r as ReportEx)) ? (
          <div style={{ margin: "0 0 12px" }}>
            {/* Demo stated once per screen: list rows carry no chip, so
                the StatusLine labels them; in detail the article cover
                chip does, and no preamble pushes the verdict down. */}
            {/* R43 answer-first: report/draft counts lead; demo once
                via chip. */}
            <StatusLine demo>
              {visibleReports.length} {visibleReports.length === 1 ? "report" : "reports"}
              {visibleReports.some((r) => r.status !== "published")
                ? ` · ${visibleReports.filter((r) => r.status !== "published").length} not shared with clients`
                : ""}
              . Assumed, not measured results.
            </StatusLine>
          </div>
        ) : null}
        {initialReportId && !visibleReports.some((r) => r.id === initialReportId) ? (
          <p role="status" style={{ margin: "0 0 12px", fontSize: 13, fontWeight: 600, background: "var(--surface-raised)", border: "1px solid var(--border)", borderRadius: 10, padding: "10px 14px" }}>
            That report link doesn&rsquo;t match a report in your view.
          </p>
        ) : null}
        {isClient && visibleReports.length > 1 && report ? (
          <div
            className="rep-noprint rep-chooser"
            role="group"
            aria-label="Choose a report"
            style={{ display: "flex", gap: 8, flexWrap: "nowrap", overflowX: "auto", padding: "2px 2px 6px", margin: "0 -2px 8px" }}
          >
            {[...visibleReports].sort((a, b) => Number(isWebsiteClaimReport(a as ReportEx)) - Number(isWebsiteClaimReport(b as ReportEx))).map((r) => {
              const claim = isWebsiteClaimReport(r as ReportEx);
              const current = report.id === r.id;
              return (
                <button
                  key={r.id}
                  type="button"
                  aria-pressed={current}
                  onClick={() => {
                    setSelectedId(r.id);
                    setView("detail");
                    onReportChange?.(r.id);
                  }}
                  style={{
                    fontFamily: inter, fontSize: 13, fontWeight: 650, minHeight: 44,
                    padding: "8px 14px", borderRadius: 14, cursor: "pointer",
                    display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "nowrap",
                    border: current ? "1px solid var(--surface-brand)" : "1px solid var(--border-strong)",
                    background: current ? "var(--surface-brand)" : "var(--surface-card)",
                    color: current ? "var(--surface-page)" : "var(--text-primary)",
                  }}
                >
                  {/* R43: short chooser labels — full title is the H2
                      below; repeating it in the chip read as a
                      duplicate heading. */}
                  <span>{claim ? "Website case study" : r.month}</span>
                </button>
              );
            })}
          </div>
        ) : null}
        {showList && visibleReports.length === 0 ? (
          <h2 style={{ margin: "0 0 12px", fontSize: 15, fontWeight: 650 }}>No reports yet</h2>
        ) : null}
        {/* ---- STAFF LIST VIEW (SA/AM): the review-and-publish desk ---- */}
        {showList ? (
          <div>
            {visibleReports.length === 0 ? (
              <div style={{ background: "var(--surface-raised)", border: "1px solid var(--border)", borderRadius: 12, padding: 32 }}>
                <p style={{ color: "var(--text-secondary)", fontSize: bodySize }}>
                  {role === "account_manager" && amClients.length === 0
                    ? "No clients are assigned to you yet — reports appear here once assignment setup is complete."
                    : "Analytics setup is pending, so no live report can be produced yet. Specialist figures and notes are not collected here yet either."}
                </p>
                {onNavigate ? (
                  <button
                    type="button"
                    onClick={() => onNavigate("dashboard")}
                    style={{ fontFamily: inter, fontSize: 13, fontWeight: 600, minHeight: 44, padding: "8px 14px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface-card)", color: "var(--text-primary)", cursor: "pointer", marginTop: 8 }}
                  >
                    ← Back to Dashboard
                  </button>
                ) : null}
              </div>
            ) : (
              <>
              <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "grid", gap: 8 }}>
                {paginate(visibleReports, listPage, 10).items.map((r) => {
                  const rex = r as ReportEx;
                  const rVersion = rex.version;
                  const rPublished = rex.publishedAt;
                  const rStatus = rex.status;
                  return (
                    <li key={r.id}>
                      <button
                        type="button"
                        className="rep-list-btn"
                        onClick={() => {
                          setSelectedId(r.id);
                          setView("detail");
                          onReportChange?.(r.id);
                        }}
                        style={{
                          fontFamily: inter,
                          display: "block",
                          width: "100%",
                          textAlign: "left",
                          padding: "14px 18px",
                          borderRadius: 14,
                          border: "1px solid var(--border)",
                          background: "var(--surface-card)",
                          color: "var(--text-primary)",
                          cursor: "pointer",
                          minHeight: 44,
                        }}
                      >
                        <span style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                          <span style={{ fontSize: 14, fontWeight: 650 }}>
                            {text(r.client)} — {text(r.month)}
                          </span>
                          <span style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                          <span
                            className={rStatus === "published" && !isWebsiteClaimReport(rex) ? "rep-pill rep-published" : "rep-pill"}
                          >
                            {isWebsiteClaimReport(rex)
                              ? "Website case-study claims"
                              : `${rStatus === "published" ? "Published" : rStatus === "draft" ? "Draft" : rStatus} · v${rVersion}`}
                          </span>
                          <span className="rep-chevron" aria-hidden="true">›</span>
                          </span>
                        </span>
                        {verdictLineOf(rex) ? (
                          <span style={{ display: "block", marginTop: 6, fontFamily: inter, fontWeight: 500, fontSize: 14, lineHeight: 1.5, color: "var(--text-primary)", maxWidth: "68ch", textWrap: "pretty" }}>
                            {verdictLineOf(rex)}
                          </span>
                        ) : null}
                        <span style={{ display: "block", marginTop: 6, fontSize: 13, color: "var(--text-secondary)", fontVariantNumeric: "tabular-nums" }}>
                          {isWebsiteClaimReport(rex)
                            ? "Source: Mad Hunt Media website — not live analytics."
                            : rStatus === "published" && rPublished
                              ? `Published ${formatLongDate(rPublished)}`
                              : "Not shared with the client"}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              <Pagination slice={paginate(visibleReports, listPage, 10)} onPageChange={setListPage} label="Report list pages" />
              {/* R43: disabled Create demoted below the list — not a
                  hero above the answer. Reason stays adjacent. */}
              {role === "account_manager" ? (
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginTop: 14 }}>
                  <button type="button" disabled aria-disabled="true" style={{ fontFamily: inter, fontSize: 13, fontWeight: 700, minHeight: 44, padding: "10px 16px", borderRadius: 10, border: `1px solid ${C.borderStrong}`, background: C.sunken, color: C.paperMuted, cursor: "not-allowed" }}>Create report</button>
                  <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>Setup pending — report creation isn't available yet.</span>
                </div>
              ) : null}
              </>
            )}
          </div>
        ) : !report ? (
          /* ---- EMPTY STATE (§1.5 / RP-06): names the next report date ---- */
          <div style={{ background: "var(--surface-raised)", border: "1px solid var(--border)", borderRadius: 12, padding: 20 }}>
            <h2 style={{ margin: "0 0 6px", fontSize: 15, fontWeight: 650 }}>No report yet</h2>
            <p style={{ color: "var(--text-secondary)", fontSize: bodySize }}>
              {isClient
                ? "Analytics setup is pending, so no live report is available yet."
                : role === "account_manager" && amClients.length === 0
                  ? "No clients assigned yet — reports appear here once assignment setup is complete."
                  : "Analytics setup is pending."}
            </p>
            {onNavigate ? (
              <button
                type="button"
                onClick={() => onNavigate("dashboard")}
                style={{ fontFamily: inter, fontSize: 13, fontWeight: 600, minHeight: 44, padding: "8px 14px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface-card)", color: "var(--text-primary)", cursor: "pointer", marginTop: 8 }}
              >
                ← Back to Dashboard
              </button>
            ) : null}
          </div>
        ) : (
          /* ---- DETAIL VIEW ---- */
          <div>
            <div
              className="rep-noprint"
              style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center", margin: "0 auto 12px", maxWidth: 880 }}
            >
              {isStaff ? (
                <button
                  type="button"
                  onClick={() => {
                    setView("list");
                    onReportChange?.(null);
                  }}
                  style={{ fontFamily: inter, fontSize: 13, fontWeight: 600, minHeight: 44, padding: "8px 14px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface-card)", color: "var(--text-primary)", cursor: "pointer" }}
                >
                  ← Back to Reports
                </button>
              ) : onNavigate ? (
                <button
                  type="button"
                  onClick={() => onNavigate("dashboard")}
                  style={{ fontFamily: inter, fontSize: 13, fontWeight: 600, minHeight: 44, padding: "8px 14px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface-card)", color: "var(--text-primary)", cursor: "pointer" }}
                >
                  ← Back to Dashboard
                </button>
              ) : null}
              {isClient || isStaff ? (
                <button
                  type="button"
                  onClick={() => window.print()}
                  style={{ fontFamily: inter, fontSize: 14, fontWeight: 600, minHeight: 44, padding: "10px 18px", borderRadius: 10, border: "1px solid var(--border-strong)", background: "var(--surface-card)", color: "var(--text-primary)", cursor: "pointer" }}
                >
                  Print / save PDF
                </button>
              ) : null}
            </div>

            <article
              className="rep-article"
              style={{
                background: C.paper,
                color: C.paperInk,
                borderRadius: 10,
                padding: pad,
                border: `1px solid ${C.paperBorder}`,
                maxWidth: 880,
                margin: "0 auto",
                printColorAdjust: "exact",
              }}
            >
              <div className="rep-meta" style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <div>
                  <p style={{ margin: 0, color: C.paperMuted, fontSize: 13, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    {isDemoReport(report) ? <DemoDataChip /> : null}
                    <span>{websiteClaim ? coverLine : `Month: ${text(report.month)} · ${coverLine}`}</span>
                  </p>
                  {isStaff && onOpenClient ? (
                    <button
                      type="button"
                      onClick={() => onOpenClient(report.clientId)}
                      className="rep-text-link"
                      style={{ fontFamily: inter, fontSize: 13, fontWeight: 600, background: "none", border: "none", padding: "12px 0", minHeight: 44, color: C.paperInk, cursor: "pointer", textDecoration: "none" }}
                    >
                      Open {report.client} record →
                    </button>
                  ) : null}
                </div>
              </div>

              {/* D-CP-01 §1 — Verdict. If the verdict is missing the report
                  must not be sent: the gate warning renders in its place.
                  Signed by the AM by name (D-RS-02) — the one staff name
                  the client is meant to see. */}
              <div
                style={{
                  marginTop: 20,
                  padding: "4px 0 4px 20px",
                  borderLeft: `3px solid ${C.primary}`,
                }}
              >
                <h3 style={{ margin: 0, fontSize: 12, letterSpacing: "0.08em", textTransform: "uppercase", color: C.paperMuted }}>
                  {websiteClaim ? "1. Case-study summary" : "1. Verdict"}
                </h3>
                {report.verdict ? (
                  <>
                    <p style={{ margin: "10px 0", fontFamily: fraunces, fontStyle: "italic", fontSize: 19, lineHeight: 1.55 }}>{text(report.verdict)}</p>
                    <p style={{ margin: 0, fontSize: 13, color: C.paperMuted }}>
                      {websiteClaim
                        ? "Figures and sections below share the one source named in the cover line."
                        : `Signed: ${text(report.verdictBy)} · ${text(report.verdictDate)}`}
                    </p>
                  </>
                ) : (
                  <p style={{ margin: "6px 0 0", fontSize: 13, fontWeight: 600 }}>
                    {websiteClaim
                      ? "No summary text was published with this case study."
                      : "Verdict missing — this report must not be sent until the Account Manager writes and signs it."}
                  </p>
                )}
              </div>

              {/* D-CP-01 §2 — KPI scorecard (RP-01): KPI | This month |
                  Last month (derived from the register) | Target | Status.
                  Max 5 KPIs. Below 768px the Last month + Target columns
                  collapse (§1.4) — the figures stay visible on desktop. */}
              {figures.length > 0 ? (
                <div style={{ marginTop: 16 }}>
                  <h3 style={{ margin: "0 0 8px", fontSize: 13, letterSpacing: "0.06em", textTransform: "uppercase", color: C.paperMuted }}>
                    {websiteClaim ? "2. Website case-study claims" : "2. KPI scorecard"}
                  </h3>
                  <div style={{ overflowX: "auto" }} tabIndex={0} role="region" aria-label="Scrollable KPI table">
                    <table className="mh-card-table" style={{ width: "100%", minWidth: websiteClaim ? 0 : 520, borderCollapse: "collapse", fontSize: bodySize }}>
                      <thead>
                        <tr style={{ textAlign: "left", background: C.sunken, borderBottom: `1px solid ${C.paperBorder}` }}>
                          <th scope="col" style={{ padding: "10px 8px 10px 12px", fontSize: 11, fontWeight: 500, letterSpacing: "0.06em", textTransform: "uppercase", color: C.paperMuted }}>KPI</th>
                          <th scope="col" style={{ padding: "10px 8px", fontSize: 11, fontWeight: 500, letterSpacing: "0.06em", textTransform: "uppercase", color: C.paperMuted }}>{websiteClaim ? "Claimed figure" : "This month"}</th>
                          {!websiteClaim ? (<>
                          <th scope="col" className="rep-col-opt" style={{ padding: "10px 8px", fontSize: 11, fontWeight: 500, letterSpacing: "0.06em", textTransform: "uppercase", color: C.paperMuted }}>Last month</th>
                          <th scope="col" className="rep-col-opt" style={{ padding: "10px 8px", fontSize: 11, fontWeight: 500, letterSpacing: "0.06em", textTransform: "uppercase", color: C.paperMuted }}>Target</th>
                          <th scope="col" style={{ padding: "10px 12px 10px 8px", fontSize: 11, fontWeight: 500, letterSpacing: "0.06em", textTransform: "uppercase", color: C.paperMuted }}>Status</th>
                          </>) : null}
                        </tr>
                      </thead>
                      <tbody>
                        {figures.slice(0, 5).map((f, i) => {
                          const status = figureStatus(report, f);
                          return (
                            <tr key={`${f.label}-${i}`} style={{ borderBottom: `1px solid ${C.paperBorder}` }}>
                              <td data-label="KPI" style={{ padding: "12px 8px 12px 12px" }}>
                                <span style={{ fontWeight: 600 }}>{text(f.label)}</span>
                                {!websiteClaim ? (
                                  <span style={{ display: "block", fontSize: 12, color: C.paperMuted }}>
                                    Source: {text(f.source)} · As of: {text(f.asOf)}
                                  </span>
                                ) : null}
                              </td>
                              <td data-label={websiteClaim ? "Claimed" : "This month"} style={{ padding: 12, fontVariantNumeric: "tabular-nums", fontWeight: 700 }}>{text(f.value)}</td>
                              {!websiteClaim ? (<>
                              <td data-label="Last month" className="rep-col-opt" style={{ padding: 12, fontVariantNumeric: "tabular-nums" }}>{lastMonthValue(report, f)}</td>
                              <td data-label="Target" className="rep-col-opt" style={{ padding: 12 }}>{f.target ?? "Not set"}</td>
                              <td data-label="Status" style={{ padding: "12px 12px 12px 8px" }}>
                                {status ? (
                                  <span style={{ fontWeight: 600, color: C.sage }}>
                                    ✓ {status}
                                  </span>
                                ) : (
                                  "—"
                                )}
                              </td>
                              </>) : null}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <p style={{ marginTop: 16, fontSize: bodySize, color: C.paperMuted }}>
                  {websiteClaim
                    ? "2. Website case-study claims — no claimed figures were published with this case study."
                    : "2. KPI scorecard — no figures yet. Figures appear here with their source and date."}
                </p>
              )}

              {websiteClaim ? (
                <ol style={{ listStyle: "none", margin: "16px 0 0", padding: 0, display: "grid", gap: 12 }}>
                  {sections.map((sec, idx) => (
                    <li key={sec.key || idx} style={{ borderTop: `1px solid ${C.paperBorder}`, paddingTop: 12 }}>
                      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650 }}>
                        {idx + 3}. {text(sec.heading)}
                      </h3>
                      <p style={{ margin: "6px 0", fontSize: bodySize, lineHeight: 1.55 }}>{text(sec.body)}</p>
                      {idx === sections.length - 1 ? (
                        <p style={{ margin: 0, fontSize: 12, color: C.paperMuted }}>
                          Source for every figure and section in this summary: {text(sec.source)} · As of: {text(sec.asOf)}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ol>
              ) : (
              <ol style={{ listStyle: "none", margin: "16px 0 0", padding: 0, display: "grid", gap: 12 }}>
                {SECTION_ORDER.map((wanted, idx) => {
                  const found = findSection(sections, wanted);
                  // RP-04: a channel with no sync renders as a labelled gap,
                  // not a paragraph pretending to be a section.
                  const isGap =
                    wanted.key === "numbers" &&
                    found !== undefined &&
                    /not connected/i.test(found.body);
                  return (
                    <li key={wanted.key} style={{ borderTop: `1px solid ${C.paperBorder}`, paddingTop: 12 }}>
                      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650 }}>
                        {idx + 3}. {wanted.heading}

                      </h3>
                      {found ? (
                        <>
                          {isGap ? (
                            <p style={{ margin: "6px 0 0", fontSize: 13, fontWeight: 600, color: C.paperMuted }}>
                              Channel setup pending — no numbers this month
                            </p>
                          ) : null}
                          <p style={{ margin: "6px 0", fontSize: bodySize, lineHeight: 1.55 }}>{text(found.body)}</p>
                          <p style={{ margin: 0, fontSize: 12, color: C.paperMuted }}>
                            Source: {text(found.source)} · As of: {text(found.asOf)}
                          </p>
                          {/* RP-03 — client action inline at §6: review next
                              month's plan (→ Approvals). Asking lives in
                              the AM contact block below — one Ask door. */}
                          {wanted.key === "next" && isClient && onNavigate ? (
                            <p style={{ margin: "10px 0 0", fontSize: bodySize }}>
                              <button
                                type="button"
                                onClick={() => onNavigate("approvals")}
                                className="rep-text-link"
                                style={{ fontFamily: inter, fontSize: bodySize, fontWeight: 600, background: "none", border: "none", padding: "12px 4px", minHeight: 44, color: C.paperInk, cursor: "pointer", textDecoration: "none" }}
                              >
                                Review approvals
                              </button>
                            </p>
                          ) : null}
                        </>
                      ) : (
                        <p
                          style={
                            missingAmberKeys.has(wanted.key)
                              ? {
                                  margin: "6px 0 0",
                                  fontSize: 13,
                                  fontWeight: 600,
                                  background: C.brassTint,
                                  color: C.brass,
                                  border: "1px solid var(--warning)",
                                  borderRadius: 6,
                                  padding: "6px 8px",
                                }
                              : {
                                  margin: "6px 0 0",
                                  fontSize: 13,
                                  fontWeight: 600,
                                  border: `1px solid ${C.paperBorder}`,
                                  borderRadius: 6,
                                  padding: "6px 8px",
                                }
                          }
                        >
                          {websiteClaim
                            ? "Not provided in the website case study."
                            : wanted.required
                              ? "This section is missing — the report must not be sent until it is written."
                              : "Not provided yet."}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ol>
              )}

              {/* D-CP-01 Appendix — raw tables + metric definitions (RP-05).
                  Collapsed by default for the client, open for staff. */}
              <div style={{ marginTop: 16, borderTop: `1px solid ${C.paperBorder}`, paddingTop: 12 }}>
                <button
                  type="button"
                  onClick={() => setAppendixOpen(!appendixShown)}
                  aria-expanded={appendixShown}
                  aria-controls="rep-appendix"
                  className="rep-noprint"
                  style={{ fontFamily: inter, fontSize: 13, fontWeight: 650, letterSpacing: "0.06em", textTransform: "uppercase", color: C.paperMuted, background: "none", border: "none", padding: "4px 0", cursor: "pointer", minHeight: 44 }}
                >
                  Appendix — raw tables {appendixShown ? "▾" : "▸"}
                </button>
                <h3 className="rep-print-only" style={{ display: "none", margin: "0 0 8px", fontSize: 13, letterSpacing: "0.06em", textTransform: "uppercase", color: C.paperMuted }}>
                  Appendix — raw tables
                </h3>
                {appendixShown ? (
                  <div id="rep-appendix">
                    {websiteClaim ? (
                      <p style={{ margin: 0, fontSize: bodySize, lineHeight: 1.55, color: C.paperMuted }}>
                        No live-analytics or invoice data is attached to
                        this summary.
                      </p>
                    ) : appendixInvoices.length === 0 ? (
                      <p style={{ margin: 0, fontSize: bodySize, color: C.paperMuted }}>
                        No invoices for this client in {text(report.month)}.
                      </p>
                    ) : (
                      <>
                        {appendixInvoices.some((i) => i.demo?.dataOrigin === "demo_seed") ? (
                          <p style={{ margin: "0 0 8px" }}><DemoDataChip /></p>
                        ) : null}
                        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6 }}>
                          {appendixInvoices.map((inv) => (
                            <li key={inv.id} style={{ fontSize: bodySize, display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", padding: "8px 0", borderBottom: `1px solid ${C.paperBorder}` }}>
                              <span>
                                {text(inv.id)} — {inv.description}
                              </span>
                              <span style={{ fontVariantNumeric: "tabular-nums" }}>
                                {inr.format(inv.total)} · {inv.status}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                    {!websiteClaim ? (<>
                    <h4 style={{ margin: "12px 0 4px", fontSize: 13, fontWeight: 650 }}>
                      What each number means
                    </h4>
                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: C.paperMuted, display: "grid", gap: 2 }}>
                      <li>Invoiced — total of invoices issued in the month, from the invoice register.</li>
                      <li>Collected — payments received in the month, from the invoice register.</li>
                      <li>Invoices paid — invoices fully paid out of the invoices issued in the month.</li>
                    </ul>
                    <p style={{ margin: "8px 0 0", fontSize: 12, color: C.paperMuted }}>
Source: invoice register.
                    </p>
                    </>) : null}
                  </div>
                ) : null}
              </div>
            </article>

            {/* Run26-C client-type surfaces: competitor / KPI-template /
                claims slots are setup-pending manual-note surfaces only —
                no data model exists, so no metrics are shown or implied. */}
            {isStaff ? (
              <div className="rep-noprint" style={{ marginTop: 12, background: "var(--surface-card)", border: "1px dashed var(--border-strong)", borderRadius: 10, padding: pad, maxWidth: 880, marginLeft: "auto", marginRight: "auto", boxSizing: "border-box" }}>
                <h3 style={{ fontFamily: inter, fontSize: theme.type.section.size, fontWeight: 600, margin: "0 0 8px" }}>
                  Competitors, KPI template &amp; claims — setup pending
                </h3>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.6, color: "var(--text-secondary)", display: "grid", gap: 4 }}>
                  <li>Competitor tracking: not set up — add competitors manually once the data model lands; nothing is tracked yet.</li>
                  <li>KPI template for this client type: not set up — targets above are manual until templates exist.</li>
                  <li>Claims check: manual note only — verify every claimed figure against its source before publishing.</li>
                </ul>
              </div>
            ) : null}

            {/* RP-02 — publish gate (staff only; AM actionable, SA read-only). */}
            {isStaff && gate && !websiteClaim ? (
              <div
                className="rep-noprint"
                style={{
                  marginTop: 12,
                  background: "var(--surface-card)",
                  border: "1px solid var(--border)",
                  borderRadius: 10,
                  padding: pad,
                  maxWidth: 880,
                  marginLeft: "auto",
                  marginRight: "auto",
                  boxSizing: "border-box",
                }}
              >
                <h3 style={{ fontFamily: inter, fontSize: theme.type.section.size, fontWeight: 600, margin: "0 0 8px" }}>
                  Publish gate &amp; actions
                </h3>
                <ul style={{ margin: "0 0 12px", padding: 0, listStyle: "none", display: "grid", gap: 6, fontSize: bodySize }}>
                  <li>
                    <span className={gate.verdict ? "rep-ok" : "rep-bad"}>{gate.verdict ? "✓" : "✗"}</span>{" "}
                    Verdict written{report.verdictBy ? ` and signed (${text(report.verdictBy)})` : ""}
                  </li>
                  <li>
                    <span className={gate.badNews ? "rep-ok" : "rep-bad"}>{gate.badNews ? "✓" : "✗"}</span>{" "}
                    &ldquo;What did not work&rdquo; filled
                  </li>
                  <li>
                    <span className={gate.targets ? "rep-ok" : "rep-bad"}>{gate.targets ? "✓" : "✗"}</span>{" "}
                    KPI targets present
                  </li>
                  <li>
                    <span className={gate.signoff ? "rep-ok" : "rep-bad"}>{gate.signoff ? "✓" : "✗"}</span>{" "}
                    Account Manager sign-off
                  </li>
                </ul>
                <p style={{ margin: "0 0 12px", fontSize: 13, color: "var(--text-secondary)" }}>
                  {reportStatus === "published" && publishedAt ? `Published ${formatLongDate(publishedAt)}.` : "Not published yet."} New versions must pass all four checks
                  before they reach the client.
                </p>
                {role === "account_manager" ? (
                  <>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button type="button" disabled aria-disabled="true" style={{ fontFamily: inter, fontSize: 13, fontWeight: 700, minHeight: 44, padding: "10px 16px", borderRadius: 10, border: `1px solid ${C.borderStrong}`, background: C.sunken, color: C.paperMuted, cursor: "not-allowed" }}>Publish this version</button>
                      <button type="button" disabled aria-disabled="true" style={{ fontFamily: inter, fontSize: 13, fontWeight: 600, minHeight: 44, padding: "10px 16px", borderRadius: 10, border: `1px solid ${C.borderStrong}`, background: "var(--surface-card)", color: C.paperMuted, cursor: "not-allowed" }}>Edit report</button>
                      <button type="button" disabled aria-disabled="true" style={{ fontFamily: inter, fontSize: 13, fontWeight: 600, minHeight: 44, padding: "10px 16px", borderRadius: 10, border: `1px solid ${C.borderStrong}`, background: "var(--surface-card)", color: C.paperMuted, cursor: "not-allowed" }}>Share with client</button>
                    </div>
                    <p style={{ margin: "8px 0 0", fontSize: 13, color: "var(--text-secondary)" }}>
                      {gatePass
                        ? "All checks pass. Setup pending — editing, publishing and sharing aren't available yet, so nothing will be sent to the client."
                        : `Publish is unavailable — ${gateFailing.join(" · ")}. Setup pending for editing and sharing too, so nothing will be sent to the client.`}
                    </p>
                  </>
                ) : (
                  <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>
                    Publishing is the Account Manager&rsquo;s action — this panel is read-only
                    for Super Admin.
                  </p>
                )}
              </div>
            ) : null}

            {/* CP-M-16 — AM contact strip, same place on every client screen. */}
            {isClient ? (
              <div className="rep-noprint" style={{ marginTop: 12, maxWidth: 880, marginLeft: "auto", marginRight: "auto" }}>
                <PortalAmContact onNavigate={onNavigate} />
              </div>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
}
