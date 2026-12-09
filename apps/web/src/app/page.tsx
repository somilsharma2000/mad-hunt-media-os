// apps/web/src/app/page.tsx
// TRACK 1 — dashboard entry ('use client'). Holds role + section state and
// renders <Shell>. Section 'dashboard' renders <HomeSection> (Team A);
// every other section renders its section component.
// URL STATE (run11, SCREEN-F §3.5 Phase A): role + section + detail ids
// sync to query params (?role=&section=&client=&member=) via pushState, so
// refresh preserves navigation state and browser Back/Forward work. The app
// is still a single route `/` (L-04, real routes belong to the real build).
// invoice register via decemberTotals() / metrics / invoice sums — never
// hard-coded. Roster contract (run14): 9 real clients, retainers not added
// yet (setup pending), and invoices / tasks / approvals / tickets start
// empty — no figure may be invented to fill a slot.
// ROLE LEAKAGE: the Client preview filters everything to DEMO_IDS.clientId
// (SkillUpLemon). The Account Manager sees assigned clients only (none
// assigned yet, so AM-scoped lists are honestly empty). The Team home
// renders the role-selected team
// member (shared `teamMemberId` state with the Team section) — NEVER a
// hardcoded person (run9 fix, UC1-G2: the old DEMO_IDS.teamMember = "Sana"
// default is gone from this file — nothing here reads it any more).
// No screen shows another role's data. No Vendor tab anywhere.
// CROSS-LINKS (run9, Track 4): every client/member name that has a detail
// is a button to it, and every KPI/count drills into its section — all via
// the onNavigate / onOpenClient / onOpenMember callbacks held in Home.
// MONEY RULE (SPEED-GUARDRAILS §1/§3): every figure is derived from the
// explicit role picker (RoleGate below) — the app NEVER opens silently as
// Super Admin. The chosen role is written to the audit log by
// handleRoleChange ("Role switched to X (demo preview)"), so every
// role selection is explicit + audited. The picker is a demo stand-in for
// login; the real build derives identity from the Keycloak session.
// RUN 11 (DS-D-07 — F-271 GOVERNS over D-NAV-01): the chooser stays, but
// redesigned as a clean one-tap chooser (not the 5-button wall — the
// founder's FS-01 complaint), and the choice is remembered in
// sessionStorage so a refresh does not re-ask.
"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { Shell, DEMO_IDS } from "@/components/shell/Shell";
import { ROLE_LABELS, ROLE_ORDER } from "@/components/shell/RoleSwitcher";
import { canViewSection, sectionParamRefused, ROLE_SCOPE_LINE } from "@/lib/roles";
import {
  buildUrlState,
  clearStoredRole,
  objectTargetFromUrl,
  parseUrlState,
  readStoredRole,
  writeStoredRole,
  type ObjectTarget,
} from "@/lib/navigation";
import {
  theme,
  isReducedMotionPreference,
  readStoredMotionPreference,
  type Role,
} from "@/lib/theme";
import {
  clients,
  invoices,
  tasks,
  approvals,
  tickets,
  teamMembers,
  integrations,
  reports,
  auditLog,
  metrics,
  decemberTotals,
  type AuditEvent,
} from "@/lib/data";
import {
  getCurrentIdentity,
  isApiConfigured,
  isAuthenticatedMode,
  setAccessToken,
} from "@/lib/api";
import { isOidcConfigured } from "./auth/oidc";
import { createTicketQuestion } from "@/lib/api/client";
import HomeSection from "@/components/sections/HomeSection";
import ClientsSection from "@/components/sections/ClientsSection";
import FinanceSection from "@/components/sections/FinanceSection";
import ApprovalsSection from "@/components/sections/ApprovalsSection";
import IntegrationsSection from "@/components/sections/IntegrationsSection";
import ReportsSection from "@/components/sections/ReportsSection";
import TicketsSection from "@/components/sections/TicketsSection";
import TeamSection from "@/components/sections/TeamSection";
import SettingsSection from "@/components/sections/SettingsSection";

function istStamp(d: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")} IST`;
}

// Hydration-safe "mounted" flag: false on the server and on the first
// client render, true after hydration. Gates the first-paint restore in
// Home so reading window.location/sessionStorage never diverges from
// server HTML.
const subscribeNoop = () => () => {};
const getMountedSnapshot = () => true;
const getMountedServerSnapshot = () => false;

