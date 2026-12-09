// apps/web/src/components/sections/HomeSection.tsx
// Run 16 Fix Loop U2 — Home for all five personas (SA/Admin/AM/Team/Client).
// Authority: run16/11-14,16,18,19,20-22.
//   Greeting + pulse first (no calendar heading, no hero banner) ->
//   Needs you now (ranked decision cards; setup programmes ARE decisions,
//   so the queue never contradicts the pulse) -> role blocks.
// Rules enforced here:
//   - ONE primary (maroon) action: the top decision card. No quick-action
//     row, no generic "Open X" doors; every action names its object.
//   - A uniform condition is stated once (header meta), never per row.
//   - Zero is not a KPI: empty queues/registers collapse to one honest
//     sentence; counts render only when they carry information.
//   - Money: SA all, AM assigned-only, Client own-only, Admin/Team never
//     (no figure, no retainer, no invoice word on Admin/Team home).
//   - Client "Needs you now" holds only true client decisions (own unpaid
//     invoice). Waiting approvals / open tickets have no client-decision
//     field in the data, so they are agency-owned state, never the
//     client's problem (run16/19 §2.3).
//   - Demo state is stated ONCE in the header status line (F-B02);
//     only money figures keep a chip. Figures are never presented as
//     verified real performance/money in copy.
// Shell (topbar H1, role chip, toast) is owned outside this file; the
// greeting below is an H2 so the page keeps exactly one H1.
"use client";

import { useState } from "react";
import { canViewSection, filterVisibleReports, type Section } from "@/lib/roles";
import { DEMO_CLIENT_ID, DEMO_MONTH_PREFIX, DEMO_SEED_ACTIVE } from "@/lib/data";
import { DEMO_IDS } from "@/components/shell/Shell";
import PortalAmContact from "@/components/portal/PortalAmContact";
import {
  homeClock,
  greetingFor,
  monthLabelFor,
  monthNameFor,
  nextStepForClient,
  craftProfileFor,
  inr,
  asRoster,
  servicesOf,
  isSetupPending,
  statusLabelOf,
  retainerTotalOf,
  ownClientOf,
  HOME_STYLE,
  linkBtn,
  cardTitle,
  bodyText,
  mutedLine,
  actionBtn,
  NeedItem,
  isBreachedOpen,
  buildRankedDecisions,
  type HomeSectionProps,
} from "./homeHelpers";
import { DemoDataChip, StatusLine } from "@/components/ui/DemoDataChip";
import { rankReason } from "@/lib/rankReason";
import { Select } from "@/components/ui/Form";


