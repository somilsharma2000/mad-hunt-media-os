// Extracted from HomeSection.tsx (Run 14) so each source file stays under
// the flat-deploy single-file upload limit. Pure helpers/styles only.
import type React from "react";
import { DEMO_CLIENT_ID, DEMO_SEED_ACTIVE, urgencyPillClass, type Approval, type Client, type Integration, type Invoice, type Report, type Task, type TeamMember, type Ticket } from "@/lib/data";
import type { Role } from "@/lib/theme";
import type { Section } from "@/lib/roles";

// Run 15 one-clock fix (owner audit: "two clocks"): Home previously
// judged due-today/overdue against a frozen seed date (2026-12-07)
// while judging SLA breach against the wall clock, so the same screen
// could call an item both "due today" and "breached". Home now takes
// ONE reading per render — homeClock() — and derives both the IST
// calendar day and the breach instant from it. SEED_TODAY is retained
// only as a documented reference to the seed's original date; no Home
// logic reads it any more. (Clients/Finance sections still carry their
// own seed-date copies — outside Worker E ownership, flagged in
// run15/05-FRONTEND-API-HOME.md.)
export const SEED_TODAY = "2026-12-07";

export type HomeClock = { nowMs: number; todayIst: string };

/** Single clock reading for a Home render: epoch ms + the Asia/Kolkata
 *  calendar day (YYYY-MM-DD) that instant falls on. Due dates in the
 *  data are IST business dates, so "today" is the IST day, not the
 *  viewer's local day. */
export function homeClock(nowMs: number = Date.now()): HomeClock {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(nowMs));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { nowMs, todayIst: `${get("year")}-${get("month")}-${get("day")}` };
}

// R38-C: seed fixture descriptions carry the full demo disclaimer;
// repeating it in every title/row is clunky. Short honest label for
// display — the full disclaimer stays in the seed/demo metadata and
// the Finance note under the register. Raw description is untouched
// (search still matches it).
export const invoiceDescriptionLabel = (description: string): string =>
  /mechanics fixture/i.test(description)
    ? "Demo fixture invoice — not an amount owed"
    : description;
export const isFixtureInvoiceDescription = (description: string): boolean =>
  /mechanics fixture/i.test(description);

export const inr = (n: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(n);


// Roster contract (real named clients): status may be 'setup_pending',
// retainer/contact fields may be null, and relationship / evidence /
// services / setup fields are optional. Read them defensively so the UI
// never invents money or a contact for a real client (no zero-rupee
// retainer, no fake totals) whatever exact optional fields data.ts sets.
export type RosterClient = Omit<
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
export const asRoster = (c: Client): RosterClient => c as unknown as RosterClient;
export function rosterValueText(value: unknown): string {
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
export function rosterText(c: Client, keys: string[]): string {
  const extra = asRoster(c);
  for (const k of keys) {
    const t = rosterValueText(extra[k]);
    if (t) return t;
  }
  return "";
}
export const relationshipOf = (c: Client) =>
  rosterText(c, ["relationship", "relationshipType", "relationshipLabel"]);
export const servicesOf = (c: Client) =>
  rosterText(c, ["services", "knownServices", "servicesKnown", "service"]);
export const isSetupPending = (c: Client) => asRoster(c).status === "setup_pending";
export function statusLabelOf(c: Client): string {
  const s = asRoster(c).status;
  if (s === "setup_pending") return "Setup pending";
  if (s === "active") return "Active";
  if (s === "paused") return "Paused";
  return rosterValueText(s) || "Setup pending";
}
export const retainerTotalOf = (c: Client): number | null => {
  const v = asRoster(c).retainerTotal;
  return typeof v === "number" && v > 0 ? v : null;
};
// Client role is SkillUp only: trust DEMO_CLIENT_ID, but if it does not
// resolve in the roster, fall back to the SkillUp-named client rather
// than opening any other real client.
export function ownClientOf(list: Client[]): Client | undefined {
  return (
    list.find((c) => c.id === DEMO_CLIENT_ID) ??
    list.find((c) => c.name.toLowerCase().replace(/[^a-z]/g, "").includes("skillup"))
  );
}

// ---------------------------------------------------------------- Run 16 U2
// Greeting / pulse / next-step derivations. All clock-derived in
// Asia/Kolkata from the ONE homeClock reading — no hardcoded month or
// calendar title anywhere on Home (run16/16,18,19). Nothing here
// invents a person, date, figure or contact: absent data stays absent
// and the copy says who owns the next step instead.

const istParts = (nowMs: number, opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", ...opts }).format(
    new Date(nowMs),
  );

/** "Good morning" / "Good afternoon" / "Good evening" by IST hour. */
export function greetingFor(nowMs: number): string {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      hour12: false,
    }).format(new Date(nowMs)),
  );
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

