// ClientsSection — Mad Hunt Media OS (Run16 fix U3).
// Real named roster, setup pending: nullable retainer/contact, no invented
// money. This file owns list + role scoping; the detail workspace
// (header once, setup checklist, pulse tiles, tabs, setup drawer) lives
// in components/clients/ClientDetail.tsx with pure derivation in
// lib/clientDetailModel.ts. Status is stated once per row/detail, then
// progress — no per-panel repetition (run16/17, run16/20, run16/22).
//
// ROLE GATES (single source of truth: '@/lib/roles'):
// - Team is refused this whole section (F-303, D-RS-04) — explicit panel,
//   never a silent empty list. Team can never reach a money render here.
// - Admin sees list + detail with NO money anywhere (F-312): no Finance
//   tab/tile, retainer, GSTIN or invoice figure (canViewMoney).
// - Client sees ONLY its own record (DEMO_CLIENT_ID, F-278), reduced:
//   no checklist owners, evidence/source, Team/Integrations/Activity,
//   no staff names on task rows (F-304).
// - Account Manager sees assigned clients only (D-RS-10) — currently
//   none are assigned, so the AM gets the honest empty state.
// MONEY: every figure derives from clients[] / invoices[] at render
// time behind showMoney. No money literal anywhere (R-06).
// HEALTH: "Not rated yet" while setup is incomplete — health never
// repeats the status word (run16/17 §7).
// SURFACE: calm ivory/paper canvas; maroon accent/action only, red
// urgency only. Demo pill lives in the shell footer only (R-16).
"use client";

import { useEffect, useState } from "react";
import {
  approvals,
  clients,
  type Client,
  invoices,
  reports,
  tasks,
  teamMembers,
  tickets,
  integrations,
  DEMO_CLIENT_ID,
  DEMO_MONTH_PREFIX,
  urgencyText,
  urgencyTint,
} from "@/lib/data";
import { DEMO_IDS } from "@/components/shell/Sidebar";
import { theme, type Role } from "@/lib/theme";
import { canViewMoney, clientScopeFor, filterVisibleReports, isClientInScope } from "@/lib/roles";
import ClientDetail from "@/components/clients/ClientDetail";
import { relationshipMeta } from "@/lib/clientDetailModel";
import { homeClock } from "./homeHelpers";
import { getRosterClients, isApiConfigured, type ApiResult, type RosterClient as ApiRosterClient } from "@/lib/api";
import { StatusLine } from "@/components/ui/DemoDataChip";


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
function rosterValueText(value: unknown): string {
  if (typeof value === "string") {
    const t = value.trim();
    return /^[a-z]+(_[a-z]+)+$/.test(t)
      ? t.replace(/_/g, " ").replace(/^./, (ch) => ch.toUpperCase())
      : t;
  }
  if (Array.isArray(value)) return value.map(rosterValueText).filter(Boolean).join(", ");
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return ["label", "name", "status", "note", "description", "value"]
      .map((k) => rosterValueText(o[k]))
      .filter(Boolean)
      .join(" — ");
  }
  return "";
}
function rosterText(c: Client, keys: string[]): string {
  const extra = asRoster(c);
  for (const k of keys) {
    const t = rosterValueText(extra[k]);
    if (t) return t;
  }
  return "";
}
const relationshipOf = (c: Client) =>
  rosterText(c, ["relationship", "relationshipType", "relationshipLabel"]);
const servicesOf = (c: Client) =>
  rosterText(c, ["services", "knownServices", "servicesKnown", "service"]);
const isSetupPending = (c: Client) => asRoster(c).status === "setup_pending";
// Run18: setup state is stated ONCE in the list summary strip; each row
// pill carries that client's own next step instead of repeating the
// status word nine times.
function setupNextStepOf(c: Client): string {
  if (c.id === "sina") return "Next: confirm identity";
  const rel = relationshipOf(c);
  if (/house client/i.test(rel)) return "Next: contact + connections";
  if (/confirmed client/i.test(rel)) return "Next: services + contact";
  if (/social/i.test(rel)) return "Next: confirm scope + contact";
  if (servicesOf(c)) return "Next: contact + assignments";
  return "Next: confirm placement";
}
function statusLabelOf(c: Client): string {
  const s = asRoster(c).status;
  if (s === "setup_pending") return setupNextStepOf(c);
  if (s === "active") return "Active";
  if (s === "paused") return "Paused";
  return rosterValueText(s) || "Setup pending";
}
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
function dueUrgency(due: string, todayIst: string): string {
  const n = daysUntil(due, todayIst);
  if (n < 0) return n === -1 ? "Overdue by 1 day" : `Overdue by ${-n} days`;
  if (n === 0) return "Due today";
  if (n === 1) return "Due tomorrow";
  return `Due in ${n} days`;
}
type HealthTone = "danger" | "warn" | "ok" | "neutral";

