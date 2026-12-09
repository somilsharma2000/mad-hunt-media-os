// clientDetailModel — pure derivation for the client detail workspace
// (Run16 fix U3, from run16/17-SA-CLIENT-DETAIL.md §5–§9).
// No JSX, no fetching, no invented defaults: an unknown fact stays
// unknown ("Not confirmed yet" / "Not rated yet"), never ₹0 / 0% / a
// guessed service or person. Money facts are only ever passed in by
// callers that already passed canViewMoney — this file formats nothing.
import type { Role } from "./theme";

export type ClientTab =
  | "overview" | "work" | "approvals" | "tickets" | "finance"
  | "reports" | "files" | "team" | "integrations" | "activity";

export const ALL_CLIENT_TABS: { id: ClientTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "work", label: "Work" },
  { id: "approvals", label: "Approvals" },
  { id: "tickets", label: "Tickets" },
  { id: "finance", label: "Finance" },
  { id: "reports", label: "Reports" },
  { id: "files", label: "Files" },
  { id: "team", label: "Team" },
  { id: "integrations", label: "Integrations" },
  { id: "activity", label: "Activity" },
];

/** Tab visibility per role (17 §9). Finance = money roles only (Admin
 *  never); Reports is not in Admin's world; Integrations is staff
 *  read-only for Admin/AM, actionable for Super Admin, absent for the
 *  client; Team/Activity (internal roster, evidence, owners) never
 *  reach the client. Team role is refused the whole section upstream. */
export function canViewClientTab(role: Role, tab: ClientTab): boolean {
  switch (role) {
    case "super_admin":
    case "account_manager":
      return true;
    case "admin":
      return tab !== "finance" && tab !== "reports";
    case "client":
      return ["overview", "work", "approvals", "tickets", "finance", "reports", "files"].includes(tab);
    case "team":
      return false;
  }
}
export const visibleClientTabs = (role: Role) =>
  ALL_CLIENT_TABS.filter((t) => canViewClientTab(role, t.id)).map((t) =>
    role === "client" && t.id === "finance" ? { ...t, label: "My invoices" } : t,
  );

/** Structural slice of a roster client — only fields that exist today. */
export type ClientFacts = {
  name: string;
  status: string; // 'setup_pending' | 'active' | 'paused' | …
  relationship: string;
  evidence: string;
  services: string[];
  contactName: string;
  phone: string;
  email: string;
  retainerTotal: number | null;
};

const known = (v: string | null | undefined): v is string =>
  !!v && !!v.trim() && !/not added/i.test(v);
export const knownText = (v: string | null | undefined): string | null =>
  known(v) ? v.trim() : null;

