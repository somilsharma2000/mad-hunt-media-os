// demo-seed.ts — personalized DEMO overlay for the 9 evidenced roster clients.
//
// Every operational record here is fabricated for presentation. Nothing here
// is a client fact, a measured metric, or money owed. Public display facts
// (niche, website, verified handles, logo asset) come from research workers
// 1-3 (2026-12-09, research_notes/agency-os/demo-data/research-*.md);
// architecture: 04-SEED-ARCHITECTURE.md. Standalone module: NOT wired into
// data.ts exports yet (Run 16 owns shared files; wiring diff in
// 05-SEED-PACK.md). Pure function of (roster, team, anchor): no randomness,
// no clock reads inside.
import type {
  Approval, AuditEvent, Client, DemoMeta, DemoPayment, Integration,
  Invoice, Report, Task, TeamMember, Ticket,
} from "./data";

export type { DemoMeta, DemoPayment };

/** Master switch for the demo wiring in data.ts. ON only for the
 *  labelled SSO preview: a real build (AGENCY_OS_REAL_BUILD=true, with
 *  its NEXT_PUBLIC_ twin inlined into the client bundle at build time)
 *  forces it OFF, and data.ts never loads this module in that mode.
 *  data.ts additionally forces it off when a real API base URL is
 *  configured — demo rows and real reads never mix. The exact form of
 *  this declaration is verified by scripts/r26-duplicate-truth.mjs:
 *  any other form counts as runtime duplicate truth in every mode. */
export const DEMO_SEED_ENABLED = process.env.NEXT_PUBLIC_AGENCY_OS_REAL_BUILD !== "true" && process.env.AGENCY_OS_REAL_BUILD !== "true";
export const DEMO_PACK_VERSION = "demo-2026-12-09.4";

export type Demo<T> = T & { demo: DemoMeta };

export type ScenarioKind =
  | "healthy" | "approval_blocked" | "changes_loop" | "payment_overdue"
  | "ticket_sla_risk" | "report_draft" | "recon_variance"
  | "setup_heavy" | "house_full";

/** Mad Hunt verified service list only (website 6 + Instagram-bio 3). */
export const MAD_HUNT_SERVICES = [
  "Social Media Management", "Paid Ads (Meta+Google)", "Content Creation",
  "Shoot & Production", "Website Design", "Branding & Strategy",
  "SEO", "Podcast", "WhatsApp Automation",
] as const;

export type PublicRef = {
  kind: "website" | "instagram" | "threads" | "linkedin" | "youtube" | "logo";
  label: string; // handle or asset name, exactly as evidenced
  url: string | null;
  confidence: string; // research confidence, never upgraded here
};

export type DemoProfile = {
  clientId: string;
  nicheSlot: string;
  primaryServices: string[];
  scenario: ScenarioKind;
  amAssigned: boolean;
  // Only a confirmed client (Roop) carries a demo retainer figure. Every
  // other profile is null: logo-only/social-evidence brands get at most a
  // clearly demo-scale mechanics fixture invoice, never a retainer story;
  // the house brand and Sina get no invoice story at all.
  retainerDemoBase: number | null;
  storyCertainty: "confirmed_client" | "house_brand" | "logo_only"
    | "social_evidence" | "contested_social" | "identity_pending";
  identityState: "evidenced" | "identity_pending";
  evidenceLabel: string;
  researchRef: string;
  publicRefs: PublicRef[];
  projectName: string;
  taskTitles: string[];
  approvalTitle: string;
  ticketTitle: string;
  deliverableTitle: string;
  kpiSlots: { label: string; unit: string; benchmarkRef: string;
    demoValue: number; demoTarget: number; demoLastMonth: number }[];
};