function healthOf(clientId: string, role?: Role): { label: string; tone: HealthTone } {
  const record = clients.find((c) => c.id === clientId);
  if (record && isSetupPending(record)) return { label: "Setup pending", tone: "warn" };
  // Admin: work health only — payment state is Finance material (04 H-02).
  if (role === "admin") {
    const open = tickets.filter((t) => t.clientId === clientId && t.status !== "resolved").length;
    const waiting = approvals.filter((a) => a.clientId === clientId && a.status === "waiting").length;
    if (open > 0 || waiting > 0) return { label: "Work in progress", tone: "warn" };
    return { label: "On track", tone: "ok" };
  }
  const inv = invoices.filter((i) => i.clientId === clientId);
  if (inv.some((i) => i.status === "overdue")) return { label: "Overdue", tone: "danger" };
  if (inv.some((i) => i.status === "pending")) return { label: "Payment due", tone: "warn" };
  return { label: "On track", tone: "ok" };
}

// Status tokens (icon + word + colour, never colour alone). Run 12: one
// light-surface vocabulary for every role — sage / brass / danger tints on
// paper, not pale-on-maroon variants.
const STATUS_TOKEN = {
  ok: { text: V.success, tint: V.successTint },
  // R39: routine setup next-step is neutral — amber on every row was
  // alarm fatigue; "all awaiting setup" is stated once in the status line.
  neutral: { text: V.secondary, tint: V.raised },
  warn: { text: V.warning, tint: V.warningTint },
  danger: { text: V.danger, tint: V.dangerTint },
} as const;

function StatusIcon({ kind }: { kind: HealthTone }): React.ReactElement {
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
  if (kind === "ok")
    return (
      <svg {...common}>
        <circle cx="7" cy="7" r="5.5" />
        <path d="M4.6 7.2l1.7 1.7 3.1-3.6" />
      </svg>
    );
  if (kind === "warn" || kind === "neutral")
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
  label,
  tone,
  redAllowed = true,
}: {
  label: string;
  tone: HealthTone;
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
  if (tone === "danger" && redAllowed) {
    // The screen's single red accent: only the first danger pill gets the
    // red fill. Later danger pills keep word + icon on a danger tint.
    return (
      <span style={{ ...base, backgroundColor: V.danger, color: V.onAccent, border: `1px solid ${V.danger}` }}>
        <StatusIcon kind="danger" />
        {label}
      </span>
    );
  }
  const tok = STATUS_TOKEN[tone];
  return (
    <span style={{ ...base, backgroundColor: tok.tint, color: tok.text, border: `1px solid ${tone === "neutral" ? V.border : tok.text}` }}>
      <StatusIcon kind={tone} />
      {label}
    </span>
  );
}

// One calm surface for every role (Run 12): ivory page, paper cards,
// raised/sunken for inset grouping, ink text. Maroon appears only as the
// accent (links, active action); it is never the canvas.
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

type StatusFilter = "all" | "setup_pending" | "active" | "paused";