export default function HomeSection({
  role,
  clients,
  invoices,
  tasks,
  approvals,
  tickets,
  teamMembers,
  integrations,
  reports,
  teamMemberId,
  onTeamMemberChange,
  onNavigate,
  onOpenClient,
  onOpenMember,
  onOpenObject,
}: HomeSectionProps) {
  const isClient = role === "client";
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [prevRole, setPrevRole] = useState(role);
  if (prevRole !== role) {
    setPrevRole(role);
    setExpanded({});
  }

  const toggle = (id: string) =>
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  const go = (section: Section) => {
    if (canViewSection(role, section)) onNavigate(section);
  };
  const can = (section: Section) => canViewSection(role, section);

  // One clock reading per render drives greeting, due-today and breach.
  const clock = homeClock();
  const { todayIst, nowMs } = clock;
  const monthName = monthNameFor(nowMs);

  // ---- Scope everything to the role first (page passes the full roster).
  const rosterIds = new Set(clients.map((c) => c.id));
  const rosterInvoices = invoices.filter((i) => rosterIds.has(i.clientId));
  const scopedApprovals = approvals.filter((a) => rosterIds.has(a.clientId));
  const scopedTickets = tickets.filter((t) => rosterIds.has(t.clientId));
  const scopedTasks = tasks.filter((t) => rosterIds.has(t.clientId));
  const setupClients = clients.filter(isSetupPending);
  const activeClients = clients.filter((c) => asRoster(c).status === "active");
  const monthInvoices = rosterInvoices.filter((i) =>
    i.issuedDate.startsWith(DEMO_MONTH_PREFIX),
  );
  const waitingApprovals = scopedApprovals.filter((a) => a.status === "waiting");
  const openTickets = scopedTickets.filter((t) => t.status !== "resolved");
  const breachedTickets = openTickets.filter((t) => isBreachedOpen(t, nowMs));

  const am = teamMembers.find((m) => m.id === DEMO_IDS.accountManagerId);
  const amClientIds = new Set((am?.clients ?? []).filter((id) => rosterIds.has(id)));
  const amClients = clients.filter((c) => amClientIds.has(c.id));
  const amSetupClients = amClients.filter(isSetupPending);
  const meClient = ownClientOf(clients);
  const ownClientId = meClient?.id ?? DEMO_CLIENT_ID;
  const myInvoices = rosterInvoices.filter((i) => i.clientId === ownClientId);
  const myUnpaid = myInvoices
    .filter((i) => i.status !== "paid")
    .sort((a, b) =>
      a.status === b.status
        ? a.dueDate.localeCompare(b.dueDate)
        : a.status === "overdue"
          ? -1
          : 1,
    );
  const myApprovals = scopedApprovals.filter((a) => a.clientId === ownClientId);
  const myWaitingApprovals = myApprovals.filter((a) => a.status === "waiting");
  const myTickets = openTickets.filter((t) => t.clientId === ownClientId);
  const myReport = filterVisibleReports(role, reports, { ownClientId })[0];

  const member = teamMembers.find((m) => m.id === teamMemberId);
  const craft = member ? craftProfileFor(member.role) : null;
  const myTasks = member ? scopedTasks.filter((t) => t.assignee === member.name) : [];
  const myOpenTasks = [...myTasks]
    .filter((t) => t.status !== "done")
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const myDueToday = myOpenTasks.filter((t) => t.dueDate === todayIst);
  const myOverdue = myOpenTasks.filter((t) => t.dueDate < todayIst);
  const myInReview = myTasks.filter((t) => t.status === "in_review");
  const myClientNames = Array.from(new Set(myTasks.map((t) => t.clientName)));

  const openTaskCount = scopedTasks.filter((t) => t.status !== "done").length;
  const overdueTaskCount = scopedTasks.filter(
    (t) => t.status !== "done" && t.dueDate < todayIst,
  ).length;

  // ---- Decision queue -------------------------------------------------
  // Run16 W2: built by buildRankedDecisions (homeHelpers) — the SAME
  // queue the shell bell badge/inbox renders, so Home, badge and inbox
  // counts cannot drift (fix-u2 residual: badge 1 vs 3 ranked cards).
  const decisions = buildRankedDecisions({
    role,
    clients,
    invoices,
    tasks,
    approvals,
    tickets,
    teamMembers,
    integrations,
    teamMemberId,
    accountManagerId: DEMO_IDS.accountManagerId,
    nowMs,
    todayIst,
  });

  const kickerFor = (item: NeedItem, index: number): string => {
    if (item.kicker) return `${index + 1} · ${item.kicker}`;
    const group =
      item.kind === "invoice"
        ? "Money"
        : item.kind === "ticket"
          ? "Ticket SLA"
          : item.kind === "approval"
            ? "Approval"
            : item.kind === "token"
              ? "Connections"
              : "Decision";
    // R44: owner is the viewer on every row — repeating it reads as
    // system-speak. Only a genuinely unassigned admin ticket says so.
    const unassigned = role === "admin" && item.kind === "ticket";
    return `${index + 1} · ${group}${unassigned ? " · Not assigned yet" : ""}`;
  };

  const runDecision = (item: NeedItem) => {
    // Exact object first (approval/ticket/invoice/integration deep
    // link, run16 W2); setup programmes open their exact client;
    // only programme-level items land on a section.
    if (
      item.objectId &&
      onOpenObject &&
      (item.section === "approvals" ||
        item.section === "tickets" ||
        item.section === "finance" ||
        item.section === "integrations" ||
        item.section === "team")
    )
      onOpenObject(item.section, item.objectId);
    else if (item.clientId) onOpenClient(item.clientId);
    else if (item.memberId) onOpenMember(item.memberId);
    else go(item.section);
  };

  // ---- Greeting + pulse ------------------------------------------------
  // F-B04: greeting carries no name/org — topbar chip owns identity.
  const greeting = greetingFor(nowMs);

  const clause = (n: number, one: string, many: string) =>
    n > 0 ? `${n} ${n === 1 ? one : many}` : null;
  const joinClauses = (parts: (string | null)[]) => {
    const p = parts.filter(Boolean) as string[];
    if (p.length === 0) return "";
    if (p.length === 1) return p[0];
    return `${p.slice(0, -1).join(", ")} and ${p[p.length - 1]}`;
  };

  let pulse: React.ReactNode;
  if (role === "super_admin") {
    const urgent = decisions.filter((d) => d.rank === 1);
    if (urgent.length > 0) {
      pulse = (
        <>
          <strong>
            {urgent.length} urgent {urgent.length === 1 ? "item" : "items"} first
          </strong>{" "}
          of {decisions.length}{" "}
          {decisions.length === 1 ? "decision" : "decisions"}.
        </>
      );
    } else if (setupClients.length > 0) {
      pulse = (
        <>
          <strong>Setup is today&apos;s work:</strong> {setupClients.length}{" "}
          {setupClients.length === 1 ? "client" : "clients"} to confirm.
        </>
      );
    } else {
      const parts = joinClauses([
        clause(waitingApprovals.length, "approval waiting", "approvals waiting"),
        clause(
          rosterInvoices.filter((i) => i.status !== "paid").length,
          "invoice unpaid",
          "invoices unpaid",
        ),
        clause(openTaskCount, "task open", "tasks open"),
      ]);
      pulse = parts ? (
        <>{parts.charAt(0).toUpperCase() + parts.slice(1)}.</>
      ) : (
        <>
          <strong>All clear</strong> — nothing needs a decision today.
        </>
      );
    }
  } else if (role === "admin") {
    if (breachedTickets.length > 0 || overdueTaskCount > 0) {
      pulse = (
        <>
          <strong>
            {joinClauses([
              clause(breachedTickets.length, "ticket breached", "tickets breached"),
              clause(overdueTaskCount, "task overdue", "tasks overdue"),
            ])}
            .
          </strong>
        </>
      );
    } else if (setupClients.length > 0) {
      pulse = (
        <>
          <strong>Client setup first:</strong> {setupClients.length}{" "}
          {setupClients.length === 1 ? "client" : "clients"} awaiting setup.
        </>
      );
    } else {
      const parts = joinClauses([
        clause(openTaskCount, "task open", "tasks open"),
        clause(waitingApprovals.length, "approval waiting", "approvals waiting"),
        clause(openTickets.length, "ticket open", "tickets open"),
      ]);
      pulse = parts ? (
        <>{parts.charAt(0).toUpperCase() + parts.slice(1)} across {teamMembers.length} people.</>
      ) : (
        <>
          <strong>All clear</strong> — nothing blocked, overdue or waiting.
        </>
      );
    }
  } else if (role === "account_manager") {
    if (amClients.length === 0) {
      pulse = (
        <>
          <strong>No clients assigned yet</strong> — nothing is waiting on you.
        </>
      );
    } else {
      const parts = joinClauses([
        clause(
          waitingApprovals.filter((a) => amClientIds.has(a.clientId)).length,
          "approval waiting",
          "approvals waiting",
        ),
        clause(
          openTickets.filter((t) => amClientIds.has(t.clientId)).length,
          "ticket open",
          "tickets open",
        ),
        clause(amSetupClients.length, "client awaiting setup", "clients awaiting setup"),
      ]);
      pulse = (
        <>
          <strong>
            {amClients.length} {amClients.length === 1 ? "client" : "clients"} in your care.
          </strong>{" "}
          {parts ? `${parts.charAt(0).toUpperCase() + parts.slice(1)}.` : "Nothing is waiting on you."}
        </>
      );
    }
  } else if (role === "team") {
    if (!member) {
      pulse = <>Pick your name below — only your tasks are shown.</>;
    } else if (myOverdue.length > 0 || myDueToday.length > 0) {
      pulse = (
        <>
          <strong>
            {joinClauses([
              clause(myOverdue.length, "task overdue", "tasks overdue"),
              clause(myDueToday.length, "due today", "due today"),
            ])}
            .
          </strong>
        </>
      );
    } else if (myOpenTasks.length > 0) {
      pulse = (
        <>
          Next up: <strong>{myOpenTasks[0].title}</strong> — due {myOpenTasks[0].dueDate}.
        </>
      );
    } else {
      pulse = (
        <>
          <strong>{craft?.emptyLine}</strong>
        </>
      );
    }
  } else {
    // Client: month + outcome. Organisation named once, in the greeting.
    if (decisions.length > 0) {
      pulse = (
        <>
          <strong>{monthLabelFor(nowMs)}.</strong>{" "}
          {decisions.length === 1
            ? "One thing needs your decision."
            : `${decisions.length} things need your decision.`}
        </>
      );
    } else if (meClient && isSetupPending(meClient)) {
      pulse = (
        <>
          <strong>{monthLabelFor(nowMs)}.</strong> Workspace setup is with us.
        </>
      );
    } else {
      pulse = (
        <>
          <strong>{monthLabelFor(nowMs)}.</strong> Nothing needs your decision today.
        </>
      );
    }
  }

  // ---- Shared pieces ---------------------------------------------------
  const expandRegion = (id: string, label: string, children: React.ReactNode) => {
    const open = !!expanded[id];
    return (
      <div>
        <button
          type="button"
          onClick={() => toggle(id)}
          aria-expanded={open}
          aria-controls={`hs-expand-${id}`}
          className="hs-link"
          style={{ ...linkBtn, display: "inline-flex", alignItems: "center", gap: 6, minHeight: 44 }}
        >
          {open ? label.replace("Show", "Hide") : label}
          <span
            aria-hidden="true"
            style={{
              display: "inline-block",
              transition: "transform 200ms cubic-bezier(0.2,0,0,1)",
              transform: open ? "rotate(180deg)" : "rotate(0deg)",
            }}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M4 6l4 4 4-4" /></svg>
          </span>
        </button>
        <div
          id={`hs-expand-${id}`}
          inert={!open ? true : undefined}
          style={{
            display: "grid",
            gridTemplateRows: open ? "1fr" : "0fr",
            transition: "grid-template-rows 200ms ease-out",
          }}
        >
          <div
            style={{
              overflow: "hidden",
              minHeight: 0,
              visibility: open ? "visible" : "hidden",
              opacity: open ? 1 : 0,
              transition: "opacity 150ms ease-out",
            }}
          >
            {children}
          </div>
        </div>
      </div>
    );
  };

  const decisionCards = (items: NeedItem[], offset = 0) => (
    <div>
      {items.map((item, i) => {
        const index = offset + i;
        const primary = index === 0;
        return (
          <div key={item.id} className="hs-decision">
            <div style={{ flex: "1 1 260px", minWidth: 0 }}>
              <p
                className={`hs-kicker${item.kickerTone === "setup" ? " hs-kicker-setup" : item.kickerTone === "p1" || (item.rank === 1 && !DEMO_SEED_ACTIVE) ? " hs-kicker-p1" : ""}`}
              >
                {kickerFor(item, index)}
              </p>
              <p className="hs-decision-title">{item.title}</p>
              <p className="hs-decision-meta">
                {item.clientName ? `${item.clientName} · ` : ""}
                {item.context}
                {" · "}
                <span className="mh-rank-reason" style={{ display: "inline", marginTop: 0 }}>{rankReason(item)}</span>
              </p>
            </div>
            {can(item.section) || item.clientId ? (
              <button
                type="button"
                onClick={() => runDecision(item)}
                className={`hs-action${primary ? " hs-action-primary" : ""}`}
                style={actionBtn(primary)}
                aria-label={`${item.actionLabel}${primary ? " →" : ""} — ${item.title}`}
              >
                {item.actionLabel}
                {primary ? " →" : ""}
              </button>
            ) : (
              <span style={mutedLine}>Waiting on the agency — no action for you here.</span>
            )}
          </div>
        );
      })}
    </div>
  );

  const needsSection = (
    <section className="mh-block hs-card" aria-label="Needs you now">
      <div className="hs-section-head">
        <h2 style={{ ...cardTitle, margin: 0 }}>Needs you now</h2>
        <span className="hs-section-meta">
          {role === "team" && !member
            ? "Pick your name"
            : decisions.length > 0
              ? `${decisions.length} ${decisions.length === 1 ? "decision" : "decisions"} · ranked`
              : "All clear"}
        </span>
      </div>
      {role === "team" && !member ? (
        <div>
          <Select
            label="Pick your name to see your work"
            value={teamMemberId}
            onChange={(e) => onTeamMemberChange(e.target.value)}
            style={{ maxWidth: 320 }}
          >
            <option value="">— Choose your name —</option>
            {teamMembers.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} — {m.role}
              </option>
            ))}
          </Select>
          <p style={{ ...bodyText, marginTop: 12, color: "var(--text-secondary)" }}>
            No name picked yet, so no tasks are shown. Your teammates&apos; tasks are
            never shown to you.
          </p>
        </div>
      ) : decisions.length > 0 ? (
        <>
          {decisionCards(decisions.slice(0, 3))}
          {decisions.length > 3 ? (
            <>
              <p style={{ ...mutedLine, marginTop: 12 }}>
                Showing 3 of {decisions.length} — ranked, most urgent first.
              </p>
              {expandRegion(
                "needs-all",
                `Show remaining ${decisions.length - 3} decisions`,
                decisionCards(decisions.slice(3), 3),
              )}
            </>
          ) : null}
        </>
      ) : (
        <p style={bodyText}>
          {role === "team"
            ? myOpenTasks.length > 0
              ? `All clear — nothing due today. ${myOpenTasks.length} open ${myOpenTasks.length === 1 ? "task" : "tasks"} ahead.`
              : "All clear — nothing due today."
            : role === "admin"
              ? "All clear — nothing blocked, overdue, unassigned or waiting."
              : "All clear — nothing needs a decision right now."}
        </p>
      )}
    </section>
  );

  // ---- Money (SA / AM assigned / Client own; never Admin/Team) ---------
  const moneyInvoices =
    role === "account_manager"
      ? monthInvoices.filter((i) => amClientIds.has(i.clientId))
      : monthInvoices;
  const moneyScopeInvoices =
    role === "account_manager"
      ? rosterInvoices.filter((i) => amClientIds.has(i.clientId))
      : rosterInvoices;
  const figInvoices = moneyInvoices.length > 0 ? moneyInvoices : moneyScopeInvoices;
  const figLabel = moneyInvoices.length > 0 ? monthName : "All invoices";
  const billed = figInvoices.reduce((s, i) => s + i.total, 0);
  const collected = figInvoices
    .filter((i) => i.status === "paid")
    .reduce((s, i) => s + i.total, 0);
  const moneyDemo = figInvoices.some((i) => i.demo);

  const moneyCard =
    role === "super_admin" || role === "account_manager" ? (
      <section className="mh-block hs-card" aria-label="Money">
        <div className="hs-section-head">
          <span className="hs-head-left">
            <h2 style={{ ...cardTitle, margin: 0 }}>Money</h2>
            {moneyDemo ? <DemoDataChip /> : null}
          </span>
          {figInvoices.length > 0 ? (
            <span className="hs-section-meta">{figLabel}</span>
          ) : null}
        </div>
        {figInvoices.length > 0 ? (
          <>
            <div className="hs-money-figs" data-origin={moneyDemo ? "demo_seed" : undefined}>
              <span className="hs-money-fig">
                <span className="hs-money-label">Billed</span>
                <span className="hs-money-value">{inr(billed)}</span>
              </span>
              <span className="hs-money-fig">
                <span className="hs-money-label">Collected</span>
                <span className="hs-money-value">{inr(collected)}</span>
              </span>
              <span className="hs-money-fig">
                <span className="hs-money-label">Outstanding</span>
                <span className="hs-money-value">{inr(billed - collected)}</span>
              </span>
            </div>
            <p style={{ ...mutedLine, marginTop: 12 }}>
              {role === "account_manager" ? "Assigned clients only. " : ""}
              <button
                type="button"
                onClick={() => go("finance")}
                className="hs-link"
                style={{ ...linkBtn, fontSize: 12 }}
              >
                Review {role === "account_manager" ? "client invoices" : figLabel === monthName ? `${monthName} invoices` : "invoices"} →
              </button>
            </p>
          </>
        ) : (
          <p style={bodyText}>
            Not set up yet. Figures appear here after real retainers or invoices
            exist — nothing is estimated.
          </p>
        )}
      </section>
    ) : null;

  // ---- Clients (SA/Admin: all names, status once, next step per row) ---
  const mixedStatus = new Set(clients.map((c) => asRoster(c).status)).size > 1;
  const amNameFor = (clientId: string) => {
    const owner = teamMembers.find(
      (m) => m.role === "Account Manager" && m.clients.includes(clientId),
    );
    return owner?.name ?? null;
  };
  const clientsCard =
    role === "super_admin" || role === "admin" ? (
      <section
        className="mh-block hs-card"
        aria-label={role === "admin" ? "Client operations" : "Clients"}
      >
        <div className="hs-section-head">
          <h2 style={{ ...cardTitle, margin: 0 }}>
            {role === "admin" ? "Client operations" : "Clients"}
          </h2>
          <span className="hs-section-meta">
            {clients.length} clients
            {setupClients.length === clients.length && clients.length > 0
              ? " · all awaiting setup"
              : setupClients.length > 0
                ? ` · ${setupClients.length} awaiting setup`
                : activeClients.length > 0
                  ? ` · ${activeClients.length} active`
                  : ""}
            {clients.every((c) => !amNameFor(c.id))
              ? " · account managers not assigned yet"
              : ""}
          </span>
        </div>
        <div className="hs-clients-grid">
          {clients.map((c) => {
            const retainer = role === "super_admin" ? retainerTotalOf(c) : null;
            const owner = amNameFor(c.id);
            return (
              <button
                key={c.id}
                type="button"
                className="hs-rowbtn"
                onClick={() => onOpenClient(c.id)}
              >
                <span style={{ flex: "1 1 auto", minWidth: 0 }}>
                  <span style={{ display: "block", fontWeight: 600, fontSize: 14 }}>
                    {c.name}
                                        {mixedStatus ? (
                      <span style={{ fontWeight: 500, color: "var(--text-muted)" }}>
                        {" "}
                        · {statusLabelOf(c)}
                      </span>
                    ) : null}
                  </span>
                  <span
                    style={{
                      display: "block",
                      fontSize: 12,
                      color: "var(--text-muted)",
                      lineHeight: 1.5,
                    }}
                  >
                    {nextStepForClient(c)}
                    {owner ? ` · AM ${owner}` : ""}
                  </span>
                </span>
                {retainer !== null ? (
                  <span className="tnum" style={{ flex: "0 0 auto", fontSize: 13 }}>
                    {inr(retainer)} / mo
                  </span>
                ) : null}
                <span className="hs-chevron" aria-hidden="true">
                  ›
                </span>
              </button>
            );
          })}
        </div>
      </section>
    ) : null;

  // ---- Team & work pulse (SA) / workload by person (Admin) -------------
  const memberLoad = teamMembers
    .map((m) => {
      const mine = scopedTasks.filter((t) => t.assignee === m.name);
      return {
        m,
        open: mine.filter((t) => t.status !== "done").length,
        overdue: mine.filter((t) => t.status !== "done" && t.dueDate < todayIst).length,
        dueToday: mine.filter((t) => t.status !== "done" && t.dueDate === todayIst).length,
      };
    })
    .sort((a, b) => b.overdue - a.overdue || b.open - a.open || a.m.name.localeCompare(b.m.name));
  const highestLoad = memberLoad[0];

  const teamPulseCard =
    role === "super_admin" ? (
      <section className="mh-block hs-card" aria-label="Team and work">
        <div className="hs-section-head">
          <h2 style={{ ...cardTitle, margin: 0 }}>Team &amp; work</h2>
          <span className="hs-section-meta">{teamMembers.length} people</span>
        </div>
        <p style={bodyText}>
          {openTaskCount === 0 ? (
            <>No work assigned yet — no client assignments or tasks added.</>
          ) : (
            <>
              {joinClauses([
                clause(openTaskCount, "task open", "tasks open"),
                clause(overdueTaskCount, "overdue", "overdue"),
                clause(waitingApprovals.length, "approval waiting", "approvals waiting"),
                clause(openTickets.length, "ticket open", "tickets open"),
              ])}
              .
              {highestLoad && highestLoad.open > 0
                ? ` Highest load: ${highestLoad.m.name}, ${highestLoad.open} open.`
                : ""}
            </>
          )}
        </p>
        <p style={{ ...mutedLine, marginTop: 8 }}>
          <button
            type="button"
            onClick={() => go("team")}
            className="hs-link"
            style={{ ...linkBtn, fontSize: 12 }}
          >
            Review team workload →
          </button>
        </p>
      </section>
    ) : role === "admin" ? (
      <section className="mh-block hs-card" aria-label="Workload by member">
        <div className="hs-section-head">
          <h2 style={{ ...cardTitle, margin: 0 }}>Workload by member</h2>
          <span className="hs-section-meta">
            {teamMembers.length} people · capacity not set yet
            {openTaskCount === 0 ? " · no tasks assigned" : ""}
          </span>
        </div>
        <div>
          {memberLoad.map(({ m, open, overdue, dueToday }) => (
            <button
              key={m.id}
              type="button"
              className="hs-rowbtn"
              onClick={() => onOpenMember(m.id)}
            >
              <span style={{ flex: "1 1 auto", minWidth: 0 }}>
                <span style={{ display: "block", fontWeight: 600, fontSize: 14 }}>
                  {m.name}
                </span>
                <span style={{ display: "block", fontSize: 12, color: "var(--text-muted)" }}>
                  {m.role}
                  {m.clients.length > 0
                    ? ` · ${m.clients.length} ${m.clients.length === 1 ? "client" : "clients"} assigned`
                    : ""}
                </span>
              </span>
              {open > 0 ? (
                <span className="tnum" style={{ flex: "0 0 auto", fontSize: 12 }}>
                  {open} open
                  {dueToday > 0 ? ` · ${dueToday} today` : ""}
                  {overdue > 0 ? ` · ${overdue} overdue` : ""}
                </span>
              ) : null}
              <span className="hs-chevron" aria-hidden="true">
                ›
              </span>
            </button>
          ))}
        </div>
      </section>
    ) : null;

  // ---- AM assigned clients ---------------------------------------------
  const amClientsCard =
    role === "account_manager" && amClients.length > 0 ? (
      <section className="mh-block hs-card" aria-label="Assigned to you">
        <div className="hs-section-head">
          {/* Run17: H1 already says "Your clients" — card title must not repeat it. */}
          <h2 style={{ ...cardTitle, margin: 0 }}>Assigned to you</h2>
          <span className="hs-section-meta">
            {amClients.length} assigned
            {amSetupClients.length > 0
              ? ` · ${amSetupClients.length} awaiting setup`
              : ""}
          </span>
        </div>
        <div>
          {amClients.map((c) => {
            const cWaiting = scopedApprovals.filter(
              (a) => a.clientId === c.id && a.status === "waiting",
            ).length;
            const cTickets = openTickets.filter((t) => t.clientId === c.id).length;
            const cInvoice = monthInvoices.find((i) => i.clientId === c.id);
            const retainer = retainerTotalOf(c);
            return (
              <button
                key={c.id}
                type="button"
                className="hs-rowbtn"
                onClick={() => onOpenClient(c.id)}
              >
                <span style={{ flex: "1 1 auto", minWidth: 0 }}>
                  <span style={{ display: "block", fontWeight: 600, fontSize: 14 }}>
                    {c.name}
                  </span>
                  <span style={{ display: "block", fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
                    {nextStepForClient(c)}
                    {cWaiting > 0 ? ` · ${cWaiting} approval${cWaiting === 1 ? "" : "s"} waiting` : ""}
                    {cTickets > 0 ? ` · ${cTickets} ticket${cTickets === 1 ? "" : "s"} open` : ""}
                  </span>
                </span>
                {cInvoice ? (
                  <span className="tnum" style={{ flex: "0 0 auto", fontSize: 13 }} data-origin={cInvoice.demo ? "demo_seed" : undefined}>
                    {inr(cInvoice.total)} · {cInvoice.status}
                  </span>
                ) : retainer !== null ? (
                  <span className="tnum" style={{ flex: "0 0 auto", fontSize: 13 }}>
                    {inr(retainer)} / mo
                  </span>
                ) : null}
                <span className="hs-chevron" aria-hidden="true">
                  ›
                </span>
              </button>
            );
          })}
        </div>
      </section>
    ) : null;

  const amTicketsCard =
    role === "account_manager" &&
    openTickets.some((t) => amClientIds.has(t.clientId)) ? (
      <section className="mh-block hs-card" aria-label="Tickets for your clients">
        <h2 style={cardTitle}>Tickets for your clients</h2>
        <div>
          {openTickets
            .filter((t) => amClientIds.has(t.clientId))
            .sort((a, b) => a.slaDue.localeCompare(b.slaDue))
            .slice(0, 3)
            .map((t) => (
              <div key={t.id} className="hs-decision">
                <div style={{ flex: "1 1 260px", minWidth: 0 }}>
                  <p className="hs-decision-title" style={{ fontSize: 14 }}>{t.title}</p>
                  <p className="hs-decision-meta">
                    {t.clientName} · due {t.slaDue}
                    {isBreachedOpen(t, nowMs) ? " · breached" : ""}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => (onOpenObject ? onOpenObject("tickets", t.id) : go("tickets"))}
                  className="hs-action"
                  style={actionBtn(false)}
                  aria-label={`Review ticket — ${t.title}`}
                >
                  Review ticket
                </button>
              </div>
            ))}
        </div>
      </section>
    ) : null;

  // ---- Team specialist blocks ------------------------------------------
  // Run16 X1 (P1): a due/overdue task already ranked in "Needs you now"
  // must not repeat as a second row in the craft work list (Dev home
  // showed the same overdue task twice). The ranked card is the one
  // surface; the work list shows the remaining open tasks and names
  // how many are ranked above so the count still reconciles.
  const rankedTaskIds = new Set(
    decisions.filter((d) => d.kind === "task").map((d) => d.id),
  );
  // In-review tasks live once in "My handoffs" below, not here either.
  const workListTasks = myOpenTasks.filter(
    (t) => !rankedTaskIds.has(t.id) && t.status !== "in_review",
  );
  const teamCards =
    role === "team" && member && craft ? (
      <>
        <section className="mh-block hs-card" aria-label={craft.workHeading}>
          <div className="hs-section-head">
            <h2 style={{ ...cardTitle, margin: 0 }}>{craft.workHeading}</h2>
            {myOpenTasks.length > 0 ? (
              <span className="hs-section-meta">
                {myOpenTasks.length} open · due order
              </span>
            ) : null}
          </div>
          {rankedTaskIds.size > 0 ? (
            <p style={{ ...mutedLine, marginBottom: 8 }}>
              {rankedTaskIds.size} urgent{" "}
              {rankedTaskIds.size === 1 ? "task is" : "tasks are"} ranked in
              Needs you now above — not repeated here.
            </p>
          ) : null}
          {workListTasks.length > 0 ? (
            <div>
              {/* Run20 repetition: every row button did the identical
                  go("team") — one shared action for the whole list
                  instead of the same button on every task row. */}
              <p style={{ margin: "0 0 8px" }}>
                <button
                  type="button"
                  onClick={() => go("team")}
                  className="hs-action"
                  style={actionBtn(false)}
                >
                  Open my tasks
                </button>
              </p>
              {workListTasks.slice(0, 5).map((t) => (
                <div key={t.id} className="hs-decision">
                  <div style={{ flex: "1 1 260px", minWidth: 0 }}>
                    <p className="hs-decision-title" style={{ fontSize: 14 }}>{t.title}</p>
                    <p className="hs-decision-meta">
                      {t.clientName} · due {t.dueDate} ·{" "}
                      {t.status === "in_review"
                        ? "with reviewer"
                        : t.status === "in_progress"
                          ? "in progress"
                          : "not started"}
                    </p>
                  </div>
                </div>
              ))}
              {workListTasks.length > 5 ? (
                <p style={{ ...mutedLine, marginTop: 12 }}>
                  Showing 5 of {workListTasks.length} remaining open tasks.
                </p>
              ) : null}
            </div>
          ) : myOpenTasks.length > 0 ? (
            <p style={bodyText}>
              Everything open is ranked in Needs you now above.
            </p>
          ) : (
            <>
              <p style={bodyText}>{craft.emptyLine}</p>
              <p style={{ ...bodyText, marginTop: 8, color: "var(--text-secondary)" }}>
                {craft.firstStep}
              </p>
            </>
          )}
          {myClientNames.length > 0 ? (
            <p style={{ ...mutedLine, marginTop: 12 }}>
              Clients on your tasks: {myClientNames.join(", ")}.
            </p>
          ) : null}
        </section>
        <section className="mh-block hs-card" aria-label="My handoffs">
          <h2 style={cardTitle}>My handoffs</h2>
          {myInReview.length > 0 ? (
            <div>
              {myInReview.slice(0, 3).map((t) => (
                <div key={t.id} className="hs-decision">
                  <div style={{ flex: "1 1 260px", minWidth: 0 }}>
                    <p className="hs-decision-title" style={{ fontSize: 14 }}>{t.title}</p>
                    <p className="hs-decision-meta">
                      {t.clientName} · with the reviewer · due {t.dueDate}
                    </p>
                  </div>
                </div>
              ))}
              {myInReview.length > 3 ? (
                <p style={{ ...mutedLine, marginTop: 12 }}>
                  Showing 3 of {myInReview.length} handoffs.
                </p>
              ) : null}
            </div>
          ) : (
            <p style={bodyText}>{craft.handoffLine}</p>
          )}
        </section>
      </>
    ) : null;

  // ---- Client blocks -----------------------------------------------------
  const reportIsCaseStudy = myReport
    ? /case-study|case study/i.test(myReport.verdict) ||
      !/^\w+ \d{4}$/.test(myReport.month)
    : false;
  // F-B04: client home = Work (owner/next/checklist/summary merged) +
  // Latest report + AM contact. Needs renders above only for a true
  // client decision; no card repeats "nothing needed".
  const clientCards = isClient ? (
    <>
      <section className="mh-block hs-card" aria-label="Work and next deliverable">
        <h2 style={cardTitle}>Work &amp; next deliverable</h2>
        <p style={bodyText}>
          {meClient && isSetupPending(meClient) ? (
            <>
              <strong>We&apos;re setting up your workspace.</strong> Next step:
              confirm contact &amp; account manager — with Mad Hunt Media,
              nothing needed from you.
            </>
          ) : (
            <>
              Work is with Mad Hunt Media.{" "}
              <strong>Next deliverable to be confirmed by your account manager.</strong>
            </>
          )}
        </p>
        {meClient && isSetupPending(meClient)
          ? expandRegion(
              "client-setup-checklist",
              "Show setup checklist",
              <ul style={{ margin: "4px 0 0", padding: 0, listStyle: "none", fontSize: 13, lineHeight: 1.9 }}>
                <li>✓ Organisation added — done</li>
                <li>
                  {servicesOf(meClient)
                    ? `✓ Services known: ${servicesOf(meClient)} — done`
                    : "Services — with Mad Hunt Media"}
                </li>
                <li>Contact &amp; account manager — with Mad Hunt Media</li>
                <li>Connections, reports &amp; invoices — after setup</li>
              </ul>,
            )
          : null}
        <p style={{ ...mutedLine, marginTop: 12 }}>
          {myWaitingApprovals.length > 0
            ? `${myWaitingApprovals.length} approval${myWaitingApprovals.length === 1 ? "" : "s"} with the agency · `
            : "No approvals waiting · "}
          {myUnpaid.length > 0
            ? `${inr(myUnpaid[0].total)} due ${myUnpaid[0].dueDate} · `
            : "Nothing owed · "}
          {myTickets.length > 0
            ? `${myTickets.length} open ticket${myTickets.length === 1 ? "" : "s"} with Mad Hunt Media.`
            : "No open tickets."}
        </p>
      </section>

      <section className="mh-block hs-card" aria-label="Invoice">
        <h2 style={cardTitle}>Invoice</h2>
        {myUnpaid.length > 0 ? (
          <p style={bodyText}>
            <strong>{inr(myUnpaid[0].total)}</strong> due {myUnpaid[0].dueDate}
            {myUnpaid[0].demo ? <>{" "}<DemoDataChip /></> : null}
          </p>
        ) : (
          <p style={bodyText}>Nothing owed right now.</p>
        )}
        <p style={{ ...mutedLine, marginTop: 8 }}>
          <button type="button" onClick={() => go("finance")} className="hs-link" style={{ ...linkBtn, fontSize: 12 }}>
            View invoices →
          </button>
        </p>
      </section>

      {reportIsCaseStudy ? (
        <p style={{ ...mutedLine, margin: 0 }}>
          Website case study (not a monthly report):{" "}
          <button type="button" onClick={() => go("reports")} className="hs-link" style={{ ...linkBtn, fontSize: 12 }}>
            View case study →
          </button>
        </p>
      ) : (
      <section
        className="mh-block hs-card"
        aria-label="Latest report"
      >
        <div className="hs-section-head">
          <h2 style={{ ...cardTitle, margin: 0 }}>
            {reportIsCaseStudy
              ? "Website case study"
              : myReport
                ? `Latest report · ${myReport.month}`
                : "Latest report"}
          </h2>
          {myReport && reportIsCaseStudy ? (
            <span className="hs-section-meta">
              Not a monthly report{myReport.verdictDate ? "" : " · date not stated"}
            </span>
          ) : null}
        </div>
        {myReport ? (
          <>
            {reportIsCaseStudy && myReport.figures && myReport.figures.length > 0 ? (
              <>
                <p style={{ ...bodyText, fontSize: 15, fontWeight: 600 }}>
                  {myReport.figures[0].value}
                </p>
                <p style={{ ...bodyText, marginTop: 6, color: "var(--text-secondary)" }}>
                  {myReport.figures[1]
                    ? `${myReport.figures[1].value} ${myReport.figures[1].label.toLowerCase()} — `
                    : ""}
                  Mad Hunt Media website claim, not live analytics.
                </p>
              </>
            ) : (
              <p style={bodyText}>{myReport.verdict}</p>
            )}
            <p style={{ ...mutedLine, marginTop: 10 }}>
              <button
                type="button"
                onClick={() => go("reports")}
                className="hs-link"
                style={{ ...linkBtn, fontSize: 12 }}
              >
                {reportIsCaseStudy ? "View case study →" : "View report →"}
              </button>
            </p>
          </>
        ) : (
          <p style={bodyText}>
            No report yet. Your first monthly report will appear here after
            analytics setup — we&apos;ll tell you when it&apos;s ready.
          </p>
        )}
      </section>
      )}

      <PortalAmContact onNavigate={(s) => go(s as Section)} />
    </>
  ) : null;

  return (
    <div
      className="hs-root"
      style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}
    >
      <style>{HOME_STYLE}</style>
      <style>{`@media (max-width: 640px) { .hs-pulse { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } }`}</style>

      {/* Pulse + ONE status line (F-B02/B04): no date line, no identity
          repeat — H1 + chip already locate the viewer. */}
      <section className="ac-hero" aria-label="Agency Pulse">
        <div>
          <h2>Agency Pulse</h2>
          <p>{decisions.length} items need your attention today. Demo preview — figures are labelled demo, not real metrics.</p>
          <button type="button" className="ac-btn" onClick={() => go("approvals")}>Review &amp; Take Action →</button>
        </div>
        <div className="ac-stats">
          <span>{clients.length} Clients</span>
          <span>{waitingApprovals.length} Approvals waiting</span>
          <span>{openTickets.length} Tickets open</span>
        </div>
      </section>
      <div className="ac-grid" aria-label="Key counts">
        <button type="button" className="ac-kpi" onClick={() => go("clients")}><span>Clients in setup</span><b>{setupClients.length}</b><span>Awaiting confirmation</span></button>
        <button type="button" className="ac-kpi" onClick={() => go("approvals")}><span>Approvals</span><b>{waitingApprovals.length}</b><span>Waiting for review</span></button>
        <button type="button" className="ac-kpi" onClick={() => go("tickets")}><span>Tickets</span><b>{openTickets.length}</b><span>Open right now</span></button>
        <button type="button" className="ac-kpi" onClick={() => go("team")}><span>Open tasks</span><b>{openTaskCount}</b><span>Across the team</span></button>
      </div>
      <div className="ac-quick" aria-label="Quick actions">
        <button type="button" onClick={() => go("clients")}>Clients</button>
        <button type="button" onClick={() => go("approvals")}>Approvals</button>
        <button type="button" onClick={() => go("reports")}>Reports</button>
        <button type="button" onClick={() => go("tickets")}>Tickets</button>
      </div>
      <header style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <h2 className="hs-greeting">{greeting}</h2>
        <p className="hs-pulse">{pulse}</p>
        {[...clients, ...invoices, ...tasks, ...approvals, ...tickets].some((r) => r.demo?.dataOrigin === "demo_seed") ? (
          <StatusLine demo>
            Assumed figures — not measured or owed.
          </StatusLine>
        ) : null}
      </header>

      {(isClient && decisions.length === 0) ||
      (role === "team" && member && decisions.length === 0 && myOpenTasks.length === 0)
        ? null
        : needsSection}
      {moneyCard}
      {role === "admin" ? (
        <>
          {teamPulseCard}
          {clientsCard}
        </>
      ) : (
        <>
          {clientsCard}
          {teamPulseCard}
        </>
      )}
      {amClientsCard}
      {amTicketsCard}
      {teamCards}
      {clientCards}
    </div>
  );
}