// Personalisation slots filled from research 1-3. Sina: identity NOT
// verified — no candidate profile/logo/socials attached, greyed card only.
// Gudha Gems: no social handle found — none seeded. TR Health Club /
// Vaanijyam: social-evidence labels kept; no website invented for TR.
// SkillUpLemon: house brand; its SEO figures stay website claims in the
// pre-existing claim report, never copied into demo figures.
export const DEMO_PROFILES: DemoProfile[] = [
  {
    clientId: "cloudsetu", nicheSlot: "B2B cloud / data-centre infrastructure",
    primaryServices: ["Content Creation", "Paid Ads (Meta+Google)", "SEO"],
    scenario: "approval_blocked", amAssigned: false,
    storyCertainty: "logo_only",
    retainerDemoBase: null,
    identityState: "evidenced",
    evidenceLabel: "Website logo only — placement and relationship to confirm",
    researchRef: "research-1-cloudsetu-gudha-ananta.md#cloudsetu",
    publicRefs: [
      { kind: "website", label: "cloudsetu.com", url: "https://cloudsetu.com/", confidence: "verified own site" },
      { kind: "instagram", label: "@cloudsetu", url: "https://www.instagram.com/cloudsetu/", confidence: "posts verified, profile URL handle-derived" },
      { kind: "logo", label: "Mad Hunt logo wall asset", url: "https://madhunt.skilluplemon.com/brands/CS.jpeg", confidence: "verified asset, client status unknown" },
    ],
    projectName: "Partner-program lead engine (demo)",
    taskTitles: [
      "Draft data-centre explainer reel script (demo)",
      "Build white-label partner landing page copy (demo)",
      "Keyword map for GPU cloud intent pages (demo)",
      "Partner onboarding email sequence draft (demo)",
      "Monthly content calendar review (demo)",
    ],
    approvalTitle: "Explainer reel cut for approval (demo)",
    ticketTitle: "Landing page form check requested (demo)",
    deliverableTitle: "Partner explainer reel publish (demo)",
    kpiSlots: [
      { label: "Qualified partner leads", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 18, demoTarget: 24, demoLastMonth: 14 },
      { label: "Demo-call bookings", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 9, demoTarget: 12, demoLastMonth: 11 },
      { label: "Landing page conversion", unit: "percent", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 4.2, demoTarget: 5, demoLastMonth: 3.8 },
    ],
  },
  {
    clientId: "sina", nicheSlot: "Not added yet",
    primaryServices: [],
    scenario: "setup_heavy", amAssigned: false,
    storyCertainty: "identity_pending",
    retainerDemoBase: null,
    identityState: "identity_pending",
    evidenceLabel: "Identity pending — logo only, entity not independently verified; founder confirmation needed",
    researchRef: "research-2-sina-propil-roop.md#sina",
    publicRefs: [
      { kind: "logo", label: "Mad Hunt logo wall asset (identity unverified)", url: "https://madhunt.skilluplemon.com/brands/Sina.jpeg", confidence: "asset exists, entity unconfirmed" },
    ],
    projectName: "Identity confirmation pending (demo)",
    taskTitles: [], approvalTitle: "", ticketTitle: "", deliverableTitle: "",
    kpiSlots: [],
  },
  {
    clientId: "gudha-gems", nicheSlot: "Gems and jewellery — loose gemstones",
    primaryServices: ["Social Media Management", "Content Creation", "WhatsApp Automation"],
    scenario: "changes_loop", amAssigned: false,
    storyCertainty: "logo_only",
    retainerDemoBase: null,
    identityState: "evidenced",
    evidenceLabel: "Website logo only — placement and relationship to confirm; no social handle found",
    researchRef: "research-1-cloudsetu-gudha-ananta.md#gudha-gems",
    publicRefs: [
      { kind: "website", label: "gudhagems.com", url: "https://gudhagems.com/", confidence: "verified own site" },
      { kind: "logo", label: "Mad Hunt logo wall asset", url: "https://madhunt.skilluplemon.com/brands/GG.jpeg", confidence: "verified asset, client status unknown" },
    ],
    projectName: "Social launch and enquiry funnel (demo)",
    taskTitles: [
      "Stone close-up content shoot plan (demo)",
      "Certification explainer carousel draft (demo)",
      "Birthstone guide content outline (demo)",
      "Enquiry reply template draft (demo)",
      "Catalogue page cleanup checklist (demo)",
    ],
    approvalTitle: "Certification explainer carousel (demo)",
    ticketTitle: "Catalogue page image update requested (demo)",
    deliverableTitle: "Launch content set publish (demo)",
    kpiSlots: [
      { label: "Enquiries received", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 42, demoTarget: 50, demoLastMonth: 38 },
      { label: "Catalogue downloads", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 65, demoTarget: 60, demoLastMonth: 58 },
    ],
  },
  {
    clientId: "ananta-diagnostics", nicheSlot: "Healthcare — diagnostic centre",
    primaryServices: ["Social Media Management", "Paid Ads (Meta+Google)", "WhatsApp Automation"],
    scenario: "ticket_sla_risk", amAssigned: true,
    storyCertainty: "logo_only",
    retainerDemoBase: null,
    identityState: "evidenced",
    evidenceLabel: "Website logo only — placement and relationship to confirm",
    researchRef: "research-1-cloudsetu-gudha-ananta.md#ananta-diagnostics",
    publicRefs: [
      { kind: "website", label: "anantadiagnostics.com", url: "https://www.anantadiagnostics.com/", confidence: "verified own site" },
      { kind: "instagram", label: "@anantadiagnostics", url: "https://www.instagram.com/anantadiagnostics/", confidence: "posts verified, profile URL handle-derived" },
      { kind: "logo", label: "Mad Hunt logo wall asset", url: "https://madhunt.skilluplemon.com/brands/Ana.jpeg", confidence: "verified asset, client status unknown" },
    ],
    projectName: "Local booking enquiry growth (demo)",
    taskTitles: [
      "Service explainer content calendar (demo)",
      "Health-checkup package creative draft (demo)",
      "Home collection awareness post series (demo)",
      "Local search listing content review (demo)",
      "Festival health-day greeting set (demo)",
    ],
    approvalTitle: "Health-checkup creative set (demo)",
    ticketTitle: "Booking enquiry route not responding (demo)",
    deliverableTitle: "Service explainer series publish (demo)",
    kpiSlots: [
      { label: "Booking enquiries", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 120, demoTarget: 140, demoLastMonth: 132 },
      { label: "Direction requests", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 85, demoTarget: 80, demoLastMonth: 78 },
      { label: "Package enquiries", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 34, demoTarget: 45, demoLastMonth: 30 },
    ],
  },
  {
    clientId: "propil", nicheSlot: "Proptech — property verification",
    primaryServices: ["Social Media Management", "Content Creation", "Paid Ads (Meta+Google)"],
    scenario: "payment_overdue", amAssigned: true,
    storyCertainty: "logo_only",
    retainerDemoBase: null,
    identityState: "evidenced",
    evidenceLabel: "Website logo only — relationship and scope to confirm",
    researchRef: "research-2-sina-propil-roop.md#propil",
    publicRefs: [
      { kind: "website", label: "propertycibil.com", url: "https://www.propertycibil.com/", confidence: "verified own site" },
      { kind: "instagram", label: "@verify_with_propil", url: "https://www.instagram.com/verify_with_propil/", confidence: "linked from own site" },
      { kind: "linkedin", label: "propertycibil-com", url: "https://www.linkedin.com/company/propertycibil-com/", confidence: "linked from own site" },
      { kind: "logo", label: "Mad Hunt logo wall asset", url: "https://madhunt.skilluplemon.com/brands/Propil.jpeg", confidence: "verified asset, relationship unknown" },
    ],
    projectName: "Verify-before-you-buy education funnel (demo)",
    taskTitles: [
      "Score-band explainer reel script (demo)",
      "Myth versus fact carousel set (demo)",
      "NRI buyer guide content draft (demo)",
      "Score-check landing page copy (demo)",
      "Enquiry follow-up message templates (demo)",
    ],
    approvalTitle: "Myth versus fact carousel set (demo)",
    ticketTitle: "Landing page enquiry form check (demo)",
    deliverableTitle: "Education reel series publish (demo)",
    kpiSlots: [
      { label: "Content saves", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 36, demoTarget: 40, demoLastMonth: 32 },
      { label: "Profile to site clicks", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 42, demoTarget: 48, demoLastMonth: 38 },
      { label: "Verification enquiries", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark. Denominator: profile-to-site clicks demo figure above.", demoValue: 5, demoTarget: 7, demoLastMonth: 4 },
    ],
  },
  {
    clientId: "roop-by-manisha", nicheSlot: "Women's ethnic and Indo-western fashion",
    primaryServices: ["Social Media Management", "Content Creation", "Shoot & Production"],
    scenario: "healthy", amAssigned: true,
    storyCertainty: "confirmed_client",
    retainerDemoBase: 50000,
    identityState: "evidenced",
    evidenceLabel: "Confirmed client — Mad Hunt current-client case study post, Sep 2026; terms unknown",
    researchRef: "research-2-sina-propil-roop.md#roop-by-manisha",
    publicRefs: [
      { kind: "website", label: "roopbymanisha.in", url: "https://roopbymanisha.in/", confidence: "verified own site" },
      { kind: "instagram", label: "@roopbymanisha", url: "https://www.instagram.com/roopbymanisha/", confidence: "posts verified" },
      { kind: "logo", label: "Mad Hunt logo wall asset", url: "https://madhunt.skilluplemon.com/brands/Roop.jpeg", confidence: "verified asset" },
    ],
    projectName: "Festive collection content sprint (demo)",
    taskTitles: [
      "Festive shoot shot-list and schedule (demo)",
      "Styling versatility reel series (demo)",
      "Collection teaser carousel draft (demo)",
      "Custom-size enquiry reply templates (demo)",
      "Collection page content update (demo)",
    ],
    approvalTitle: "Festive collection teaser set (demo)",
    ticketTitle: "Collection page banner swap requested (demo)",
    deliverableTitle: "Festive teaser publish (demo)",
    kpiSlots: [
      { label: "Content saves and shares", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 480, demoTarget: 450, demoLastMonth: 420 },
      { label: "Profile visits", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 1250, demoTarget: 1500, demoLastMonth: 1180 },
      { label: "Direct message enquiries", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 56, demoTarget: 70, demoLastMonth: 61 },
    ],
  },
  {
    clientId: "skilluplemon", nicheSlot: "Education — AI digital marketing institute (house brand)",
    primaryServices: ["SEO"],
    scenario: "house_full", amAssigned: true,
    storyCertainty: "house_brand",
    retainerDemoBase: null,
    identityState: "evidenced",
    evidenceLabel: "House brand and education arm — internal house account, no external billing; SEO figures on the agency website are website claims, not verified results",
    researchRef: "research-3-skilluplemon-tr-vaanijyam.md#skilluplemon",
    publicRefs: [
      { kind: "website", label: "skilluplemon.com", url: "https://skilluplemon.com/", confidence: "verified own site" },
      { kind: "instagram", label: "@skilluplemon", url: "https://www.instagram.com/skilluplemon/", confidence: "indexed posts" },
      { kind: "threads", label: "@skilluplemon", url: "https://www.threads.com/@skilluplemon", confidence: "indexed post, house line" },
    ],
    projectName: "Course enquiry and content engine (demo)",
    taskTitles: [
      "SEO content calendar for course pages (demo)",
      "Masterclass promotion sprint plan (demo)",
      "Theory versus practice reel series (demo)",
      "Enquiry follow-up queue cleanup (demo)",
      "Locality page content refresh (demo)",
    ],
    approvalTitle: "Masterclass promotion creative set (demo)",
    ticketTitle: "Course page enquiry button check (demo)",
    deliverableTitle: "Masterclass promotion publish (demo)",
    kpiSlots: [
      { label: "Course enquiries", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 74, demoTarget: 90, demoLastMonth: 68 },
      { label: "Masterclass registrations", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 46, demoTarget: 40, demoLastMonth: 42 },
      { label: "Organic landing sessions", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 1850, demoTarget: 2200, demoLastMonth: 2010 },
    ],
  },
  {
    clientId: "tr-health-club", nicheSlot: "Premium gym and health club",
    primaryServices: ["Paid Ads (Meta+Google)"],
    scenario: "recon_variance", amAssigned: false,
    storyCertainty: "contested_social",
    retainerDemoBase: null,
    identityState: "evidenced",
    evidenceLabel: "Contested social-evidence only — @digitalfry.in also published a client case study for this brand (2026-07-25); Mad Hunt evidence is one October-recap Meta Ads mention, so scope, exclusivity and current status are unconfirmed; no official website found",
    researchRef: "research-3-skilluplemon-tr-vaanijyam.md#tr-health-club",
    publicRefs: [
      { kind: "instagram", label: "@trhealthclubjaipur", url: "https://www.instagram.com/trhealthclubjaipur/", confidence: "indexed posts" },
      { kind: "threads", label: "@trhealthclubjaipur", url: "https://www.threads.com/@trhealthclubjaipur", confidence: "indexed post" },
    ],
    projectName: "Contested-scope demo story — Meta Ads mention only, not full-service (demo)",
    taskTitles: [
      "Meta Ads campaign structure audit (demo)",
      "Membership offer ad set draft (demo)",
      "Audience targeting review for trial offer (demo)",
      "Lead form ad setup check (demo)",
      "Campaign budget pacing review (demo)",
    ],
    approvalTitle: "Meta Ads campaign set for approval (demo)",
    ticketTitle: "Ad account access confirmation (demo)",
    deliverableTitle: "Meta Ads campaign launch (demo)",
    kpiSlots: [
      { label: "Membership enquiries", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 63, demoTarget: 80, demoLastMonth: 58 },
      { label: "Trial bookings", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark. Denominator: membership enquiries demo figure above.", demoValue: 13, demoTarget: 16, demoLastMonth: 11 },
      { label: "Ad reach", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 18400, demoTarget: 20000, demoLastMonth: 16900 },
    ],
  },
  {
    clientId: "vaanijyam", nicheSlot: "Women's premium Indian ethnic wear",
    primaryServices: ["Social Media Management", "Content Creation", "Shoot & Production"],
    scenario: "report_draft", amAssigned: true,
    storyCertainty: "social_evidence",
    retainerDemoBase: null,
    identityState: "evidenced",
    evidenceLabel: "Social-evidence with managed-by bio line — scope and status to confirm",
    researchRef: "research-3-skilluplemon-tr-vaanijyam.md#vaanijyam",
    publicRefs: [
      { kind: "website", label: "vaanijyam.in", url: "https://www.vaanijyam.in/", confidence: "verified own site" },
      { kind: "instagram", label: "@vaanijyam", url: "https://www.instagram.com/vaanijyam", confidence: "linked from own site" },
      { kind: "youtube", label: "@thevaanijyam", url: "https://youtube.com/@thevaanijyam", confidence: "linked from own site footer" },
    ],
    projectName: "Festive collection content journey (demo)",
    taskTitles: [
      "Festive calendar content mapping (demo)",
      "Collection lookbook shoot plan (demo)",
      "Craft and quality behind-the-scenes set (demo)",
      "Plus-size range content draft (demo)",
      "Wholesale enquiry reply templates (demo)",
    ],
    approvalTitle: "Collection lookbook set (demo)",
    ticketTitle: "Collection page image order check (demo)",
    deliverableTitle: "Collection launch publish (demo)",
    kpiSlots: [
      { label: "Content saves", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 390, demoTarget: 420, demoLastMonth: 365 },
      { label: "Site sessions", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 2400, demoTarget: 2600, demoLastMonth: 2280 },
      { label: "Order enquiries", unit: "count", benchmarkRef: "Internal demo target — no external benchmark sourced. Demo figure only; not a client result or market benchmark.", demoValue: 41, demoTarget: 55, demoLastMonth: 47 },
    ],
  },
];

// Profiles are module constants: deep-frozen so no caller can mutate the
// shared story definitions. buildDemoSeed returns a deep copy in the pack.
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value as Record<string, unknown>).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}
deepFreeze(DEMO_PROFILES);

