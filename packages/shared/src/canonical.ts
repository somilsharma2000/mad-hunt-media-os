// Run15 canonical entity model — the ONE contract reconciling the three
// previously disconnected models (frontend seed in apps/web/src/lib/data.ts,
// in-memory domain in apps/api/src/domain/types.ts, Prisma schema).
// Additive only: nothing here renames or removes an existing export.
// Full mapping/state-machine/scope rationale:
// research_notes/agency-os/run15/02-CANONICAL-MODEL.md
//
// Canonical naming: Prisma model names win (Tenant = Client,
// Connection = IntegrationConnection, Contract = Agreement,
// PowerGrant = Grant, ClientAssignment = Assignment). Money is integer
// paise. Every client-owned row carries tenantId; agency-level rows have
// tenantId = null and are Super-Admin scoped unless stated otherwise.

import type { Role } from "./index";

/** Integer paise. Rupees are a display projection only, never stored. */
export type Paise = number;

/** Role spelling map: canonical (Prisma/shared) <-> web <-> domain.
 *  VENDOR/AUDITOR exist only canonically; web/domain must not invent them. */
export const WEB_ROLE_FOR_CANONICAL: Partial<Record<Role, string>> = {
  SUPER_ADMIN: "super_admin",
  ADMIN: "admin",
  ACCOUNT_MANAGER: "account_manager",
  TEAM: "team",
  CLIENT: "client",
};
export const DOMAIN_ROLE_FOR_CANONICAL: Partial<Record<Role, string>> = {
  SUPER_ADMIN: "SA",
  ADMIN: "ADMIN",
  ACCOUNT_MANAGER: "AM",
  TEAM: "TEAM",
  CLIENT: "CLIENT",
};

/** Tenant/client scope every query must resolve before reading rows. */
export type TenantScope =
  | { kind: "all" } // SUPER_ADMIN; ADMIN (money fields still stripped)
  | { kind: "assigned"; tenantIds: readonly string[] } // AM / granted TEAM
  | { kind: "own"; tenantId: string } // CLIENT login
  | { kind: "none" }; // fail closed

export const CLIENT_STATUSES = [
  "SETUP_PENDING",
  "ONBOARDING",
  "ACTIVE",
  "PAUSED",
  "OFFBOARDING",
  "ARCHIVED",
  "CHURNED",
] as const;
export type ClientStatus = (typeof CLIENT_STATUSES)[number];
export const CLIENT_TRANSITIONS: Record<ClientStatus, readonly ClientStatus[]> = {
  SETUP_PENDING: ["ONBOARDING", "ARCHIVED"],
  ONBOARDING: ["ACTIVE", "PAUSED", "ARCHIVED"],
  ACTIVE: ["PAUSED", "OFFBOARDING"],
  PAUSED: ["ACTIVE", "OFFBOARDING"],
  OFFBOARDING: ["ARCHIVED", "CHURNED"],
  ARCHIVED: [],
  CHURNED: [],
};
/** Web seed spells these lowercase (active/paused/setup_pending). */
export const WEB_CLIENT_STATUS: Partial<Record<ClientStatus, string>> = {
  ACTIVE: "active",
  PAUSED: "paused",
  SETUP_PENDING: "setup_pending",
};

/** Roster evidence: how a client name entered the OS. Evidence is not
 *  operating data — a SETUP_PENDING roster client has no invented money,
 *  contacts, services, tasks or metrics until setup supplies them. */
export const CLIENT_RELATIONSHIP_KINDS = [
  "UNKNOWN",
  "WEBSITE_LOGO_ROSTER",
  "CONFIRMED_CLIENT",
  "HOUSE_CLIENT",
  "SOCIAL_EVIDENCE_CLIENT",
] as const;
export type ClientRelationshipKind = (typeof CLIENT_RELATIONSHIP_KINDS)[number];

export const CLIENT_EVIDENCE_KINDS = [
  "NONE",
  "WEBSITE_LOGO",
  "WEBSITE_LOGO_AND_CASE_STUDY",
  "WEBSITE_CASE_STUDY",
  "SOCIAL_EVIDENCE",
] as const;
export type ClientEvidenceKind = (typeof CLIENT_EVIDENCE_KINDS)[number];

/** The 9 evidenced roster entries (Run 14) in canonical terms.
 *  Labels mirror apps/web/src/lib/data.ts relationship/evidence strings. */
