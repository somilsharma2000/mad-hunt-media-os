// @agency-os/shared — the single source of truth for cross-app constants.
// NOTHING here is a secret. Every number is a DECISIONS.md chosen default
// (labelled as such) and is reviewed after the first 3 real clients.
// Changing a threshold here changes it everywhere; changing it silently in
// one app is forbidden — amend DECISIONS.md first.

/** Roles. The 4 top-level roles + the 2 permission sets from ROLES-DEEP §6.
 *  Vendor is a permission set, NEVER a login that can reach a real tenant
 *  through the demo switcher (F-125/F-173). */
export const ROLES = [
  "SUPER_ADMIN",
  "ADMIN",
  "ACCOUNT_MANAGER",
  "TEAM",
  "CLIENT",
  "VENDOR",
  "AUDITOR",
] as const;
export type Role = (typeof ROLES)[number];

/** The 4 roles Keycloak must express in the Phase 5 spike (D-09), plus the
 *  Account Manager + Vendor permission sets. */
export const KEYCLOAK_SPIKE_ROLES: Role[] = [
  "SUPER_ADMIN",
  "ADMIN",
  "ACCOUNT_MANAGER",
  "TEAM",
  "CLIENT",
  "VENDOR",
];

/** Client contact types (ROLES-DEEP §4.1). Billing sees invoices only;
 *  Staff sees no invoices; nobody on the client side sees the Lifecycle page. */
export const CLIENT_CONTACT_TYPES = [
  "OWNER",
  "APPROVER",
  "BILLING",
  "STAFF",
  "VIEWER",
] as const;
export type ClientContactType = (typeof CLIENT_CONTACT_TYPES)[number];

/** Served niches (D-02): the 7 + mandatory "Other / generic" fallback.
 *  Niche is a field on the client record, not a folder. */
export const NICHES = [
  "RESTAURANT_CAFE",
  "GYM_FITNESS",
  "REAL_ESTATE",
  "ECOMMERCE",
  "CLINIC_HEALTHCARE",
  "COACHING_EDUCATION",
  "LOCAL_SERVICE",
  "OTHER",
] as const;
export type Niche = (typeof NICHES)[number];

export const NICHE_LABELS: Record<Niche, string> = {
  RESTAURANT_CAFE: "Restaurant / Cafe",
  GYM_FITNESS: "Gym / Fitness",
  REAL_ESTATE: "Real Estate",
  ECOMMERCE: "E-commerce",
  CLINIC_HEALTHCARE: "Clinic / Healthcare",
  COACHING_EDUCATION: "Coaching / Education",
  LOCAL_SERVICE: "Local Service",
  OTHER: "Other / generic",
};

/** The shared pipeline spine (PIPELINES-WORKFLOWS §0). Every niche pipeline
 *  is this spine + niche steps; "Other" is the spine + a client-chosen
 *  headline KPI. Pipelines are labelled "Recommendation — unvalidated
 *  template" until real-operator interviews validate them (F-175). */
export const PIPELINE_SPINE = [
  "LEAD",
  "DISCOVERY",
  "PROPOSAL",
  "SIGNED_CONTRACT",
  "ONBOARDING",
  "KICKOFF",
  "MONTHLY_WORK",
  "REPORT",
  "RENEW",
] as const;

/** Thresholds (D-03) — ALL CHOSEN DEFAULTS, review after first 3 real clients.
 *  No threshold fires an irreversible action on its own (F-176 rule). */
export const THRESHOLDS = {
  /** D-03b: reconciliation variance that auto-creates a ticket + holds the
   *  report as "send with the mismatch labelled" (never auto-block). */
  reconciliationVariancePct: 10,
  /** D-03c: pacing alert when projected month-end spend exceeds this % of cap,
   *  OR last-3-days spend is 2x the daily average. Never auto-pauses. */
  pacingAlertPct: 110,
  pacingSpikeMultiplier: 2,
  /** D-03d: dunning cadence, days overdue. Day 14 pause is human-approved only. */
  dunningDays: [0, 3, 7, 14, 30],
  /** D-03e: token-expiry warnings, days before expiry. P1 alert with escalation. */
  tokenWarningDays: [14, 7, 3],
  /** D-03f: quota warning at this % of a platform's daily budget. */
  quotaWarningPct: 80,
  quotaForecastDays: 30,
} as const;