// F-271 — explicit role gate (run9), REDESIGNED run11 (DS-D-07).
// F-271 GOVERNS over D-NAV-01: first load keeps an explicit role chooser —
// never silently Super Admin — but it is a clean one-tap chooser, not the
// 5-button wall the founder complained about (FS-01). Compact card, one
// line of context, one compact row per role (name + scope line). The choice
// is remembered in sessionStorage, so a refresh does not re-ask. Rendered
// on first load INSTEAD of the dashboard: the viewer must pick a role, and
// the pick is written to the audit log by handleRoleChange. There is no
// login in this demo — this picker stands in for it and says so. It renders
// outside <Shell> on purpose: Shell needs a chosen role.
function RoleGate({
  onChoose,
}: {
  onChoose: (r: Role, memberId?: string) => void;
}) {
  const C = theme.colors;
  // Team entry expands the member picker first (placement D-17) — never
  // land on an inert "pick your name" home, never default a person.
  const [teamExpanded, setTeamExpanded] = useState(false);
  // Motion pass: the gate fades out during the parent's swap window
  // instead of sitting at full opacity and then hard-cutting to the shell.
  const [leaving, setLeaving] = useState(false);
  // Run12 visual: calm ivory page, one paper card, maroon as accent only.
  // <main>: the gate renders outside <Shell>, so it must carry the
  // page's one main landmark itself (R29 axe region/landmark on `/`).
  return (
    <main
      style={{
        minHeight: "100dvh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: C.ivory,
        color: C.ink,
        fontFamily: theme.fonts.ui,
        padding: 20,
        boxSizing: "border-box",
        opacity: leaving ? 0 : 1,
        transition: "opacity 120ms cubic-bezier(0.2,0,0,1)",
      }}
    >
      <div
        style={{
          maxWidth: 460,
          width: "100%",
          background: C.paper,
          border: `1px solid ${C.border}`,
          borderRadius: theme.radius.modal,
          boxShadow: theme.shadow.card,
          padding: "28px 28px 24px",
          boxSizing: "border-box",
        }}
      >
        <div
          aria-hidden
          style={{ width: 36, height: 3, borderRadius: 999, background: C.brass, marginBottom: 18 }}
        />
        <p
          style={{
            display: "inline-block",
            margin: "0 0 14px",
            padding: "3px 10px",
            borderRadius: 999,
            border: `1px solid ${C.border}`,
            background: C.raised,
            color: C.ink2,
            fontSize: 11,
            fontWeight: 700,
            letterSpacing: "0.08em",
          }}
        >
          WORKSPACE ACCESS
        </p>
        <h1
          className="font-display"
          style={{ margin: "0 0 6px", fontSize: 26, lineHeight: 1.25, color: C.ink }}
        >
          Mad Hunt Media OS
        </h1>
        <p style={{ margin: "0 0 20px", fontSize: 14, lineHeight: 1.55, color: C.ink2 }}>
          Choose a workspace view to continue. Your choice is remembered
          for this session.
        </p>
        {/* Real list semantics (G12-12): <ul>/<li> around the buttons —
            role="listitem" on a <button> overrode its button semantics. */}
        <ul
          aria-label="Choose a workspace view"
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 8,
            listStyle: "none",
            margin: 0,
            padding: 0,
          }}
        >
          {ROLE_ORDER.map((r) => (
            <li key={r}>
            <button
              type="button"
              className="mh-gate-role"
              aria-expanded={r === "team" ? teamExpanded : undefined}
              aria-controls={r === "team" ? "mh-gate-team-picker" : undefined}
              onClick={() => {
                if (r === "team") {
                  setTeamExpanded((v) => !v);
                  return;
                }
                setLeaving(true);
                onChoose(r);
              }}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                width: "100%",
                boxSizing: "border-box",
                gap: 12,
                textAlign: "left",
                minHeight: 56,
                padding: "10px 14px",
                borderRadius: 12,
                color: C.ink,
                fontFamily: theme.fonts.ui,
                fontSize: 15,
                fontWeight: 650,
                cursor: "pointer",
              }}
            >
              <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                {ROLE_LABELS[r]}
                <span style={{ fontSize: 13, fontWeight: 400, color: C.ink2 }}>
                  {ROLE_SCOPE_LINE[r]}
                </span>
              </span>
              <span
                aria-hidden
                style={{
                  flex: "0 0 auto",
                  fontSize: 18,
                  color: C.clayDeep,
                  display: "inline-block",
                  transform:
                    r === "team" && teamExpanded
                      ? "rotate(90deg)"
                      : "rotate(0deg)",
                  transition: "transform 150ms cubic-bezier(0.2,0,0,1)",
                }}
              >
                ›
              </span>
            </button>
            {r === "team" && teamExpanded ? (
              <ul
                id="mh-gate-team-picker"
                aria-label="Pick your name"
                style={{
                  listStyle: "none",
                  margin: "8px 0 0",
                  padding: "0 0 0 14px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                {teamMembers.map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      className="mh-gate-role"
                      onClick={() => {
                        setLeaving(true);
                        onChoose("team", m.id);
                      }}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        width: "100%",
                        boxSizing: "border-box",
                        textAlign: "left",
                        minHeight: 48,
                        padding: "8px 14px",
                        borderRadius: 12,
                        color: C.ink,
                        fontFamily: theme.fonts.ui,
                        fontSize: 14,
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      {m.name}
                      <span
                        style={{ marginLeft: 8, fontSize: 13, fontWeight: 400, color: C.ink2 }}
                      >
                        {m.role}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            </li>
          ))}
        </ul>
        {isOidcConfigured() && isApiConfigured() ? (
          <div style={{ margin: "20px 0 0", borderTop: `1px solid ${C.border}`, paddingTop: 16 }}>
            <a
              href="/auth/login"
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                minHeight: 48,
                padding: "10px 18px",
                borderRadius: 12,
                border: `1px solid ${C.maroon}`,
                background: C.maroon,
                color: C.textOnAccent,
                fontSize: 15,
                fontWeight: 650,
                textDecoration: "none",
                boxSizing: "border-box",
              }}
            >
              Sign in with your workspace account
            </a>
            <p style={{ margin: "12px 0 0", fontSize: 12, lineHeight: 1.55, color: C.inkMuted }}>
              The views above are a preview only. Signed-in access uses
              the role on your account.
            </p>
          </div>
        ) : (
          <p style={{ margin: "20px 0 0", fontSize: 12, lineHeight: 1.55, color: C.inkMuted }}>
            Sign-in setup is pending — workspace access is not connected yet.
          </p>
        )}
      </div>
    </main>
  );
}

