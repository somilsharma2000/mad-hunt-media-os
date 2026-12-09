// apps/web/src/lib/navigation.ts
// NAVIGATION — URL state, page titles, back-link rules (run11, SCREEN-F
// NAVIGATION §3.4/§3.5 + DESIGN-SYSTEM-RUN11 §1.1/§1.2).
//
// The app is still a single route `/` (Phase B real routes belong to the
// real build). URL state sync (Phase A) makes refresh preserve navigation
// state (NV-02), browser Back/Forward work (NV-03), and every screen
// linkable — without restructuring page.tsx. Shape:
//   /?role=super_admin&section=clients&client=skilluplemon&member=sana&report=skilluplemon-seo-journey
// `role` in the URL is demo-only and must never be trusted — a hand-edited
// ?role= changes only the preview; the real build ignores URL roles
// entirely (server session decides).
//
// History is written with pushState (push, not replace — so Back works) by
// page.tsx only. No screen touches window.location or the router directly
// (SCREEN-F §4.5); screens navigate through onNavigate / onOpenClient /
// onOpenMember, and page.tsx syncs the URL after every change.
import type { Role } from "./theme";
import {
  canViewSection,
  canonicalSectionParam,
  sectionLabelFor,
  type Section,
} from "./roles";

export type UrlState = {
  role: Role | null;
  section: Section;
  clientId: string | null;
  memberId: string | null;
  reportId: string | null;
  /** Run16 W2 exact-object deep links. Each id only survives with its
   *  parent section (approval→approvals, ticket→tickets,
   *  invoice→finance, integration→integrations); page.tsx validates
   *  existence + role scope before honouring one, so a foreign or
   *  stale id falls back to the section list and never leaks a record. */
  approvalId: string | null;
  ticketId: string | null;
  invoiceId: string | null;
  integrationId: string | null;
  /** Run23 Track D: exact task deep link (`?task=`, team section only).
   *  page.tsx validates existence + role scope like every object id. */
  taskId: string | null;
  /** Run23 Track D: ask context carried into Tickets (`?ask=am` or
   *  `?ask=report:<id>`, tickets section only) so "Ask in Tickets"
   *  opens a composer prefilled with what is being asked about,
   *  instead of a generic list. page.tsx validates it per role. */
  askContext: string | null;
};

export const DEFAULT_URL_STATE: UrlState = {
  role: null,
  section: "dashboard",
  clientId: null,
  memberId: null,
  reportId: null,
  approvalId: null,
  ticketId: null,
  invoiceId: null,
  integrationId: null,
  taskId: null,
  askContext: null,
};

/** The one exact-object target page.tsx holds (section + record id).
 *  Landing contract (shell): the record's row is scrolled into view,
 *  focused and outlined. Anchors sections already expose:
 *  approvals `[aria-controls="appr-detail-{id}"]`, tickets
 *  `[aria-controls="tik-detail-{id}"]`, integrations `#int-row-{id}`.
 *  Finance rows expose no id anchor yet — the shell also probes
 *  `[data-invoice-id="{id}"]`, so the Finance owner adding that
 *  attribute (or an initialId prop) activates exact landing with no
 *  further navigation change; until then invoice links land on the
 *  register with the id preserved in the URL. */
export type ObjectTarget = {
  section: "approvals" | "tickets" | "finance" | "integrations" | "team";
  objectId: string;
};

export function objectTargetFromUrl(state: UrlState): ObjectTarget | null {
  if (state.section === "approvals" && state.approvalId)
    return { section: "approvals", objectId: state.approvalId };
  if (state.section === "tickets" && state.ticketId)
    return { section: "tickets", objectId: state.ticketId };
  if (state.section === "finance" && state.invoiceId)
    return { section: "finance", objectId: state.invoiceId };
  if (state.section === "integrations" && state.integrationId)
    return { section: "integrations", objectId: state.integrationId };
  if (state.section === "team" && state.taskId)
    return { section: "team", objectId: state.taskId };
  return null;
}

const VALID_ROLES: Role[] = [
  "super_admin",
  "admin",
  "team",
  "client",
  "account_manager",
];

function parseRole(v: string | null): Role | null {
  if (!v) return null;
  return (VALID_ROLES as string[]).includes(v) ? (v as Role) : null;
}

function parseSection(v: string | null, role: Role | null): Section {
  // "home" canonicalises to the dashboard (its visible name); unknown
  // values fall back to the dashboard and page.tsx shows the notice.
  const section = canonicalSectionParam(v);
  if (!section) return "dashboard";
  // A section the role cannot see never restores — it lands on Dashboard
  // (page-level guard, D-RS-04), never on refused content.
  if (role && !canViewSection(role, section)) return "dashboard";
  return section;
}