export const ROSTER_EVIDENCE = [
  { slug: "cloudsetu", name: "CloudSetu", relationshipKind: "WEBSITE_LOGO_ROSTER", evidenceKind: "WEBSITE_LOGO", evidenceNote: "Website logo roster — placement to confirm" },
  { slug: "sina", name: "Sina", relationshipKind: "WEBSITE_LOGO_ROSTER", evidenceKind: "WEBSITE_LOGO", evidenceNote: "Website logo roster — placement to confirm; entity not independently verified" },
  { slug: "gudha-gems", name: "Gudha Gems", relationshipKind: "WEBSITE_LOGO_ROSTER", evidenceKind: "WEBSITE_LOGO", evidenceNote: "Website logo roster — placement to confirm" },
  { slug: "ananta-diagnostics", name: "Ananta Diagnostics", relationshipKind: "WEBSITE_LOGO_ROSTER", evidenceKind: "WEBSITE_LOGO", evidenceNote: "Website logo roster — placement to confirm" },
  { slug: "propil", name: "PROPIL", relationshipKind: "WEBSITE_LOGO_ROSTER", evidenceKind: "WEBSITE_LOGO", evidenceNote: "Website logo roster — placement to confirm" },
  { slug: "roop-by-manisha", name: "Roop by Manisha", relationshipKind: "CONFIRMED_CLIENT", evidenceKind: "WEBSITE_LOGO_AND_CASE_STUDY", evidenceNote: "Confirmed client — website logo + case study" },
  { slug: "skilluplemon", name: "SkillUpLemon", relationshipKind: "HOUSE_CLIENT", evidenceKind: "WEBSITE_CASE_STUDY", evidenceNote: "House client; website SEO case study (website claims only)" },
  { slug: "tr-health-club", name: "TR Health Club", relationshipKind: "SOCIAL_EVIDENCE_CLIENT", evidenceKind: "SOCIAL_EVIDENCE", evidenceNote: "Social case-study/work evidence; website logo presence not independently rendered-verified" },
  { slug: "vaanijyam", name: "Vaanijyam", relationshipKind: "SOCIAL_EVIDENCE_CLIENT", evidenceKind: "SOCIAL_EVIDENCE", evidenceNote: "Social case-study/work evidence; website logo presence not independently rendered-verified" },
] as const satisfies ReadonlyArray<{
  slug: string;
  name: string;
  relationshipKind: ClientRelationshipKind;
  evidenceKind: ClientEvidenceKind;
  evidenceNote: string;
}>;

/** User lifecycle is derived from timestamps + isActive (no second status
 *  column to drift): invitedAt -> active -> suspendedAt -> offboardedAt. */
export const USER_LIFECYCLE = ["INVITED", "ACTIVE", "SUSPENDED", "OFFBOARDED"] as const;
export type UserLifecycle = (typeof USER_LIFECYCLE)[number];

export const ASSIGNMENT_KINDS = ["ACCOUNT_MANAGER", "TEAM"] as const;
export type AssignmentKind = (typeof ASSIGNMENT_KINDS)[number];

/** Lead pipeline spine (Prisma LeadStage). Domain NEW/CONTACTED/QUALIFIED/
 *  WON map onto LEAD/DISCOVERY/DISCOVERY/SIGNED_CONTRACT. Conversion sets
 *  Lead.tenantId; a lead is never a second client record. */
export const LEAD_STAGES = [
  "LEAD", "DISCOVERY", "PROPOSAL", "SIGNED_CONTRACT", "ONBOARDING",
  "KICKOFF", "MONTHLY_WORK", "REPORT", "RENEW", "LOST",
] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

export const PROPOSAL_STATUSES = [
  "DRAFT", "SENT", "ACCEPTED", "REJECTED", "EXPIRED", "WITHDRAWN",
] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];
export const PROPOSAL_TRANSITIONS: Record<ProposalStatus, readonly ProposalStatus[]> = {
  DRAFT: ["SENT", "WITHDRAWN"],
  SENT: ["ACCEPTED", "REJECTED", "EXPIRED", "WITHDRAWN"],
  ACCEPTED: [], REJECTED: [], EXPIRED: [], WITHDRAWN: [],
};

export const PROJECT_STATUSES = ["ACTIVE", "PAUSED", "COMPLETED", "CANCELLED"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export const PROJECT_TRANSITIONS: Record<ProjectStatus, readonly ProjectStatus[]> = {
  ACTIVE: ["PAUSED", "COMPLETED", "CANCELLED"],
  PAUSED: ["ACTIVE", "CANCELLED"],
  COMPLETED: [], CANCELLED: [],
};

export const TASK_STATUSES = [
  "TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED", "DONE", "CANCELLED",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  TODO: ["IN_PROGRESS", "BLOCKED", "CANCELLED"],
  IN_PROGRESS: ["IN_REVIEW", "BLOCKED", "CANCELLED"],
  IN_REVIEW: ["IN_PROGRESS", "DONE", "BLOCKED"],
  BLOCKED: ["TODO", "IN_PROGRESS", "CANCELLED"],
  DONE: [], CANCELLED: [],
};

export const APPROVAL_STATUSES = [
  "PENDING", "APPROVED", "CHANGES_REQUESTED", "REJECTED",
  "SUPERSEDED", "EXPIRED", "CANCELLED",
] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];
export const APPROVAL_TRANSITIONS: Record<ApprovalStatus, readonly ApprovalStatus[]> = {
  PENDING: ["APPROVED", "CHANGES_REQUESTED", "REJECTED", "SUPERSEDED", "EXPIRED", "CANCELLED"],
  APPROVED: ["SUPERSEDED"],
  CHANGES_REQUESTED: ["SUPERSEDED", "CANCELLED"],
  REJECTED: [], SUPERSEDED: [], EXPIRED: [], CANCELLED: [],
};