/** Client health score (D-03a) — ADVISORY-ONLY and EXPERIMENTAL.
 *  Never shown to a client. Alerts fire on individual inputs, never on the
 *  composite alone. Ticket tone is SUSPENDED (no measurement method exists).
 *  Weights are validated against two quarters of real churn outcomes before
 *  any alert fires on the score alone. */
export const HEALTH_SCORE = {
  weights: {
    approvalTurnaround: 30,
    paymentLateness: 25,
    ticketCountAndSlaBreach: 20,
    reportOpenRate: 15,
    meetingAttendance: 10,
  },
  bands: [
    { min: 80, label: "Healthy" },
    { min: 60, label: "Watch" },
    { min: 40, label: "At risk" },
    { min: 0, label: "Critical" },
  ],
  alertDropPointsIn7Days: 15,
  label: "EXPERIMENTAL — weights unvalidated",
} as const;

/** SLA targets (D-06) — CHOSEN DEFAULTS, review after first 3 real clients.
 *  Business hours = 09:00–19:00 IST, Mon–Sat. P1 runs on calendar hours. */
export const SLA_HOURS = { P1: 4, P2: 24, P3: 72, P4: 5 * 24 } as const;
export type TicketPriority = keyof typeof SLA_HOURS;

/** RTO/RPO (D-05) — CHOSEN DEFAULTS, no claim until a timed restore passes. */
export const RECOVERY_TARGETS = { rtoHours: 4, rpoHours: 1 } as const;

/** Break-glass (D-01, canonical) — 24h auto-expiry, post-use review 72h.
 *  CONFLICT: the earlier O-2 record says 4h max + 48h review. D-01 governs;
 *  see ADRs/ADR-011-break-glass-expiry-conflict.md. The 4h value needs a
 *  written reconciliation; code MUST NOT hard-code either number — it reads
 *  BREAK_GLASS_MAX_HOURS from config, default 24, and the config value is
 *  asserted against D-01 in the test suite. */
export const BREAK_GLASS = {
  maxHours: 24,
  postUseReviewHours: 72,
  repeatUseTripwire: { uses: 2, windowDays: 90 },
  /** Break-glass can NEVER do these, even under a grant. */
  forbidden: [
    "CHANGE_ROLES",
    "CREATE_USER",
    "CHANGE_BILLING",
    "HARD_DELETE",
    "EDIT_SENT_INVOICE",
    "PUBLISH_UNAPPROVED",
    "SEND_UNLABELLED_REPORT",
  ],
} as const;

/** Connection states (INTEGRATIONS-ONE-SECTION §10 / PHASE-3B-FIXES FIX-8). */
export const CONNECTION_STATES = [
  "CONNECTED",
  "EXPIRING_SOON",
  "STALE",
  "PENDING_APPROVAL",
  "DEGRADED",
  "DISCONNECTED",
  "NOT_CONNECTED",
] as const;
export type ConnectionState = (typeof CONNECTION_STATES)[number];

/** The 17 connection types in the ONE Integrations section (Super Admin only). */
export const CONNECTION_TYPES = [
  "META",
  "GOOGLE_ADS",
  "GA4",
  "YOUTUBE",
  "LINKEDIN",
  "WHATSAPP",
  "RAZORPAY",
  "EMAIL",
  "DRIVE",
  "CALENDAR",
  "CRM_FORMS",
  // R26-B revenue/lead-truth + local surfaces (DB enum + adapter stub,
  // NOT_CONNECTED until Super Admin connects real accounts):
  "GOOGLE_BUSINESS_PROFILE",
  "SEARCH_CONSOLE",
  "INSTAGRAM",
  "WEBSITE",
  "STORE_ORDERS",
  "CRM_ADMISSIONS",
] as const;
export type ConnectionType = (typeof CONNECTION_TYPES)[number];

/** GST (TECH-STACK §9). The app computes GST; Razorpay does NOT.
 *  18% is the DEFAULT for services unless the agency's SAC differs —
 *  the CA confirms SAC code + rate before build (D-10 / §12 open items). */
export const GST = {
  defaultRatePct: 18,
  cgstPct: 9,
  sgstPct: 9,
  igstPct: 18,
  /** RBI UPI AutoPay re-auth threshold (F-141). */
  upiAutopayReauthInr: 15000,
} as const;

/** Demo honesty (PHASE-3B-FIXES FIX-7). Any seed/demo data MUST carry these. */
export const DEMO = {
  invoicePrefix: "DEMO-INV-",
  banner: "SIMULATED — dummy data",
  financeBanner: "SIMULATED — no money moved, no webhook received",
  syncBadge: "Demo — no live sync",
} as const;

