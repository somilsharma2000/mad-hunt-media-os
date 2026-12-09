// Core domain types / DTO contract for Mad Hunt Media OS.
// R26: these are the wire projections of the canonical DB service
// (canonical-domain.service.ts). The in-memory DomainService remains a
// test-fixture engine only and is NOT wired at runtime. Fields the DB
// schema cannot represent are optional/null with a named setup-pending
// reason in the run26 docs — never invented.
export type Role = "SA" | "ADMIN" | "TEAM" | "AM" | "CLIENT";
export type Permission =
  | "approval:decide" | "report:publish" | "settings:write"
  | "lead:manage" | "money:read" | "task:assign";
/** userId alone = repo-derived actor (tests/seed). The optional DB-identity
 *  fields are populated ONLY by DomainController from the guard-installed
 *  TenantContext (verified Keycloak sub -> DB User row) — never from
 *  request body/query — and let a real DB actor map into the domain engine
 *  (audit D-01) instead of being forbidden for not being a seed user. */
export interface ActorContext {
  userId: string;
  dbRole?: string; // DB Role enum value, guard-derived only
  tenantId?: string | null;
  accessibleTenantIds?: string[] | null;
  isActive?: boolean;
  /** Guard-derived only: client contact type + craft(s) (Run25-D). */
  contactType?: string | null;
  specialistTypes?: string[];
}
export interface User {
  id: string; name: string; role: Role; specialist?: string;
  /** Multi-hat crafts (B-08); first = primary. Legacy `specialist` kept. */
  specialistTypes?: string[];
  contactType?: string;
  clientId?: string; /** null = no CapacityProfile row yet (setup-pending), never invented. */
  capacityHoursPerWeek: number | null; active: boolean;
}
export interface Grant {
  id: string; userId: string;
  /** Legacy permission string when mappable, else `module:action`. */
  permission: Permission | string; clientId?: string;
  /** null = no expiry on the PowerGrant row. */
  expiresAt: string | null; revokedAt?: string; grantedBy: string;
}
/** Canonical lifecycle (packages/shared CLIENT_STATUSES / Prisma ClientStatus). */
export type ClientStatus =
  | "SETUP_PENDING" | "ONBOARDING" | "ACTIVE" | "PAUSED"
  | "OFFBOARDING" | "ARCHIVED" | "CHURNED";
export type ClientRelationshipKind =
  | "UNKNOWN" | "WEBSITE_LOGO_ROSTER" | "CONFIRMED_CLIENT"
  | "HOUSE_CLIENT" | "SOCIAL_EVIDENCE_CLIENT";
export type ClientEvidenceKind =
  | "NONE" | "WEBSITE_LOGO" | "WEBSITE_LOGO_AND_CASE_STUDY"
  | "WEBSITE_CASE_STUDY" | "SOCIAL_EVIDENCE";
export interface Client {
  id: string; name: string; status: ClientStatus;
  /** Money projection: SA in list/detail; AM assigned-only via the
   *  dedicated money endpoint. null/absent = not added yet (setup
   *  pending) — NEVER coerced to 0 and never invented for the roster. */
  retainerAmount?: number | null; currency: string;
  relationshipKind?: ClientRelationshipKind;
  evidenceKind?: ClientEvidenceKind;
  /** R38-B (C-11): present only when CHURNED with a recorded reason. */
  churnReason?: string; churnNote?: string | null;
}
/** Home summary over the actor-scoped roster only (not agency-wide
 *  totals for scoped roles). retainerTotal is null unless the actor may
 *  see money (SA, or AM over assigned clients) AND at least one scoped
 *  client actually has a retainer — setup-pending roster => null. */