/** "Wednesday · 9 Dec 2026" — date line, never the heading. */
export function dateLineFor(nowMs: number): string {
  return `${istParts(nowMs, { weekday: "long" })} · ${istParts(nowMs, {
    day: "numeric",
    month: "short",
    year: "numeric",
  })}`;
}

/** "December 2026" for the current IST month (money/report labels). */
export function monthLabelFor(nowMs: number): string {
  return istParts(nowMs, { month: "long", year: "numeric" });
}

/** "December" only, for compact labels. */
export function monthNameFor(nowMs: number): string {
  return istParts(nowMs, { month: "long" });
}

/**
 * Per-client next step, derived from relationship/services/contact
 * fields only (run16/16 §2.6 table is today's expected output).
 * Provenance ("Website logo roster…") never renders on Home rows.
 */
export function nextStepForClient(c: Client): string {
  const services = servicesOf(c);
  if (!isSetupPending(c)) {
    return services ? `${services} · active` : "Active";
  }
  const contact = rosterText(c, ["contactName"]);
  const hasContact = contact !== "" && !/not added/i.test(contact);
  if (services && !hasContact) {
    return `${services} known · next: contact + assignments`;
  }
  if (/confirmed client/i.test(relationshipOf(c))) {
    return "Confirmed client · next: services + contact";
  }
  if (/house client/i.test(relationshipOf(c))) {
    return services
      ? `${services} · next: contact + assignments`
      : "Next: services, contact + assignments";
  }
  return "Next: confirm placement, services, contact";
}

/**
 * Craft-specific home language for Team specialists (run16/12,21):
 * seven crafts must not share one generic empty state. Copy describes
 * what WILL sit with assigned work — it never claims a tool, file,
 * metric or queue exists before assignment data does.
 */
export type CraftProfile = {
  label: string;
  workHeading: string;
  emptyLine: string;
  firstStep: string;
  handoffLine: string;
};

const CRAFT_PROFILES: Record<string, CraftProfile> = {
  seo: {
    label: "SEO",
    workHeading: "My SEO work",
    emptyLine: "No SEO work assigned yet.",
    firstStep:
      "When a client is assigned, your keyword, page and audit work will sit here with its brief — start from the target pages, not from a blank list.",
    handoffLine:
      "Figures you submit for a report will show here while they are with the reviewer.",
  },
  designer: {
    label: "Design",
    workHeading: "My design work",
    emptyLine: "No design briefs assigned yet.",
    firstStep:
      "When a brief is assigned, the brand assets, version and revision feedback will sit with that task — brief first, then v1.",
    handoffLine:
      "Versions you submit will show here, with the reviewer's feedback when it lands.",
  },
  content: {
    label: "Content",
    workHeading: "My content work",
    emptyLine: "No content assignments yet.",
    firstStep:
      "When work is assigned, drafts, captions and the client's brand voice will sit with that task.",
    handoffLine:
      "Drafts you submit will show here, with requested changes when they land.",
  },
  shoot: {
    label: "Shoot & production",
    workHeading: "My shoots",
    emptyLine: "No shoots scheduled for you yet.",
    firstStep:
      "When a shoot is assigned, call time, location and the shot list will sit here — check them before you travel.",
    handoffLine:
      "Footage you hand over will show here until delivery is confirmed.",
  },
  ads: {
    label: "Paid ads",
    workHeading: "My campaigns",
    emptyLine: "No campaigns assigned yet.",
    firstStep:
      "When a campaign is assigned, its pacing and creative-waiting state will sit here. Budget figures stay with the roles that own them.",
    handoffLine:
      "Creatives you send for approval will show here while they wait.",
  },
  website: {
    label: "Website",
    workHeading: "My website work",
    emptyLine: "No website work assigned yet.",
    firstStep:
      "When a site is assigned, its pages, staging link and change requests will sit with that task.",
    handoffLine:
      "Changes you submit will show here until they are reviewed and live.",
  },
  branding: {
    label: "Branding",
    workHeading: "My branding work",
    emptyLine: "No branding work assigned yet.",
    firstStep:
      "When a brand is assigned, its guidelines, logo files and strategy notes will sit with that task.",
    handoffLine:
      "Concepts you submit will show here, with feedback when it lands.",
  },
  support: {
    label: "Support",
    workHeading: "My support queue",
    emptyLine: "No tickets assigned to you yet.",
    firstStep:
      "Tickets assigned to you will sit here with their SLA due time — oldest breach first.",
    handoffLine:
      "Replies and resolutions you record will show here while they wait.",
  },
  accountManager: {
    label: "Account management",
    workHeading: "My client work",
    emptyLine: "No client work assigned yet.",
    firstStep:
      "Client assignments sit with the Super Admin — your clients and their next steps will appear here once assigned.",
    handoffLine: "Work you send for review will show here while it waits.",
  },
};

