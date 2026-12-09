"use client";
// ClientDetail — one client workspace (Run16 fix U3, run16/17 §4–§9,
// run16/20 client-detail + run16/22 client findings).
// Identity renders ONCE here (header); status stated once (pill), then
// progress + checklist with owner/action; pulse tiles deep-link to tabs
// in this client context; evidence/provenance is compact metadata in
// Activity only. Role gates are re-checked at render: Admin gets zero
// money (no Finance tab/tile/retainer/GSTIN), AM only reaches assigned
// clients (scoped by the caller), Client gets a reduced own-record view
// (no owners, evidence, source, Team/Integrations/Activity).
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
  Approval, Client, Integration, Invoice, Report, Task, TeamMember, Ticket,
} from "@/lib/data";
import {
  isReducedMotionPreference, readStoredMotionPreference, theme, type Role,
} from "@/lib/theme";
import { canViewMoney } from "@/lib/roles";
import {
  healthLabel, knownText, primaryDecision, relationshipMeta,
  relationshipToConfirm, setupChecklist, statusLabel, visibleClientTabs,
  type ClientTab,
} from "@/lib/clientDetailModel";
import SetupDrawer, { type DrawerStep } from "./SetupDrawer";
import { DemoDataChip, StatusLine } from "@/components/ui/DemoDataChip";

const inr = new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", maximumFractionDigits: 0,
});
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmtDay = (s: string) => {
  const [, m, d] = s.split("-").map(Number);
  return m && d ? `${d} ${MONTHS[m - 1]}` : s;
};
const pretty = (s: string) =>
  s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");

// Hydration-safe "mounted" flag: false on the server and on the first
// client render, true after hydration. Gates the ?tab= restore below so
// reading window.location never diverges from server HTML.
const subscribeNoop = () => () => {};
const getMountedSnapshot = () => true;
const getMountedServerSnapshot = () => false;


export type ClientDetailProps = {
  role: Role;
  client: Client;
  tasks: Task[];
  approvals: Approval[];
  tickets: Ticket[];
  invoices: Invoice[];
  reports: Report[]; // already role-filtered by caller
  integrations: Integration[]; // this client's rows only
  teamMembers: TeamMember[];
  amName: string | null;
  onBack: (() => void) | null; // null for client role (no list)
  todayIst: string;
  /** Exact-object deep links (F-B08). Optional: without them rows use
   *  the existing URL contract (?section=&approval=/ticket=/invoice=/
   *  report=), which page.tsx validates on popstate. */
  onOpenObject?: (
    section: "approvals" | "tickets" | "finance" | "integrations" | "team",
    objectId: string,
  ) => void;
  onOpenReport?: (reportId: string) => void;
};