/** Read navigation state from a query string (window.location.search). */
export function parseUrlState(search: string): UrlState {
  const params = new URLSearchParams(search);
  const role = parseRole(params.get("role"));
  const section = parseSection(params.get("section"), role);
  const clientId = params.get("client");
  const memberId = params.get("member");
  const reportId = params.get("report");
  return {
    role,
    // Detail params only survive with their parent section.
    section,
    clientId: section === "clients" ? clientId : null,
    // Run18: member identity is the Team persona across dashboard,
    // tickets (support queue) and team (tasks) — it must survive all three.
    memberId: ["team", "tickets", "dashboard"].includes(section)
      ? memberId
      : null,
    reportId: section === "reports" ? reportId : null,
    approvalId: section === "approvals" ? params.get("approval") : null,
    ticketId: section === "tickets" ? params.get("ticket") : null,
    invoiceId: section === "finance" ? params.get("invoice") : null,
    integrationId:
      section === "integrations" ? params.get("integration") : null,
    taskId:
      section === "team" || section === "clients"
        ? params.get("task")
        : null,
    askContext: section === "tickets" ? params.get("ask") : null,
  };
}

/** Build the query string for a navigation state. Omits defaults so the
 *  home URL stays clean (`/?role=super_admin`, not a full parameter dump). */
export function buildUrlState(state: UrlState): string {
  const params = new URLSearchParams();
  if (state.role) params.set("role", state.role);
  if (state.section !== "dashboard") params.set("section", state.section);
  if (state.clientId && state.section === "clients")
    params.set("client", state.clientId);
  if (
    state.memberId &&
    ["team", "tickets", "dashboard"].includes(state.section)
  )
    params.set("member", state.memberId);
  if (state.reportId && state.section === "reports")
    params.set("report", state.reportId);
  if (state.approvalId && state.section === "approvals")
    params.set("approval", state.approvalId);
  if (state.ticketId && state.section === "tickets")
    params.set("ticket", state.ticketId);
  if (state.invoiceId && state.section === "finance")
    params.set("invoice", state.invoiceId);
  if (state.integrationId && state.section === "integrations")
    params.set("integration", state.integrationId);
  if (
    state.taskId &&
    (state.section === "team" || state.section === "clients")
  )
    params.set("task", state.taskId);
  if (state.askContext && state.section === "tickets")
    params.set("ask", state.askContext);
  const qs = params.toString();
  return qs ? `/?${qs}` : "/";
}

/** sessionStorage key for the remembered role choice (DS-D-07 / F-271).
 *  The choice is remembered so a refresh does not re-ask; the URL wins
 *  over storage when a link carries an explicit role. */
export const ROLE_STORAGE_KEY = "mh-role" as const;