export const TICKET_STATUSES = [
  "OPEN", "IN_PROGRESS", "WAITING_ON_CLIENT", "RESOLVED", "CLOSED",
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const TICKET_TRANSITIONS: Record<TicketStatus, readonly TicketStatus[]> = {
  OPEN: ["IN_PROGRESS", "WAITING_ON_CLIENT", "RESOLVED"],
  IN_PROGRESS: ["WAITING_ON_CLIENT", "RESOLVED"],
  WAITING_ON_CLIENT: ["IN_PROGRESS", "RESOLVED"],
  RESOLVED: ["CLOSED", "OPEN"],
  CLOSED: ["OPEN"],
};
/** Domain spells WAITING_ON_CLIENT as WAITING_CLIENT. */
export const DOMAIN_TICKET_STATUS: Partial<Record<TicketStatus, string>> = {
  WAITING_ON_CLIENT: "WAITING_CLIENT",
};

/** UNPAID is the legacy post-SENT unpaid state (existing rows/default);
 *  new invoices start DRAFT and move forward only. OVERDUE is derived
 *  from dueDate nightly but stored for query speed — never hand-set. */
export const INVOICE_STATUSES = [
  "DRAFT", "ISSUED", "SENT", "UNPAID", "PARTIALLY_PAID",
  "PAID", "OVERDUE", "DISPUTED", "VOID",
] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export const INVOICE_TRANSITIONS: Record<InvoiceStatus, readonly InvoiceStatus[]> = {
  DRAFT: ["ISSUED", "VOID"],
  ISSUED: ["SENT", "VOID"],
  SENT: ["UNPAID", "PARTIALLY_PAID", "PAID", "OVERDUE", "DISPUTED", "VOID"],
  UNPAID: ["PARTIALLY_PAID", "PAID", "OVERDUE", "DISPUTED", "VOID"],
  PARTIALLY_PAID: ["PAID", "OVERDUE", "DISPUTED"],
  OVERDUE: ["PARTIALLY_PAID", "PAID", "DISPUTED", "VOID"],
  DISPUTED: ["UNPAID", "PARTIALLY_PAID", "PAID", "VOID"],
  PAID: [], VOID: [],
};

export const PAYMENT_STATUSES = [
  "INITIATED", "AUTHORIZED", "CAPTURED", "FAILED", "REFUNDED", "PARTIALLY_REFUNDED",
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export const PAYMENT_TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  INITIATED: ["AUTHORIZED", "CAPTURED", "FAILED"],
  AUTHORIZED: ["CAPTURED", "FAILED"],
  CAPTURED: ["REFUNDED", "PARTIALLY_REFUNDED"],
  PARTIALLY_REFUNDED: ["REFUNDED"],
  FAILED: [], REFUNDED: [],
};

export const RETAINER_STATUSES = ["DRAFT", "ACTIVE", "PAUSED", "ENDED"] as const;
export type RetainerStatus = (typeof RETAINER_STATUSES)[number];

export const CREDIT_NOTE_STATUSES = ["DRAFT", "ISSUED", "APPLIED", "VOID"] as const;
export type CreditNoteStatus = (typeof CREDIT_NOTE_STATUSES)[number];

export const REPORT_STATUSES = [
  "DRAFT", "IN_REVIEW", "APPROVED", "PUBLISHED", "SUPERSEDED", "ARCHIVED",
] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];
export const REPORT_TRANSITIONS: Record<ReportStatus, readonly ReportStatus[]> = {
  DRAFT: ["IN_REVIEW", "ARCHIVED"],
  IN_REVIEW: ["APPROVED", "DRAFT"],
  APPROVED: ["PUBLISHED"],
  PUBLISHED: ["SUPERSEDED", "ARCHIVED"],
  SUPERSEDED: ["ARCHIVED"],
  ARCHIVED: [],
};

