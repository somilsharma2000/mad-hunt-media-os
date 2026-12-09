// Mad Hunt Media OS — evidenced client roster and setup-pending workspace data.
//
// Roster evidence (Run 14, 2026-12-08):
// - CloudSetu, Sina, Gudha Gems, Ananta Diagnostics, PROPIL and
//   Roop by Manisha: logo assets under madhunt.skilluplemon.com/brands/.
// - SkillUpLemon: Mad Hunt Media website SEO case study / house client.
// - TR Health Club and Vaanijyam: Mad Hunt Media social case-study/work
//   evidence. Their website logo presence was NOT independently
//   rendered-verified, so this file must not claim website-logo evidence
//   for either client.
//
// The roster itself invents no money, tasks, approvals, tickets, contacts
// or operating metrics for these real names. A labelled demo overlay
// (lib/demo-seed.ts) is wired into the operational exports below ONLY
// while no real API is configured; every demo record carries
// demo.dataOrigin === 'demo_seed' and must render with a visible
// "Demo data" marker. Unknown commercial/contact/service details stay
// explicitly unset until setup supplies them. Sina stays greyed
// setup-pending with no demo story (identity unverified).

import type * as DemoSeedModule from "./demo-seed";

// --- Real-build demo exclusion (R38-A) ---
// A real build sets BOTH AGENCY_OS_REAL_BUILD=true (server/guard env,
// the convention guard-demo.mjs + duplicate-truth strict already use)
// AND NEXT_PUBLIC_AGENCY_OS_REAL_BUILD=true (inlined into the client
// bundle at build time, so seedOn below constant-folds to false).
// demo-seed is loaded ONLY via the seedOn-guarded require at the
// wiring site below, never a static import: a static import was
// proven (R38-A, Turbopack) to ship the demo pack in the client
// bundle even with the flag on, while the guarded require is
// excluded from a real-build artifact (proof:
// scripts/r26-prod-build-guard.mjs on the built .next). Setting only
// one flag would split server/client truth (hydration mismatch, demo
// rows in one bundle), so a mismatched pair fails closed at module
// load on the server, where both values are visible. Preview
// (neither set) keeps the labelled demo seed exactly as before.
export const AGENCY_OS_REAL_BUILD = process.env.NEXT_PUBLIC_AGENCY_OS_REAL_BUILD === "true";
if (typeof window === "undefined" && (process.env.AGENCY_OS_REAL_BUILD === "true") !== AGENCY_OS_REAL_BUILD) {
  throw new Error("AGENCY_OS_REAL_BUILD and NEXT_PUBLIC_AGENCY_OS_REAL_BUILD must both be \"true\" for a real build (or both unset for the labelled demo preview); refusing to start with split server/client demo truth.");
}

// --- Demo-seed labelling (04-SEED-ARCHITECTURE §4.1/§5) ---
// Optional-only extensions: absent `demo` = real/roster record. The demo
// overlay in lib/demo-seed.ts IS wired into the operational exports
// below (run16/24), behind the API-off guard: a configured
// NEXT_PUBLIC_API_BASE_URL turns the seed fully off so demo rows never
// mix with real API reads. demo-seed.ts imports types only from this
// file, so there is no runtime import cycle.
export type DemoMeta = {
  dataOrigin: 'demo_seed';
  demoPackVersion: string;
  assumptionNote: string;
  researchRef?: string | null;
};
export type DemoPayment = {
  id: string;
  invoiceId: string;
  amount: number;
  method: 'upi' | 'bank_transfer' | 'card' | 'manual';
  status: 'captured' | 'failed' | 'refunded';
  capturedAt: string | null;
  providerRef: string; // always demo-pay-… , never a real transaction id
  demo: DemoMeta;
};
export type DemoGstSplit = {
  cgst: number;
  sgst: number;
  igst: number;
  ratePct: 18;
  placeOfSupply: string; // demo assumption, labelled as such
};

export type Client = {
  id: string;
  name: string;
  niche: string;
  contactName: string;
  gstin: string;
  phone: string;
  email: string;
  retainerBase: number | null;
  retainerTax: number | null;
  retainerTotal: number | null;
  status: 'active' | 'paused' | 'setup_pending';
  relationship: string;
  evidence: string;
  services: string[];
  setupStatus: 'setup_pending';
  setupNotes: string;
  demo?: DemoMeta;
};