export function craftProfileFor(roleLabel: string): CraftProfile {
  const r = roleLabel.toLowerCase();
  if (r.includes("seo")) return CRAFT_PROFILES.seo;
  if (r.includes("design")) return CRAFT_PROFILES.designer;
  if (r.includes("content")) return CRAFT_PROFILES.content;
  if (r.includes("shoot") || r.includes("production")) return CRAFT_PROFILES.shoot;
  if (r.includes("ads") || r.includes("paid")) return CRAFT_PROFILES.ads;
  if (r.includes("website") || r.includes("web")) return CRAFT_PROFILES.website;
  if (r.includes("brand")) return CRAFT_PROFILES.branding;
  if (r.includes("support")) return CRAFT_PROFILES.support;
  if (r.includes("account manager")) return CRAFT_PROFILES.accountManager;
  return {
    label: roleLabel,
    workHeading: "My work",
    emptyLine: "No work assigned yet.",
    firstStep:
      "When work is assigned, its brief and next step will sit here.",
    handoffLine: "Work you submit will show here while it is with the reviewer.",
  };
}

export type HomeSectionProps = {
  role: Role;
  clients: Client[];
  invoices: Invoice[];
  tasks: Task[];
  approvals: Approval[];
  tickets: Ticket[];
  teamMembers: TeamMember[];
  integrations: Integration[];
  reports: Report[];
  metrics?: {
    billedTotal?: number;
    collectedTotal?: number;
    outstandingTotal?: number;
    pendingApprovals?: number;
    openTickets?: number;
    activeClients?: number;
    overdueCount?: number;
  };
  // decemberTotals() from page.tsx — billed / collected for December.
  // Optional: figures below are re-derived from the invoice props, and
  // no money figure renders at all while the register is empty.
  december?: { billed: number; collected: number };
  // Shared "Viewing as" selection (Team home + Team section). Empty string
  // = no member picked yet; nothing renders before a pick (F-309).
  teamMemberId: string;
  onTeamMemberChange: (id: string) => void;
  onNavigate: (section: string) => void;
  onOpenClient: (id: string) => void;
  onOpenMember: (id: string) => void;
  /** Run16 W2 exact-object deep link: section + object id (approval /
   *  ticket / invoice / integration). page.tsx owns URL state and
   *  validation; absent = decision falls back to section navigation. */
  onOpenObject?: (
    section: "approvals" | "tickets" | "finance" | "integrations" | "team",
    objectId: string,
  ) => void;
};