// Deep-link validators live at module scope: they read only imported
// data, never component state, so effects using them have complete
// dependency arrays by construction.
// Run16 W2 — scope check shared by deep-link validation + detail
// title: SA/Admin see all clients, AM assigned only, Client own only.
const canSeeClientIdFor = (r: Role, id: string) => {
  if (r === "super_admin" || r === "admin") return true;
  if (r === "client") return id === DEMO_IDS.clientId;
  if (r === "account_manager") {
    const assigned =
      teamMembers.find((m) => m.id === DEMO_IDS.accountManagerId)
        ?.clients ?? [];
    return assigned.includes(id);
  }
  return false;
};
const isValidObjectTarget = (r: Role, t: ObjectTarget): boolean => {
  if (!canViewSection(r, t.section)) return false;
  if (t.section === "approvals") {
    const a = approvals.find((x) => x.id === t.objectId);
    return !!a && canSeeClientIdFor(r, a.clientId);
  }
  if (t.section === "tickets") {
    const tk = tickets.find((x) => x.id === t.objectId);
    return !!tk && canSeeClientIdFor(r, tk.clientId);
  }
  if (t.section === "finance") {
    const inv = invoices.find((x) => x.id === t.objectId);
    return !!inv && canSeeClientIdFor(r, inv.clientId);
  }
  if (t.section === "team") {
    const task = tasks.find((x) => x.id === t.objectId);
    if (!task) return false;
    // Team renders only the picked member's tasks, so a foreign task id
    // finds no row to land on and names nothing; staff scope by client.
    return r === "team" ? true : canSeeClientIdFor(r, task.clientId);
  }
  const ig = integrations.find((x) => String(x.id) === t.objectId);
  return (
    !!ig && (ig.clientId === null ? r === "super_admin" : canSeeClientIdFor(r, ig.clientId))
  );
};

// Run17 Track A — client/member/report deep links get the same
// existence + role-scope validation object targets already had.
// Before this, a foreign/bogus ?client=/?report=/?member= was silently
// substituted (client saw own organisation, AM saw the list, bogus
// member saw the picker) with the foreign id left in the URL and no
// notice — safe, but dishonest. Now the id is dropped (URL sync then
// rewrites the URL without it) and one generic notice shows; the
// foreign record is never named.
const validateDetailLinks = (r: Role, url: ReturnType<typeof parseUrlState>) => {
  let noticeMsg: string | null = null;
  let clientId = url.clientId;
  let memberId = url.memberId;
  let reportId = url.reportId;
  if (
    clientId &&
    !(clients.some((c) => c.id === clientId) && canSeeClientIdFor(r, clientId))
  ) {
    clientId = null;
    noticeMsg = "That item isn't part of your view.";
  }
  if (memberId && !teamMembers.some((m) => m.id === memberId)) {
    memberId = null;
    noticeMsg = "That item isn't part of your view.";
  }
  if (reportId) {
    const rep = reports.find((x) => x.id === reportId);
    const visible =
      !!rep &&
      canSeeClientIdFor(r, rep.clientId) &&
      (r === "super_admin" ||
        r === "account_manager" ||
        (r === "client" && rep.status === "published"));
    if (!visible) {
      reportId = null;
      noticeMsg = "That item isn't part of your view.";
    }
  }
  // ?task= landing: Team renders only the picked member's tasks, so
  // pick the assignee (validated like the target itself) or the exact
  // row never renders. Explicit ?member= wins.
  if (!memberId && url.taskId) {
    const task = tasks.find((x) => x.id === url.taskId);
    if (task && (r === "team" || canSeeClientIdFor(r, task.clientId))) {
      memberId = teamMembers.find((m) => m.name === task.assignee)?.id ?? null;
    }
  }
  return { clientId, memberId, reportId, noticeMsg };
};

// Run23 Track D — ask context (`?ask=am` / `?ask=report:<id>`) is
// client-only and validated like every deep link: a foreign/draft
// report id or a staff role drops it with the generic notice.
const validateAskContext = (r: Role, raw: string | null): string | null => {
  if (!raw || r !== "client") return null;
  if (raw === "am") return raw;
  if (raw.startsWith("report:")) {
    const rep = reports.find((x) => x.id === raw.slice("report:".length));
    if (rep && rep.clientId === DEMO_IDS.clientId && rep.status === "published")
      return raw;
  }
  return null;
};


// Run23 Track D — ask composer: the ONE real write path. "Ask in
// Tickets" (AM card / report detail) lands here prefilled with its
// context; Send POSTs a typed ticket create and reports ONLY the
// server ack. Unconfigured deployment: setup_pending, zero fetches,
// "not sent" copy, text retained — never a fake success or a local
// ticket row. The idempotency key is stable per (context, title) so
// a retry cannot duplicate; editing the title mints a new intent.
function AskComposer({
  askContext,
  onDismiss,
}: {
  askContext: string;
  onDismiss: () => void;
}) {
  const report = askContext.startsWith("report:")
    ? reports.find((r) => r.id === askContext.slice("report:".length))
    : undefined;
  const am = teamMembers.find((m) => m.id === DEMO_IDS.accountManagerId);
  const heading = report
    ? `Ask about your ${report.month} report`
    : `Ask ${am?.name ?? "your account manager"}`;
  const [title, setTitle] = useState(
    report
      ? `Question about my ${report.month} report: `
      : `Question for ${am?.name ?? "my account manager"}: `,
  );
  const [state, setState] = useState<
    | { kind: "idle" }
    | { kind: "sending" }
    | { kind: "setup_pending"; message: string }
    | { kind: "error"; message: string }
    | { kind: "sent"; ticketId: string }
  >({ kind: "idle" });
  const keyRef = useRef<{ intent: string; key: string } | null>(null);

  const send = async () => {
    const text = title.trim();
    if (!text || state.kind === "sending") return;
    const intent = `${askContext}:${text}`;
    if (!keyRef.current || keyRef.current.intent !== intent) {
      keyRef.current = {
        intent,
        key: `ask-${askContext.replace(/[^a-z0-9-]/gi, "-")}-${Math.random().toString(36).slice(2, 10)}`,
      };
    }
    setState({ kind: "sending" });
    const res = await createTicketQuestion({
      clientId: report?.clientId ?? DEMO_IDS.clientId,
      title: text,
      idempotencyKey: keyRef.current.key,
    });
    if (res.status === "ok") setState({ kind: "sent", ticketId: res.data.id });
    else if (res.status === "setup_pending")
      setState({ kind: "setup_pending", message: res.message });
    else setState({ kind: "error", message: res.message });
  };

  return (
    <section
      aria-label={heading}
      style={{
        border: "1px solid var(--border)",
        borderRadius: 12,
        background: "var(--surface-card)",
        padding: 16,
        marginBottom: 16,
      }}
    >
      <h2 className="mh-section-title" style={{ margin: "0 0 4px" }}>
        {heading}
      </h2>
      <p style={{ margin: "0 0 12px", fontSize: 13, color: "var(--text-secondary)" }}>
        {report
          ? "Your question is sent as a ticket with this report named in it."
          : "Your question is sent as a ticket for your account manager."}
      </p>
      <label
        htmlFor="mh-ask-title"
        style={{ display: "block", fontSize: 13, fontWeight: 650, marginBottom: 6 }}
      >
        Your question
      </label>
      <input
        id="mh-ask-title"
        type="text"
        value={title}
        disabled={state.kind === "sending" || state.kind === "sent"}
        onChange={(e) => setTitle(e.target.value)}
        style={{ width: "100%", minHeight: 44, boxSizing: "border-box", marginBottom: 12 }}
      />
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <button
          type="button"
          className="mh-btn"
          style={{ minHeight: 44, padding: "6px 16px", fontSize: 13 }}
          disabled={!title.trim() || state.kind === "sending" || state.kind === "sent"}
          onClick={send}
        >
          {state.kind === "sending" ? "Sending…" : "Send question"}
        </button>
        <button
          type="button"
          className="mh-btn"
          style={{ minHeight: 44, padding: "6px 14px", fontSize: 13 }}
          onClick={onDismiss}
        >
          Dismiss
        </button>
      </div>
      {state.kind === "setup_pending" ? (
        <p role="status" style={{ margin: "12px 0 0", fontSize: 13 }}>
          Not sent — {state.message} Your question stays here; nothing was
          created.
        </p>
      ) : state.kind === "error" ? (
        <p role="alert" style={{ margin: "12px 0 0", fontSize: 13 }}>
          Not sent — {state.message} Your question stays here.
        </p>
      ) : state.kind === "sent" ? (
        <p role="status" style={{ margin: "12px 0 0", fontSize: 13 }}>
          Sent — ticket {state.ticketId} created. Server confirmed.
        </p>
      ) : null}
    </section>
  );
}