export type Invoice = {
  id: string;
  clientId: string;
  clientName: string;
  description: string;
  base: number;
  tax: number;
  total: number;
  status: 'paid' | 'pending' | 'overdue';
  issuedDate: string; // YYYY-MM-DD — decemberTotals() keys off DEMO_MONTH_PREFIX
  dueDate: string;
  demo?: DemoMeta;
  gst?: DemoGstSplit;
  payments?: DemoPayment[];
  dunningStage?: 'none' | 'day0' | 'day3' | 'day7' | 'day14' | 'day30';
  reconciliation?: 'matched' | 'variance_flagged' | 'not_run';
};

export type Task = {
  id: string;
  title: string;
  clientId: string;
  clientName: string;
  assignee: string;
  assigneeRole: string;
  status: 'todo' | 'in_progress' | 'in_review' | 'done';
  dueDate: string;
  demo?: DemoMeta;
};

export type Approval = {
  id: string;
  title: string;
  fileName: string;
  version: number;
  clientId: string;
  clientName: string;
  maker: string;
  approver: string; // always different from maker — no self-approval
  status: 'waiting' | 'approved' | 'changes_requested';
  waitingHours: number;
  demo?: DemoMeta;
  versionLock?: { sha256Demo: string; lockedAt: string | null; supersededVersions: number[] };
};

export type Ticket = {
  id: string;
  title: string;
  clientId: string;
  clientName: string;
  raisedBy: string;
  /** Support assignee name (demo fixture only until real assignment exists). */
  assignee?: string;
  status: 'open' | 'in_progress' | 'resolved';
  priority: 'low' | 'medium' | 'high';
  slaDue: string;
  slaBreached: boolean;
  demo?: DemoMeta;
  slaPriority?: 'P1' | 'P2' | 'P3' | 'P4';
  firstResponseDue?: string;
  slaPausedReason?: string | null;
};

export type TeamMember = {
  id: string;
  name: string;
  role: string;
  clients: string[];
  demo?: DemoMeta;
};

export type IntegrationSetupState = 'Setup pending' | 'Action needed';

export type Integration = {
  id: number;
  platform: string;
  type: string;
  client: string;
  // null = agency-level row (not per-client).
  clientId: string | null;
  setupState: IntegrationSetupState;
  status: 'Setup pending';
  note: string;
  demo?: DemoMeta;
};

export type AuditEvent = {
  id: number;
  actor: string;
  action: string;
  detail: string;
  at: string;
  demo?: DemoMeta;
};

// Client-role workspace identity. SkillUpLemon is the evidenced house
// client with the website SEO case study; no operating data is attached.
export const DEMO_CLIENT_ID = 'skilluplemon' as const;

const logoRosterSetupNotes =
  'Setup pending — services, contact details, assignments and connections to be added.';
const socialEvidenceSetupNotes =
  'Setup pending — services, contact details, assignments and connections to be added.';