// ---------------------------------------------------------------- styles
// One <style> block for the behaviours inline styles cannot express
// (hover/focus/active states, money-strip stacking, mobile card padding).
// Semantic tokens only (var(--...)); no hex literals in this file.
export const HOME_STYLE = `
/* Run 16 U2: calm ivory/paper, maroon = the ONE primary action only,
   amber = setup/due kicker text, danger = P1 only. No hero banner, no
   nested beige empty box, no zero-KPI strip. Semantic tokens only. */
.hs-root { box-sizing: border-box; width: 100%; max-width: 1080px; margin: 0 auto; }
.hs-root *, .hs-root *::before, .hs-root *::after { box-sizing: border-box; }
.hs-root li:last-child { border-bottom: none !important; }
.hs-root dt { color: var(--text-secondary); }
.hs-root dd { color: var(--text-primary); font-weight: 600; text-align: right; }
.hs-root .pill { padding: 3px 10px; font-size: 11px; letter-spacing: 0.02em; line-height: 1.5; }
.hs-greeting { font-family: var(--font-display); font-size: 26px; font-weight: 600;
  line-height: 1.2; letter-spacing: -0.01em; color: var(--text-primary); margin: 0; }
.hs-pulse { font-size: 14px; line-height: 1.55; color: var(--text-secondary);
  margin: 6px 0 0; max-width: 62ch; }
.hs-pulse strong { color: var(--text-primary); font-weight: 600; }
.hs-section-head { display: flex; align-items: center; justify-content: space-between;
  gap: 12px; flex-wrap: wrap; margin: 0 0 12px; }
.hs-head-left { display: inline-flex; align-items: center; gap: 10px; flex-wrap: wrap; min-width: 0; }
.hs-section-head h2 { margin: 0; }
.hs-section-meta { font-size: 12px; color: var(--text-muted); }
.hs-decision { display: flex; align-items: flex-start; gap: 16px; flex-wrap: wrap;
  padding: 16px 0; border-bottom: 1px solid var(--border); }
.hs-decision:first-of-type { padding-top: 4px; }
.hs-kicker { font-size: 11px; font-weight: 700; letter-spacing: 0.08em;
  text-transform: uppercase; color: var(--text-muted); margin: 0 0 3px; }
.hs-kicker-setup { color: var(--warning); }
.hs-kicker-p1 { color: var(--danger); }
.hs-decision-title { font-size: 15px; font-weight: 600; line-height: 1.4;
  color: var(--text-primary); margin: 0; overflow-wrap: anywhere; text-wrap: balance; }
.hs-decision-meta { font-size: 12px; line-height: 1.5; color: var(--text-secondary);
  margin: 3px 0 0; overflow-wrap: anywhere; text-wrap: pretty; max-width: 68ch; }
.hs-rowbtn { display: flex; align-items: center; gap: 12px; width: 100%;
  min-height: 52px; padding: 10px 2px; background: none; border: none;
  border-bottom: 1px solid var(--border); cursor: pointer; text-align: left;
  font-family: var(--font-sans); color: var(--text-primary); border-radius: 6px;
  transition: background-color 150ms ease-out; }
.hs-rowbtn:hover { background: var(--surface-raised); }
.hs-rowbtn:active { background: var(--surface-sunken); }
.hs-chevron { flex: 0 0 auto; color: var(--text-muted); font-size: 16px; }
.hs-clients-grid { display: grid; grid-template-columns: 1fr; column-gap: 32px; }
@media (min-width: 900px) { .hs-clients-grid { grid-template-columns: 1fr 1fr; } }
.hs-link { text-decoration-color: var(--border-strong); border-radius: 4px;
  transition: color 150ms ease-out, text-decoration-color 150ms ease-out; }
.hs-link:hover { color: var(--surface-brand) !important;
  text-decoration: underline; text-underline-offset: 4px;
  text-decoration-color: var(--surface-brand); }
/* One action column width: ragged left edges made the queue look
   unaligned even though every button was right-aligned. */
.hs-action { min-width: 248px; text-align: center;
  transition: background-color 150ms ease-out, border-color 150ms ease-out, transform 90ms ease-out; }
.hs-action:active { transform: translateY(1px); }
.hs-action:hover { background: var(--surface-raised) !important; border-color: var(--border-strong) !important; }
.hs-action:active { background: var(--surface-sunken) !important; }
.hs-action-primary:hover { background: var(--surface-brand-hover, var(--surface-brand)) !important; border-color: var(--surface-brand-hover, var(--surface-brand)) !important; }
.hs-action-primary:active { background: var(--surface-brand) !important; }
.hs-root button:focus-visible, .hs-root select:focus-visible {
  outline: 2px solid var(--surface-brand); outline-offset: 2px; }
.hs-select { transition: border-color 150ms ease-out; }
.hs-select:hover { border-color: var(--border-strong) !important; }
.hs-money-figs { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px 24px; }
.hs-money-fig { min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.hs-money-fig + .hs-money-fig { border-left: 1px solid var(--border); padding-left: 24px; }
.hs-money-label { font-size: 11px; font-weight: 600; text-transform: uppercase;
  letter-spacing: 0.07em; color: var(--text-muted); }
.hs-money-value { font-size: 26px; font-weight: 600; line-height: 1.1;
  letter-spacing: -0.02em; color: var(--text-primary);
  font-variant-numeric: tabular-nums; }
@media (max-width: 640px) {
    .hs-greeting { font-size: 23px; }
  .hs-decision { gap: 10px; }
  .hs-decision .hs-action { flex: 1 1 100% !important; min-width: 0; text-align: center; }
  .hs-money-figs { gap: 12px; }
  .hs-money-fig + .hs-money-fig { padding-left: 12px; }
  .hs-money-value { font-size: 20px; }
}
`;

// Shared inline styles (tokens only).
export const linkBtn: React.CSSProperties = {
  background: "none",
  border: "none",
  padding: "6px 0",
  minHeight: 44,
  display: "inline-flex",
  alignItems: "center",
  color: "var(--text-primary)",
  fontFamily: "var(--font-sans)",
  fontSize: 13,
  fontWeight: 600,
  cursor: "pointer",
  textDecoration: "none",
  textAlign: "left",
};

export const cardTitle: React.CSSProperties = {
  margin: "0 0 16px",
  fontSize: 15,
  fontWeight: 650,
  lineHeight: 1.35,
  letterSpacing: "-0.01em",
  color: "var(--text-primary)",
  fontFamily: "var(--font-sans)",
};

export const metaLabel: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 500,
  textTransform: "uppercase",
  letterSpacing: "0.06em",
  color: "var(--text-muted)",
};

export const bodyText: React.CSSProperties = {
  fontSize: 13,
  lineHeight: 1.6,
  color: "var(--text-primary)",
  margin: 0,
};

export const mutedLine: React.CSSProperties = {
  fontSize: 12,
  lineHeight: 1.6,
  color: "var(--text-muted)",
  margin: 0,
};

export function actionBtn(primary: boolean): React.CSSProperties {
  return {
    flex: "0 0 auto",
    minHeight: 44,
    padding: "10px 16px",
    borderRadius: 10,
    border: primary ? "1px solid var(--surface-brand)" : "1px solid var(--border)",
    background: primary ? "var(--surface-brand)" : "var(--surface-card)",
    color: primary ? "var(--surface-page)" : "var(--text-primary)",
    fontFamily: "var(--font-sans)",
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
    whiteSpace: "nowrap",
  };
}