export default function Home() {
  // F-271: null until the viewer explicitly picks a role. Nothing renders
  // as Super Admin (or any role) before that choice.
  const [role, setRole] = useState<Role | null>(null);
  const [section, setSection] = useState<string>("dashboard");
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>(auditLog);
  // RUN 9 (Track 4): cross-link state, lifted to Home so any screen can
  // open a client detail or a team member's workload directly.
  // selectedClientId drives ClientsSection's detail; teamMemberId is the
  // one "Viewing as" selection shared by the Team home + Team section.
  // Both reset on every role change — a selection must never leak across
  // a role switch (the old Sana hardcode was exactly that leak, frozen).
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [teamMemberId, setTeamMemberId] = useState<string>("");
  // F-317 — report detail lifted to page-level URL state: the selected
  // report id is written as `?report=` (buildUrlState) and restored on
  // load / Back-Forward, so a report detail is refreshable and linkable.
  // ReportsSection reports every selection change via onReportChange and
  // seeds from initialReportId (contract in lib/navigation.ts); it never
  // writes the URL itself.
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  // Run16 W2 — exact-object deep-link target (approval/ticket/invoice/
  // integration). Written to the URL as ?approval=/?ticket=/?invoice=/
  // ?integration=, restored on load/Back, validated against existence +
  // role scope before honouring (foreign/stale id = section fallback +
  // generic notice, never a leaked record). Cleared on plain section
  // navigation and on every role change.
  const [objectTarget, setObjectTarget] = useState<ObjectTarget | null>(null);
  // Run23 Track D — ask context carried into Tickets (AM / report), so
  // "Ask in Tickets" opens a prefilled composer, not a generic list.
  const [askContext, setAskContext] = useState<string | null>(null);
  // RUN 11 — role-switch room change (DESIGN-SYSTEM §1.2, D-MO-01–03):
  // `switching` blanks the content area (opacity 0, reserved space kept,
  // no figures, no skeleton bones) while the swap happens; `announcement`
  // is the one aria-live + toast line, cleared after 4000ms.
  const [switching, setSwitching] = useState(false);
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const [toastText, setToastText] = useState<string | null>(null);
  // Placement D-12: a deep link to a section outside this view bounces
  // to Dashboard with one generic notice — never naming the section.
  const [notice, setNotice] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  // Run17 Loop-2 — local auth mode (API configured + access token):
  // role/section gating derive from GET /api/auth/me, never from the
  // switcher, URL ?role=, or the stored preview choice. authError is a
  // hard stop (no picker fallback). Unconfigured preview: both stay
  // false/null and every existing flow below is unchanged.
  const [authMode, setAuthMode] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const timers = useRef<number[]>([]);
  const lastWrittenUrl = useRef<string>("");

  useEffect(() => {
    const ids = timers.current;
    return () => {
      ids.forEach((id) => window.clearTimeout(id));
    };
  }, []);

  const later = (fn: () => void, ms: number) => {
    const id = window.setTimeout(fn, ms);
    timers.current.push(id);
  };

  // RUN 11 (DS-D-07 / NV-02): first paint restores navigation state — the
  // URL wins (a shared link carries its role + section + detail), then the
  // sessionStorage role choice, else the RoleGate asks. No silent Super
  // Admin, ever. A restore is NOT a switch: no audit line, no toast.
  // Run21 lint: the preview restore is synchronous client-only state, so
  // it runs as a render-adjust gated on `mounted` (false through
  // hydration, true right after) instead of setState-in-effect — it lands
  // before commit, with no RoleGate flash beyond the hydration frame.
  // The auth branch only flips authMode here; identity resolution stays
  // in the effect below, whose setters run in the fetch callback.
  const mounted = useSyncExternalStore(
    subscribeNoop,
    getMountedSnapshot,
    getMountedServerSnapshot,
  );
  const [restoreStarted, setRestoreStarted] = useState(false);
  if (mounted && !restoreStarted) {
    setRestoreStarted(true);
    if (isAuthenticatedMode()) {
      setAuthMode(true);
    } else {
      const url = parseUrlState(window.location.search);
      const initialRole = url.role ?? readStoredRole();
      const requestedSection = new URLSearchParams(
        window.location.search,
      ).get("section");
      if (initialRole && sectionParamRefused(initialRole, requestedSection)) {
        setNotice("That page isn't part of your view.");
      }
      if (initialRole) {
        setRole(initialRole);
        setSection(url.role ? url.section : "dashboard");
        if (url.role) {
          const detail = validateDetailLinks(initialRole, url);
          if (detail.noticeMsg) setNotice(detail.noticeMsg);
          setSelectedClientId(detail.clientId);
          setTeamMemberId(detail.memberId ?? "");
          setSelectedReportId(detail.reportId);
          const target = objectTargetFromUrl(url);
          if (target && isValidObjectTarget(initialRole, target)) {
            setObjectTarget(target);
          } else if (target) {
            setObjectTarget(null);
            setNotice("That item isn't part of your view.");
          }
          setAskContext(validateAskContext(initialRole, url.askContext));
        }
      }
      setRestored(true);
    }
  }

  // Auth-mode restore: server identity decides the role; section/detail
  // deep links are validated against THAT role. ?role= is stripped before
  // parsing so a hand-edited preview role cannot gate the section either.
  useEffect(() => {
    if (!authMode || restored) return;
    const params = new URLSearchParams(window.location.search);
    const requestedSection = params.get("section");
    params.delete("role");
    const url = parseUrlState(`?${params.toString()}`);
    let live = true;
    getCurrentIdentity().then((res) => {
      if (!live) return;
      if (res.status !== "ok") {
        setAuthError(res.message);
        setRestored(true);
        return;
      }
      if (!res.data.webRole) {
        setAuthError(`Your ${res.data.role} account has no workspace view.`);
        setRestored(true);
        return;
      }
      const serverRole = res.data.webRole;
      if (sectionParamRefused(serverRole, requestedSection)) {
        setNotice("That page isn't part of your view.");
      }
      setRole(serverRole);
      setSection(url.section);
      const detail = validateDetailLinks(serverRole, url);
      if (detail.noticeMsg) setNotice(detail.noticeMsg);
      setSelectedClientId(detail.clientId);
      setTeamMemberId(detail.memberId ?? "");
      setSelectedReportId(detail.reportId);
      const target = objectTargetFromUrl(url);
      if (target && isValidObjectTarget(serverRole, target)) {
        setObjectTarget(target);
      } else if (target) {
        setObjectTarget(null);
        setNotice("That item isn't part of your view.");
      }
      setAskContext(validateAskContext(serverRole, url.askContext));
      setRestored(true);
    });
    return () => {
      live = false;
    };
  }, [authMode, restored]);

  // RUN 11 (NV-02/NV-03): URL state sync — pushState (push, not replace,
  // so browser Back works) after every navigation change. Browser
  // Back/Forward arrive via popstate and restore state without pushing.
  useEffect(() => {
    if (!restored || role === null) return;
    const url = buildUrlState({
      // Auth mode: the URL never carries a role claim — /auth/me decides.
      role: authMode ? null : role,
      section: canViewSection(role, section) ? section : "dashboard",
      clientId: selectedClientId,
      memberId: teamMemberId || null,
      reportId: selectedReportId,
      approvalId:
        objectTarget?.section === "approvals" ? objectTarget.objectId : null,
      ticketId:
        objectTarget?.section === "tickets" ? objectTarget.objectId : null,
      invoiceId:
        objectTarget?.section === "finance" ? objectTarget.objectId : null,
      integrationId:
        objectTarget?.section === "integrations"
          ? objectTarget.objectId
          : null,
      taskId:
        objectTarget?.section === "team"
          ? objectTarget.objectId
          : section === "clients"
            ? new URLSearchParams(window.location.search).get("task")
            : null,
      askContext,
    });
    const currentUrl = window.location.pathname + window.location.search;
    if (url !== lastWrittenUrl.current && url !== currentUrl) {
      window.history.pushState(null, "", url);
    }
    lastWrittenUrl.current = url;
  }, [restored, authMode, role, section, selectedClientId, teamMemberId, selectedReportId, objectTarget, askContext]);

  // F-317 — leaving Reports drops the detail selection, so returning via
  // nav opens the list, not a stale detail. Back/refresh restore the
  // detail from the URL instead (popstate / first-paint restore above).
  if (section !== "reports" && selectedReportId !== null) {
    setSelectedReportId(null);
  }
  if (section !== "tickets" && askContext !== null) {
    setAskContext(null);
  }

  useEffect(() => {
    if (!restored) return;
    const onPop = () => {
      lastWrittenUrl.current = window.location.pathname + window.location.search;
      if (authMode && role) {
        // Auth mode: Back/Forward never changes the role — only the
        // section/detail, validated against the server role.
        const params = new URLSearchParams(window.location.search);
        const requested = params.get("section");
        params.delete("role");
        const url = parseUrlState(`?${params.toString()}`);
        setNotice(
          sectionParamRefused(role, requested)
            ? "That page isn't part of your view."
            : null,
        );
        setSection(url.section);
        const detail = validateDetailLinks(role, url);
        if (detail.noticeMsg) setNotice(detail.noticeMsg);
        setSelectedClientId(detail.clientId);
        setTeamMemberId(detail.memberId ?? "");
        setSelectedReportId(detail.reportId);
        const target = objectTargetFromUrl(url);
        if (target && isValidObjectTarget(role, target)) {
          setObjectTarget(target);
        } else {
          setObjectTarget(null);
          if (target) setNotice("That item isn't part of your view.");
        }
        setAskContext(validateAskContext(role, url.askContext));
        return;
      }
      const url = parseUrlState(window.location.search);
      if (url.role) {
        const requested = new URLSearchParams(window.location.search).get(
          "section",
        );
        setNotice(
          sectionParamRefused(url.role, requested)
            ? "That page isn't part of your view."
            : null,
        );
        setRole(url.role);
        setSection(url.section);
        const detail = validateDetailLinks(url.role, url);
        if (detail.noticeMsg) setNotice(detail.noticeMsg);
        setSelectedClientId(detail.clientId);
        setTeamMemberId(detail.memberId ?? "");
        setSelectedReportId(detail.reportId);
        const target = objectTargetFromUrl(url);
        if (target && isValidObjectTarget(url.role, target)) {
          setObjectTarget(target);
        } else {
          setObjectTarget(null);
          if (target) setNotice("That item isn't part of your view.");
        }
        setAskContext(validateAskContext(url.role, url.askContext));
      } else {
        // F-328 — a role-less URL is the pre-choice entry `/`: Back to it
        // returns to the role chooser instead of leaving URL and state
        // diverged. The stored role is cleared too, or the chooser would
        // re-restore from sessionStorage on refresh and Back would look
        // dead. sessionStorage is consulted on first paint only, never on
        // popstate. No audit line: going back is not a role switch.
        clearStoredRole();
        setRole(null);
        setSection("dashboard");
        setSelectedClientId(null);
        setTeamMemberId("");
        setSelectedReportId(null);
        setObjectTarget(null);
        setAskContext(null);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [restored, authMode, role]);

  const openClient = (id: string) => {
    // Run17: never silently substitute — an out-of-scope client id is
    // refused with the generic notice, not swapped for another record.
    if (role && !canSeeClientIdFor(role, id)) {
      setNotice("That item isn't part of your view.");
      return;
    }
    setSelectedClientId(id);
    setSection("clients");
  };
  const openMember = (id: string) => {
    setTeamMemberId(id);
    setSection("team");
  };
  // Run16 W2 — plain section navigation drops any exact-object target
  // (nav click = list, decision click = record). openObject sets both
  // atomically so the URL never carries a target for the wrong section.
  const handleSectionChange = (s: string) => {
    setObjectTarget(null);
    setAskContext(null);
    setSection(s);
  };
  // Run23 Track D — "Ask in Tickets" doors carry their context: the
  // composer in Tickets opens prefilled (AM / exact report) instead of
  // landing on a generic list that creates nothing.
  const openAsk = (context: string) => {
    setObjectTarget(null);
    setAskContext(context);
    setSection("tickets");
  };
  const openObject = (targetSection: ObjectTarget["section"], objectId: string) => {
    if (role === null) return;
    setAskContext(null);
    const target: ObjectTarget = { section: targetSection, objectId };
    if (isValidObjectTarget(role, target)) {
      // Team renders only the picked member's tasks: a task landing
      // must pick its assignee or the exact row never renders.
      if (targetSection === "team") {
        const task = tasks.find((x) => x.id === objectId);
        const owner = teamMembers.find((m) => m.name === task?.assignee);
        if (owner) setTeamMemberId(owner.id);
      }
      setObjectTarget(target);
      setSection(targetSection);
    } else {
      setObjectTarget(null);
      setSection(targetSection);
      setNotice("That item isn't part of your view.");
    }
  };

  // F-317 — ReportsSection calls this on every selection change (list row
  // opens a detail with its id; "← Back to Reports" passes null). A
  // non-null id also moves the section to Reports, so a deep link restores
  // the detail even if the section state was stale.
  const handleReportChange = (reportId: string | null) => {
    setSelectedReportId(reportId);
    if (reportId) setSection("reports");
  };

  // Run23 Track D — section-door wrappers: where page state already
  // knows the exact object/context behind a generic onNavigate call,
  // land on that object instead of the list. Only unambiguous doors
  // are intercepted (client Home "View report", Portal AM "Ask in
  // Tickets", report-detail "Ask in Tickets" / "Review approvals");
  // every other navigation is the plain section change.
  const homeNavigate = (s: string) => {
    if (role === "client" && s === "tickets") return openAsk("am");
    if (role === "client" && s === "reports") {
      const own = reports.find(
        (r) => r.clientId === DEMO_IDS.clientId && r.status === "published",
      );
      if (own) return handleReportChange(own.id);
    }
    handleSectionChange(s);
  };
  const askNavigate = (s: string) => {
    if (role === "client" && s === "tickets") return openAsk("am");
    handleSectionChange(s);
  };
  const settingsNavigate = (s: string) => {
    if (s === "integrations") {
      const first = integrations.find((i) => i.setupState === "Action needed") ?? integrations.find((i) => i.setupState === "Setup pending") ?? integrations[0];
      if (first) return openObject("integrations", String(first.id));
    }
    handleSectionChange(s);
  };
  const reportsNavigate = (s: string) => {
    if (role === "client" && s === "tickets")
      return openAsk(selectedReportId ? `report:${selectedReportId}` : "am");
    if (role === "client" && s === "approvals") {
      const waiting = approvals.find(
        (a) => a.clientId === DEMO_IDS.clientId && a.status === "waiting",
      );
      if (waiting) return openObject("approvals", waiting.id);
    }
    handleSectionChange(s);
  };

  // RUN 11 — role switch as a room change (DESIGN-SYSTEM §1.2): section
  // resets to Dashboard BEFORE the swap; all selections cleared; shell
  // frame never animates; content fades out 120ms (front-loaded ease —
  // the old back-loaded ease-exit left old figures ~34% visible at swap,
  // frame-sampled run12), swap at 140ms after a blank hold, new content
  // enters via the 170ms mh-content-in animation. Focus moves to the new
  // h1; one aria-live announcement + one toast (4000ms, neutral); every
  // switch is audit-logged. Under reduced motion the swap is instant —
  // blank-then-show still applies.
  const handleRoleChange = (r: Role, opts?: { memberId?: string }) => {
    // Auth mode: the switcher/gate cannot change the server role.
    // isAuthenticatedMode() is checked live (not just state) so even a
    // click in the first frame, before the restore effect runs, is inert.
    if (authMode || isAuthenticatedMode()) return;
    if (r === role && !opts?.memberId) return;
    const reduced = isReducedMotionPreference(readStoredMotionPreference());
    const memberName = opts?.memberId
      ? teamMembers.find((m) => m.id === opts.memberId)?.name
      : undefined;
    const message = `Now viewing as ${ROLE_LABELS[r]} — ${ROLE_SCOPE_LINE[r]}`;
    setAnnouncement(null);
    setToastText(null);
    setNotice(null);
    setSwitching(true);
    later(() => {
      setRole(r);
      setSection("dashboard");
      setSelectedClientId(null);
      setTeamMemberId(opts?.memberId ?? "");
      setSelectedReportId(null);
      setObjectTarget(null);
      setAskContext(null);
      writeStoredRole(r);
      setAuditEvents((prev) => [
        {
          id: Date.now(),
          actor: "Workspace access",
          action: "Workspace view changed",
          detail:
            memberName !== undefined
              ? `Workspace view changed to ${ROLE_LABELS[r]} as ${memberName}`
              : `Workspace view changed to ${ROLE_LABELS[r]}`,
          at: istStamp(new Date()),
        },
        ...prev,
      ]);
      setSwitching(false);
      setAnnouncement(message);
      // Run16 U1: the client role never gets a visible overlay toast
      // (19 §2.9 — demo-preview material over the client's screen);
      // aria-live announcement above still fires. Staff toast timer,
      // pause-on-hover/focus and dismissal live in Shell.
      setToastText(
        r === "client"
          ? null
          : memberName !== undefined
            ? `Now viewing as ${memberName} — ${ROLE_LABELS[r]}`
            : `Now viewing as ${ROLE_LABELS[r]}`,
      );
      later(() => {
        document.getElementById("mh-page-title")?.focus();
      }, 0);
    }, reduced ? 0 : 140);
  };

  // Picking a team member IS the switch to Team (F-280: no pre-selection).
  const handlePickTeamMember = (memberId: string) => {
    // Auth mode: member identity is not self-selected either (server
    // userId -> roster member mapping is not wired yet; see report).
    if (authMode || isAuthenticatedMode()) return;
    if (role === "team") {
      setTeamMemberId(memberId);
      return;
    }
    handleRoleChange("team", { memberId });
  };

  // Auth mode: no role gate. Loading until /auth/me answers; a failed
  // identity or a role with no workspace view is a hard stop, never a
  // fallback to the self-selected preview picker.
  if (authMode && role === null) {
    return (
      <main
        style={{
          minHeight: "100dvh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: theme.colors.ivory,
          color: theme.colors.ink,
          fontFamily: theme.fonts.ui,
          padding: 20,
          boxSizing: "border-box",
          fontSize: 15,
        }}
      >
        <div role={authError ? "alert" : "status"} style={{ display: "flex", flexDirection: "column", gap: 16, alignItems: "center" }}>
          <span>{authError ?? "Loading your workspace…"}</span>
          {authError && isOidcConfigured() ? (
            <Link
              href="/auth/login"
              onClick={() => setAccessToken(null)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                minHeight: 48,
                padding: "10px 18px",
                borderRadius: 12,
                border: `1px solid ${theme.colors.maroon}`,
                background: theme.colors.maroon,
                color: theme.colors.textOnAccent,
                fontFamily: theme.fonts.ui,
                fontSize: 15,
                fontWeight: 650,
                textDecoration: "none",
              }}
            >
              Sign in again
            </Link>
          ) : null}
        </div>
      </main>
    );
  }

  // Explicit role gate: shown instead of the Shell until a role is chosen.
  if (role === null) {
    return (
      <RoleGate
        onChoose={(r, memberId) => handleRoleChange(r, { memberId })}
      />
    );
  }

  // RUN 10 (D-RS-04) — page-level section guard: a section outside this
  // role's nav renders the Dashboard instead. A stale selection can never
  // leak across a role switch, and a cross-link into a refused section
  // lands on the Dashboard, not on the refused content. The sections
  // themselves refuse as defence-in-depth.
  const safeSection = canViewSection(role, section) ? section : "dashboard";
  // F-309 (run10) — Team footer identity: the picked member's name, or
  // undefined (sidebar falls back to "Team — pick your name").
  const pickedMember = teamMembers.find((m) => m.id === teamMemberId);
  const identityName =
    role === "team" && pickedMember
      ? `${pickedMember.name} — ${pickedMember.role}`
      : undefined;

  // Run16 W2 identity-once: the record name is NOT the topbar H1 any
  // more (fix-u3 residual — name showed in topbar + detail header).
  // detailTitle now feeds only document.title + the AT announcement;
  // the visible identity is the section header's H2, once. Derived
  // only from a selection this role may see — an unassigned/
  // other-client id in the URL never becomes a title either.
  const canSeeClientId = (id: string) => canSeeClientIdFor(role, id);
  let detailTitle: string | null = null;
  if (safeSection === "clients" && selectedClientId && canSeeClientId(selectedClientId)) {
    detailTitle =
      clients.find((c) => c.id === selectedClientId)?.name ?? null;
  } else if (safeSection === "reports" && selectedReportId) {
    const report = reports.find((r) => r.id === selectedReportId);
    if (report && canSeeClientId(report.clientId)) {
      detailTitle =
        role === "client"
          ? `${report.month} report`
          : `${report.client} — ${report.month}`;
    }
  }

  return (
    <Shell
      role={role}
      onRoleChange={handleRoleChange}
      onPickTeamMember={handlePickTeamMember}
      teamMemberId={teamMemberId}
      section={safeSection}
      onSectionChange={handleSectionChange}
      objectTarget={
        objectTarget && objectTarget.section === safeSection
          ? objectTarget
          : null
      }
      onOpenObject={openObject}
      onOpenReport={handleReportChange}
      identityName={identityName}
      announcement={announcement}
      toastText={toastText}
      detailTitle={detailTitle}
      onOpenClient={openClient}
      onOpenMember={openMember}
      onToastDismiss={() => {
        setToastText(null);
        setAnnouncement(null);
      }}
    >
      {/* Run20 E: shell sign-out (Worker C residual). Client-side Link
          only — a full-load <a> would drop the memory-only session
          (incl. id_token_hint) before /auth/logout can use it.
          Rendered only in authenticated mode, so the unconfigured
          preview/role-picker shell is unchanged. */}
      {authMode ? (
        <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 16 }}>
          <Link
            href="/auth/logout"
            style={{
              display: "inline-flex", alignItems: "center", minHeight: 44,
              padding: "6px 14px", borderRadius: 10,
              border: "1px solid var(--border)", background: "var(--surface-card)",
              color: "var(--text-primary, inherit)", fontSize: 13, fontWeight: 600,
              textDecoration: "none",
            }}
          >
            Sign out
          </Link>
        </div>
      ) : null}
      {notice ? (
        <div
          role="status"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            marginBottom: 16,
            padding: "8px 8px 8px 16px",
            border: "1px solid var(--border)",
            borderRadius: 12,
            background: "var(--surface-card)",
            fontSize: 14,
          }}
        >
          <span>{notice}</span>
          <button
            type="button"
            className="mh-btn"
            style={{ minHeight: 44, minWidth: 44, padding: "6px 14px", fontSize: 13 }}
            onClick={() => setNotice(null)}
          >
            Dismiss
          </button>
        </div>
      ) : null}
      {/* RUN 11 — role-switch blanking: the content region keeps its
          reserved space (opacity only — no layout change) while `switching`
          is true, so no frame shows the old role's figures under the new
          role's header (DS-11). Fade-out is 120ms front-loaded so opacity
          reaches 0 before the 140ms swap; the keyed mh-content-in
          animation (170ms, opacity + 3px rise) also softens plain section
          changes, which previously hard-cut. Key is role+section only, so
          in-section detail state is never remounted. Reduced motion kills
          both via the CSS kill-switch (globals.css). */}
      <div
        key={`${role}:${safeSection}`}
        className="mh-content-in"
        aria-busy={switching}
        style={{
          opacity: switching ? 0 : 1,
          transition: switching
            ? "opacity 120ms cubic-bezier(0.2,0,0,1)"
            : "opacity 170ms cubic-bezier(0.05,0.7,0.1,1)",
        }}
      >
      {/* RUN 11 — HomeSection (Team A) wired in: the entire home for all
          5 roles. Props are Team A's delivered interface
          (HomeSectionProps in that file; mirrored in lib/navigation.ts).
          Money derives from decemberTotals()/metrics/the invoice register
          via props — never hardcoded. The role-switch blanking (`switching`)
          is applied by the wrapper div above, not a prop. The audit log is
          NOT rendered on the home in run11 (Team A design decision) — the
          auditEvents state is still accumulated by handleRoleChange so the
          trail is not lost; it needs a render surface (open item). */}
      {safeSection === "dashboard" ? (
        <HomeSection
          role={role}
          clients={clients}
          invoices={invoices}
          tasks={tasks}
          approvals={approvals}
          tickets={tickets}
          teamMembers={teamMembers}
          integrations={integrations}
          reports={reports}
          metrics={metrics}
          december={decemberTotals()}
          teamMemberId={teamMemberId}
          onTeamMemberChange={setTeamMemberId}
          onNavigate={homeNavigate}
          onOpenClient={openClient}
          onOpenMember={openMember}
          onOpenObject={openObject}
        />
      ) : safeSection === "clients" ? (
        <ClientsSection
          role={role}
          selectedId={selectedClientId}
          onSelectClient={setSelectedClientId}
          onNavigate={handleSectionChange}
          onOpenObject={openObject}
          onOpenReport={handleReportChange}
        />
      ) : safeSection === "finance" ? (
        <FinanceSection
          role={role}
          onOpenClient={openClient}
          onNavigate={askNavigate}
          initialInvoiceId={
            objectTarget?.section === "finance" ? objectTarget.objectId : null
          }
        />
      ) : safeSection === "approvals" ? (
        <ApprovalsSection role={role} onOpenClient={openClient} onNavigate={askNavigate} onOpenReport={handleReportChange} initialApprovalId={objectTarget?.section === "approvals" ? objectTarget.objectId : null} />
      ) : safeSection === "integrations" ? (
        <IntegrationsSection role={role} onOpenClient={openClient} onNavigate={handleSectionChange} initialIntegrationId={objectTarget?.section === "integrations" ? objectTarget.objectId : null} />
      ) : safeSection === "reports" ? (
        // F-317 — report detail is URL state: `?report=` restores the
        // detail, Back/Forward moves the view, leaving Reports clears it.
        <ReportsSection
          role={role}
          onOpenClient={openClient}
          onNavigate={reportsNavigate}
          initialReportId={selectedReportId}
          onReportChange={handleReportChange}
        />
      ) : safeSection === "tickets" ? (
        <>
          {askContext && role === "client" ? (
            <AskComposer
              key={askContext}
              askContext={askContext}
              onDismiss={() => setAskContext(null)}
            />
          ) : null}
          <TicketsSection role={role} teamMemberId={teamMemberId} onOpenClient={openClient} onNavigate={handleSectionChange} initialTicketId={objectTarget?.section === "tickets" ? objectTarget.objectId : null} />
        </>
      ) : safeSection === "settings" ? (
        <SettingsSection role={role} onNavigate={settingsNavigate} auditEvents={auditEvents} />
      ) : (
        <TeamSection
          role={role}
          viewingAsId={teamMemberId}
          onViewingAsChange={setTeamMemberId}
          onNavigate={handleSectionChange}
          onOpenClient={openClient}
        />
      )}
      </div>
    </Shell>
  );
}