export const rosterClients: Client[] = [
  {
    id: 'cloudsetu',
    name: 'CloudSetu',
    niche: 'Not added yet',
    contactName: 'Not added yet',
    gstin: 'Not added yet',
    phone: 'Not added yet',
    email: 'Not added yet',
    retainerBase: null,
    retainerTax: null,
    retainerTotal: null,
    status: 'setup_pending',
    relationship: 'Website logo roster — placement to confirm',
    evidence: 'Logo asset under madhunt.skilluplemon.com/brands/',
    services: [],
    setupStatus: 'setup_pending',
    setupNotes: logoRosterSetupNotes,
  },
  {
    id: 'sina',
    name: 'Sina',
    niche: 'Not added yet',
    contactName: 'Not added yet',
    gstin: 'Not added yet',
    phone: 'Not added yet',
    email: 'Not added yet',
    retainerBase: null,
    retainerTax: null,
    retainerTotal: null,
    status: 'setup_pending',
    relationship: 'Website logo roster — placement to confirm',
    evidence: 'Logo asset under madhunt.skilluplemon.com/brands/; entity not independently verified',
    services: [],
    setupStatus: 'setup_pending',
    setupNotes: logoRosterSetupNotes,
  },
  {
    id: 'gudha-gems',
    name: 'Gudha Gems',
    niche: 'Not added yet',
    contactName: 'Not added yet',
    gstin: 'Not added yet',
    phone: 'Not added yet',
    email: 'Not added yet',
    retainerBase: null,
    retainerTax: null,
    retainerTotal: null,
    status: 'setup_pending',
    relationship: 'Website logo roster — placement to confirm',
    evidence: 'Logo asset under madhunt.skilluplemon.com/brands/',
    services: [],
    setupStatus: 'setup_pending',
    setupNotes: logoRosterSetupNotes,
  },
  {
    id: 'ananta-diagnostics',
    name: 'Ananta Diagnostics',
    niche: 'Not added yet',
    contactName: 'Not added yet',
    gstin: 'Not added yet',
    phone: 'Not added yet',
    email: 'Not added yet',
    retainerBase: null,
    retainerTax: null,
    retainerTotal: null,
    status: 'setup_pending',
    relationship: 'Website logo roster — placement to confirm',
    evidence: 'Logo asset under madhunt.skilluplemon.com/brands/',
    services: [],
    setupStatus: 'setup_pending',
    setupNotes: logoRosterSetupNotes,
  },
  {
    id: 'propil',
    name: 'PROPIL',
    niche: 'Not added yet',
    contactName: 'Not added yet',
    gstin: 'Not added yet',
    phone: 'Not added yet',
    email: 'Not added yet',
    retainerBase: null,
    retainerTax: null,
    retainerTotal: null,
    status: 'setup_pending',
    relationship: 'Website logo roster — placement to confirm',
    evidence: 'Logo asset under madhunt.skilluplemon.com/brands/',
    services: [],
    setupStatus: 'setup_pending',
    setupNotes: logoRosterSetupNotes,
  },
  {
    id: 'roop-by-manisha',
    name: 'Roop by Manisha',
    niche: 'Not added yet',
    contactName: 'Not added yet',
    gstin: 'Not added yet',
    phone: 'Not added yet',
    email: 'Not added yet',
    retainerBase: null,
    retainerTax: null,
    retainerTotal: null,
    status: 'setup_pending',
    relationship: 'Confirmed client — website logo + case study',
    evidence: 'Logo asset under madhunt.skilluplemon.com/brands/',
    services: [],
    setupStatus: 'setup_pending',
    setupNotes: logoRosterSetupNotes,
  },
  {
    id: 'skilluplemon',
    name: 'SkillUpLemon',
    niche: 'Education',
    contactName: 'Not added yet',
    gstin: 'Not added yet',
    phone: 'Not added yet',
    email: 'Not added yet',
    retainerBase: null,
    retainerTax: null,
    retainerTotal: null,
    status: 'setup_pending',
    relationship: 'House client',
    evidence: 'Mad Hunt Media website SEO case study; house client',
    services: ['SEO'],
    setupStatus: 'setup_pending',
    setupNotes:
      'Setup pending — contact details, assignments and connections to be added.',
  },
  {
    id: 'tr-health-club',
    name: 'TR Health Club',
    niche: 'Not added yet',
    contactName: 'Not added yet',
    gstin: 'Not added yet',
    phone: 'Not added yet',
    email: 'Not added yet',
    retainerBase: null,
    retainerTax: null,
    retainerTotal: null,
    status: 'setup_pending',
    relationship: 'Social case-study/work client',
    // Website logo presence is not independently rendered-verified.
    evidence:
      'Mad Hunt Media social case-study/work evidence; website logo presence not independently rendered-verified',
    services: [],
    setupStatus: 'setup_pending',
    setupNotes: socialEvidenceSetupNotes,
  },
  {
    id: 'vaanijyam',
    name: 'Vaanijyam',
    niche: 'Not added yet',
    contactName: 'Not added yet',
    gstin: 'Not added yet',
    phone: 'Not added yet',
    email: 'Not added yet',
    retainerBase: null,
    retainerTax: null,
    retainerTotal: null,
    status: 'setup_pending',
    relationship: 'Social case-study/work client',
    // Website logo presence is not independently rendered-verified.
    evidence:
      'Mad Hunt Media social case-study/work evidence; website logo presence not independently rendered-verified',
    services: [],
    setupStatus: 'setup_pending',
    setupNotes: socialEvidenceSetupNotes,
  },
];