export default function ClientDetail(p: ClientDetailProps) {
  const { role, client: c } = p;
  const isClient = role === "client";
  const showMoney = canViewMoney(role);
  const tabs = visibleClientTabs(role).filter(
    (t) => t.id !== "files" && t.id !== "activity",
  );
  const [tab, setTab] = useState<ClientTab>("overview");
  // Run24 Track B: exact Work deep link (?task=). Only an id present in
  // this client's already role-scoped task list is honoured — a foreign
  // or stale id switches nothing, focuses nothing and is never named.
  const [focusTaskId, setFocusTaskId] = useState<string | null>(null);
  const [focusNonce, setFocusNonce] = useState(0);
  const taskRowRef = useRef<HTMLLIElement | null>(null);
  const [drawerStep, setDrawerStep] = useState<DrawerStep | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Deep-linkable tab (?tab=) without touching shell/navigation files:
  // read on mount and whenever the client/role changes, pushState on
  // change so Back keeps client context. Render-adjust (not an effect):
  // the URL is read once per client:role key, after hydration, and the
  // tab is set before commit — no cascading render, no overview flash.
  const mounted = useSyncExternalStore(
    subscribeNoop,
    getMountedSnapshot,
    getMountedServerSnapshot,
  );
  const tabRestoreKey = `${c.id}:${role}`;
  const [prevTabRestoreKey, setPrevTabRestoreKey] = useState<string | null>(null);
  if (mounted && prevTabRestoreKey !== tabRestoreKey) {
    setPrevTabRestoreKey(tabRestoreKey);
    const params = new URLSearchParams(window.location.search);
    const taskId = params.get("task");
    if (
      taskId &&
      tabs.some((x) => x.id === "work") &&
      p.tasks.some((x) => x.id === taskId)
    ) {
      // Exact-object landing wins over ?tab=: the named row is the
      // destination, so Work opens and the focus effect below lands
      // on that row (Run23 partial: row rendered, focus stayed body).
      setTab("work");
      setFocusTaskId(taskId);
      setFocusNonce((n) => n + 1);
    } else {
      setFocusTaskId(null);
      const t = params.get("tab");
      if (t && tabs.some((x) => x.id === t)) setTab(t as ClientTab);
    }
  }
  const goTab = (t: ClientTab) => {
    // Manual tab navigation is not a deep-link landing: drop any stale
    // ?task= so returning to Work never steals focus (see effect).
    setFocusTaskId(null);
    setTab(t);
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("task");
      if (t === "overview") url.searchParams.delete("tab");
      else url.searchParams.set("tab", t);
      window.history.pushState(null, "", url);
    } catch { /* URL state is an enhancement, never a blocker */ }
  };
  // Back/Forward onto a ?task= URL for the already-mounted client is
  // still an exact landing (the render-adjust above only runs when
  // client/role changes). No matching task = no tab switch, no focus.
  useEffect(() => {
    const onPop = () => {
      const taskId = new URLSearchParams(window.location.search).get("task");
      if (!taskId || !p.tasks.some((x) => x.id === taskId)) return;
      setTab("work");
      setFocusTaskId(taskId);
      setFocusNonce((n) => n + 1);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [p.tasks]);
  // Land focus on the deep-linked Work row and RETAIN it: the shell's
  // own landing focus (client H2 / page H1, both tabIndex -1) and
  // late layout can otherwise strand focus on <body> after the row
  // renders. Retries re-assert only while focus is still on body or
  // one of those programmatic headings — the moment the user tabs or
  // clicks somewhere of their own choosing, we abort and never steal.
  useEffect(() => {
    if (!focusTaskId || tab !== "work") return;
    let aborted = false;
    let scrolled = false;
    const timers: number[] = [];
    const attempt = () => {
      if (aborted) return;
      const row = taskRowRef.current;
      if (!row || !row.isConnected) return; // later retry may find it
      const active = document.activeElement;
      const reclaimable =
        !active ||
        active === document.body ||
        active === row ||
        active.id === "mh-client-title" ||
        active.id === "mh-page-title";
      if (!reclaimable) {
        aborted = true;
        return;
      }
      if (!scrolled) {
        scrolled = true;
        row.scrollIntoView({
          block: "center",
          behavior: isReducedMotionPreference(readStoredMotionPreference())
            ? "auto"
            : "smooth",
        });
      }
      row.focus({ preventScroll: true });
    };
    const raf = window.requestAnimationFrame(attempt);
    for (const ms of [80, 240, 600])
      timers.push(window.setTimeout(attempt, ms));
    return () => {
      aborted = true;
      window.cancelAnimationFrame(raf);
      for (const t of timers) window.clearTimeout(t);
    };
  }, [focusTaskId, focusNonce, tab]);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setMenuOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [menuOpen]);

  // "Action needed" is NOT connected: demo/setup slots must never fake a
  // connection. Only a row whose status leaves "Setup pending" counts.
  const connected = p.integrations.filter(
    (i) => i.platform !== "Workspace setup" && i.status !== "Setup pending",
  );
  const actionNeeded = p.integrations.filter((i) => i.setupState === "Action needed").length;
  const setupCtx = { amName: p.amName, connectedIntegrations: connected.length, showMoney };
  const { steps, doneCount, total } = setupChecklist(c, setupCtx);
  // Run20 E repetition fix: group steps by owner (derived, first-seen
  // order) so each owner is stated once with the steps they own,
  // instead of an identical "Owner: …" span on every row. Row order,
  // labels, states and actions are untouched; the grouped summary
  // above the checklist carries the same owner facts for AT users.
  const ownerGroups: { owner: string; labels: string[] }[] = [];
  for (const s of steps) {
    const g = ownerGroups.find((x) => x.owner === s.owner);
    if (g) g.labels.push(s.label);
    else ownerGroups.push({ owner: s.owner, labels: [s.label] });
  }
  const setupIncomplete = c.status === "setup_pending";
  const waiting = p.approvals.filter((a) => a.status === "waiting");
  const openTickets = p.tickets.filter((t) => t.status !== "resolved");
  const breached = openTickets.filter((t) => t.slaBreached).length;
  const unpaid = p.invoices.filter((i) => i.status !== "paid");
  const outstanding = unpaid.reduce((s, i) => s + i.total, 0);
  const overdueInvoices = p.invoices.filter((i) => i.status === "overdue").length;
  const pendingInvoices = p.invoices.filter((i) => i.status === "pending").length;
  const openTasks = p.tasks.filter((t) => t.status !== "done").length;
  const draftReports = p.reports.filter((r) => r.status === "draft").length;
  const health = healthLabel(c, {
    overdueInvoices,
    pendingInvoices,
    openWork: openTasks + openTickets.length + waiting.length,
    showMoney,
  });
  // Plain derivation like health/tiles above — no manual memoization
  // (the React Compiler rule rejects hand-tuned dep lists here, and
  // primaryDecision is a cheap pure function of the counts).
  const decision = primaryDecision(c, {
    amName: p.amName,
    connectedIntegrations: connected.length,
    showMoney,
    overdueInvoices,
    waitingApprovals: waiting.length,
    slaBreachedTickets: breached,
    integrationActionNeeded: actionNeeded,
    draftReports,
  });
  const assignedMembers = p.teamMembers.filter((m) => m.clients.includes(c.id));
  const contactKnown = knownText(c.contactName);
  const openDrawer = (s: DrawerStep) => { setMenuOpen(false); setDrawerStep(s); };
  const runDecision = () => {
    if (!decision) return;
    if (decision.target.kind === "setup") openDrawer(decision.target.step);
    else goTab(decision.target.tab);
  };
  // Client role never gets the internal setup primary; its only primary
  // is a real decision that belongs to them (approvals waiting).
  const showPrimary = !!decision && (!isClient || decision.target.kind === "tab");
  const openObject = (
    section: "approvals" | "tickets" | "finance" | "integrations" | "team",
    objectId: string,
  ) => {
    if (p.onOpenObject) return p.onOpenObject(section, objectId);
    const param =
      section === "approvals" ? "approval"
      : section === "tickets" ? "ticket"
      : section === "finance" ? "invoice"
      : section === "team" ? "task" : "integration";
    const url = new URL(window.location.href);
    url.searchParams.set("section", section);
    url.searchParams.set(param, objectId);
    url.searchParams.delete("client");
    url.searchParams.delete("tab");
    window.history.pushState(null, "", url);
    window.dispatchEvent(new PopStateEvent("popstate"));
  };
  const openReport = (reportId: string) => {
    if (p.onOpenReport) return p.onOpenReport(reportId);
    const url = new URL(window.location.href);
    url.searchParams.set("section", "reports");
    url.searchParams.set("report", reportId);
    url.searchParams.delete("client");
    url.searchParams.delete("tab");
    window.history.pushState(null, "", url);
    window.dispatchEvent(new PopStateEvent("popstate"));
  };
  const badgeFor = (t: ClientTab): number =>
    t === "approvals" ? waiting.length
    : t === "tickets" ? openTickets.length
    : t === "work" ? p.tasks.filter((x) => x.status !== "done").length : 0;

  return (
    <section aria-label={isClient ? "My organisation" : "Client detail"} className="mh-cd">
      <style>{css}</style>

      {p.onBack ? (
        <button type="button" onClick={p.onBack} className="mh-cd-back">
          ← All clients
        </button>
      ) : null}

      {/* ---- Header: sole identity on this screen ---- */}
      <header className="mh-cd-header">
        <div className="mh-cd-idrow">
          <span aria-hidden="true" className="mh-cd-tile">{c.name.trim().charAt(0)}</span>
          <div className="mh-cd-idmain">
            <div className="mh-cd-namerow">
              <h2 id="mh-client-title" tabIndex={-1} className="mh-cd-name">{c.name}</h2>
              <span className={`mh-cd-pill tone-${setupIncomplete ? "warn" : c.status === "active" ? "ok" : "neutral"}`}>
                {statusLabel(c.status)}
              </span>
            </div>
            {!isClient ? <p className="mh-cd-meta">{relationshipMeta(c)}</p> : null}
            {c.demo?.dataOrigin === "demo_seed" && c.id !== "sina" ? (
              <div style={{ marginTop: 8 }}>
                <StatusLine demo>Work, figures and records for this client are assumed.</StatusLine>
              </div>
            ) : null}
            <dl className="mh-cd-facts">
              <div><dt>Account manager</dt><dd>{p.amName ?? "Not assigned yet"}</dd></div>
              <div>
                <dt>Services</dt>
                <dd>{c.services.length
                  ? c.services.slice(0, 3).join(", ") + (c.services.length > 3 ? ` +${c.services.length - 3}` : "")
                  : "Not confirmed yet"}</dd>
              </div>
              {!isClient ? <div><dt>Health</dt><dd>{health.label}</dd></div> : null}
            </dl>
          </div>
          {!isClient ? (
            <div className="mh-cd-actions">
              {showPrimary ? (
                <button type="button" onClick={runDecision} className="mh-cd-primary">
                  {decision!.label}
                </button>
              ) : null}
              <div ref={menuRef} className="mh-cd-menuwrap">
                <button
                  type="button" aria-haspopup="menu" aria-expanded={menuOpen}
                  aria-label={`More actions for ${c.name}`}
                  onClick={() => setMenuOpen((v) => !v)} className="mh-cd-overflow"
                >⋯</button>
                {menuOpen ? (
                  <div role="menu" className="mh-cd-menu">
                    <button type="button" role="menuitem" onClick={() => openDrawer("contact")}>
                      Edit client
                    </button>
                    <button type="button" role="menuitem" disabled
                      aria-describedby="mh-cd-pause-reason">
                      {c.status === "paused" ? "Resume client" : "Pause client"}
                    </button>
                    <span id="mh-cd-pause-reason" className="mh-cd-menureason">
                      {c.status === "active" || c.status === "paused"
                        ? "Pausing is not connected yet"
                        : "Available after activation"}
                    </span>
                    {role === "super_admin" ? (
                      <>
                        <div className="mh-cd-menusep" aria-hidden="true" />
                        <button type="button" role="menuitem" disabled
                          aria-describedby="mh-cd-archive-reason" className="is-danger">
                          Archive client
                        </button>
                        <span id="mh-cd-archive-reason" className="mh-cd-menureason">
                          Archiving is not connected yet
                        </span>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          ) : showPrimary ? (
            <div className="mh-cd-actions">
              <button type="button" onClick={runDecision} className="mh-cd-primary">
                {decision!.label}
              </button>
            </div>
          ) : null}
        </div>

        {isClient && setupIncomplete ? (
          <p className="mh-cd-clientnote">
            We&apos;re setting up your workspace — nothing for you to do right now.
          </p>
        ) : null}
      </header>

      {/* ---- Tabs ---- */}
      <div role="tablist" aria-label={`${c.name} sections`} className="mh-cd-tabs">
        {tabs.map((t, i) => {
          const badge = badgeFor(t.id);
          return (
            <button
              key={t.id} type="button" role="tab" id={`mh-cd-tab-${t.id}`}
              ref={(el) => { tabRefs.current[i] = el; }}
              aria-selected={tab === t.id} aria-controls={`mh-cd-panel-${t.id}`}
              tabIndex={tab === t.id ? 0 : -1}
              onClick={() => goTab(t.id)}
              onKeyDown={(e) => {
                if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
                e.preventDefault();
                const next = (i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
                goTab(tabs[next].id);
                tabRefs.current[next]?.focus();
              }}
              className={tab === t.id ? "mh-cd-tab is-active" : "mh-cd-tab"}
            >
              {t.label}
              {badge > 0 ? <span className="mh-cd-badge" aria-label={`${badge} open`}>{badge}</span> : null}
            </button>
          );
        })}
      </div>

      <div role="tabpanel" id={`mh-cd-panel-${tab}`} aria-labelledby={`mh-cd-tab-${tab}`} className="mh-cd-panelwrap">
        {tab === "overview" && (
          <div className="mh-cd-overview">
            <div className="mh-cd-maincol">
              {(waiting.length > 0 || openTickets.length > 0 || (showMoney && outstanding > 0)) ? (
                <p className="mh-meta" style={{ marginBottom: 12 }}>
                  {[
                    waiting.length > 0 ? `${waiting.length} approval${waiting.length === 1 ? "" : "s"} waiting` : null,
                    openTickets.length > 0 ? `${openTickets.length} open ticket${openTickets.length === 1 ? "" : "s"}` : null,
                    showMoney && outstanding > 0 ? `${inr.format(outstanding)} outstanding` : null,
                  ].filter(Boolean).join(" · ")}
                </p>
              ) : null}
              {!isClient && setupIncomplete ? (
                <section aria-label="Setup checklist" className="mh-cd-card mh-cd-checkcard">
                  <h3>
                    Setup checklist · {doneCount} of {total}
                    {decision ? ` · next: ${decision.nextLabel}` : ""}
                  </h3>
                  <div
                    role="progressbar" aria-label="Setup progress"
                    aria-valuenow={doneCount} aria-valuemin={0} aria-valuemax={total}
                    className="mh-cd-bar" style={{ marginBottom: 12 }}
                  >
                    <span style={{ width: `${total ? (doneCount / total) * 100 : 0}%` }} />
                  </div>
                  {ownerGroups.length === 1 ? (
                    <p className="mh-cd-body">Owner: {ownerGroups[0].owner} for every step below.</p>
                  ) : (
                    <ul className="mh-cd-ownergroups" aria-label="Setup step owners">
                      {ownerGroups.map((g) => (
                        <li key={g.owner}>
                          <span className="mh-cd-owner">Owner: {g.owner}</span>
                          {" — "}{g.labels.join(", ")}
                        </li>
                      ))}
                    </ul>
                  )}
                  <ol className="mh-cd-checklist">
                    {steps.map((s) => (
                      <li key={s.id}>
                        <span aria-hidden="true" className={`mh-cd-stepicon is-${s.state}`}>
                          {s.state === "done" ? "●" : s.state === "blocked" ? "—" : "○"}
                        </span>
                        <span className="mh-cd-stepmain">
                          <span className="mh-cd-steplabel">{s.label}</span>
                          <span className="mh-cd-stepdone">
                            {s.state === "done" && s.fact ? s.fact : s.doneWhen}
                            {s.state === "blocked" && s.blockedReason ? ` · ${s.blockedReason}` : ""}
                          </span>
                        </span>
                        <button type="button" disabled={s.state === "blocked"}
                          onClick={() => openDrawer(s.id)} className="mh-cd-stepbtn">
                          {s.actionLabel}
                        </button>
                      </li>
                    ))}
                  </ol>
                </section>
              ) : null}
            </div>
            <aside className="mh-cd-rail">
              <section aria-label="At a glance" className="mh-cd-card mh-cd-glancecard">
                <h3>At a glance</h3>
                <dl className="mh-cd-glance">
                  {/* R43 axe definition-list: action buttons live
                      inside <dd>, never as bare <dl> children. */}
                  <div>
                    <dt>{isClient ? "Your contact" : "Contact"}</dt>
                    <dd>{contactKnown ?? "Not added yet"}
                    {!isClient ? (
                      <button type="button" onClick={() => openDrawer("contact")} className="mh-cd-link">
                        {contactKnown ? "Edit" : "Add contact"}
                      </button>
                    ) : null}</dd>
                  </div>
                  {showMoney && !isClient ? (
                    <div>
                      <dt>Retainer</dt>
                      <dd>{c.retainerTotal ? `${inr.format(c.retainerTotal)} / month` : "Not added yet"}
                      <button type="button" onClick={() => openDrawer("retainer")} className="mh-cd-link">
                        {c.retainerTotal ? "Edit" : "Add retainer"}
                      </button></dd>
                    </div>
                  ) : null}
                </dl>
              </section>
            </aside>
          </div>
        )}

        {tab === "work" && (
          <Panel title="Work">
            {p.tasks.length === 0 ? (
              <Empty>{isClient
                ? "No work to show yet. Work in progress will appear here."
                : "No work yet. Work appears here once services are confirmed and tasks are assigned."}</Empty>
            ) : (
              <ul className="mh-cd-rows">
                {[...p.tasks].sort((a, b) => a.dueDate.localeCompare(b.dueDate)).map((t) => (
                  <li
                    key={t.id}
                    data-task-id={t.id}
                    // Only the deep-linked row is programmatically
                    // focusable (tabIndex -1 = no extra tab stop); the
                    // staff row button inside stays normally tabbable.
                    tabIndex={t.id === focusTaskId ? -1 : undefined}
                    ref={
                      t.id === focusTaskId
                        ? (el) => { taskRowRef.current = el; }
                        : undefined
                    }
                  >
                    {isClient ? (<>
                    <span>{t.title}</span>
                    <span className="mh-cd-rowmeta">
                      {pretty(t.status)} · due {fmtDay(t.dueDate)}
                    </span>
                    </>) : (
                    <button type="button" className="mh-cd-rowbtn" onClick={() => openObject("team", t.id)} aria-label={`Open task — ${t.title}`}>
                    <span>{t.title}</span>
                    <span className="mh-cd-rowmeta">
                      {`${t.assignee} · ${t.assigneeRole} · `}
                      {pretty(t.status)} · due {fmtDay(t.dueDate)}
                    </span>
                    <span className="mh-cd-rowchev" aria-hidden="true">›</span>
                    </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        )}

        {tab === "approvals" && (
          <Panel title="Approvals">
            {p.approvals.length === 0 ? (
              <Empty>None waiting. New approvals{isClient ? "" : ` for ${c.name}`} will appear here.</Empty>
            ) : (
              <ul className="mh-cd-rows">
                {[...p.approvals].sort((a, b) =>
                  a.status === b.status ? b.waitingHours - a.waitingHours : a.status === "waiting" ? -1 : 1,
                ).map((a) => (
                  <li key={a.id}>
                    <button type="button" className="mh-cd-rowbtn" onClick={() => openObject("approvals", a.id)} aria-label={`Review approval — ${a.title}`}>
                    <span>{a.title}</span>
                    <span className="mh-cd-rowmeta">
                      {a.fileName} · v{a.version} · {pretty(a.status)}
                      {a.status === "waiting" ? ` · waiting ${a.waitingHours}h` : ""}
                      {!isClient ? ` · ${a.maker} → ${a.approver}` : ""}
                    </span>
                    <span className="mh-cd-rowchev" aria-hidden="true">›</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        )}

        {tab === "tickets" && (
          <Panel title="Tickets">
            {p.tickets.length === 0 ? (
              <Empty>None open.{isClient ? " Raise a ticket from Tickets when you need support." : ` Raise a ticket when ${c.name} needs support.`}</Empty>
            ) : (
              <ul className="mh-cd-rows">
                {p.tickets.map((t) => (
                  <li key={t.id}>
                    <button type="button" className="mh-cd-rowbtn" onClick={() => openObject("tickets", t.id)} aria-label={`Review ticket — ${t.title}`}>
                    <span>{t.title}</span>
                    <span className="mh-cd-rowmeta">
                      {pretty(t.status)} · {pretty(t.priority)} priority
                      {t.slaBreached && t.status !== "resolved" ? " · past response target" : ""}
                    </span>
                    <span className="mh-cd-rowchev" aria-hidden="true">›</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        )}

        {tab === "finance" && showMoney && (
          <Panel title={isClient ? "My invoices" : "Finance"}>
            {c.retainerTotal ? (
              <dl className="mh-cd-glance">
                {c.retainerBase != null ? <div><dt>Base</dt><dd>{inr.format(c.retainerBase)}</dd></div> : null}
                {c.retainerTax != null ? <div><dt>GST</dt><dd>{inr.format(c.retainerTax)}</dd></div> : null}
                <div><dt>Monthly total</dt><dd>{inr.format(c.retainerTotal)}{c.demo?.dataOrigin === "demo_seed" ? <>{" "}<DemoDataChip /></> : null}</dd></div>
                {c.retainerBase != null && c.retainerTax != null &&
                c.retainerBase + c.retainerTax !== c.retainerTotal ? (
                  <p className="mh-cd-warn" role="alert">
                    Figures do not reconcile: base + GST does not equal the monthly total.
                  </p>
                ) : null}
              </dl>
            ) : null}
            {p.invoices.length === 0 ? (
              <>
                <Empty>{isClient
                  ? "Nothing to pay — no invoices have been issued yet."
                  : "No retainer or invoices yet. Add the retainer in setup before issuing the first invoice."}</Empty>
                {!isClient ? (
                  <button type="button" onClick={() => openDrawer("retainer")} className="mh-cd-secondary">
                    Add retainer
                  </button>
                ) : null}
              </>
            ) : (
              <ul className="mh-cd-rows">
                {[...p.invoices].sort((a, b) => b.issuedDate.localeCompare(a.issuedDate)).map((inv) => (
                  <li key={inv.id}>
                    <button type="button" className="mh-cd-rowbtn" onClick={() => openObject("finance", inv.id)} aria-label={`Review invoice ${inv.id}`}>
                    <span>{inv.id} — {inv.description}{inv.demo?.dataOrigin === "demo_seed" ? <>{" "}<DemoDataChip /></> : null}</span>
                    <span className="mh-cd-rowmeta">
                      {inr.format(inv.total)} · {pretty(inv.status)} · due {fmtDay(inv.dueDate)}
                    </span>
                    <span className="mh-cd-rowchev" aria-hidden="true">›</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {knownText(c.gstin) ? (
              <p className="mh-cd-caption">GSTIN on record: {c.gstin}</p>
            ) : null}
          </Panel>
        )}

        {tab === "reports" && (
          <Panel title="Reports">
            {p.reports.length === 0 ? (
              <Empty>No reports yet. The first report follows the first month of work.</Empty>
            ) : (
              <ul className="mh-cd-rows">
                {p.reports.map((r) => (
                  <li key={r.id}>
                    <button type="button" className="mh-cd-rowbtn" onClick={() => openReport(r.id)} aria-label={`View ${r.month} report`}>
                    <span>{r.month} report{r.id === "skilluplemon-seo-journey" ? " — website case-study claims" : ""}</span>
                    <span className="mh-cd-rowmeta">
                      {r.status === "published" ? "Published" : "Draft"}
                      {r.publishedBy ? ` · Source: ${r.publishedBy}` : ""}
                    </span>
                    <span className="mh-cd-rowchev" aria-hidden="true">›</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        )}


        {tab === "team" && !isClient && (
          <Panel title="Team">
            <dl className="mh-cd-glance">
              <div>
                <dt>Account manager</dt>
                <dd>{p.amName ?? "Not assigned yet"}</dd>
                <button type="button" onClick={() => openDrawer("team")} className="mh-cd-link">
                  {p.amName ? "Edit" : "Assign"}
                </button>
              </div>
            </dl>
            {assignedMembers.length ? (
              <ul className="mh-cd-rows">
                {assignedMembers.map((m) => (
                  <li key={m.id}>
                    <span>{m.name}</span>
                    <span className="mh-cd-rowmeta">
                      {m.role} · {p.tasks.filter((t) => t.assignee === m.name && t.status !== "done").length} open tasks for this client
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>No team assigned yet. Assign the account manager first, then the team for each service.</Empty>
            )}
          </Panel>
        )}

        {tab === "integrations" && !isClient && (
          <Panel title="Integrations">
            {connected.length === 0 && actionNeeded === 0 ? (
              <>
                <Empty>Nothing connected yet. Connections are added during setup; no account is linked to this client today.</Empty>
                {role === "super_admin" ? (
                  <button type="button" onClick={() => openDrawer("integrations")} className="mh-cd-secondary">
                    Connect accounts
                  </button>
                ) : (
                  <p className="mh-cd-caption">Connections are managed by the Super Admin.</p>
                )}
              </>
            ) : (
              <ul className="mh-cd-rows">
                {p.integrations
                  .filter((i) => i.platform !== "Workspace setup")
                  .map((i) => (
                    <li key={i.id}>
                      <button type="button" className="mh-cd-rowbtn" onClick={() => openObject("integrations", String(i.id))} aria-label={`Review ${i.platform} setup`}>
                      <span>{i.platform}</span>
                      <span className="mh-cd-rowmeta">{i.type} · {i.setupState}</span>
                      <span className="mh-cd-rowchev" aria-hidden="true">›</span>
                      </button>
                    </li>
                  ))}
              </ul>
            )}
          </Panel>
        )}

      </div>

      {drawerStep && !isClient ? (
        <SetupDrawer
          clientName={c.name}
          steps={steps}
          initialStep={drawerStep}
          relationshipGate={relationshipToConfirm(c)}
          knownFacts={{
            contact: contactKnown ?? undefined,
            services: c.services.length ? c.services.join(", ") : undefined,
            team: p.amName ? `AM: ${p.amName}` : undefined,
          }}
          onClose={() => setDrawerStep(null)}
        />
      ) : null}
    </section>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  // F-B18: the tab is the heading — no repeated panel <h3>.
  return (
    <section aria-label={title} className="mh-cd-card mh-cd-tabpanel">
      {children}
    </section>
  );
}
function Empty({ children }: { children: React.ReactNode }) {
  return <p className="mh-cd-empty">{children}</p>;
}

const css = `
  .mh-cd { font-family: ${theme.fonts.ui}; color: var(--text-primary); }
  .mh-cd-back { background:none; border:none; padding:10px 0; min-height:44px; cursor:pointer;
    color: var(--accent); font-family:${theme.fonts.ui}; font-size:13px; font-weight:600; }
  .mh-cd-back:hover { text-decoration: underline; text-underline-offset: 3px; }
  .mh-cd-header { border-bottom: 1px solid var(--border); padding-bottom: 16px; }
  .mh-cd-idrow { display:flex; gap:14px; align-items:flex-start; flex-wrap:wrap; }
  .mh-cd-tile { flex:0 0 auto; width:48px; height:48px; border-radius:12px; display:inline-flex;
    align-items:center; justify-content:center; font-family:${theme.fonts.display}; font-size:22px;
    font-weight:600; color:var(--accent); background:var(--surface-raised);
    border:1px solid var(--border); }
  .mh-cd-idmain { flex:1 1 260px; min-width:0; }
  .mh-cd-namerow { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
  .mh-cd-name { margin:0; font-family:${theme.fonts.display}; font-size:28px; font-weight:600;
    line-height:1.2; overflow-wrap:anywhere; }
  .mh-cd-name:focus { outline:none; }
  .mh-cd-pill { display:inline-flex; align-items:center; padding:3px 10px; border-radius:999px;
    font-size:12px; font-weight:600; border:1px solid currentColor; white-space:nowrap; }
  .mh-cd-pill.tone-warn { color:var(--warning); background:var(--warning-tint); }
  .mh-cd-pill.tone-ok { color:var(--success); background:var(--success-tint); }
  .mh-cd-pill.tone-neutral { color:var(--text-secondary); background:var(--surface-raised); }
  .mh-cd-meta { margin:4px 0 0; font-size:13px; color:var(--text-secondary); }
  .mh-cd-facts { display:flex; gap:8px 28px; flex-wrap:wrap; margin:10px 0 0; font-size:13px; }
  .mh-cd-facts div { display:flex; gap:6px; }
  .mh-cd-facts dt { color:var(--text-muted); }
  .mh-cd-facts dd { margin:0; font-weight:600; }
  .mh-cd-actions { display:flex; gap:10px; align-items:center; margin-left:auto; }
  .mh-cd-primary { min-height:44px; min-width:160px; padding:10px 18px; border-radius:10px; cursor:pointer;
    border:1px solid var(--accent); background:var(--accent);
    color:var(--text-on-accent); font-family:${theme.fonts.ui}; font-size:14px; font-weight:700;
    transition: background-color 150ms ease; }
  .mh-cd-primary:hover { background:var(--accent-hover); }
  .mh-cd-menuwrap { position:relative; }
  .mh-cd-overflow { width:44px; height:44px; border-radius:10px; cursor:pointer; font-size:18px;
    border:1px solid var(--border-strong); background:var(--surface-card);
    color:var(--text-primary); }
  .mh-cd-menu { position:absolute; right:0; top:50px; z-index:30; min-width:230px; padding:6px;
    background:var(--surface-card); border:1px solid var(--border); border-radius:12px;
    box-shadow:0 8px 24px rgb(43 32 36 / 0.12); display:flex; flex-direction:column; }
  .mh-cd-menu button { min-height:44px; padding:8px 10px; border:none; border-radius:8px; cursor:pointer;
    background:transparent; text-align:left; font-family:${theme.fonts.ui}; font-size:13px; font-weight:600;
    color:var(--text-primary); }
  .mh-cd-menu button:hover:not([disabled]) { background:var(--surface-raised); }
  .mh-cd-menu button[disabled] { color:var(--text-muted); cursor:not-allowed; }
  .mh-cd-menu button.is-danger { color:var(--danger); }
  .mh-cd-menureason { padding:0 10px 8px; font-size:12px; color:var(--text-muted); }
  .mh-cd-menusep { border-top:1px solid var(--border); margin:4px 0; }
  .mh-cd-progress { display:flex; align-items:center; gap:12px; flex-wrap:wrap; margin-top:14px; }
  .mh-cd-bar { flex:0 1 260px; height:8px; border-radius:999px; overflow:hidden;
    background:var(--surface-sunken); }
  .mh-cd-bar span { display:block; height:100%; background:var(--accent); border-radius:999px; }
  .mh-cd-progress p { margin:0; font-size:13px; color:var(--text-secondary); font-variant-numeric:tabular-nums; }
  .mh-cd-clientnote { margin:12px 0 0; font-size:13px; line-height:1.55; color:var(--text-secondary); }
  .mh-cd-tabs { display:flex; gap:4px; overflow-x:auto; scrollbar-width:none;
    border-bottom:1px solid var(--border); margin-top:6px; }
  .mh-cd-tabs::-webkit-scrollbar { display:none; }
  .mh-cd-tab { flex:0 0 auto; min-height:44px; padding:10px 12px; border:none; cursor:pointer;
    background:transparent; border-bottom:2px solid transparent; font-family:${theme.fonts.ui};
    font-size:13px; font-weight:500; color:var(--text-secondary);
    display:inline-flex; align-items:center; gap:6px; }
  .mh-cd-tab:hover { color:var(--text-primary); }
  .mh-cd-tab.is-active { color:var(--text-primary); font-weight:700;
    border-bottom-color:var(--accent); }
  .mh-cd-badge { min-width:20px; height:20px; padding:0 5px; border-radius:999px; display:inline-flex;
    align-items:center; justify-content:center; font-size:11px; font-weight:700;
    background:var(--surface-raised); color:var(--accent);
    border:1px solid var(--border); }
  .mh-cd-panelwrap { padding-top:16px; }
  .mh-cd-overview { display:grid; grid-template-columns:minmax(0,2fr) minmax(0,1fr); gap:16px; align-items:start; }
  .mh-cd-pulse { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:12px; }
  .mh-cd-tilecard { display:flex; flex-direction:column; align-items:flex-start; gap:3px; text-align:left;
    min-height:88px; padding:14px; border-radius:14px; cursor:pointer;
    border:1px solid var(--border); background:var(--surface-card);
    font-family:${theme.fonts.ui}; transition:border-color 150ms ease, background-color 150ms ease; }
  .mh-cd-tilecard:hover { border-color:var(--border-strong); background:var(--surface-raised); }
  .mh-cd-tilelabel { font-size:11px; font-weight:700; letter-spacing:0.07em; text-transform:uppercase;
    color:var(--text-muted); }
  .mh-cd-tilefact { font-size:15px; font-weight:700; color:var(--text-primary);
    font-variant-numeric:tabular-nums; overflow-wrap:anywhere; }
  .mh-cd-tilestate { font-size:12px; color:var(--text-secondary); line-height:1.45; }
  .mh-cd-caption { margin:10px 2px 0; font-size:12px; color:var(--text-muted); line-height:1.5; }
  .mh-cd-card { background:var(--surface-card); border:1px solid var(--border);
    border-radius:14px; padding:20px; margin-top:16px; min-width:0; }
  .mh-cd-rail .mh-cd-card:first-child, .mh-cd-tabpanel { margin-top:0; }
  .mh-cd-card h3 { margin:0 0 12px; font-size:15px; font-weight:650; letter-spacing:-0.01em;
    color:var(--text-primary); font-family:${theme.fonts.ui}; }
  .mh-cd-body { margin:0 0 12px; font-size:13px; line-height:1.55; color:var(--text-primary); }
  .mh-cd-secondary { min-height:44px; padding:10px 16px; border-radius:10px; cursor:pointer;
    border:1px solid var(--border-strong); background:var(--surface-card);
    color:var(--accent); font-family:${theme.fonts.ui}; font-size:13px; font-weight:700; }
  .mh-cd-secondary:hover { background:var(--surface-raised); }
  .mh-cd-checklist { list-style:none; margin:0; padding:0; }
  .mh-cd-checklist li { display:flex; align-items:center; gap:12px; flex-wrap:wrap;
    padding:10px 0; border-top:1px solid var(--border); }
  .mh-cd-checklist li:first-child { border-top:none; }
  .mh-cd-stepicon { flex:0 0 auto; width:20px; text-align:center; color:var(--text-muted); }
  .mh-cd-stepicon.is-done { color:var(--success); }
  .mh-cd-stepmain { flex:1 1 200px; min-width:0; display:flex; flex-direction:column; gap:1px; }
  .mh-cd-steplabel { font-size:14px; font-weight:600; }
  .mh-cd-stepdone { font-size:12px; color:var(--text-secondary); line-height:1.45; }
  .mh-cd-owner { font-size:12px; font-weight:600; color:var(--text-muted); white-space:nowrap; }
  .mh-cd-ownergroups { list-style:none; margin:0 0 12px; padding:0; font-size:13px;
    line-height:1.55; color:var(--text-primary); }
  .mh-cd-stepbtn { min-height:44px; padding:8px 14px; border-radius:10px; cursor:pointer;
    border:1px solid var(--border-strong); background:var(--surface-card);
    color:var(--accent); font-family:${theme.fonts.ui}; font-size:13px; font-weight:700; }
  .mh-cd-stepbtn:hover:not([disabled]) { background:var(--surface-raised); }
  .mh-cd-stepbtn[disabled] { color:var(--text-muted); border-style:dashed;
    background:var(--surface-sunken); cursor:not-allowed; }
  .mh-cd-glance { margin:0; font-size:13px; }
  .mh-cd-glance > div { display:flex; align-items:center; gap:10px; flex-wrap:wrap;
    padding:8px 0; border-top:1px solid var(--border); }
  .mh-cd-glance > div:first-child { border-top:none; }
  .mh-cd-glance dt { flex:0 0 140px; color:var(--text-muted); }
  .mh-cd-glance dd { flex:1 1 96px; margin:0; font-weight:600; overflow-wrap:anywhere; }
  .mh-cd-link { background:none; border:none; padding:10px 0; min-height:44px; cursor:pointer;
    color:var(--accent); font-family:${theme.fonts.ui}; font-size:13px; font-weight:600; }
  .mh-cd-link:hover { text-decoration:underline; text-underline-offset:3px; }
  .mh-cd-rows { list-style:none; margin:0; padding:0; }
  .mh-cd-rows li { display:flex; flex-direction:column; gap:2px; padding:9px 0;
    border-top:1px solid var(--border); font-size:13px; line-height:1.45; overflow-wrap:anywhere; }
  .mh-cd-rows li:first-child { border-top:none; }
  /* Deep-linked Work row: visible landing outline while it holds
     programmatic focus (which does not reliably match :focus-visible).
     Clears itself on blur — no persistent highlight, no confusion. */
  .mh-cd-rows li:focus { outline:2px solid var(--accent);
    outline-offset:2px; border-radius:6px; }
  .mh-cd-rowbtn { display:flex; flex-direction:column; gap:2px; width:100%; min-height:44px;
    padding:2px 24px 2px 0; position:relative; background:none; border:none; cursor:pointer;
    text-align:left; font-family:${theme.fonts.ui}; font-size:13px; color:var(--text-primary);
    border-radius:6px; transition:background-color 150ms ease; }
  .mh-cd-rowbtn:hover { background:var(--surface-raised); }
  .mh-cd-rowchev { position:absolute; right:2px; top:50%; transform:translateY(-50%);
    color:var(--text-muted); font-size:16px; }
  .mh-cd-rowmeta { font-size:12px; color:var(--text-muted); font-variant-numeric:tabular-nums; }
  .mh-cd-empty { margin:0 0 12px; font-size:13px; line-height:1.55; color:var(--text-secondary); }
  .mh-cd-warn { margin:8px 0 0; padding:9px 12px; border-radius:8px; font-size:12px; line-height:1.55;
    border-left:3px solid var(--brass); background:var(--surface-raised); }
  .mh-cd button:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
  @media (max-width: 900px) {
    .mh-cd-overview { display:flex; flex-direction:column; }
    .mh-cd-maincol, .mh-cd-rail { display:contents; }
    .mh-cd-caption { order:3; }
    .mh-cd-checkcard { order:4; }
    .mh-cd-glancecard { order:5; }
  }
  @media (max-width: 640px) {
    .mh-cd-card { padding:16px; }
    .mh-cd-name { font-size:24px; }
    .mh-cd-tile { width:44px; height:44px; }
    .mh-cd-actions { margin-left:0; flex:1 1 100%; }
    .mh-cd-primary { flex:1; }
    .mh-cd-facts { display:grid; grid-template-columns:1fr 1fr; gap:6px 16px; }
    .mh-cd-facts div { flex-direction:column; gap:0; }
  }
`;