// ---------------------------------------------------------------- types
export type NeedItem = {
  kind: "approval" | "token" | "ticket" | "invoice" | "setup" | "task";
  id: string;
  title: string;
  clientName: string;
  context: string;
  statusWord: string;
  pillClass: string;
  actionLabel: string;
  section: Section;
  // Rank per FIRST-SCREEN-UX §2.1. Within a rank, oldest first.
  rank: number;
  age: number;
  // Run 16 U2 decision-card fields. kicker = "group · Owner: X" line;
  // clientId/memberId make the action open the exact record instead of
  // a generic section door. Absent = section navigation.
  kicker?: string;
  kickerTone?: "setup" | "p1" | "neutral";
  clientId?: string;
  memberId?: string;
  /** Exact record id inside `section` for deep-linking (approval /
   *  ticket / invoice / integration id as string). Absent for setup
   *  programmes, which honestly land on their section/client. */
  objectId?: string;
};

// Parse a seed due string "2026-12-07 18:00 IST" to epoch ms (IST is
// UTC+05:30). Same derivation as TicketsSection.parseIstDue (AT-18) —
// one rule, two call sites; the home must never disagree with Tickets
// on breach state. Returns NaN when the string does not match the seed
// format — callers fall back to the seed flag only.
export function parseIstDue(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}) IST$/.exec(s);
  if (!m) return Number.NaN;
  const [, y, mo, d, h, mi] = m;
  return Date.UTC(+y, +mo - 1, +d, +h - 5, +mi - 30);
}

// F-318 — breach is DERIVED at render from the due time against the wall
// clock, never trusted from the static seed flag alone for open tickets.
// A resolved ticket keeps the seed flag: it breached and was resolved
// late, which is a recorded fact, not a live state.
export function isBreachedOpen(t: Ticket, now: number): boolean {
  if (t.status === "resolved") return false;
  const dueMs = parseIstDue(t.slaDue);
  return t.slaBreached || (!Number.isNaN(dueMs) && now > dueMs);
}