export interface HomeSummary {
  rosterTotal: number; setupPending: number; onboarding: number;
  active: number; paused: number; offboarding: number;
  archived: number; churned: number;
  retainerTotal: number | null; currency: string | null;
  source: "LOCAL_ROSTER_SEED" | "LOCAL_DUMMY_IN_MEMORY" | "DB_CANONICAL";
}
export interface Assignment { id: string; userId: string; clientId: string; kind: "AM" | "TEAM"; active: boolean }
export type LeadStatus = "NEW" | "CONTACTED" | "QUALIFIED" | "PROPOSAL" | "WON" | "LOST";
export interface Lead {
  id: string; name: string; /** DB Lead has no company column (schema need); absent, never faked. */
  company?: string; status: LeadStatus;
  ownerId?: string; estimatedValue?: number; // money: SA-only projection
}
export type ProjectStatus = "PLANNED" | "ACTIVE" | "ON_HOLD" | "DONE" | "CANCELLED";
export interface Project { id: string; clientId: string; title: string; status: ProjectStatus }
export type TaskStatus = "TODO" | "IN_PROGRESS" | "IN_REVIEW" | "BLOCKED" | "DONE" | "CANCELLED";
export type TaskPriority = "LOW" | "MEDIUM" | "HIGH" | "URGENT";
export interface Task {
  id: string; projectId: string; clientId: string; title: string;
  assigneeId?: string; status: TaskStatus; estimateHours: number; dueAt?: string;
  /** Daily fabric (B-09/B-10): brief/priority/module mandatory at create;
   *  optional on the type only so pre-Run25 seed rows remain readable. */
  brief?: string; priority?: TaskPriority; module?: string;
  blockedReason?: string; dependsOnTaskIds?: string[];
  craftOverrideReason?: string;
}
export type ApprovalStatus = "PENDING" | "APPROVED" | "CHANGES_REQUESTED" | "REJECTED" | "CANCELLED";
export interface Approval {
  id: string; clientId: string; subjectType: string; subjectId: string; title: string;
  makerId: string; status: ApprovalStatus;
  version: number;   // content version submitted for decision (version lock)
  revision: number;  // optimistic-concurrency token, bumps on every mutation
  decidedBy?: string; decidedAt?: string;
  /** Change/rejection note returned to the maker (B-03); artefact binding. */
  decisionNote?: string; artefactSha256?: string;
  /** The ONE named approver (maker != approver enforced server-side);
   *  a client decider must also be OWNER/APPROVER contact type. */
  assignedApproverId?: string;
}
export type TicketPriority = "P1" | "P2" | "P3" | "P4";
export type TicketStatus = "OPEN" | "IN_PROGRESS" | "WAITING_CLIENT" | "RESOLVED" | "CLOSED";
export interface Ticket {
  id: string; clientId: string; title: string; priority: TicketPriority; status: TicketStatus;
  createdAt: string; firstResponseDueAt: string; resolutionDueAt: string;
  firstRespondedAt?: string; resolvedAt?: string;
  /** Routing fabric (B-12/B-13): category -> fixing craft queue. */
  description?: string; category?: string; routedCraft?: string; assigneeId?: string;
  slaPauses?: { pausedAt: string; resumedAt?: string; reason: string }[];
}
export interface SlaView {
  responseDueAt: string; resolutionDueAt: string;
  responseBreached: boolean; resolutionBreached: boolean;
}
export type TicketView = Ticket & { sla: SlaView };
export interface TicketMessage {
  id: string; ticketId: string; authorId: string; body: string;
  internal: boolean; createdAt: string;
}
export const REPORT_SECTIONS = ["summary", "performance", "content", "ads", "insights", "nextSteps"] as const;
export type ReportSection = (typeof REPORT_SECTIONS)[number];
export type ReportStatus = "DRAFT" | "IN_REVIEW" | "APPROVED" | "PUBLISHED" | "ARCHIVED";
/** R38-B (C-19): canonical figure refs per section + KPI labels. */
export interface ReportFigureDto { metricSnapshotId: string; displayedValue: number }
export interface ReportSectionLabels {
  source: string; attributionWindow: string; lastSyncAt: string;
}
export interface Report {
  id: string; clientId: string; title: string; status: ReportStatus; makerId: string;
  sections: Partial<Record<ReportSection, string>>;
  sectionFigures?: Partial<Record<ReportSection, ReportFigureDto[]>>;
  verdict?: string; badNews?: string;
  version: number; revision: number;
  approvedVersion?: number; approvedBy?: string; publishedAt?: string;
}
export interface FileMeta {
  id: string; clientId: string; name: string; mime?: string; sizeBytes?: number;
  /** DB File has no client-visibility column yet: UNKNOWN_SETUP_PENDING
   *  is the honest value until Team B adds File.visibility. */
  visibility: "INTERNAL" | "CLIENT" | "UNKNOWN_SETUP_PENDING"; uploadedBy?: string;
}
export type AgreementStatus = "DRAFT" | "SENT" | "SIGNED" | "EXPIRED" | "VOID";
export interface Agreement {
  id: string; clientId: string; /** DB Contract has no title/amount columns; absent. */
  title?: string; status: AgreementStatus;
  amount?: number; signedAt?: string; // money: SA + owning client only
}
export interface Setting { key: string; value: unknown; updatedBy: string; updatedAt: string }
export interface AuditEvent {
  id: string; seq: number; at: string; actorId: string; action: string;
  entityType: string; entityId: string; details: Record<string, unknown>;
}
export interface Workload { userId: string; capacityHoursPerWeek: number | null; allocatedOpenHours: number; remainingHours: number | null; openTaskCount: number }