export const REPORT_SECTION_KINDS = [
  "SUMMARY", "KPI", "CHART", "NARRATIVE", "BAD_NEWS", "VERDICT", "NEXT_STEPS",
] as const;
export type ReportSectionKind = (typeof REPORT_SECTION_KINDS)[number];

export const AGREEMENT_STATUSES = [
  "DRAFT", "SENT", "SIGNED", "ACTIVE", "EXPIRING",
  "RENEWED", "EXPIRED", "TERMINATED", "VOID",
] as const;
export type AgreementStatus = (typeof AGREEMENT_STATUSES)[number];
export const AGREEMENT_TRANSITIONS: Record<AgreementStatus, readonly AgreementStatus[]> = {
  DRAFT: ["SENT", "VOID"],
  SENT: ["SIGNED", "VOID"],
  SIGNED: ["ACTIVE", "TERMINATED"],
  ACTIVE: ["EXPIRING", "TERMINATED"],
  EXPIRING: ["RENEWED", "EXPIRED", "TERMINATED"],
  RENEWED: ["ACTIVE"],
  EXPIRED: [], TERMINATED: [], VOID: [],
};

export const BREAK_GLASS_STATUSES = [
  "REQUESTED", "ACTIVE", "EXPIRED", "REVOKED", "REVIEWED",
] as const;
export type BreakGlassStatus = (typeof BREAK_GLASS_STATUSES)[number];
export const BREAK_GLASS_TRANSITIONS: Record<BreakGlassStatus, readonly BreakGlassStatus[]> = {
  REQUESTED: ["ACTIVE", "REVOKED"],
  ACTIVE: ["EXPIRED", "REVOKED"],
  EXPIRED: ["REVIEWED"],
  REVOKED: ["REVIEWED"],
  REVIEWED: [],
};

export const OUTBOX_STATUSES = [
  "PENDING", "PROCESSING", "DELIVERED", "FAILED", "DEAD_LETTER",
] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const F120_ITEM_STATUSES = [
  "NOT_STARTED", "INVENTORIED", "IN_PROGRESS", "VERIFIED", "BLOCKED", "NOT_APPLICABLE",
] as const;
export type F120ItemStatus = (typeof F120_ITEM_STATUSES)[number];

/** Canonical entity registry: name -> Prisma model + tenant scope rule.
 *  "tenant" = tenantId required; "tenant?" = nullable (agency-level rows
 *  exist); "agency" = single-agency scope; "derived" = no stored truth. */
export const CANONICAL_ENTITIES = {
  Agency: { model: "Agency", scope: "agency" },
  User: { model: "User", scope: "tenant?" },
  Role: { model: "RoleDefinition", scope: "agency" },
  Grant: { model: "PowerGrant", scope: "tenant?" },
  Client: { model: "Tenant", scope: "agency" },
  ClientContact: { model: "ClientContact", scope: "tenant" },
  Assignment: { model: "ClientAssignment", scope: "tenant" },
  Lead: { model: "Lead", scope: "tenant?" },
  Proposal: { model: "Proposal", scope: "tenant?" },
  Project: { model: "Project", scope: "tenant" },
  Task: { model: "Task", scope: "tenant" },
  Approval: { model: "Approval", scope: "tenant" },
  ApprovalVersion: { model: "ApprovalVersion", scope: "tenant" },
  Ticket: { model: "Ticket", scope: "tenant" },
  TicketMessage: { model: "TicketMessage", scope: "tenant" },
  Invoice: { model: "Invoice", scope: "tenant" },
  Payment: { model: "Payment", scope: "tenant" },
  CreditNote: { model: "CreditNote", scope: "tenant" },
  Retainer: { model: "Retainer", scope: "tenant" },
  CostMargin: { model: "CostEntry", scope: "tenant?" },
  TaxProfile: { model: "TaxProfile", scope: "tenant?" },
  Report: { model: "Report", scope: "tenant" },
  ReportSection: { model: "ReportSection", scope: "tenant" },
  MetricSnapshot: { model: "MetricSnapshot", scope: "tenant" },
  Integration: { model: "Connection", scope: "tenant?" },
  Notification: { model: "Notification", scope: "tenant?" },
  Audit: { model: "AuditLog", scope: "tenant?" },
  Settings: { model: "Setting", scope: "agency" },
  BreakGlass: { model: "BreakGlassGrant", scope: "agency" },
  Capacity: { model: "CapacityProfile", scope: "agency" },
  Outbox: { model: "OutboxEvent", scope: "tenant?" },
  WebhookEvent: { model: "WebhookEvent", scope: "tenant?" },
  F120Tracker: { model: "F120Item", scope: "tenant?" },
  Workload: { model: "derived", scope: "derived" },
  Margin: { model: "derived", scope: "derived" },
} as const;
export type CanonicalEntity = keyof typeof CANONICAL_ENTITIES;