// Build the Needs-you-now queue for a scoped client set.
// Queue order (UX §2.1/§2.2): overdue invoices / breached open tickets,
// then the OLDEST waiting approval over 24h only, then expiring tokens and
// high-priority tickets due today, then the remaining stale approvals
// (oldest first), then 9-24h approvals. Cap 3. Overflow counts only the
// unshown waiting approvals over 24h ("1 more approval waiting").
export function buildNeeds(args: {
  clientIds: Set<string> | null; // null = all clients
  invoices: Invoice[];
  approvals: Approval[];
  tickets: Ticket[];
  integrations: Integration[];
  includeTokens: boolean;
  includeMoney: boolean;
  includeTickets: boolean;
  // Wall-clock ms at render — breach is derived from it (F-318), never
  // from the static slaBreached flag alone.
  now: number;
  // IST calendar day from the SAME clock reading (homeClock) — the
  // due-today test must never use a second, frozen date.
  todayIst: string;
}): { rows: NeedItem[]; allRows: NeedItem[]; total: number; overflowApprovals: number } {
  const inScope = (id: string) => args.clientIds === null || args.clientIds.has(id);
  const queue: NeedItem[] = [];

  if (args.includeMoney) {
    for (const inv of args.invoices.filter((i) => i.status === "overdue" && inScope(i.clientId))) {
      queue.push({
        kind: "invoice",
        id: inv.id,
        title: isFixtureInvoiceDescription(inv.description)
          ? "Overdue demo fixture invoice"
          : `Overdue invoice — ${inv.description}`,
        clientName: inv.clientName,
        context: isFixtureInvoiceDescription(inv.description)
          ? `Due ${inv.dueDate} — ${inr(inv.total)} shown · not an amount owed`
          : `Due ${inv.dueDate} — ${inr(inv.total)} unpaid`,
        statusWord: "Overdue",
        pillClass: urgencyPillClass,
        actionLabel: `Review ${inv.clientName} invoice`,
        section: "finance",
        objectId: inv.id,
        rank: 1,
        age: 0,
      });
    }
  }
  if (args.includeTickets) {
    // F-318 — breach derived at render (isBreachedOpen), same rule as
    // TicketsSection: TCK-101 (due 2026-12-07 18:00 IST, seed flag false)
    // is breached-open here exactly as it is there.
    for (const t of args.tickets.filter(
      (x) => isBreachedOpen(x, args.now) && inScope(x.clientId),
    )) {
      queue.push({
        kind: "ticket",
        id: t.id,
        title: t.title,
        clientName: t.clientName,
        context: `SLA breached — due ${t.slaDue}`,
        statusWord: "Overdue",
        pillClass: urgencyPillClass,
        actionLabel: `Open ${t.clientName} ticket`,
        section: "tickets",
        objectId: t.id,
        rank: 1,
        age: 0,
      });
    }
  }

  const waiting = args.approvals
    .filter((a) => a.status === "waiting" && inScope(a.clientId))
    .sort((a, b) => b.waitingHours - a.waitingHours);
  const stale = waiting.filter((a) => a.waitingHours > 24);
  const fresh = waiting.filter((a) => a.waitingHours <= 24);
  if (stale.length > 0) {
    const a = stale[0];
    queue.push({
      kind: "approval",
      id: a.id,
      title: a.title,
      clientName: a.clientName,
      context: `Waiting ${a.waitingHours}h — ${a.fileName} v${a.version}`,
      statusWord: `Waiting ${a.waitingHours}h`,
      pillClass: "pill pill-neutral",
      actionLabel: `Review ${a.clientName} approval`,
      section: "approvals",
      objectId: a.id,
      rank: 2,
      age: a.waitingHours,
    });
  }

  if (args.includeTokens) {
    // Setup attention only: no expiry/reconnect claim — connections are
    // not set up yet, so the honest verb is Review setup.
    for (const ig of args.integrations.filter(
      (i) => i.setupState === "Action needed" && (i.clientId === null || inScope(i.clientId)),
    )) {
      queue.push({
        kind: "token",
        id: `setup-${ig.id}`,
        title: `${ig.platform} setup — ${ig.client}`,
        clientName: ig.client,
        context: ig.note || "Nothing is connected yet.",
        statusWord: "Action needed",
        pillClass: "pill pill-amber",
        actionLabel: `Review ${ig.client} setup`,
        section: "integrations",
        objectId: String(ig.id),
        rank: 3,
        age: 0,
      });
    }
  }
  if (args.includeTickets) {
    for (const t of args.tickets.filter(
      (x) =>
        x.priority === "high" &&
        x.status !== "resolved" &&
        !isBreachedOpen(x, args.now) &&
        x.slaDue.startsWith(args.todayIst) &&
        inScope(x.clientId),
    )) {
      queue.push({
        kind: "ticket",
        id: t.id,
        title: t.title,
        clientName: t.clientName,
        context: `Due ${t.slaDue} — high priority`,
        statusWord: "Due today",
        pillClass: "pill pill-amber",
        actionLabel: `Open ${t.clientName} ticket`,
        section: "tickets",
        objectId: t.id,
        rank: 3,
        age: 0,
      });
    }
  }
  // Remaining stale approvals, then 9-24h approvals — fill only.
  for (const a of [...stale.slice(1), ...fresh]) {
    queue.push({
      kind: "approval",
      id: a.id,
      title: a.title,
      clientName: a.clientName,
      context: `Waiting ${a.waitingHours}h — ${a.fileName} v${a.version}`,
      statusWord: `Waiting ${a.waitingHours}h`,
      pillClass: "pill pill-neutral",
      actionLabel: `Review ${a.clientName} approval`,
      section: "approvals",
      objectId: a.id,
      rank: 4,
      age: a.waitingHours,
    });
  }

  queue.sort((a, b) => a.rank - b.rank || b.age - a.age);
  const rows = queue.slice(0, 3);
  const shownIds = new Set(rows.map((r) => r.id));
  // Overflow: unshown waiting approvals over 24h only (UX §2.2 worked
  // example — younger waiting approvals are the same decision repeated).
  const overflowApprovals = stale.filter((a) => !shownIds.has(a.id)).length;
  // Run 15 queue-truncation visibility: the cap stays 3, but it is no
  // longer silent — total/allRows let Home render "Showing 3 of N" and
  // expand to the full ranked queue in place.
  return { rows, allRows: queue, total: queue.length, overflowApprovals };
}

// ---------------------------------------------------------------- component