/** ---------------------------------------------------------------------------
 * Specialist portals (D-12–D-17, 7 Dec 2026). Per-specialist personal
 * dashboards + per-person power grants. A specialist is a TEAM member with
 * a SpecialistType — NOT a new Role (D-12: the Keycloak realm already
 * expresses 7 roles per D-09; a specialist is a skill assignment inside
 * TEAM, not a new trust level). Account Manager stays a Role.
 * ------------------------------------------------------------------------ */

/** The 7 specialist crafts + Account Manager's dashboard. AM is a Role, so
 *  it is NOT in this list — its dashboard route is /specialists/am/dashboard. */
export const SPECIALIST_TYPES = [
  "SEO",
  "DESIGNER",
  "SHOOT",
  "CONTENT",
  "ADS",
  "WEBSITE",
  "BRANDING",
  "SUPPORT",
  "FINANCE_OPS",
] as const;
export type SpecialistType = (typeof SPECIALIST_TYPES)[number];

export const SPECIALIST_LABELS: Record<SpecialistType, string> = {
  SEO: "SEO Specialist",
  DESIGNER: "Graphic Designer",
  SHOOT: "Shoot / Production",
  CONTENT: "Content Specialist",
  ADS: "Ads Specialist",
  WEBSITE: "Website Specialist",
  BRANDING: "Branding / Strategy",
  SUPPORT: "Support",
  FINANCE_OPS: "Finance / Ops",
};

/** Dashboard route per specialist (AM included — it is a Role, not a type). */
export const SPECIALIST_DASHBOARD_ROUTES: Record<string, string> = {
  SEO: "/specialists/seo/dashboard",
  DESIGNER: "/specialists/designer/dashboard",
  SHOOT: "/specialists/shoot/dashboard",
  CONTENT: "/specialists/content/dashboard",
  ADS: "/specialists/ads/dashboard",
  WEBSITE: "/specialists/website/dashboard",
  BRANDING: "/specialists/branding/dashboard",
  SUPPORT: "/specialists/support/dashboard",
  FINANCE_OPS: "/specialists/finance-ops/dashboard",
  ACCOUNT_MANAGER: "/specialists/am/dashboard",
};

/** Power modules — the thing a power applies to. Specialist modules map
 *  1:1 to SpecialistType; the shared modules are cross-cutting. */
export const POWER_MODULES = [
  "SEO",
  "DESIGN",
  "SHOOT",
  "CONTENT",
  "ADS",
  "WEBSITE",
  "BRANDING",
  "CRM",
  "PROJECTS",
  "FINANCE",
  "APPROVALS",
  "REPORTS",
  "TICKETS",
] as const;
export type PowerModule = (typeof POWER_MODULES)[number];

/** Power actions. FINANCE_VIEW exists ONLY on the FINANCE module (D-13):
 *  finance is view-only for non-admins — there is no CREATE/EDIT/APPROVE/
 *  PUBLISH on FINANCE for TEAM/AM, by construction, not by policy. */
export const POWER_ACTIONS = [
  "VIEW",
  "CREATE",
  "EDIT",
  "APPROVE",
  "PUBLISH",
  "FINANCE_VIEW",
] as const;
export type PowerAction = (typeof POWER_ACTIONS)[number];

/** Validity matrix (D-13). A power is grantable only if this returns true.
 *  The "Super Admin can revoke every power" test enumerates this matrix,
 *  so a power that exists anywhere but not here fails the suite. */
export function isValidPower(module: PowerModule, action: PowerAction): boolean {
  if (module === "FINANCE") return action === "FINANCE_VIEW";
  if (action === "FINANCE_VIEW") return false;
  return true;
}

/** Every grantable (module, action) pair — the registry the revoke test
 *  enumerates. Computed from isValidPower, never hand-listed, so the two
 *  cannot drift apart. */
export const ALL_POWERS: ReadonlyArray<{ module: PowerModule; action: PowerAction }> =
  (POWER_MODULES as readonly PowerModule[]).flatMap((module) =>
    (POWER_ACTIONS as readonly PowerAction[])
      .filter((action) => isValidPower(module, action))
      .map((action) => ({ module, action })),
  );

/** Which specialist module owns a task. A task with no module is visible in
 *  NO specialist dashboard (project view only) — module tagging at task
 *  creation is mandatory in the UI, and this rule is the enforcement (D-17). */