// No real invoices, work, approvals or tickets exist for the evidenced
// roster. With the demo seed off (API configured) these stay empty —
// the honest state until real records are added. With the seed on, the
// wired exports below carry labelled demo rows instead.

// Existing workspace team roster. Client assignments are setup pending for
// every member, so clients is empty rather than guessed.
export const rosterTeam: TeamMember[] = [
  { id: 'priya', name: 'Priya', role: 'Account Manager', clients: [] },
  { id: 'arjun', name: 'Arjun', role: 'SEO', clients: [] },
  { id: 'meera', name: 'Meera', role: 'Graphic Designer', clients: [] },
  { id: 'dev', name: 'Dev', role: 'Shoot', clients: [] },
  { id: 'sana', name: 'Sana', role: 'Content', clients: [] },
  { id: 'nikhil', name: 'Nikhil', role: 'Paid Ads', clients: [] },
  { id: 'tara', name: 'Tara', role: 'Website', clients: [] },
  { id: 'kabir', name: 'Kabir', role: 'Branding', clients: [] },
];

// One generic workspace-setup row per roster client, plus one agency row.
// These rows do not imply that any named service or platform is connected;
// services and connections still have to be confirmed during setup.
export const baseIntegrations: Integration[] = [
  ...rosterClients.map((client, index) => ({
    id: index + 1,
    platform: 'Workspace setup',
    type: 'Workspace setup',
    client: client.name,
    clientId: client.id,
    setupState: 'Setup pending' as const,
    status: 'Setup pending' as const,
    note: 'Services and connections to be confirmed during setup; nothing is connected yet.',
  })),
  {
    id: rosterClients.length + 1,
    platform: 'Agency workspace setup',
    type: 'Workspace setup',
    client: 'Mad Hunt Media',
    clientId: null,
    setupState: 'Setup pending',
    status: 'Setup pending',
    note: 'Agency services and connections to be confirmed during setup; nothing is connected yet.',
  },
];

// Only the roster setup event is recorded. No operating activity is seeded.
export const baseAuditLog: AuditEvent[] = [
  {
    id: 1,
    actor: 'Mad Hunt Media OS',
    action: 'Client roster added',
    detail: 'Roster added: 6 website-logo brands, 1 house case study, 2 social-evidence brands; setup pending.',
    at: '2026-12-08',
  },
];

// Current workspace month (IST), computed at load — single month-prefix
// source for finance/home filters. Name retained for existing imports;
// value is no longer frozen to December 2026 (one-clock, F-347).
export const DEMO_MONTH_PREFIX = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit',
}).format(new Date()).slice(0, 7);

export function decemberTotals(): { billed: number; collected: number } {
  const december = invoices.filter((i) => i.issuedDate.startsWith(DEMO_MONTH_PREFIX));
  return {
    billed: december.reduce((s, i) => s + i.total, 0),
    collected: december.filter((i) => i.status === 'paid').reduce((s, i) => s + i.total, 0),
  };
}

// Report shape is retained for existing section workers. The only report is
// the SkillUpLemon SEO case study as claimed on the Mad Hunt Media website.
// It is not an independently verified or live-measured operating report.
export type ReportFigure = { label: string; value: string; source: string; asOf: string; target?: string | null; lastMonth?: string | null; status?: string | null };
export type ReportStatus = 'draft' | 'published';
export type ReportSection = { key: string; heading: string; body: string; source?: string | null; asOf?: string | null };
export type Report = {
  id: string;
  clientId: string;
  client: string;
  month: string;
  verdict: string;
  verdictBy: string;
  verdictDate: string;
  version: number;
  status: ReportStatus;
  publishedAt: string | null;
  publishedBy?: string | null;
  figures?: ReportFigure[] | null;
  sections?: ReportSection[] | null;
  demo?: DemoMeta;
};

const WEBSITE_CASE_STUDY_SOURCE = 'Mad Hunt Media website (case-study claim)';