// ---------------------------------------------------------------- Run16 W2
// ONE ranked-decision queue, shared by Home ("Needs you now") and the
// shell bell/inbox. Before W2 the shell grouped setup into a single
// inbox item (badge 1) while SA Home ranked 3 decisions — two counts
// for one queue (fix-u2 residual; audits 16 §2.7 / 18 §5.2: badge =
// decision count, inbox = same queue, never a second list). Both
// surfaces now call this builder with the same loaded records, so the
// badge, the inbox rows and the Home cards cannot drift apart.
// Setup programmes ARE decisions (fix-u2): while setup is the work,
// the queue is never empty. Client queue = true client decisions only
// (own unpaid invoices); agency-owned state never counts for them.
export function buildRankedDecisions(args: {
  role: Role;
  clients: Client[];
  invoices: Invoice[];
  tasks: Task[];
  approvals: Approval[];
  tickets: Ticket[];
  teamMembers: TeamMember[];
  integrations: Integration[];
  teamMemberId: string;
  /** DEMO_IDS.accountManagerId from the shell — passed in so this
   *  module never imports the shell (import cycle). */
  accountManagerId: string;
  nowMs: number;
  todayIst: string;
}): NeedItem[] {
  const { role, clients, teamMembers, nowMs, todayIst } = args;
  const rosterIds = new Set(clients.map((c) => c.id));
  const rosterInvoices = args.invoices.filter((i) => rosterIds.has(i.clientId));
  const scopedApprovals = args.approvals.filter((a) => rosterIds.has(a.clientId));
  const scopedTickets = args.tickets.filter((t) => rosterIds.has(t.clientId));
  const scopedTasks = args.tasks.filter((t) => rosterIds.has(t.clientId));
  const scopedIntegrations = args.integrations.filter(
    (i) => i.clientId === null || rosterIds.has(i.clientId),
  );
  const setupClients = clients.filter(isSetupPending);
  const setupAttention = scopedIntegrations.filter(
    (i) => i.setupState === "Action needed",
  );
  const connectionPending = scopedIntegrations.filter(
    (i) => i.setupState === "Setup pending",
  );
  const am = teamMembers.find((m) => m.id === args.accountManagerId);
  const amClientIds = new Set(
    (am?.clients ?? []).filter((id) => rosterIds.has(id)),
  );
  const amClients = clients.filter((c) => amClientIds.has(c.id));
  const amSetupClients = amClients.filter(isSetupPending);

  const setupDecision = (
    list: Client[],
    owner: string,
    rank: number,
  ): NeedItem | null => {
    const first = list[0];
    if (!first) return null;
    const then = list.slice(1, 3).map((c) => c.name);
    return {
      kind: "setup",
      id: `setup-clients-${first.id}`,
      title:
        list.length > 1
          ? `Confirm client setup, starting with ${first.name}`
          : `Confirm ${first.name} setup`,
      clientName: "",
      context: `${nextStepForClient(first)}.${
        then.length ? ` Then ${then.join(" and ")}.` : ""
      }`,
      statusWord: "Setup",
      pillClass: "pill pill-amber",
      actionLabel: `Review ${first.name} setup`,
      section: "clients",
      rank,
      age: 0,
      kicker: `Client setup · Owner: ${owner}`,
      kickerTone: "setup",
      clientId: first.id,
    };
  };

  if (role === "super_admin" || role === "admin" || role === "account_manager") {
    const decisions: NeedItem[] = [
      ...buildNeeds({
        clientIds: role === "account_manager" ? amClientIds : null,
        invoices: rosterInvoices,
        approvals: scopedApprovals,
        tickets: scopedTickets,
        integrations: scopedIntegrations,
        includeTokens: role === "super_admin",
        includeMoney: role !== "admin",
        includeTickets: true,
        now: nowMs,
        todayIst,
      }).allRows,
    ];
    if (role === "super_admin") {
      const sd = setupDecision(setupClients, "Founder", 3.5);
      if (sd) decisions.push(sd);
      if (rosterInvoices.length === 0) {
        decisions.push({
          kind: "setup",
          id: "setup-finance",
          title: "Finance is not set up",
          clientName: "",
          context:
            "No retainers or invoices added yet — figures appear only after real ones exist.",
          statusWord: "Setup",
          pillClass: "pill pill-amber",
          actionLabel: "Review finance setup",
          section: "finance",
          rank: 3.6,
          age: 0,
          kicker: "Money · Owner: Founder",
          kickerTone: "setup",
        });
      }
      if (connectionPending.length > 0 && setupAttention.length === 0) {
        const agencyRows = connectionPending.filter(
          (i) => i.clientId === null,
        ).length;
        const clientRows = connectionPending.length - agencyRows;
        decisions.push({
          kind: "setup",
          id: "setup-connections",
          title: "Nothing is connected yet",
          clientName: "",
          context: `${agencyRows ? "Agency" : ""}${
            agencyRows && clientRows ? " + " : ""
          }${
            clientRows
              ? `${clientRows} client workspace${clientRows === 1 ? "" : "s"}`
              : ""
          } await confirmation.`,
          statusWord: "Setup",
          pillClass: "pill pill-amber",
          // Run24 #9: landing is the exact first pending row, so the
          // label names that workspace instead of a generic door.
          actionLabel: `Review ${connectionPending[0].platform} — ${connectionPending[0].client} setup`,
          section: "integrations",
          objectId: String(connectionPending[0].id),
          rank: 3.7,
          age: 0,
          kicker: "Connections · Owner: Super Admin",
          kickerTone: "setup",
        });
      }
    } else if (role === "admin") {
      const sd = setupDecision(setupClients, "not assigned yet", 5);
      if (sd) decisions.push(sd);
    } else if (amClients.length === 0) {
      decisions.push({
        kind: "setup",
        id: "setup-am-assignment",
        title: "Your client assignments are not set up yet",
        clientName: "",
        context:
          "The Super Admin assigns clients. Once assigned, each client's status, next step and approvals will appear here.",
        statusWord: "Waiting",
        pillClass: "pill pill-amber",
        // Run24 #9: opens the exact AM member view (memberId below).
        actionLabel: am ? `Check ${am.name} assignments` : "Check team assignments",
        section: "team",
        rank: 1,
        age: 0,
        kicker: "Assignment · Owner: Super Admin",
        kickerTone: "setup",
        memberId: am?.id,
      });
    } else {
      const sd = setupDecision(amSetupClients, "you", 3.5);
      if (sd) decisions.push(sd);
    }
    decisions.sort((a, b) => a.rank - b.rank || b.age - a.age);
    return decisions;
  }

  if (role === "client") {
    // True client decisions only: own unpaid invoices. Approvals and
    // tickets carry no client-decision field, so they stay agency-owned
    // state — never presented as the client's job (run16/19 §2.3).
    const ownClientId = ownClientOf(clients)?.id ?? DEMO_CLIENT_ID;
    const monthName = monthNameFor(nowMs);
    return rosterInvoices
      .filter((i) => i.clientId === ownClientId && i.status !== "paid")
      .sort((a, b) =>
        a.status === b.status
          ? a.dueDate.localeCompare(b.dueDate)
          : a.status === "overdue"
            ? -1
            : 1,
      )
      .map((inv) => ({
        kind: "invoice" as const,
        id: inv.id,
        title: `Your ${monthName} invoice is ${
          inv.status === "overdue" ? "overdue" : "unpaid"
        }`,
        clientName: "",
        context: `${inr(inv.total)} · due ${inv.dueDate}`,
        statusWord: inv.status === "overdue" ? "Overdue" : "Unpaid",
        pillClass:
          inv.status === "overdue" ? urgencyPillClass : "pill pill-amber",
        actionLabel: "View invoice",
        section: "finance" as Section,
        objectId: inv.id,
        rank: inv.status === "overdue" ? 1 : 2,
        age: 0,
        kicker: `Invoice · due ${inv.dueDate}`,
        kickerTone:
          inv.status === "overdue" && !DEMO_SEED_ACTIVE ? ("p1" as const) : ("neutral" as const),
      }));
  }

  // Team: due/overdue assigned tasks only; no member picked = no queue
  // (the picker is the surface, never a default person — F-280).
  const member = teamMembers.find((m) => m.id === args.teamMemberId);
  if (!member) return [];
  const craft = craftProfileFor(member.role);
  // Run18 support persona: the support specialist's own assigned tickets
  // (breached or due today) rank with their tasks — own queue only.
  const supportTickets = /support/i.test(member.role)
    ? scopedTickets
        .filter((t) => t.assignee === member.name && t.status !== "resolved" && t.slaDue <= todayIst)
        .map((t) => ({
          kind: "ticket" as const,
          id: t.id,
          title: t.title,
          clientName: t.clientName,
          context: t.slaDue < todayIst ? `SLA breached — due ${t.slaDue}` : `Due today — ${t.slaDue}`,
          statusWord: t.slaDue < todayIst ? "Overdue" : "Due today",
          pillClass: t.slaDue < todayIst ? urgencyPillClass : "pill pill-amber",
          actionLabel: `Open ${t.clientName} ticket`,
          section: "tickets" as Section,
          objectId: t.id,
          rank: 1,
          age: 0,
          kicker: `${craft.label} · Owner: you`,
          kickerTone: (t.slaDue < todayIst && !DEMO_SEED_ACTIVE ? "p1" : "setup") as "p1" | "setup",
        }))
    : [];
  return [...supportTickets, ...scopedTasks
    .filter((t) => t.assignee === member.name && t.status !== "done")
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .filter((t) => t.dueDate <= todayIst)
    .map((t) => ({
      kind: "task" as const,
      id: t.id,
      title: t.title,
      clientName: t.clientName,
      context:
        t.dueDate < todayIst
          ? `Overdue — due ${t.dueDate}`
          : `Due today — ${t.dueDate}`,
      statusWord: t.dueDate < todayIst ? "Overdue" : "Due today",
      pillClass:
        t.dueDate < todayIst ? urgencyPillClass : "pill pill-amber",
      // Run24 #10: exact ?task= landing (objectId below); label names
      // the client, card title names the task itself.
      actionLabel: `Open ${t.clientName} task`,
      section: "team" as Section,
      objectId: t.id,
      rank: 1,
      age: 0,
      kicker: `${craft.label} · Owner: you`,
      kickerTone:
        t.dueDate < todayIst && !DEMO_SEED_ACTIVE ? ("p1" as const) : ("setup" as const),
    }))];
}