export default function ClientsSection({
  role,
  selectedId: selectedIdProp,
  onSelectClient,
  onNavigate,
  onOpenObject,
  onOpenReport,
}: {
  role: Role;
  // Optional cross-linking (passed by page.tsx). selectedId is lifted so
  // other screens can open a client detail directly; when the parent does
  // not control it, the section keeps its own local state. onNavigate
  // powers the breadcrumb + the detail panels' onward links; without it
  // those render as plain text, never as dead buttons.
  selectedId?: string | null;
  onSelectClient?: (id: string | null) => void;
  onNavigate?: (section: string) => void;
  onOpenObject?: (
    section: "approvals" | "tickets" | "finance" | "integrations" | "team",
    objectId: string,
  ) => void;
  onOpenReport?: (reportId: string) => void;
}) {
  const [localSelectedId, setLocalSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const selectedId = selectedIdProp ?? localSelectedId;
  const setSelectedId = onSelectClient ?? setLocalSelectedId;

  // DS-12 (F-319): search / filter / expand state is per-role — a role
  // switch resets it to defaults. The lifted selectedId is parent-owned
  // (page.tsx resets the section on a role switch); the local fallback
  // selection is cleared here too.
  const [prevRole, setPrevRole] = useState(role);
  if (prevRole !== role) {
    setPrevRole(role);
    setQuery("");
    setStatusFilter("all");
    setLocalSelectedId(null);
  }

  // Run 16 read wiring (staff only; client/team never see connection
  // detail and team never fetches client records). Local mode =
  // NEXT_PUBLIC_API_BASE_URL set; live unconfigured = zero fetches.
  const [rosterRead, setRosterRead] = useState<ApiResult<ApiRosterClient[]> | null>(null);
  const rosterReadKey = `${role}:${isApiConfigured()}`;
  const [prevRosterReadKey, setPrevRosterReadKey] = useState(rosterReadKey);
  if (prevRosterReadKey !== rosterReadKey) {
    setPrevRosterReadKey(rosterReadKey);
    setRosterRead(null);
  }
  useEffect(() => {
    if (!isApiConfigured() || role === "client" || role === "team") {
      return;
    }
    const controller = new AbortController();
    let live = true;
    getRosterClients(role, { signal: controller.signal }).then((res) => {
      if (live) setRosterRead(res);
    });
    return () => {
      live = false;
      controller.abort();
    };
  }, [role]);
  const dataConnectionClause =
    role === "client" || role === "team"
      ? null
      : !isApiConfigured()
        ? "not connected — current roster"
        : rosterRead === null
          ? "checking workspace data connection"
          : rosterRead.status === "ok"
            ? `roster read returned ${rosterRead.data.length} client${rosterRead.data.length === 1 ? "" : "s"} in your scope — presentation unchanged until setup data is complete`
            : `${rosterRead.message} Showing the current roster — nothing was loaded`;

  const P = palette(role);
  // One clock reading per render (same homeClock as Home): every
  // due/overdue judgement below derives from this IST day.
  const todayIst = homeClock().todayIst;
  const isClient = role === "client";

  // RUN 10 (F-312) — Admin sees team + workload, NO money (D-RS-03):
  // money renders ONLY for Super Admin, Account Manager, and the client
  // role (own bill only, D-RS-01). Team is refused this whole section
  // below, so it can never reach a money render here. Every inr.format()
  // call below is behind this flag.
  const showMoney = canViewMoney(role);

  // Role scoping, first: the client sees only its own row; the Account
  // Manager sees assigned clients only (D-RS-10); staff see the full list.
  const assignedIds = new Set(
    (teamMembers.find((m) => m.id === DEMO_IDS.accountManagerId)?.clients ?? []).filter(
      (id) => clients.some((c) => c.id === id),
    ),
  );
  for (const c of clients) {
    if (
      rosterText(c, ["accountManagerId", "assignedTo", "amId", "ownerId"]) ===
      DEMO_IDS.accountManagerId
    ) {
      assignedIds.add(c.id);
    }
  }
  const amClients = [...assignedIds];
  const ownClientId = ownClientOf(clients)?.id ?? DEMO_CLIENT_ID;
  const scope = clientScopeFor(role, {
    assignedClientIds: amClients,
    ownClientId,
  });
  const visibleClients = clients.filter((c) => isClientInScope(scope, c.id));

  // Defensive fallback only: the linked client id is not in the list, so
  // no client can be opened. This must never happen with the seeded data;
  // it exists so a future data change fails closed instead of defaulting
  // to another client (the old F-213 silent-default trap).
  if (role === "client" && visibleClients.length === 0) {
    return (
      <section aria-label="Clients" style={S.screen(P)}>
        <style>{css}</style>
        <div style={S.refusal(P)} role="alert">
          <strong>Client detail unavailable.</strong>
          <p style={{ margin: "8px 0 0" }}>
            No client is linked to this session, so no client can be opened. A client
            account must be linked to exactly one client before its detail loads.
            Nothing has been opened in its place.
          </p>
        </div>
        {onNavigate ? (
          <button type="button" onClick={() => onNavigate("dashboard")} className="mh-c-link" style={S.back(P)}>
            ← Back to Home
          </button>
        ) : null}
      </section>
    );
  }

  // RUN 10 (F-303, D-RS-04) — the Team role never opens client records:
  // no list, no detail, no contacts / GSTIN / retainer. A team member's
  // work names the client on their own task rows (plain text, F-308) —
  // that is the whole of what they see of a client.
  if (role === "team") {
    return (
      <section aria-label="Clients" style={S.screen(P)}>
        <style>{css}</style>
        <div style={S.refusal(P)} role="alert">
          <strong>Client records are not shown to team accounts.</strong>
          <p style={{ margin: "8px 0 0" }}>
            Your assigned work names the client on each task — that is the
            whole of what you see of a client. Contacts, retainers and
            invoices live with the Super Admin and the Account Manager.
          </p>
        </div>
        {onNavigate ? (
          <button type="button" onClick={() => onNavigate("dashboard")} className="mh-c-link" style={S.back(P)}>
            ← Back to Home
          </button>
        ) : null}
      </section>
    );
  }

  // Detail lookup is scoped to visibleClients for every role: a stale or
  // URL-supplied selection outside the viewer's scope (client: own record;
  // AM: assigned only) resolves to nothing, never to a foreign detail.
  // The client has no list at all — the detail IS the single card.
  const selected = selectedId
    ? visibleClients.find((c) => c.id === selectedId) ?? null
    : null;
  const detailClient = role === "client" ? visibleClients[0] ?? null : selected;

  // ---------- DETAIL ----------
  // Run16 fix U3: the whole detail workspace (header once, setup
  // checklist, pulse, tabs, drawer) lives in components/clients.
  // Data passed here is already role-scoped above; reports are
  // role-filtered, integrations are this client's rows only.
  if (detailClient) {
    const sel = detailClient;
    const amMember =
      teamMembers.find(
        (m) => m.clients.includes(sel.id) && /account manager/i.test(m.role),
      ) ??
      teamMembers.find(
        (m) => rosterText(sel, ["accountManagerId", "assignedTo", "amId", "ownerId"]) === m.id,
      );
    return (
      <ClientDetail
        role={role}
        client={sel}
        tasks={tasks.filter((t) => t.clientId === sel.id)}
        approvals={approvals.filter((a) => a.clientId === sel.id)}
        tickets={tickets.filter((t) => t.clientId === sel.id)}
        invoices={invoices.filter((i) => i.clientId === sel.id)}
        reports={filterVisibleReports(role, reports, {
          assignedClientIds: amClients,
          ownClientId,
        }).filter((r) => r.clientId === sel.id)}
        integrations={integrations.filter((i) => i.clientId === sel.id)}
        teamMembers={teamMembers}
        amName={amMember?.name ?? null}
        onBack={isClient ? null : () => setSelectedId(null)}
        todayIst={todayIst}
        onOpenObject={onOpenObject}
        onOpenReport={onOpenReport}
      />
    );
  }

  // ---------- LIST (staff roles only — the client role never reaches here) ----------
  const activeCount = visibleClients.filter((c) => asRoster(c).status === "active").length;
  const setupPendingCount = visibleClients.filter(isSetupPending).length;
  const presentStatuses = (["setup_pending", "active", "paused"] as StatusFilter[]).filter(
    (f) => visibleClients.some((c) => asRoster(c).status === f),
  );
  const decOutstanding = visibleClients.reduce((sum, c) => {
    const unpaid = invoices.filter(
      (i) => i.clientId === c.id && i.issuedDate.startsWith(DEMO_MONTH_PREFIX) && i.status !== "paid",
    );
    return sum + unpaid.reduce((s, i) => s + i.total, 0);
  }, 0);
  const q = query.trim().toLowerCase();
  const filtered = visibleClients.filter((c) => {
    if (statusFilter !== "all" && asRoster(c).status !== statusFilter) return false;
    if (
      q &&
      !`${c.name} ${asRoster(c).niche ?? ""} ${relationshipOf(c)} ${servicesOf(c)}`
        .toLowerCase()
        .includes(q)
    )
      return false;
    return true;
  });
  // F-272: red is capped in code — only the first "Overdue" client on this
  // screen gets the red pill; later ones keep the same label on a neutral
  // outline.
  const firstRedClientId = filtered.find((c) => healthOf(c.id, role).tone === "danger")?.id;
  const decInvOf = (c: Client) =>
    invoices
      .filter((i) => i.clientId === c.id && i.issuedDate.startsWith(DEMO_MONTH_PREFIX))
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
  // Row figure = ONE kind of fact (F-B03): unpaid invoice line when one
  // exists, else services. Never "Retainer not added yet" as a figure.
  const decLineOf = (c: Client): string | null => {
    if (!showMoney) return null;
    const decInv = decInvOf(c);
    if (!decInv || decInv.status === "paid") return null;
    return `Dec invoice ${inr.format(decInv.total)} — unpaid, due ${fmtDay(decInv.dueDate)} (${dueUrgency(decInv.dueDate, todayIst).toLowerCase()})`;
  };
  const hasDemo = visibleClients.some(
    (c) => c.demo?.dataOrigin === "demo_seed" && c.id !== "sina",
  );
  // ONE status line (F-B02/B03): counts · setup · money · data
  // connection · demo scope. Admin never sees money (F-312); an
  // out-of-scope client is never named (Run16 X1).
  const statusText = [
    role === "account_manager" && visibleClients.length === 0
      ? "0 clients assigned to you"
      : `${visibleClients.length} client${visibleClients.length === 1 ? "" : "s"}`,
    setupPendingCount > 0
      ? setupPendingCount === visibleClients.length
        ? "all awaiting setup"
        : `${setupPendingCount} awaiting setup`
      : null,
    activeCount > 0 ? `${activeCount} active` : null,
    showMoney && decOutstanding > 0
      ? `${inr.format(decOutstanding)} still to collect in December`
      : null,
    setupPendingCount > 0 && role !== "super_admin" ? "owner: Super Admin" : null,
    dataConnectionClause,
    hasDemo
      ? `stories and figures assumed${visibleClients.some((c) => c.id === "sina") ? "; Sina unverified — no demo story" : "; unverified clients carry no demo story"}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <section aria-label="Clients" style={S.screen(P)}>
      <style>{css}</style>
      <div style={{ marginBottom: 14 }}>
        <StatusLine demo={hasDemo}>{statusText}.</StatusLine>
      </div>
      {/* CF-05 + CF-06 fix — search + status filter with counts, and the
          growth action. The onboarding flow (ONBOARDING.md §7.1, 5 steps)
          is not built in this demo, so "Add client" renders DISABLED with
          the honest reason visible before any tap (R-07) — a live-looking
          button to a flow that does not exist would be worse. */}
      {role === "account_manager" && visibleClients.length === 0 ? null : (
      <div className="mh-toolbar" style={{ marginBottom: 14, alignItems: "center" }}>
        <form role="search" onSubmit={(e) => e.preventDefault()} style={{ display: "flex" }}>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by name or niche"
          aria-label="Search clients by name or niche"
          className="mh-c-search" style={S.search(P)}
        />
        </form>
        <div style={S.chips} role="group" aria-label="Filter clients by status">
          {(["all", ...presentStatuses] as StatusFilter[]).map((f) => {
            const n =
              f === "all"
                ? visibleClients.length
                : visibleClients.filter((c) => asRoster(c).status === f).length;
            return (
              <button
                key={f}
                type="button"
                onClick={() => setStatusFilter(f)}
                aria-pressed={statusFilter === f}
                className="mh-c-chip" style={statusFilter === f ? S.chipActive(P) : S.chip(P)}
              >
                {f === "all" ? "All" : f === "setup_pending" ? "Awaiting setup" : f === "active" ? "Active" : "Paused"} ({n})
              </button>
            );
          })}
        </div>
      </div>
      )}

      {visibleClients.length === 0 ? (
        <div style={S.empty(P)}>
          <p style={{ margin: 0 }}>{role === "account_manager" ? "No clients assigned to you yet — the Super Admin assigns clients." : role === "super_admin" ? "No clients yet — Add client opens when onboarding setup is complete." : "No clients to show yet."}</p>
        </div>
      ) : filtered.length === 0 ? (
        <div style={S.empty(P)}>
          <p style={{ margin: 0 }}>
            No client matches {q ? `"${query.trim()}"` : "this filter"} — clear the
            search or filter to see the full list.
          </p>
          <p style={{ margin: "10px 0 0" }}>
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setStatusFilter("all");
              }}
              className="mh-c-link" style={S.inlineLink(P)}
            >
              Clear search and filters
            </button>
          </p>
        </div>
      ) : (
        <>
        <ul style={S.list} className="mh-c-list">
          {filtered.map((c) => {
            const health = healthOf(c.id, role);
            const redAllowed = c.id === firstRedClientId;
            // December invoice status on the row (CF-20 fix): the SA's
            // first question — who owes money this month — answered from
            // the list, without opening each detail. Money-gated (Admin
            // sees no figure here).
            const decLine = decLineOf(c);
            const nextLabel = statusLabelOf(c);
            return (
              <li key={c.id} style={S.row(P)}>
                {/* No aria-label: visible name/status/next-step IS the
                    accessible name (label-in-name, R29 axe). */}
                <button
                  type="button"
                  onClick={() => setSelectedId(c.id)}
                  style={S.rowButton(P)}
                  className="mh-client-row"
                >
                  <span style={S.rowIdentity}>
                    <span style={S.rowName(P)}>{c.name}</span>
                    <span style={S.muted} className="mh-col-context">
                      {[asRoster(c).niche, relationshipMeta(c)]
                        .filter((v) => v && !/not added/i.test(v))
                        .join(" · ")}
                    </span>
                  </span>
                  {/* The figure cell always renders (empty when the role
                      sees no money or the client has no December invoice)
                      so the grid columns stay aligned for every role. */}
                  <span style={S.rowFigure} className="mh-col-figure">
                    {decLine ?? (servicesOf(c) || null)}
                  </span>
                  <span style={S.rowState} className="mh-col-state">
                    {isSetupPending(c) ? (
                      /* R44: identical setup next-step on every row is
                         plain meta, not a fixed-width pill. */
                      <span style={{ fontSize: 12, fontWeight: 600, color: P.secondary, whiteSpace: "nowrap" }}>{nextLabel}</span>
                    ) : (
                      <StatusPill label={nextLabel} tone={health.tone} redAllowed={redAllowed} light={P.light} />
                    )}
                  </span>
                  <span style={S.rowChevron} className="mh-col-chevron" aria-hidden="true">
                    ›
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        </>
      )}
      {/* Count footnote always rendered (not only while filtering) so
          the search/filter scope is verifiable at a glance; aria-live
          announces the new count as the query changes. */}
      {visibleClients.length > 0 ? (
        <p style={S.countLine} aria-live="polite">
          Showing {filtered.length} of {visibleClients.length} clients
        </p>
      ) : null}
      {/* R43: disabled Add client demoted below the list — a disabled
          primary must not sit between search/filter and the roster
          in the first phone viewport. Reason stays adjacent. */}
      {role === "super_admin" ? (
        <div style={{ marginTop: 14 }}>
          <button
            type="button"
            disabled
            aria-disabled="true"
            className="mh-c-disabled" style={S.addClientDisabled(P)}
          >
            Add client
          </button>
          <span style={S.addClientNote(P)}>
            Client onboarding isn't available yet.
          </span>
        </div>
      ) : null}
    </section>
  );
}

const css = `
  .mh-detail-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; align-items: start; }
  .mh-client-row { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(0, 1.15fr) auto 20px; align-items: center; gap: 16px; transition: background-color 140ms ease; }
  .mh-client-row .mh-col-figure { text-wrap: pretty; }
  .mh-c-addwrap { display: inline-flex; flex-direction: column; align-items: flex-end; gap: 6px; }
  .mh-c-addwrap > span { margin-top: 0 !important; text-align: right; }
  .mh-c-list li:first-child { border-top: none; }
  .mh-client-row:hover { background-color: var(--surface-raised); }
  .mh-client-row:active { background-color: var(--surface-sunken); }
  .mh-client-row:hover .mh-col-chevron { color: var(--accent, var(--surface-brand)); }
  .mh-c-chip, .mh-c-cross { transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease; }
  .mh-c-chip:hover { border-color: var(--border-strong); }
  .mh-c-chip[aria-pressed="false"]:hover { color: var(--text-primary); }
  .mh-c-chip:active, .mh-c-cross:active { background-color: var(--surface-sunken); }
  .mh-c-cross:hover { text-decoration: underline; text-underline-offset: 3px; }
  .mh-c-link { transition: color 140ms ease; }
  .mh-c-link:hover { color: var(--text-primary); text-decoration: underline; text-underline-offset: 3px; }
  .mh-c-search::placeholder { color: var(--text-muted); }
  .mh-c-search:focus { border-color: var(--accent, var(--surface-brand)); }
  .mh-c-disabled { cursor: not-allowed; }
  section[aria-label="Clients"] button:focus-visible,
  section[aria-label="Client detail"] button:focus-visible,
  section[aria-label="Clients"] input:focus-visible,
  section[aria-label="Client detail"] input:focus-visible {
    outline: 2px solid var(--accent, var(--surface-brand));
    outline-offset: 2px;
  }
  .mh-client-row:focus-visible { outline-offset: -2px; }
  section[aria-label="Client detail"] dl dt { color: var(--text-secondary); }
  section[aria-label="Client detail"] dl dd { margin: 0; text-align: right; color: var(--text-primary); overflow-wrap: anywhere; }
  @media (max-width: 768px) {
    .mh-detail-grid { grid-template-columns: 1fr; }
    .mh-client-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; padding: 14px !important; }
    .mh-col-context { flex-basis: 100%; order: 2; }
    .mh-col-figure { flex-basis: 100%; order: 3; }
    .mh-col-chevron { display: none; }
    .mh-client-row .mh-col-state > span { min-width: 0; }
    .mh-c-addwrap { margin-left: 0 !important; text-align: left !important; flex-basis: 100%; align-items: flex-start; }
    .mh-c-addwrap > span { text-align: left; }
  }
`;

// Styles are built from the shared light palette so list, detail, refusal
// and client views share one layout and never drift apart. Hierarchy comes
// from paper-on-ivory, raised insets and ink/secondary/muted text — not
// from a dark canvas. No shadows beyond a hairline edge.
const S = {
  screen: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    color: P.text,
    fontFamily: theme.fonts.ui,
  }),
  h2: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    fontFamily: theme.fonts.display,
    fontWeight: 600,
    fontSize: theme.type.pageTitle.size,
    lineHeight: 1.3,
    letterSpacing: "-0.01em",
    margin: "0 0 4px",
    color: P.heading,
  }),
  h3: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    fontFamily: theme.fonts.ui,
    fontWeight: 700,
    fontSize: 12,
    letterSpacing: "0.07em",
    textTransform: "uppercase",
    margin: "0 0 12px",
    color: P.secondary,
  }),
  sub: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    margin: "0 0 18px",
    fontSize: 13,
    lineHeight: 1.5,
    color: P.secondary,
    fontVariantNumeric: "tabular-nums",
  }),
  back: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    background: "none",
    border: "none",
    padding: "10px 0",
    minHeight: 44,
    marginBottom: 12,
    color: P.accent,
    fontFamily: theme.fonts.ui,
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
    textDecoration: "none",
  }),
  crumb: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    background: "none",
    border: "none",
    padding: "10px 0",
    minHeight: 44,
    color: P.secondary,
    fontFamily: theme.fonts.ui,
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
    textDecoration: "none",
  }),
  inlineLink: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    background: "none",
    border: "none",
    padding: "10px 0",
    minHeight: 44,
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
  needs: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    backgroundColor: P.raised,
    border: `1px solid ${P.border}`,
    // Brass, not red: the screen's single red accent is spent by the
    // Overdue health pill when one exists. The strip is a warning
    // (a payment is due), not the danger state.
    borderLeft: `3px solid ${V.brass}`,
    borderRadius: 12,
    padding: "14px 16px",
    marginBottom: 14,
  }),
  needsTitle: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    fontFamily: theme.fonts.ui,
    fontWeight: 700,
    fontSize: 12,
    letterSpacing: "0.07em",
    textTransform: "uppercase",
    margin: "0 0 6px",
    color: P.heading,
  }),
  needsLine: {
    fontSize: 13,
    lineHeight: 1.55,
    margin: "6px 0 0",
    color: V.ink,
    fontVariantNumeric: "tabular-nums",
  } as React.CSSProperties,
  needsNote: {
    fontSize: 12,
    lineHeight: 1.55,
    margin: "4px 0 0",
    color: V.secondary,
  } as React.CSSProperties,
  actionRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: 10,
    alignItems: "flex-start",
    marginBottom: 14,
  } as React.CSSProperties,
  search: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    flex: "1 1 220px",
    minWidth: 0,
    height: 44,
    padding: "0 14px",
    borderRadius: 10,
    border: `1px solid ${P.borderStrong}`,
    backgroundColor: P.card,
    color: P.text,
    fontFamily: theme.fonts.ui,
    fontSize: 13,
  }),
  chips: { display: "flex", gap: 18, flexWrap: "wrap", alignItems: "center" } as React.CSSProperties,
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
  }),
  addClientDisabled: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    // Disabled honestly: sunken + dashed, never a red/live-looking button.
    backgroundColor: P.sunken,
    color: P.secondary,
    border: `1px dashed ${P.borderStrong}`,
    borderRadius: 10,
    padding: "10px 16px",
    minHeight: 44,
    fontFamily: theme.fonts.ui,
    fontSize: 13,
    fontWeight: 700,
    cursor: "not-allowed",
  }),
  disabledBtn: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    backgroundColor: P.sunken, color: P.secondary, border: `1px dashed ${P.borderStrong}`,
    borderRadius: 10, padding: "10px 16px", minHeight: 44, fontFamily: theme.fonts.ui,
    fontSize: 13, fontWeight: 700, cursor: "not-allowed",
  }),
  addClientNote: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    display: "block",
    maxWidth: 260,
    marginTop: 6,
    fontSize: 11,
    lineHeight: 1.45,
    color: P.muted,
  }),
  empty: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    backgroundColor: P.card,
    border: `1px dashed ${P.borderStrong}`,
    borderRadius: 12,
    padding: "20px 18px",
    fontSize: 13,
    lineHeight: 1.55,
    color: P.secondary,
  }),
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    backgroundColor: V.card,
    border: `1px solid ${V.border}`,
    borderRadius: 14,
    overflow: "hidden",
  } as React.CSSProperties,
  row: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    borderTop: `1px solid ${P.hairline}`,
  }),
  rowButton: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    width: "100%",
    background: "none",
    border: "none",
    padding: "15px 18px",
    cursor: "pointer",
    textAlign: "left",
    color: P.text,
    fontFamily: theme.fonts.ui,
  }),
  rowIdentity: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    minWidth: 0,
  } as React.CSSProperties,
  rowName: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    fontFamily: theme.fonts.ui,
    fontWeight: 600,
    fontSize: theme.type.section.size,
    lineHeight: 1.35,
    color: P.heading,
    overflowWrap: "anywhere",
  }),
  rowFigure: {
    fontSize: 13,
    lineHeight: 1.45,
    color: V.secondary,
    fontVariantNumeric: "tabular-nums",
  } as React.CSSProperties,
  rowState: {
    display: "flex",
    justifyContent: "flex-end",
  } as React.CSSProperties,
  rowChevron: {
    fontSize: 20,
    lineHeight: 1,
    color: V.muted,
    textAlign: "center",
  } as React.CSSProperties,
  countLine: { fontSize: 12, color: V.muted, margin: "12px 2px 0" } as React.CSSProperties,
  muted: { fontSize: 12, lineHeight: 1.45, color: V.muted, fontVariantNumeric: "tabular-nums" } as React.CSSProperties,
  detailGrid: {} as React.CSSProperties,
  panel: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    backgroundColor: P.card,
    border: `1px solid ${P.border}`,
    borderRadius: 14,
    padding: "16px 18px",
    minWidth: 0,
  }),
  dl: { margin: 0, fontSize: 13, fontVariantNumeric: "tabular-nums" } as React.CSSProperties,
  dlRow: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    display: "flex",
    justifyContent: "space-between",
    gap: 16,
    padding: "7px 0",
    borderTop: `1px solid ${P.hairline}`,
  }),
  dlRowTotal: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    display: "flex",
    justifyContent: "space-between",
    gap: 16,
    padding: "10px 0 2px",
    borderTop: `1px solid ${P.borderStrong}`,
    fontSize: 15,
    fontWeight: 700,
    color: P.heading,
  }),
  note: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    fontSize: 12,
    lineHeight: 1.55,
    margin: "10px 0 0",
    color: P.secondary,
    fontVariantNumeric: "tabular-nums",
  }),
  warn: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    fontSize: 12,
    lineHeight: 1.55,
    margin: "10px 0 0",
    padding: "9px 12px",
    borderRadius: 8,
    borderLeft: `3px solid ${V.brass}`,
    backgroundColor: P.raised,
    color: P.text,
  }),
  taskList: { listStyle: "none", margin: 0, padding: 0 } as React.CSSProperties,
  taskRow: (P: ReturnType<typeof palette>): React.CSSProperties => ({
    display: "flex",
    flexDirection: "column",
    gap: 2,
    padding: "9px 0",
    borderTop: `1px solid ${P.hairline}`,
    fontSize: 13,
    lineHeight: 1.45,
    color: P.text,
    overflowWrap: "anywhere",
  }),
};