export const baseReports: Report[] = [
  {
    id: 'skilluplemon-seo-journey',
    clientId: 'skilluplemon',
    client: 'SkillUpLemon',
    month: 'SEO journey',
    verdict:
      'Website case-study claim: SkillUpLemon moved from Page 3 to Page 1 in under 5 months, with 16+ keywords ranking #1 and a 62-position jump on a single keyword. These figures are Mad Hunt Media website claims, not independently verified or live-measured results in this workspace.',
    verdictBy: 'Mad Hunt Media website',
    // No verdict/publication date is stated in the evidence used here, so
    // no date is invented. publishedAt stays null for the same reason.
    verdictDate: '',
    version: 1,
    status: 'published',
    publishedAt: null,
    publishedBy: 'Mad Hunt Media website',
    figures: [
      {
        label: 'Search ranking movement',
        value: 'Page 3 to Page 1 in under 5 months',
        source: WEBSITE_CASE_STUDY_SOURCE,
        asOf: 'Date not stated',
        target: null,
        lastMonth: null,
        status: 'Website claim — not independently verified',
      },
      {
        label: 'Keywords ranking #1',
        value: '16+',
        source: WEBSITE_CASE_STUDY_SOURCE,
        asOf: 'Date not stated',
        target: null,
        lastMonth: null,
        status: 'Website claim — not independently verified',
      },
      {
        label: 'Single-keyword movement',
        value: '62-position jump',
        source: WEBSITE_CASE_STUDY_SOURCE,
        asOf: 'Date not stated',
        target: null,
        lastMonth: null,
        status: 'Website claim — not independently verified',
      },
      {
        label: 'Course-category rankings',
        value: 'Top 3 across 5+ categories',
        source: WEBSITE_CASE_STUDY_SOURCE,
        asOf: 'Date not stated',
        target: null,
        lastMonth: null,
        status: 'Website claim — not independently verified',
      },
      {
        label: 'AI Overview appearances',
        value: 'Multiple keywords',
        source: WEBSITE_CASE_STUDY_SOURCE,
        asOf: 'Date not stated',
        target: null,
        lastMonth: null,
        status: 'Website claim — not independently verified',
      },
    ],
    sections: [
      {
        key: 'case_study',
        heading: 'Website case study',
        body: 'The Mad Hunt Media website presents SkillUpLemon as an SEO case study and claims Page 3 to Page 1 movement in under 5 months, 16+ keywords ranking #1, a 62-position jump on a single keyword, Top 3 rankings across 5+ course categories, and multiple keywords appearing in AI Overview.',
        source: WEBSITE_CASE_STUDY_SOURCE,
        asOf: 'Date not stated',
      },
      {
        key: 'source_limits',
        heading: 'Source and limits',
        body: 'These are website case-study claims. They are not independently verified, live-measured, or connected to an analytics or rank-tracking source in this workspace.',
        source: WEBSITE_CASE_STUDY_SOURCE,
        asOf: 'Date not stated',
      },
    ],
  },
];

// --- Demo seed wiring (run16/24 step 2) ---
// API-off guard mirrors lib/api/client.ts trimming: any non-empty
// NEXT_PUBLIC_API_BASE_URL (after trim) turns the demo seed fully off,
// so demo rows never appear alongside real API reads. R38-A: a real
// build (AGENCY_OS_REAL_BUILD) also turns it fully off at compile
// time, regardless of API configuration. Exact form verified by
// scripts/r26-duplicate-truth.mjs.
const seedOn = !AGENCY_OS_REAL_BUILD && !process.env.NEXT_PUBLIC_API_BASE_URL?.trim();
// eslint-disable-next-line @typescript-eslint/no-require-imports -- guarded require is the real-build exclusion mechanism (see header); a static import ships the demo pack in real builds.
const demoSeed: typeof DemoSeedModule | null = seedOn ? require("./demo-seed") : null;
const pack = demoSeed ? demoSeed.buildDemoSeed(rosterClients, rosterTeam, new Date()) : null;

/** True when the operational exports below carry labelled demo rows.
 * Surfaces rendering totals/counts derived from them must show a
 * visible "Demo data" marker while this is true. */
export const DEMO_SEED_ACTIVE = seedOn;

/** R31-B fake-urgency rule (R30-E Devil S2): true red is reserved for
 *  REAL urgency/destructive states. While the demo seed is showing,
 *  overdue/SLA/setup items are demo theatre, so they render calm
 *  amber — red spent on fake urgency trains users to ignore real red.
 *  DEMO_SEED_ACTIVE is already false whenever an API is configured,
 *  so real data gets real red back automatically. */