export function readStoredRole(): Role | null {
  if (typeof window === "undefined") return null;
  try {
    return parseRole(window.sessionStorage.getItem(ROLE_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function writeStoredRole(role: Role): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(ROLE_STORAGE_KEY, role);
  } catch {
    // Storage unavailable — the chooser re-asks next load. Safe default.
  }
}

/** F-328 — forget the remembered role choice. Called ONLY from the
 *  popstate handler when Back lands on the role-less `/` entry, so the
 *  chooser stays the chooser on refresh instead of sessionStorage
 *  silently re-restoring the role Back just left. First paint is the
 *  only other reader of the stored role (readStoredRole). */
export function clearStoredRole(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(ROLE_STORAGE_KEY);
  } catch {
    // Storage unavailable — nothing to clear. Safe default.
  }
}

// ---------------------------------------------------------------------------
// Page titles — the working context, never the module name (DESIGN-SYSTEM
// §1.2). The word "Dashboard" appears NOWHERE as a heading (THEME DA-02).
// Nav items may still be labelled "Dashboard"; the H1 is the context.
//
// HEADING CONTRACT (Run16 W2, audits 14/17 — section teams adopt, shell
// coordinates): exactly ONE H1 per screen = the shell topbar section
// context (pageTitleFor). A detail record's identity is an H2 owned by
// its section header (e.g. ClientDetail `#mh-client-title`) and appears
// NOWHERE else as a heading — never in the topbar, breadcrumb or chip
// (identity once; fix-u3 residual). Section card titles are H2
// `.mh-section-title`, nested titles H3 `.mh-subsection-title`
// (globals utilities, run16 U1); a card title that repeats the H1 or
// the detail H2 is deleted, not demoted. document.title and the AT
// announcement may carry the record name — visible chrome may not.
// ---------------------------------------------------------------------------

export function pageTitleFor(
  role: Role,
  section: Section,
  sectionDefaultLabel: string,
): string {
  if (section === "dashboard") {
    // Run16 U1: no calendar H1 (it rots at month boundaries and answers
    // no working question — audits 16/18/19) and no identity repeat
    // (the topbar chip carries identity once). Short context titles fit
    // the compact 56px topbar on one row at 320px.
    switch (role) {
      case "super_admin":
        return "Home";
      case "admin":
        return "Operations";
      case "team":
        return "My work";
      case "client":
        return "Home";
      case "account_manager":
        return "Your clients";
    }
  }
  // Team role's own task list (placement D-13) — matches the sidebar
  // label in components/shell/Sidebar.tsx.
  if (role === "team" && section === "team") return "My tasks";
  return sectionLabelFor(role, section, sectionDefaultLabel);
}

/** Browser-tab title for a screen (Run16 U1: document.title must track
 *  section/detail changes — it previously never changed). */
export function documentTitleFor(pageTitle: string): string {
  return `${pageTitle} · Mad Hunt Media OS`;
}

// ---------------------------------------------------------------------------
// Back-link rules (SCREEN-F §3.4, R-BACK-1/2/3).
// Level 1 screens: no breadcrumb, no back button — the H1 is the location.
// Level 2 (detail): breadcrumb + "← All {plural}", always, both.
// Refusal panels: back button takes an explicit destination; "Dashboard"
// is the fallback, never the silent default (NV-13).
// ---------------------------------------------------------------------------

export type BackTarget =
  | { kind: "dashboard" }
  | { kind: "section"; section: Section; label: string }
  | { kind: "origin"; label: string };

export function backLabelFor(target: BackTarget): string {
  if (target.kind === "dashboard") return "← Back to Dashboard";
  return `← ${target.label}`;
}

export type CrumbItem = {
  label: string;
  /** Absent on the current item — the current item is plain text, never a
   *  link to itself (R-BACK-2). */
  onNavigate?: () => void;
};

// ---------------------------------------------------------------------------
// F-317 — ReportsSection URL contract (page side implemented in page.tsx;
// ReportsSection wiring is Fixer-3's file — this block is the contract
// the coordinator wires in, so both sides agree without a second design).
//
//   initialReportId: string | null — the report id from `?report=`
//     (null = list view). page.tsx restores it on load / popstate and
//     clears it on role change and on leaving the Reports section.
//   onReportChange: (reportId: string | null) => void — ReportsSection
//     calls this with the id when a list row opens a detail, and with
//     null on "← Back to Reports". page.tsx writes it via buildUrlState.
//
// Rules for the ReportsSection side (Fixer-3):
//   1. initialReportId is the SOURCE OF TRUTH, not a one-time seed:
//      sync selectedId/view from it on EVERY change
//      (useEffect [initialReportId]; non-null ⇒ view "detail", null ⇒
//      view "list"), so browser Back/Forward moves the view too.
//   2. Every selection change calls onReportChange (open + back-to-list).
//      ReportsSection never touches window.history / the URL itself.
//   3. Role change still resets selection + view + appendix (DS-12,
//      existing effect) — and calls onReportChange(null) so the URL
//      drops a stale `?report=` instead of restoring it.
//   4. An id the role cannot see (client vs another client's report,
//      AM vs unassigned) never renders: fall back to the list, never to
//      another client's detail (F-270 filter runs before the lookup).
//   5. The URL restores the DETAIL: `/?role=…&section=reports&
//      report=skilluplemon-seo-journey` opens that report's detail, not the list.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// HomeSection props contract (run11 Team A — DELIVERED interface).
// The authoritative type is HomeSectionProps in
// src/components/sections/HomeSection.tsx; this mirror exists so other
// tracks can read the contract without importing the component. Team F0
// (this track) owns page.tsx and did the one-line wiring — Team A does NOT
// touch page.tsx.
// Props: the full seed data (clients, invoices, tasks, approvals, tickets,
// teamMembers, integrations, reports, metrics, december) + the shared Team
// "Viewing as" selection + navigation callbacks. Money figures derive
// inside HomeSection from decemberTotals() / metrics / the invoice
// register — never hardcoded, never passed as literals (DESIGN-SYSTEM
// R-06). No money on Admin/Team views in any form (R-13): HomeSection
// must render zero ₹ strings for role admin/team.
// NOT props, by design: `auditEvents` (Team A renders NO audit log on the
// home — the trail is still accumulated in page.tsx; it needs a render
// surface elsewhere) and `switching` (role-switch blanking is applied by
// page.tsx's content wrapper, not by HomeSection).
// ---------------------------------------------------------------------------

export type HomeSectionProps = {
  role: Role;
  clients: import("./data").Client[];
  invoices: import("./data").Invoice[];
  tasks: import("./data").Task[];
  approvals: import("./data").Approval[];
  tickets: import("./data").Ticket[];
  teamMembers: import("./data").TeamMember[];
  integrations: import("./data").Integration[];
  reports: import("./data").Report[];
  metrics: {
    billedTotal: number;
    collectedTotal: number;
    outstandingTotal: number;
    pendingApprovals: number;
    openTickets: number;
    activeClients: number;
    setupPendingClients: number;
    overdueCount: number;
  };
  /** decemberTotals() from page.tsx — billed / collected for December. */
  december: { billed: number; collected: number };
  /** The Team role's picked member id ("" = none picked, never a default —
   *  F-280). Shared with the Team section. */
  teamMemberId: string;
  onTeamMemberChange: (id: string) => void;
  /** Section navigation (level-1). */
  onNavigate: (section: string) => void;
  /** Open a client detail (sets selection + section together — never two
   *  separate calls). Guarded by canViewSection at the call site: Team
   *  rows name the client in plain text, never a link (F-303). */
  onOpenClient: (id: string) => void;
  /** Open a team member's workload (sets selection + section together). */
  onOpenMember: (id: string) => void;
  /** Exact-object deep link (approval/ticket/invoice/integration). */
  onOpenObject?: (
    section: "approvals" | "tickets" | "finance" | "integrations" | "team",
    objectId: string,
  ) => void;
};