export const SPECIALIST_MODULE_FOR_TYPE: Record<SpecialistType, PowerModule> = {
  SEO: "SEO",
  DESIGNER: "DESIGN",
  SHOOT: "SHOOT",
  CONTENT: "CONTENT",
  ADS: "ADS",
  WEBSITE: "WEBSITE",
  BRANDING: "BRANDING",
  // Support works the ticket queue; no separate power module (Run15).
  SUPPORT: "TICKETS",
  // Finance/Ops works finance checks; FINANCE module is view-only by
  // construction for non-admins (D-13), so no new power surface.
  FINANCE_OPS: "FINANCE",
};

/** Handoff state machine (D-16). One owner, one deadline, one approval gate.
 *  Stages: DRAFT → IN_REVIEW → APPROVED → DELIVERED_TO_CLIENT, with
 *  CHANGES_REQUESTED looping back to IN_REVIEW. No other transitions exist. */
export const HANDOFF_STAGES = [
  "DRAFT",
  "IN_REVIEW",
  "CHANGES_REQUESTED",
  "APPROVED",
  "DELIVERED_TO_CLIENT",
] as const;
export type HandoffStage = (typeof HANDOFF_STAGES)[number];

export const HANDOFF_TRANSITIONS: Record<HandoffStage, readonly HandoffStage[]> = {
  DRAFT: ["IN_REVIEW"],
  IN_REVIEW: ["APPROVED", "CHANGES_REQUESTED"],
  CHANGES_REQUESTED: ["IN_REVIEW"],
  APPROVED: ["DELIVERED_TO_CLIENT"],
  DELIVERED_TO_CLIENT: [],
};

/** Preview-as-member (D-15). Logged, read-only, expiring. Never a demo
 *  switcher: it requires a live Super Admin token + a real member id, and
 *  it cannot target SUPER_ADMIN or AUDITOR. */
export const PREVIEW = {
  defaultMinutes: 15,
  maxMinutes: 60,
} as const;

/** ---------------------------------------------------------------------------
 * Founder elaboration 7 Dec 2026 ~19:56 IST: assignment, comms, notifications,
 * docs vault. CHOSEN DEFAULTS, review after first 3 real clients.
 * ------------------------------------------------------------------------ */

/** Task priorities. Deadlines (dueDate) say WHEN; priority says how
 *  urgently. URGENT is for client-visible deadlines at risk, never routine. */
export const TASK_PRIORITIES = ["LOW", "MEDIUM", "HIGH", "URGENT"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

/** Notification categories — the seven the founder named, for TEAM and
 *  CLIENT recipients alike. Windows are CHOSEN DEFAULTS. */
export const NOTIFICATION_CATEGORIES = [
  "DUE_SOON",
  "OVERDUE",
  "APPROVAL_WAITING",
  "CLIENT_WAITING",
  "TOKEN_EXPIRY",
  "INVOICE_DUE",
  "RENEWAL_DUE",
  "SECURITY_ALERT",
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const NOTIFICATION_CHANNELS = ["IN_APP", "EMAIL", "WHATSAPP"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

/** Reminder windows (hours/days before the event, or age after it). */
export const NOTIFICATION_WINDOWS = {
  /** "Due soon" fires when the deadline is inside this window. */
  dueSoonHours: 48,
  /** "Approval waiting" fires when an approval has sat PENDING this long. */
  approvalWaitingHours: 48,
  /** "Client waiting" fires when a ticket has waited on the client this long. */
  clientWaitingHours: 48,
  /** "Invoice due" fires this many days before the due date. */
  invoiceDueDays: 3,
  /** "Renewal due" fires at each of these days before the contract ends. */
  renewalDueDays: [30, 14, 7],
  /** Token expiry reuses D-03e: warnings at 14/7/3 days (THRESHOLDS). */
} as const;

/** Vault document types. */
export const VAULT_DOC_TYPES = [
  "AGREEMENT",
  "SOW",
  "NDA",
  "INVOICE",
  "BRAND_ASSET",
  "OTHER",
] as const;
export type VaultDocType = (typeof VAULT_DOC_TYPES)[number];

/** Thread scopes: one thread per client, per task, or per project. A thread
 *  NEVER spans two clients — the tenant is part of the thread's identity. */
export const THREAD_SCOPES = ["CLIENT", "TASK", "PROJECT"] as const;
export type ThreadScope = (typeof THREAD_SCOPES)[number];

/** Run15 canonical entity model (additive). */
export * from "./canonical";