// --- Seed-only record types (no UI surface yet; exported, not claimed visible)
export type DemoProject = {
  id: string; clientId: string; name: string; services: string[];
  owner: string; status: "active" | "paused" | "completed";
  startDate: string; endDate: string; milestonePct: number; demo: DemoMeta;
};
export type DemoNotification = {
  id: string; recipientRole: string; recipientId: string;
  clientId: string | null; category: string;
  channel: "in_app" | "whatsapp" | "email"; title: string;
  subjectId: string; // record this notification is about; part of dedupeKey
  dedupeKey: string; scheduledFor: string; // IST datetime with offset
  quietHours: { windowIst: string; deferredUntil: string | null; p1Override: boolean };
  status: "pending" | "sent" | "cancelled_state_changed" | "dead_letter";
  // Recipient-scoped: super_admin oversight + the recipient role only.
  // Role alone is never sufficient for client/AM rows — a renderer must
  // also match recipientId / assigned-client scope before showing a row.
  visibleToRoles: string[];
  demo: DemoMeta;
};
export type DemoTimelineEvent = {
  id: string; clientId: string; at: string;
  kind: "task" | "approval" | "ticket" | "invoice" | "report" | "meeting" | "deliverable" | "setup";
  title: string; actor: string; refId: string | null;
  visibleToRoles: string[]; demo: DemoMeta;
};
export type DemoHealth = {
  clientId: string; score: number; band: "healthy" | "watch" | "at_risk";
  label: "EXPERIMENTAL — demo inputs";
  inputs: { name: string; value: string; flag: "ok" | "red" | "watch" | "missing" }[];
  computedAt: string; visibleToRoles: string[]; demo: DemoMeta;
};
export type DemoNextDeliverable = {
  id: string; clientId: string; title: string; dueDate: string;
  owner: string; dependsOnApprovalId?: string | null; demo: DemoMeta;
};

export type DemoSeedPack = {
  profiles: DemoProfile[];
  clients: Demo<Client>[];
  invoices: Demo<Invoice>[];
  tasks: Demo<Task>[];
  approvals: Demo<Approval>[];
  tickets: Demo<Ticket>[];
  reports: Demo<Report>[];
  integrations: Demo<Integration>[];
  teamMembers: Demo<TeamMember>[];
  auditLog: Demo<AuditEvent>[];
  projects: DemoProject[];
  payments: DemoPayment[];
  notifications: DemoNotification[];
  timeline: DemoTimelineEvent[];
  health: DemoHealth[];
  nextDeliverables: DemoNextDeliverable[];
};

// --- Deterministic anchor-relative dates (IST calendar day of the anchor)
function anchorYmd(anchor: Date): [number, number, number] {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(anchor).split("-").map(Number);
  return [parts[0], parts[1], parts[2]];
}
function ymd(y: number, m: number, d: number): string {
  return new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
}
function shift(base: string, days: number): string {
  const [y, m, d] = base.split("-").map(Number);
  return ymd(y, m, d + days);
}
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
}
function monthLabelOf(y: number, m: number): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "UTC", month: "long", year: "numeric",
  }).format(new Date(Date.UTC(y, m - 1, 1)));
}
/** IST datetime string with explicit offset, e.g. 2026-12-09T20:30:00+05:30. */
function istDateTime(date: string, time: string): string {
  return `${date}T${time}:00+05:30`;
}
/** 0=Sunday … 6=Saturday for a YYYY-MM-DD calendar date. */
function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}
/**
 * Quiet-hours resolution, datetime- and weekday-aware. Staff window
 * 09:00–19:00 IST Mon–Sat; client window 09:00–20:00 IST daily.
 * Returns the deferred-until instant when `date`+`time` falls outside the
 * window, else null. P1 override is handled by the caller (never deferred).
 */