export const urgencyText = DEMO_SEED_ACTIVE ? "var(--warning)" : "var(--danger)";
export const urgencyTint = DEMO_SEED_ACTIVE
  ? "var(--warning-tint)"
  : "var(--danger-tint)";
export const urgencyPillClass = DEMO_SEED_ACTIVE
  ? "pill pill-amber"
  : "pill pill-overdue";
/** Demo pack version when the labelled preview seed is showing;
 *  "none" in a real build / API-configured build (no demo pack). */
export const DEMO_PACK_VERSION = demoSeed?.DEMO_PACK_VERSION ?? "none";

/** True for a demo-seed record (visible "Demo data" marker required).
 *  Always false in a real build, where no demo record can exist. */
export function isDemoRecord(record: { demo?: DemoMeta } | null | undefined): boolean {
  return !AGENCY_OS_REAL_BUILD && record?.demo?.dataOrigin === 'demo_seed';
}

export const clients: Client[] = pack ? pack.clients : rosterClients;
export const invoices: Invoice[] = pack ? pack.invoices : [];
export const tasks: Task[] = pack ? pack.tasks : [];
export const approvals: Approval[] = pack ? pack.approvals : [];
export const tickets: Ticket[] = pack ? pack.tickets : [];
export const teamMembers: TeamMember[] = pack ? pack.teamMembers : rosterTeam;
export const integrations: Integration[] = pack ? pack.integrations : baseIntegrations;
export const auditLog: AuditEvent[] = pack ? [...baseAuditLog, ...pack.auditLog] : baseAuditLog;
export const reports: Report[] = pack ? [...baseReports, ...pack.reports] : baseReports;

// Seed-only surfaces: exported but unrendered until sections exist and
// renderer-side recipient/assignment filtering is proven (run16/24
// blocker 9). demoProfiles must not be rendered as client identity —
// it retains Sina's unverified logo-wall ref, which stays unrendered.
export const demoProjects = pack?.projects ?? [];
export const demoNotifications = pack?.notifications ?? [];
export const demoTimeline = pack?.timeline ?? [];
export const demoHealth = pack?.health ?? [];
export const demoNextDeliverables = pack?.nextDeliverables ?? [];
export const demoProfiles = pack?.profiles ?? [];

// Aggregate money and counts, computed from the wired records above.
// While DEMO_SEED_ACTIVE these totals sum demo rows and MUST render
// with a visible demo marker (chip policy, run16/24 step 3).
export const metrics = {
  billedTotal: invoices.reduce((s, i) => s + i.total, 0),
  collectedTotal: invoices.filter((i) => i.status === 'paid').reduce((s, i) => s + i.total, 0),
  outstandingTotal: invoices.filter((i) => i.status !== 'paid').reduce((s, i) => s + i.total, 0),
  overdueCount: invoices.filter((i) => i.status === 'overdue').length,
  pendingApprovals: approvals.filter((a) => a.status === 'waiting').length,
  openTickets: tickets.filter((t) => t.status !== 'resolved').length,
  activeClients: clients.filter((c) => c.status === 'active').length,
  setupPendingClients: clients.filter((c) => c.status === 'setup_pending').length,
};

// Publish-gate support, derived from the report itself. A website case
// study is not an Account Manager sign-off, so amSignoff requires an
// explicit Account Manager attribution rather than any verdictBy value.
export type ReportPublishGate = {
  verdictSigned: boolean;
  badNews: boolean;
  targetsPresent: boolean;
  amSignoff: boolean;
  passes: boolean;
};

export function isPublishedReport(report: Pick<Report, 'status'>): boolean {
  return report.status === 'published';
}

export function reportPublishGate(report: Report): ReportPublishGate {
  const figures = report.figures ?? [];
  const verdictSigned = Boolean(report.verdict?.trim() && report.verdictBy?.trim());
  const badNews = Boolean(
    (report.sections ?? []).find((section) => section.key === 'not_working')?.body?.trim(),
  );
  const targetsPresent =
    figures.length > 0 && figures.every((figure) => Boolean(figure.target?.trim()));
  const amSignoff = /account manager/i.test(report.verdictBy ?? '');
  return {
    verdictSigned,
    badNews,
    targetsPresent,
    amSignoff,
    passes: verdictSigned && badNews && targetsPresent && amSignoff,
  };
}