export function statusLabel(status: string): string {
  if (status === "setup_pending") return "Setup pending";
  if (status === "active") return "Active";
  if (status === "paused") return "Paused";
  if (status === "archived") return "Archived";
  return status.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/** Relationship still needs confirming (the header "Next" gate, 17 §6).
 *  Derived from the roster wording itself, never assumed. */
export const relationshipToConfirm = (c: ClientFacts): boolean =>
  /placement to confirm|to confirm/i.test(c.relationship);

/** Short header meta (17 §4.2/§5): relationship + source in one line.
 *  The full evidence sentence lives only in Activity → Roster source. */
export function relationshipMeta(c: ClientFacts): string {
  const r = c.relationship.trim();
  if (relationshipToConfirm(c))
    return "Relationship to confirm · Source: website logo roster";
  if (/house client/i.test(r)) return "House client · Source: website case study";
  if (/confirmed client/i.test(r))
    return "Confirmed client · Source: website logo roster";
  if (/social/i.test(r)) return "Social work client · Source: social evidence";
  return r || "Relationship to confirm";
}

export type SetupStepId =
  | "contact" | "services" | "team" | "retainer"
  | "integrations" | "portal" | "documents";
export type SetupStep = {
  id: SetupStepId;
  label: string;
  doneWhen: string;
  owner: string;
  actionLabel: string;
  state: "done" | "not_started" | "blocked";
  fact?: string;
  blockedReason?: string;
};

export type SetupContext = {
  amName: string | null; // assigned account manager, if any
  connectedIntegrations: number; // real connections only (generic setup rows excluded by caller)
  /** Money visibility: Admin never sees the retainer step (17 §9). */
  showMoney: boolean;
};

/** The 7 setup steps (17 §6). A step is done only on real data. Portal
 *  access and documents have no backing field yet, so they stay
 *  not-started rather than being guessed complete. */
export function setupChecklist(
  c: ClientFacts,
  ctx: SetupContext,
): { steps: SetupStep[]; doneCount: number; total: number } {
  const amOwner = ctx.amName ? "Account Manager" : "Super Admin";
  const contactDone =
    known(c.contactName) && (known(c.phone) || known(c.email));
  const all: SetupStep[] = [
    {
      id: "contact", label: "Contact",
      doneWhen: "Named contact with phone or email saved",
      owner: amOwner, actionLabel: contactDone ? "Edit" : "Add contact",
      state: contactDone ? "done" : "not_started",
      fact: contactDone ? (knownText(c.contactName) ?? undefined) : undefined,
    },
    {
      id: "services", label: "Services",
      doneWhen: "At least one service confirmed for this client",
      owner: "Super Admin",
      actionLabel: c.services.length ? "Edit" : "Confirm services",
      state: c.services.length ? "done" : "not_started",
      fact: c.services.length ? c.services.join(", ") : undefined,
    },
    {
      id: "team", label: "Team & AM",
      doneWhen: "Account manager assigned",
      owner: "Super Admin",
      actionLabel: ctx.amName ? "Edit" : "Assign AM & team",
      state: ctx.amName ? "done" : "not_started",
      fact: ctx.amName ? `AM: ${ctx.amName}` : undefined,
    },
    {
      id: "retainer", label: "Retainer & billing",
      doneWhen: "Retainer and billing terms saved",
      owner: "Super Admin",
      actionLabel: c.retainerTotal ? "Edit" : "Add retainer",
      state: c.retainerTotal ? "done" : "not_started",
    },
    {
      id: "integrations", label: "Integrations",
      doneWhen: "Needed accounts connected, or marked not applicable",
      owner: "Super Admin", actionLabel: "Connect accounts",
      state: ctx.connectedIntegrations > 0 ? "done" : "not_started",
      fact: ctx.connectedIntegrations > 0
        ? `${ctx.connectedIntegrations} connected` : undefined,
    },
    {
      id: "portal", label: "Portal access",
      doneWhen: "Client invited, or marked not applicable",
      owner: amOwner, actionLabel: "Invite client",
      state: contactDone ? "not_started" : "blocked",
      blockedReason: contactDone ? undefined : "Add a contact first",
    },
    {
      id: "documents", label: "Documents",
      doneWhen: "Agreement and onboarding documents filed, or marked not applicable",
      owner: amOwner, actionLabel: "Add documents",
      state: "not_started",
    },
  ];
  const steps = ctx.showMoney ? all : all.filter((s) => s.id !== "retainer");
  return {
    steps,
    doneCount: steps.filter((s) => s.state === "done").length,
    total: steps.length,
  };
}

/** Health is not the status word repeated (17 §7): an unrated,
 *  setup-incomplete client is "Not rated yet", never "Setup pending"
 *  again and never a fabricated rating. */
export function healthLabel(
  c: ClientFacts,
  ctx: { overdueInvoices: number; pendingInvoices: number; openWork: number; showMoney: boolean },
): { label: string; tone: "danger" | "warn" | "ok" | "neutral" } {
  if (c.status === "setup_pending") return { label: "Not rated yet", tone: "neutral" };
  if (c.status === "paused") return { label: "Paused", tone: "neutral" };
  if (ctx.showMoney && ctx.overdueInvoices > 0) return { label: "Overdue", tone: "danger" };
  if (ctx.showMoney && ctx.pendingInvoices > 0) return { label: "Payment due", tone: "warn" };
  if (!ctx.showMoney && ctx.openWork > 0) return { label: "Work in progress", tone: "warn" };
  return { label: "On track", tone: "ok" };
}

export type PrimaryDecision = {
  label: string;
  nextLabel: string;
  target: { kind: "setup"; step: SetupStepId | "relationship" } | { kind: "tab"; tab: ClientTab };
  cardTitle: string;
  cardBody: string;
};

/** One primary decision, deterministic priority (17 §7). Returns null
 *  when nothing needs a decision — no manufactured urgency. */
export function primaryDecision(
  c: ClientFacts,
  ctx: SetupContext & {
    overdueInvoices: number;
    waitingApprovals: number;
    slaBreachedTickets: number;
    integrationActionNeeded: number;
    draftReports: number;
  },
): PrimaryDecision | null {
  const { steps } = setupChecklist(c, ctx);
  const firstOpen = steps.find((s) => s.state !== "done");
  if (relationshipToConfirm(c)) {
    return {
      label: "Complete setup",
      nextLabel: "Confirm relationship",
      target: { kind: "setup", step: "relationship" },
      cardTitle: "Next decision",
      cardBody: `Confirm ${c.name}'s relationship before adding contacts or services. The roster source is a website logo; placement is not yet confirmed.`,
    };
  }
  if (c.status === "setup_pending" && firstOpen) {
    return {
      label: "Complete setup",
      nextLabel: firstOpen.label,
      target: { kind: "setup", step: firstOpen.id },
      cardTitle: "Next decision",
      cardBody: `Next: ${firstOpen.label.toLowerCase()} — ${firstOpen.doneWhen.charAt(0).toLowerCase()}${firstOpen.doneWhen.slice(1)}. Owner: ${firstOpen.owner}.`,
    };
  }
  if (ctx.showMoney && ctx.overdueInvoices > 0)
    return { label: "Review overdue invoice", nextLabel: "Overdue invoice",
      target: { kind: "tab", tab: "finance" }, cardTitle: "Needs attention",
      cardBody: `${ctx.overdueInvoices} invoice${ctx.overdueInvoices === 1 ? " is" : "s are"} overdue.` };
  if (ctx.waitingApprovals > 0)
    return { label: `Review approvals (${ctx.waitingApprovals})`, nextLabel: "Approvals waiting",
      target: { kind: "tab", tab: "approvals" }, cardTitle: "Needs attention",
      cardBody: `${ctx.waitingApprovals} approval${ctx.waitingApprovals === 1 ? " is" : "s are"} waiting.` };
  if (ctx.slaBreachedTickets > 0)
    return { label: "Open ticket", nextLabel: "Ticket past its response target",
      target: { kind: "tab", tab: "tickets" }, cardTitle: "Needs attention",
      cardBody: `${ctx.slaBreachedTickets} ticket${ctx.slaBreachedTickets === 1 ? " is" : "s are"} past the response target.` };
  if (ctx.integrationActionNeeded > 0)
    return { label: "Fix connection", nextLabel: "Connection needs action",
      target: { kind: "tab", tab: "integrations" }, cardTitle: "Needs attention",
      cardBody: "A connected account needs attention." };
  if (ctx.draftReports > 0)
    return { label: "Review report", nextLabel: "Report draft ready",
      target: { kind: "tab", tab: "reports" }, cardTitle: "Next decision",
      cardBody: "A report draft is ready to review." };
  return null;
}

export type PulseTile = {
  id: ClientTab;
  label: string;
  fact: string;
  state: string;
  risk?: boolean;
};

/** Six pulse tiles (17 §4.6): real count/fact or one honest empty line.
 *  Empty ≠ zero ≠ unknown. Admin gets no Finance tile (hidden, not a
 *  locked money tile) and no Reports tile; the client gets no
 *  Integrations tile. `financeFact` is pre-formatted by a money-gated
 *  caller; null means no retainer/invoices yet. */
export function pulseTiles(
  role: Role,
  ctx: {
    openTasks: number; inProgressTasks: number;
    waitingApprovals: number; oldestWaitingHours: number;
    openTickets: number; slaBreachedTickets: number;
    financeFact: string | null; financeState: string;
    reportCount: number; latestReportLabel: string | null;
    connectedIntegrations: number; integrationActionNeeded: number;
    setupIncomplete: boolean;
    servicesConfirmed?: boolean;
  },
): PulseTile[] {
  const tiles: PulseTile[] = [
    {
      id: "work", label: "Work",
      fact: ctx.openTasks > 0
        ? `${ctx.inProgressTasks} in progress · ${ctx.openTasks} open`
        : "No work yet",
      state: ctx.openTasks > 0 ? "See tasks and due dates"
        : ctx.setupIncomplete && !ctx.servicesConfirmed ? "Starts after services are confirmed" : "No open tasks yet",
    },
    {
      id: "approvals", label: "Approvals",
      fact: ctx.waitingApprovals > 0 ? `${ctx.waitingApprovals} waiting` : "None waiting",
      state: ctx.waitingApprovals > 0
        ? `Oldest waiting ${ctx.oldestWaitingHours}h` : "Nothing needs approval",
    },
    {
      id: "tickets", label: "Tickets",
      fact: ctx.openTickets > 0 ? `${ctx.openTickets} open` : "None open",
      state: ctx.slaBreachedTickets > 0
        ? `${ctx.slaBreachedTickets} past response target`
        : ctx.openTickets > 0 ? "Support requests in progress" : "No support tickets",
      risk: ctx.slaBreachedTickets > 0,
    },
  ];
  if (role !== "admin") {
    tiles.push({
      id: "finance", label: role === "client" ? "My invoices" : "Finance",
      fact: ctx.financeFact ?? (role === "client" ? "Nothing to pay" : "No retainer yet"),
      state: ctx.financeState,
    });
  }
  if (role !== "admin") {
    tiles.push({
      id: "reports", label: "Reports",
      fact: ctx.latestReportLabel ?? "No reports yet",
      state: ctx.reportCount > 0
        ? `${ctx.reportCount} report${ctx.reportCount === 1 ? "" : "s"} available`
        : ctx.setupIncomplete ? "First report after setup" : "Reports appear here when published",
    });
  }
  if (role !== "client") {
    tiles.push({
      id: "integrations", label: "Integrations",
      fact: ctx.connectedIntegrations > 0
        ? `${ctx.connectedIntegrations} connected` : "Nothing connected yet",
      state: ctx.integrationActionNeeded > 0
        ? `${ctx.integrationActionNeeded} action needed`
        : ctx.connectedIntegrations > 0 ? "Accounts linked to this client"
        : "Connections are added in setup",
      risk: ctx.integrationActionNeeded > 0,
    });
  }
  return tiles;
}