function quietDeferral(
  date: string, time: string, kind: "staff" | "client",
): string | null {
  const hour = Number(time.slice(0, 2)) + Number(time.slice(3, 5)) / 60;
  const close = kind === "staff" ? 19 : 20;
  const isWorkday = (d: string) =>
    kind === "client" || (weekdayOf(d) >= 1 && weekdayOf(d) <= 6);
  if (isWorkday(date) && hour >= 9 && hour < close) return null;
  let next = hour < 9 && isWorkday(date) ? date : shift(date, 1);
  while (!isWorkday(next)) next = shift(next, 1);
  return istDateTime(next, "09:00");
}
/**
 * Content-bound demo version token: a deterministic 64-hex digest of the
 * artefact identity (client, title, file, version, maker). Not a real
 * SHA-256 and never presented as one (demo-sha256: prefix), but changing
 * any bound field changes the token, and distinct artefacts never share one.
 */
function demoVersionToken(parts: string[]): string {
  const input = parts.join("|");
  let out = "";
  for (let seed = 0; seed < 8; seed++) {
    let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ (seed * 97);
    for (let i = 0; i < input.length; i++) {
      const ch = input.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    out += (h1 >>> 0).toString(16).padStart(8, "0");
  }
  return `demo-sha256:${out}`;
}

const AM_LABEL = "Priya — Account Manager (demo)";
// Run18 support persona: demo-fixture member ONLY (not a roster/staffing
// fact). Labelled in role text everywhere she renders; absent when the
// seed is off, so no invented employee survives into real data.
export const SUPPORT_MEMBER = { id: "isha", name: "Isha", role: "Support · demo fixture" } as const;
// Unassigned clients get NO Priya artefacts: the Super Admin placeholder
// owns/approves/signs/receives their demo story until an AM is assigned.
const SA_LABEL = "Super Admin (demo)";
// Deliberately contains no "Account Manager" substring: an unassigned
// client's report must FAIL the publish gate's sign-off check, not pass
// it on a label. Such reports stay draft (see priorDraft below).
const SA_DRAFT_SIGNOFF = "Super Admin (demo) — AM unassigned, sign-off pending";
// Craft placeholder per service (existing team roster; demo assignments).
const CRAFT: Record<string, { name: string; role: string }> = {
  "SEO": { name: "Arjun", role: "SEO" },
  "Social Media Management": { name: "Sana", role: "Content" },
  "Content Creation": { name: "Sana", role: "Content" },
  "Shoot & Production": { name: "Dev", role: "Shoot" },
  "Paid Ads (Meta+Google)": { name: "Nikhil", role: "Paid Ads" },
  "Website Design": { name: "Tara", role: "Website" },
  "Branding & Strategy": { name: "Kabir", role: "Branding" },
  "WhatsApp Automation": { name: "Meera", role: "Graphic Designer" },
  "Podcast": { name: "Dev", role: "Shoot" },
};
// Task assignees rotate across the whole craft pool so no member holds
// near-full roster visibility in teamMembers[].clients.
const TASK_POOL = [
  { name: "Sana", role: "Content" }, { name: "Meera", role: "Graphic Designer" },
  { name: "Dev", role: "Shoot" }, { name: "Nikhil", role: "Paid Ads" },
  { name: "Arjun", role: "SEO" }, { name: "Tara", role: "Website" },
  { name: "Kabir", role: "Branding" },
];

function meta(profile: DemoProfile, note: string): DemoMeta {
  return {
    dataOrigin: "demo_seed",
    demoPackVersion: DEMO_PACK_VERSION,
    assumptionNote: profile.storyCertainty === "contested_social"
      ? `${note} Contested scope: @digitalfry.in also claims case-study work for this brand; Mad Hunt scope/exclusivity unconfirmed.`
      : note,
    researchRef: profile.researchRef,
  };
}
const OPS_NOTE = "Demo operational record assumed for presentation; not a real record.";
const FIXTURE_NOTE = "Demo-scale mechanics fixture (base 1000) assumed only to exercise finance states; not a retainer, not an amount owed, and no commercial terms are evidenced for this brand.";
const RETAINER_NOTE = "Demo retainer assumed for presentation; real commercial terms not added yet.";
const FIGURE_SOURCE = "Demo seed — assumed, not measured";
/** Demo-scale fixture base for unverified brands: totals built from these
 *  rows cannot be mistaken for agency revenue (see 09-FIXES chip gate). */
const FIXTURE_BASE = 1000;

function dunningFor(daysPastDue: number): Invoice["dunningStage"] {
  if (daysPastDue >= 30) return "day30";
  if (daysPastDue >= 14) return "day14";
  if (daysPastDue >= 7) return "day7";
  if (daysPastDue >= 3) return "day3";
  if (daysPastDue >= 0) return "day0";
  return "none";
}

export function buildDemoSeed(
  roster: Client[], team: TeamMember[], anchor: Date,
): DemoSeedPack {
  // Fail loud, never silently drop: unknown or duplicate roster ids mean
  // the roster moved and the demo story must be re-audited, not trimmed.
  const rosterIds = roster.map((c) => c.id);
  const dupes = rosterIds.filter((id, i) => rosterIds.indexOf(id) !== i);
  if (dupes.length > 0) {
    throw new Error(`demo-seed: duplicate roster client id(s): ${[...new Set(dupes)].join(", ")}`);
  }
  const byId = new Map(DEMO_PROFILES.map((p) => [p.clientId, p]));
  const unknown = rosterIds.filter((id) => !byId.has(id));
  if (unknown.length > 0) {
    throw new Error(`demo-seed: no demo profile for roster client id(s): ${unknown.join(", ")} — add a researched profile or remove the roster row`);
  }
  // Missing roster clients must not silently vanish either: the pack is
  // audited as an exact 9-client story, so a subset/empty roster throws
  // naming every missing id (this also stops Priya holding assigned ids
  // for clients that are not in the roster).
  const missing = DEMO_PROFILES.map((p) => p.clientId)
    .filter((id) => !rosterIds.includes(id));
  if (missing.length > 0) {
    throw new Error(`demo-seed: roster is missing demo client id(s): ${missing.join(", ")} — restore the roster row(s) or re-audit the demo story`);
  }
  const teamIds = team.map((m) => m.id);
  if (new Set(teamIds).size !== teamIds.length) {
    throw new Error("demo-seed: duplicate team member id(s) in roster input");
  }

  const [ay, am, ad] = anchorYmd(anchor);
  const today = ymd(ay, am, ad);
  const monthStart = ymd(ay, am, 1);
  const priorMonthStart = ymd(ay, am - 1, 1);
  const priorMonthEnd = shift(monthStart, -1);
  const currentMonthLabel = monthLabelOf(ay, am);
  const priorMonthLabel = monthLabelOf(ay, am - 1);
  // Prior-month report publishes after that month ends, never in future.
  const priorPublishDate = shift(monthStart, 2) <= today ? shift(monthStart, 2) : today;

  const pack: DemoSeedPack = {
    // Deep copy: mutating a pack profile cannot touch the frozen constant.
    profiles: JSON.parse(JSON.stringify(DEMO_PROFILES)) as DemoProfile[],
    clients: [], invoices: [], tasks: [],
    approvals: [], tickets: [], reports: [], integrations: [],
    teamMembers: [], auditLog: [], projects: [], payments: [],
    notifications: [], timeline: [], health: [], nextDeliverables: [],
  };
  let integrationId = 900; // numeric type; 900+ block marks demo rows

  roster.forEach((client, ci) => {
    const p = byId.get(client.id) as DemoProfile;
    const hasStory = p.identityState === "evidenced";
    const isFixtureBrand = p.storyCertainty === "logo_only"
      || p.storyCertainty === "social_evidence"
      || p.storyCertainty === "contested_social";
    const ownerLabel = p.amAssigned ? AM_LABEL : SA_LABEL;
    const signoffLabel = p.amAssigned ? AM_LABEL : SA_DRAFT_SIGNOFF;

    // Client overlay: roster truth untouched. Guardian veto applied —
    // status stays setup_pending for ALL clients; the demo story lives
    // beneath an honest setup-pending status. Retainer figures only for
    // the confirmed client; house/logo/social brands show none.
    const retainerBase = p.retainerDemoBase;
    const retainerTax = retainerBase === null ? null : Math.round(retainerBase * 0.18);
    pack.clients.push({
      ...client,
      niche: p.nicheSlot,
      services: [...p.primaryServices],
      status: "setup_pending",
      retainerBase,
      retainerTax,
      retainerTotal: retainerBase === null || retainerTax === null
        ? null : retainerBase + retainerTax,
      setupNotes: !hasStory
        ? `Identity pending — greyed until founder confirms the entity. Evidence: ${p.evidenceLabel}.`
        : p.storyCertainty === "house_brand"
          ? `Setup pending — internal house account demo story; no external billing. Evidence: ${p.evidenceLabel}.`
          : `Setup pending in reality — demo story shown for presentation only; relationship/scope not confirmed as active. Evidence: ${p.evidenceLabel}.`,
      demo: meta(p, hasStory ? OPS_NOTE : "Identity-pending demo card; no operational story seeded."),
    });

    const slot = (platform: string, type: string, note: string,
      setupState: Integration["setupState"] = "Setup pending") => {
      pack.integrations.push({
        id: ++integrationId, platform, type, client: client.name,
        clientId: client.id, setupState, status: "Setup pending",
        note, demo: meta(p, "Demo connection slot; nothing is connected."),
      });
    };
    if (!hasStory) {
      slot("Identity confirmation", "Setup", "Demo slot — identity pending; founder to confirm the entity before any connection.", "Action needed");
      pack.timeline.push({
        id: `demo-timeline-${p.clientId}-01`, clientId: p.clientId, at: today,
        kind: "setup", title: "Identity confirmation pending (demo)",
        actor: "Mad Hunt Media OS", refId: null,
        visibleToRoles: ["super_admin", "admin"],
        demo: meta(p, "Demo timeline entry for the identity-pending state."),
      });
      return;
    }

    const ig = p.publicRefs.find((r) => r.kind === "instagram");
    const site = p.publicRefs.find((r) => r.kind === "website");
    if (p.primaryServices.includes("Social Media Management")) {
      if (ig) slot("Instagram", "Social", `Demo slot — not connected. Public handle ${ig.label} (${ig.confidence}); connection to be done by Super Admin during setup.`);
      else slot("Instagram", "Social", "Demo slot — not connected. No public handle found in research; account and handle to be confirmed by founder during setup.", "Action needed");
    }
    if (p.primaryServices.includes("Paid Ads (Meta+Google)")) {
      slot("Meta Ads", "Paid media", "Demo slot — not connected. Ad account to be confirmed and connected by Super Admin during setup.");
      slot("Google Ads", "Paid media", "Demo slot — not connected. Ad account to be confirmed and connected by Super Admin during setup.");
    }
    if (p.primaryServices.includes("SEO")) {
      slot("Search Console", "Analytics", "Demo slot — not connected. Property access to be granted and connected by Super Admin during setup.");
      slot("GA4", "Analytics", "Demo slot — not connected. Property access to be granted and connected by Super Admin during setup.");
    }
    if (p.primaryServices.includes("WhatsApp Automation")) {
      slot("WhatsApp", "Messaging", "Demo slot — not connected. Business number and access to be confirmed by founder during setup.", "Action needed");
    }
    if (site) {
      slot("Website", "Web", `Demo slot — not connected. Public site ${site.label}; analytics access to be connected by Super Admin during setup.`);
    } else {
      slot("Website", "Web", "Demo slot — no official website found in research; founder to confirm whether one exists.", "Action needed");
    }

    // Project + tasks (milestone derived from task completion)
    const statuses: Task["status"][] =
      p.storyCertainty === "contested_social"
        ? ["todo", "todo", "todo", "todo", "todo"]
        : p.scenario === "healthy" || p.scenario === "house_full"
        ? ["done", "done", "in_progress", "in_review", "todo"]
        : ["done", "in_progress", "in_progress", "in_review", "todo"];
    const clientTasks: Demo<Task>[] = p.taskTitles.map((title, i) => {
      const craft = TASK_POOL[(ci * 3 + i) % TASK_POOL.length];
      const overdueDemo = p.scenario === "approval_blocked" && i === 2;
      return {
        id: `demo-task-${p.clientId}-${String(i + 1).padStart(2, "0")}`,
        title, clientId: p.clientId, clientName: client.name,
        assignee: craft.name, assigneeRole: craft.role,
        status: statuses[i],
        dueDate: overdueDemo ? shift(today, -2)
          : statuses[i] === "done" ? shift(today, -6 + i)
          : shift(today, 2 + i * 3),
        demo: meta(p, OPS_NOTE),
      };
    });
    pack.tasks.push(...clientTasks);
    const doneCount = clientTasks.filter((t) => t.status === "done").length;
    pack.projects.push({
      id: `demo-project-${p.clientId}-01`, clientId: p.clientId,
      name: p.projectName, services: [...p.primaryServices],
      owner: ownerLabel,
      // Setup-pending brands never read as an active engagement.
      status: p.storyCertainty === "confirmed_client" || p.storyCertainty === "house_brand"
        ? "active" : "paused",
      startDate: shift(monthStart, -20), endDate: shift(today, 21),
      milestonePct: Math.round((doneCount / clientTasks.length) * 100),
      demo: meta(p, OPS_NOTE),
    });

    // Approvals: maker is never approver; approver is Priya only where she
    // is assigned. Superseded versions keep their own record so the loop
    // is provable; distinct artefacts never share title/file/token.
    const maker = CRAFT[p.primaryServices[1] ?? p.primaryServices[0]] ?? TASK_POOL[1];
    const approvalFor = (n: number, status: Approval["status"],
      version: number, waitingHours: number, superseded: number[],
      title = p.approvalTitle, fileSlug = "creative"): Demo<Approval> => {
      const fileName = `${p.clientId}-${fileSlug}-v${version} (demo)`;
      const makerLabel = `${maker.name} — ${maker.role} (demo)`;
      return {
        id: `demo-approval-${p.clientId}-${String(n).padStart(2, "0")}`,
        title, fileName, version, clientId: p.clientId, clientName: client.name,
        maker: makerLabel, approver: ownerLabel,
        status, waitingHours,
        versionLock: {
          sha256Demo: demoVersionToken([p.clientId, title, fileName, String(version), makerLabel]),
          lockedAt: status === "approved" ? shift(today, -3) : null,
          supersededVersions: superseded,
        },
        demo: meta(p, OPS_NOTE),
      };
    };
    if (p.scenario === "changes_loop") {
      pack.approvals.push(approvalFor(1, "changes_requested", 1, 0, []));
      pack.approvals.push(approvalFor(2, "waiting", 2, 30, [1]));
    } else if (p.scenario === "approval_blocked") {
      pack.approvals.push(approvalFor(1, "waiting", 1, 72, []));
    } else if (p.scenario === "healthy") {
      pack.approvals.push(approvalFor(1, "approved", 1, 0, []));
    } else if (p.scenario === "house_full") {
      pack.approvals.push(approvalFor(1, "approved", 1, 0, []));
      pack.approvals.push(approvalFor(2, "waiting", 1, 20, [],
        "Course page content refresh set (demo)", "course-page-refresh"));
    } else if (p.scenario === "report_draft") {
      pack.approvals.push(approvalFor(1, "changes_requested", 1, 0, []));
      pack.approvals.push(approvalFor(2, "waiting", 2, 26, [1]));
    } else {
      pack.approvals.push(approvalFor(1, "waiting", 1, 26, []));
    }

    // Tickets: exactly one breached pack-wide (ticket_sla_risk P1), one
    // paused with reason; breach flag derived, never hand-set.
    const ticketFor = (n: number, title: string, status: Ticket["status"],
      slaPriority: NonNullable<Ticket["slaPriority"]>, dueOffset: number,
      pausedReason: string | null = null): Demo<Ticket> => {
      const slaDue = shift(today, dueOffset);
      return {
        id: `demo-ticket-${p.clientId}-${String(n).padStart(2, "0")}`,
        title, clientId: p.clientId, clientName: client.name,
        raisedBy: "Client (demo)", assignee: SUPPORT_MEMBER.name, status,
        priority: slaPriority === "P1" ? "high" : slaPriority === "P2" ? "medium" : "low",
        slaDue, slaBreached: today > slaDue && status !== "resolved",
        slaPriority, firstResponseDue: shift(slaDue, -1),
        slaPausedReason: pausedReason, demo: meta(p, OPS_NOTE),
      };
    };
    if (p.scenario === "ticket_sla_risk") {
      pack.tickets.push(ticketFor(1, p.ticketTitle, "open", "P1", -1));
      pack.tickets.push(ticketFor(2, "Report format preference check (demo)",
        "in_progress", "P3", 3, "Waiting on client (demo)"));
    } else if (p.scenario === "healthy" || p.scenario === "house_full") {
      pack.tickets.push(ticketFor(1, p.ticketTitle, "resolved", "P3", -4));
    } else {
      pack.tickets.push(ticketFor(1, p.ticketTitle, "in_progress", "P2", 1));
    }

    // Finance mechanics. Confirmed client: demo retainer invoices.
    // Logo/social/contested brands: demo-scale fixture rows only (base
    // 1000, labelled not-a-retainer) so states can be exercised without
    // inventing a paying relationship. House brand: no rows at all.
    // GST: every evidenced HQ is Jaipur (incl. CloudSetu), so CGST/SGST
    // intra-state only — no IGST example until an inter-state client is
    // actually confirmed. Status is date-derived: an unpaid row past its
    // due date is overdue with a matching dunning stage at ANY anchor,
    // including month-end. Reconciliation variance only on a paid row,
    // with the variance amount/% recorded in the assumption note.
    const invoiceBase = retainerBase ?? (isFixtureBrand ? FIXTURE_BASE : null);
    if (invoiceBase !== null) {
      const tax = Math.round(invoiceBase * 0.18);
      const invoiceFor = (n: number, issued: string, intendedPaid: boolean): Demo<Invoice> => {
        const id = `demo-inv-${p.clientId}-${String(n).padStart(2, "0")}`;
        const dueDate = shift(issued, 15);
        const total = invoiceBase + tax;
        const status: Invoice["status"] = intendedPaid ? "paid"
          : today > dueDate ? "overdue" : "pending";
        const payments: DemoPayment[] = status === "paid" ? [{
          id: `demo-pay-${p.clientId}-${String(n).padStart(2, "0")}`,
          invoiceId: id, amount: total,
          method: (["upi", "bank_transfer", "card", "manual"] as const)[ci % 4],
          status: "captured",
          // Never future-dated at the anchor: capture is issued+9d or the
          // anchor day, whichever is earlier (Roop current month).
          capturedAt: shift(issued, 9) <= today ? shift(issued, 9) : today,
          providerRef: `demo-pay-ref-${p.clientId}-${n}`,
          demo: meta(p, isFixtureBrand ? FIXTURE_NOTE : RETAINER_NOTE),
        }] : [];
        pack.payments.push(...payments);
        const variance = p.scenario === "recon_variance" && n === 1 && status === "paid";
        const varianceAmt = Math.round(total * 0.18);
        return {
          id, clientId: p.clientId, clientName: client.name,
          description: isFixtureBrand
            ? "Demo-scale mechanics fixture — not a retainer or amount owed by this brand (demo)"
            : "Monthly services retainer (demo — assumed terms)",
          base: invoiceBase, tax, total, status, issuedDate: issued, dueDate,
          gst: {
            cgst: Math.round(tax / 2), sgst: tax - Math.round(tax / 2), igst: 0,
            ratePct: 18 as const,
            placeOfSupply: "Rajasthan (demo assumption — Jaipur HQ evidenced in research)",
          },
          payments,
          dunningStage: status === "overdue"
            ? dunningFor(daysBetween(dueDate, today)) : "none",
          reconciliation: variance ? "variance_flagged" : "not_run",
          demo: meta(p, variance
            ? `${FIXTURE_NOTE} Reconciliation variance_flagged on this paid fixture row: demo variance ${varianceAmt} (${Math.round((varianceAmt / total) * 100)}% of total, above the 10% threshold).`
            : isFixtureBrand ? FIXTURE_NOTE : RETAINER_NOTE),
        };
      };
      pack.invoices.push(invoiceFor(1, priorMonthStart, p.scenario !== "payment_overdue"));
      pack.invoices.push(invoiceFor(2, monthStart, p.scenario === "healthy"));
    }

    // Reports: PRIOR month published (after it ended); CURRENT month is a
    // draft with no figures claimed yet. The report_draft scenario's prior
    // report also stays draft and fails the publish gate on purpose.
    // No AM assigned => no AM sign-off => prior report stays draft and
    // fails the publish gate honestly instead of passing on a label.
    const priorDraft = p.scenario === "report_draft" || !p.amAssigned;
    const priorFigures = p.kpiSlots.map((k, i) => ({
      label: k.label,
      value: `${k.demoValue} ${k.unit} (demo)`,
      source: `${FIGURE_SOURCE} vs ${k.benchmarkRef}`,
      asOf: priorMonthEnd,
      target: priorDraft && i === 0 ? null : `${k.demoTarget} ${k.unit} (demo target)`,
      lastMonth: `${k.demoLastMonth} ${k.unit} (demo)`,
      status: "Demo assumption",
    }));
    pack.reports.push({
      id: `demo-report-${p.clientId}-01`, clientId: p.clientId,
      client: client.name, month: priorMonthLabel,
      verdict: priorDraft
        ? "Draft verdict pending sign-off (demo)."
        : "Demo month summary: planned content shipped on schedule; enquiry quality needs attention next month (demo).",
      verdictBy: signoffLabel, verdictDate: priorPublishDate, version: 1,
      status: priorDraft ? "draft" : "published",
      publishedAt: priorDraft ? null : priorPublishDate,
      publishedBy: priorDraft ? null : signoffLabel,
      figures: priorFigures,
      sections: priorDraft
        ? [{ key: "working", heading: "What is working (demo)", body: "Demo draft section; publish gate must block this report until targets and bad-news sections are complete.", source: FIGURE_SOURCE, asOf: priorMonthEnd }]
        : [
            { key: "working", heading: "What is working (demo)", body: "Demo content themes shipped as planned and enquiry handling stayed within the agreed demo response window.", source: FIGURE_SOURCE, asOf: priorMonthEnd },
            { key: "not_working", heading: "What is not working (demo)", body: p.scenario === "recon_variance"
                ? "Demo reconciliation variance of 18% flagged above the 10% threshold on the paid fixture row; figures need review before any real use."
                : "Demo enquiry quality is uneven and one content theme underperformed the demo target.", source: FIGURE_SOURCE, asOf: priorMonthEnd },
            { key: "next", heading: "Next month (demo)", body: "Demo plan: repeat the strongest content theme and tighten enquiry follow-up.", source: FIGURE_SOURCE, asOf: priorMonthEnd },
          ],
      demo: meta(p, "Demo report with assumed figures; not measured performance."),
    });
    pack.reports.push({
      id: `demo-report-${p.clientId}-02`, clientId: p.clientId,
      client: client.name, month: currentMonthLabel,
      verdict: "Draft — month in progress; no verdict until the month ends (demo).",
      verdictBy: signoffLabel, verdictDate: today, version: 1,
      status: "draft", publishedAt: null, publishedBy: null,
      figures: p.kpiSlots.map((k) => ({
        label: k.label,
        value: "Month in progress — no figure yet (demo)",
        source: `${FIGURE_SOURCE} vs ${k.benchmarkRef}`,
        asOf: today,
        target: `${k.demoTarget} ${k.unit} (demo target)`,
        lastMonth: `${k.demoValue} ${k.unit} (demo)`,
        status: "Demo assumption",
      })),
      sections: [
        { key: "working", heading: "What is working (demo)", body: "Demo draft for the running month; figures are claimed only after month-end.", source: FIGURE_SOURCE, asOf: today },
      ],
      demo: meta(p, "Demo current-month draft; not measured performance."),
    });

    // Notifications: dedupe key binds category+subject+recipient+channel+
    // day; quiet hours are real IST instants, weekday-aware; money-state
    // wording never appears in titles/categories (Admin-safe prose), and
    // every row is recipient-scoped (SA + recipient role only).
    const notify = (n: number, category: string, subjectId: string,
      title: string, channel: DemoNotification["channel"],
      status: DemoNotification["status"], time: string,
      opts: { p1Override?: boolean; clientRecipient?: boolean;
        date?: string } = {}) => {
      const recipientId = opts.clientRecipient ? p.clientId
        : p.amAssigned ? "priya" : "super_admin";
      const recipientRole = opts.clientRecipient ? "client"
        : p.amAssigned ? "account_manager" : "super_admin";
      const windowKind = opts.clientRecipient ? "client" : "staff";
      const scheduledDate = opts.date ?? today;
      const deferredUntil = opts.p1Override
        ? null : quietDeferral(scheduledDate, time, windowKind);
      const scheduledFor = istDateTime(scheduledDate, time);
      pack.notifications.push({
        id: `demo-notification-${p.clientId}-${String(n).padStart(2, "0")}`,
        recipientRole, recipientId, clientId: p.clientId, category, channel,
        subjectId, title,
        dedupeKey: `${category}:${subjectId}:${recipientId}:${channel}:${scheduledDate}`,
        scheduledFor,
        quietHours: {
          windowIst: windowKind === "client"
            ? "09:00-20:00 IST daily (demo)" : "09:00-19:00 IST Mon-Sat (demo)",
          deferredUntil, p1Override: Boolean(opts.p1Override),
        },
        // A deferred WhatsApp/email row cannot already be sent, and no
        // row can be sent/dead-lettered after the anchor instant; in-app
        // rows are never suppressed by quiet hours. (A future-scheduled
        // row cancelled after a state change stays cancelled: the
        // cancellation is known now, the send time was in the future.)
        status: (deferredUntil && channel !== "in_app" && status === "sent")
          || (Date.parse(scheduledFor) > anchor.getTime()
            && (status === "sent" || status === "dead_letter"))
          ? "pending" : status,
        // Recipient-scoped only: SA oversight + recipient role. Never
        // admin/team, never client/AM for another client's row.
        visibleToRoles: recipientRole === "super_admin"
          ? ["super_admin"] : ["super_admin", recipientRole],
        demo: meta(p, OPS_NOTE),
      });
    };
    if (p.scenario === "approval_blocked") {
      notify(1, "approval_waiting", `demo-approval-${p.clientId}-01`,
        "Approval waiting beyond reminder threshold (demo)", "whatsapp", "pending", "20:30");
      notify(2, "approval_waiting", `demo-approval-${p.clientId}-01`,
        "Approval waiting beyond reminder threshold (demo)", "in_app", "sent", "10:00");
    } else if (p.scenario === "ticket_sla_risk") {
      // Breached yesterday, alerted last night: sent in the past at any
      // anchor time today, never future-dated tonight.
      notify(1, "ticket_p1", `demo-ticket-${p.clientId}-01`,
        "Priority ticket needs attention (demo)", "whatsapp", "sent", "21:15",
        { p1Override: true, date: shift(today, -1) });
      notify(2, "ticket_p1", `demo-ticket-${p.clientId}-01`,
        "Priority ticket needs attention (demo)", "in_app", "sent", "21:15",
        { p1Override: true, date: shift(today, -1) });
    } else if (p.scenario === "healthy") {
      notify(1, "follow_up", `demo-inv-${p.clientId}-02`,
        "Follow-up cancelled after state changed (demo)", "whatsapp",
        "cancelled_state_changed", "10:00");
      notify(2, "report_published", `demo-report-${p.clientId}-01`,
        "Monthly report published (demo)", "in_app", "sent", "10:05");
    } else if (p.scenario === "payment_overdue") {
      notify(1, "follow_up_due", `demo-inv-${p.clientId}-01`,
        "Follow-up due for monthly record (demo)", "whatsapp", "sent", "10:00");
      notify(2, "follow_up_due", `demo-inv-${p.clientId}-01`,
        "Follow-up due for monthly record (demo)", "in_app", "sent", "10:00");
    } else if (p.scenario === "house_full") {
      notify(1, "report_published", `demo-report-${p.clientId}-01`,
        "Monthly report published (demo)", "whatsapp", "sent", "10:30",
        { clientRecipient: true });
      notify(2, "approval_waiting", `demo-approval-${p.clientId}-02`,
        "Approval waiting for review (demo)", "in_app", "sent", "10:35");
    } else if (p.scenario === "report_draft") {
      notify(1, "report_draft", `demo-report-${p.clientId}-01`,
        "Draft report awaiting sign-off (demo)", "in_app", "pending", "10:00");
      notify(2, "approval_waiting", `demo-approval-${p.clientId}-02`,
        "Approval waiting for review (demo)", "in_app", "sent", "10:05");
    } else if (p.scenario === "changes_loop") {
      notify(1, "approval_waiting", `demo-approval-${p.clientId}-02`,
        "Approval waiting for review (demo)", "whatsapp", "dead_letter", "11:00");
      notify(2, "approval_waiting", `demo-approval-${p.clientId}-02`,
        "Approval waiting for review (demo)", "in_app", "sent", "11:00");
    } else { // recon_variance
      notify(1, "report_draft", `demo-report-${p.clientId}-01`,
        "Draft report awaiting sign-off (demo)", "in_app", "sent", "10:00");
      notify(2, "record_review", `demo-inv-${p.clientId}-01`,
        "Monthly record review flagged (demo)", "in_app", "pending", "10:05");
    }

    // Timeline mirrors the story; actor is Priya only where assigned, and
    // the monthly-cycle row is role-scoped away from Admin (money state
    // must not leak through prose or kind).
    const tl = (n: number, at: string, kind: DemoTimelineEvent["kind"],
      title: string, refId: string, moneyScoped = false) => {
      pack.timeline.push({
        id: `demo-timeline-${p.clientId}-${String(n).padStart(2, "0")}`,
        clientId: p.clientId, at, kind, title, actor: ownerLabel, refId,
        visibleToRoles: moneyScoped
          ? (p.amAssigned ? ["super_admin", "account_manager"] : ["super_admin"])
          : (p.amAssigned
            ? ["super_admin", "admin", "account_manager"]
            : ["super_admin", "admin"]),
        demo: meta(p, OPS_NOTE),
      });
    };
    if (invoiceBase !== null) {
      tl(1, monthStart, "invoice", "Monthly cycle record created (demo)",
        `demo-inv-${p.clientId}-02`, true);
    } else {
      tl(1, monthStart, "setup", "House workspace cycle started (demo)",
        `demo-project-${p.clientId}-01`);
    }
    if (p.storyCertainty === "contested_social") {
      tl(2, today, "task", "Contested-scope work queued, not started (demo)", `demo-task-${p.clientId}-01`);
    } else {
      tl(2, shift(today, -5), "task", "Content task completed (demo)", `demo-task-${p.clientId}-01`);
    }
    tl(3, shift(today, -3), "approval", "Creative approval updated (demo)", `demo-approval-${p.clientId}-01`);
    tl(4, priorDraft ? shift(today, -2) : priorPublishDate, "report",
      priorDraft ? "Draft report prepared (demo)" : "Monthly report published (demo)",
      `demo-report-${p.clientId}-01`);
    // Recorded today; the deliverable itself is due later. A timeline
    // event is never dated in the future as if already recorded.
    tl(5, today, "deliverable", "Next deliverable scheduled (demo)", `demo-deliverable-${p.clientId}-01`);

    // Health: EXPERIMENTAL, scoped SA + AM-assigned only, no money-state
    // prose. Score penalises every red/missing/watch input, so a blocked,
    // variance-flagged or missing-input client can never read healthy.
    const inputs: DemoHealth["inputs"] = [
      { name: "Delivery on track",
        value: `${doneCount}/${clientTasks.length} tasks done (demo)`,
        flag: p.scenario === "approval_blocked" ? "red"
          : p.scenario === "changes_loop" || p.scenario === "report_draft"
            || p.storyCertainty === "contested_social" ? "watch" : "ok" },
      { name: "Follow-up state",
        value: p.scenario === "payment_overdue" ? "action due (demo)"
          : p.scenario === "recon_variance" ? "review flagged (demo)" : "current (demo)",
        flag: p.scenario === "payment_overdue" ? "red"
          : p.scenario === "recon_variance" ? "watch" : "ok" },
      { name: "Ticket state",
        value: p.scenario === "ticket_sla_risk" ? "priority ticket breached (demo)" : "within target (demo)",
        flag: p.scenario === "ticket_sla_risk" ? "red" : "ok" },
      { name: "Social connection",
        value: ig ? "handle known, not connected (demo)" : "no handle found (demo)",
        flag: ig ? "watch" : "missing" },
      { name: "Setup state", value: "setup pending (demo)", flag: "watch" },
    ];
    const penalty = inputs.reduce((sum, i) =>
      sum + (i.flag === "red" ? 22 : i.flag === "missing" ? 12 : i.flag === "watch" ? 8 : 0), 0);
    const score = Math.max(35, 100 - penalty);
    pack.health.push({
      clientId: p.clientId, score,
      band: score >= 80 ? "healthy" : score >= 55 ? "watch" : "at_risk",
      label: "EXPERIMENTAL — demo inputs", inputs, computedAt: today,
      // AM sees health only for assigned clients; unassigned = SA only.
      visibleToRoles: p.amAssigned
        ? ["super_admin", "account_manager"] : ["super_admin"],
      demo: meta(p, "Experimental health from demo inputs; not a measured client score."),
    });

    pack.nextDeliverables.push({
      id: `demo-deliverable-${p.clientId}-01`, clientId: p.clientId,
      title: p.deliverableTitle, dueDate: shift(today, 5),
      owner: `${maker.name} — ${maker.role} (demo)`,
      dependsOnApprovalId: p.scenario === "approval_blocked"
        ? `demo-approval-${p.clientId}-01` : null,
      demo: meta(p, OPS_NOTE),
    });
  });

  // Agency-level integration row retained (setup pending, demo-labelled).
  pack.integrations.push({
    id: ++integrationId, platform: "Agency workspace setup",
    type: "Workspace setup", client: "Mad Hunt Media", clientId: null,
    setupState: "Setup pending", status: "Setup pending",
    note: "Demo slot — agency connections to be confirmed and connected by Super Admin during setup.",
    demo: {
      dataOrigin: "demo_seed", demoPackVersion: DEMO_PACK_VERSION,
      assumptionNote: "Demo connection slot; nothing is connected.",
      researchRef: null,
    },
  });

  // Team assignments: Priya (AM) exactly the assigned subset; craft members
  // get the clients they hold demo tasks for. Demo assignments, not staffing.
  const amClients = DEMO_PROFILES
    .filter((p) => p.amAssigned && rosterIds.includes(p.clientId))
    .map((p) => p.clientId);
  pack.teamMembers = team.map((member) => {
    const taskClients = [...new Set(
      pack.tasks.filter((t) => t.assignee === member.name).map((t) => t.clientId),
    )];
    return {
      ...member,
      clients: member.id === "priya" ? amClients : taskClients,
      demo: {
        dataOrigin: "demo_seed" as const, demoPackVersion: DEMO_PACK_VERSION,
        assumptionNote: "Demo assignment for presentation; not a staffing fact.",
        researchRef: null,
      },
    };
  });

  // Support fixture: own ticket queue (assignee above) + triage tasks so
  // her Team/Home surfaces are screenshot-able like every other specialist.
  const supportClients = [...new Set(pack.tickets.map((t) => t.clientId))].slice(0, 4);
  // Her queue is ONLY her clients' tickets; the rest stay unassigned
  // (Admin / Account Manager triage) so isolation is provable.
  pack.tickets = pack.tickets.map((t) =>
    supportClients.includes(t.clientId) ? t : { ...t, assignee: undefined },
  );
  const supportTaskTitles = [
    "Triage assigned ticket queue (demo)",
    "First-response sweep on assigned tickets (demo)",
    "SLA clock check on assigned tickets (demo)",
  ];
  supportClients.slice(0, 3).forEach((clientId, i) => {
    const client = roster.find((c) => c.id === clientId);
    const profile = byId.get(clientId) as DemoProfile;
    pack.tasks.push({
      id: `demo-task-support-${String(i + 1).padStart(2, "0")}`,
      title: supportTaskTitles[i], clientId, clientName: client?.name ?? clientId,
      assignee: SUPPORT_MEMBER.name, assigneeRole: SUPPORT_MEMBER.role,
      status: i === 0 ? "in_progress" : "todo",
      dueDate: shift(today, i - 1),
      demo: meta(profile, "Demo support-fixture task; not a staffing fact."),
    });
  });
  pack.teamMembers.push({
    ...SUPPORT_MEMBER,
    clients: supportClients,
    demo: {
      dataOrigin: "demo_seed" as const, demoPackVersion: DEMO_PACK_VERSION,
      assumptionNote: "Demo support fixture member for presentation; not a roster or staffing fact.",
      researchRef: null,
    },
  });

  pack.auditLog = [{
    id: 901, actor: "Mad Hunt Media OS", action: "Demo seed loaded",
    detail: `Demo pack ${DEMO_PACK_VERSION}: fabricated operational data under setup-pending roster clients; not real records.`,
    at: today,
    demo: {
      dataOrigin: "demo_seed", demoPackVersion: DEMO_PACK_VERSION,
      assumptionNote: "Demo seed load marker.", researchRef: null,
    },
  }];

  return pack;
}