// ---- DTOs (API contract) ----
export interface Command { idempotencyKey?: string }
export interface CreateUserDto extends Command { name: string; role: Role; specialist?: string; clientId?: string; capacityHoursPerWeek?: number }
export interface GrantDto extends Command { userId: string; permission: Permission; clientId?: string; expiresAt: string }
export interface CreateClientDto extends Command { name: string; retainerAmount?: number; currency?: string }
export interface AssignDto extends Command { userId: string; clientId: string; kind: "AM" | "TEAM" }
export interface CreateLeadDto extends Command { name: string; company: string; ownerId?: string; estimatedValue?: number }
export interface CreateProjectDto extends Command { clientId: string; title: string }
export interface CreateTaskDto extends Command { projectId: string; title: string; brief: string; priority: TaskPriority; module: string; assigneeId?: string; estimateHours?: number; dueAt?: string; dependsOnTaskIds?: string[]; craftOverrideReason?: string }
export interface CreateApprovalDto extends Command { clientId: string; subjectType: string; subjectId: string; title: string; artefactSha256?: string }
export interface DecideApprovalDto extends Command { decision: "APPROVED" | "CHANGES_REQUESTED" | "REJECTED"; expectedVersion: number; expectedRevision: number; decisionNote?: string }
export interface CreateTicketDto extends Command { clientId: string; title: string; priority: TicketPriority; category: string; description?: string; assigneeId?: string }
export interface AddMessageDto extends Command { body: string; internal?: boolean }
export interface CreateReportDto extends Command { clientId: string; title: string; sections?: Partial<Record<ReportSection, string>>; sectionFigures?: Partial<Record<ReportSection, ReportFigureDto[]>>; sectionLabels?: Partial<Record<ReportSection, ReportSectionLabels>>; verdict?: string; badNews?: string }
export interface UpdateReportDto extends Command { sections?: Partial<Record<ReportSection, string>>; sectionFigures?: Partial<Record<ReportSection, ReportFigureDto[]>>; sectionLabels?: Partial<Record<ReportSection, ReportSectionLabels>>; verdict?: string; badNews?: string; expectedRevision?: number }
export interface CreateFileDto extends Command { clientId: string; name: string; mime: string; sizeBytes: number; visibility: "INTERNAL" | "CLIENT" }
export interface CreateAgreementDto extends Command { clientId: string; title: string; amount?: number }
export interface UpdateSettingDto extends Command { key: string; value: unknown }
