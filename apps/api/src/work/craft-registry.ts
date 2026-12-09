// Run25-D (audit B-05..B-08, B-29): craft registry — Finance/Ops type,
// multi-type members, minimum craft entities.
//
// R26-B update: Prisma SpecialistType now carries FINANCE_OPS and the
// MemberSpecialistType join table exists (migration 20261209050000), so
// FINANCE_OPS is DB-persistable. packages/shared SPECIALIST_TYPES is
// outside Team B files and still lists 8 — coordinator extends shared;
// isDbSpecialistType() below still means "in the shared list". Queues/
// UI wiring do not exist yet. Nothing here invents queue counts.
import { SPECIALIST_TYPES } from "@agency-os/shared";
import type { SpecialistType } from "@agency-os/shared";

export const EXTENDED_CRAFT_TYPES = SPECIALIST_TYPES; // R26 coordinator: FINANCE_OPS now in shared
export type CraftType = (typeof EXTENDED_CRAFT_TYPES)[number];

/** Crafts persistable today on the DB enum vs API-model-only. */
export const CRAFT_PERSISTENCE: Record<CraftType, "DB_ENUM" | "SCHEMA_PENDING"> = {
  SEO: "DB_ENUM", DESIGNER: "DB_ENUM", SHOOT: "DB_ENUM", CONTENT: "DB_ENUM",
  ADS: "DB_ENUM", WEBSITE: "DB_ENUM", BRANDING: "DB_ENUM", SUPPORT: "DB_ENUM",
  FINANCE_OPS: "DB_ENUM",
};

export const CRAFT_LABELS: Record<CraftType, string> = {
  SEO: "SEO Specialist", DESIGNER: "Graphic Designer", SHOOT: "Shoot / Production",
  CONTENT: "Content Specialist", ADS: "Ads Specialist", WEBSITE: "Website Specialist",
  BRANDING: "Branding / Strategy", SUPPORT: "Support", FINANCE_OPS: "Finance / Ops",
};

/** Dashboard slug per craft. SUPPORT + FINANCE_OPS were the missing routes
 *  (B-06/B-07): shared promised /specialists/support/dashboard while the
 *  controller 403'd it. */
export const CRAFT_DASHBOARD_SLUGS: Record<CraftType, string> = {
  SEO: "seo", DESIGNER: "designer", SHOOT: "shoot", CONTENT: "content",
  ADS: "ads", WEBSITE: "website", BRANDING: "branding",
  SUPPORT: "support", FINANCE_OPS: "finance-ops",
};
export const CRAFT_BY_SLUG: Record<string, CraftType> = Object.fromEntries(
  Object.entries(CRAFT_DASHBOARD_SLUGS).map(([craft, slug]) => [slug, craft as CraftType]),
);

/** Work module a task/ticket belongs to. FINANCE_OPS is its own module so
 *  billing work is never silently filed under the view-only FINANCE power. */
export const WORK_MODULES = [
  "SEO", "DESIGN", "SHOOT", "CONTENT", "ADS", "WEBSITE", "BRANDING",
  "TICKETS", "FINANCE_OPS", "CRM", "PROJECTS", "APPROVALS", "REPORTS",
] as const;
export type WorkModule = (typeof WORK_MODULES)[number];

export const MODULE_FOR_CRAFT: Record<CraftType, WorkModule> = {
  SEO: "SEO", DESIGNER: "DESIGN", SHOOT: "SHOOT", CONTENT: "CONTENT",
  ADS: "ADS", WEBSITE: "WEBSITE", BRANDING: "BRANDING",
  SUPPORT: "TICKETS", FINANCE_OPS: "FINANCE_OPS",
};
export const CRAFT_FOR_MODULE: Partial<Record<WorkModule, CraftType>> = Object.fromEntries(
  Object.entries(MODULE_FOR_CRAFT).map(([craft, mod]) => [mod, craft as CraftType]),
);

/** Legacy free-text specialist strings (seed/domain) → canonical craft. */
const LEGACY_ALIASES: Record<string, CraftType> = {
  design: "DESIGNER", designer: "DESIGNER", video: "SHOOT", shoot: "SHOOT",
  seo: "SEO", content: "CONTENT", ads: "ADS", website: "WEBSITE",
  branding: "BRANDING", support: "SUPPORT", finance: "FINANCE_OPS",
  finance_ops: "FINANCE_OPS", "finance-ops": "FINANCE_OPS", ops: "FINANCE_OPS",
};
export function normalizeCraftType(raw: string | null | undefined): CraftType | null {
  if (!raw) return null;
  if ((EXTENDED_CRAFT_TYPES as readonly string[]).includes(raw)) return raw as CraftType;
  return LEGACY_ALIASES[raw.trim().toLowerCase()] ?? null;
}

/** Multi-hat member (B-08): a member holds a SET of crafts; first = primary
 *  (the one mirrored to the legacy single DB column until the join lands).
 *  Unknown values are rejected, never silently dropped. */
export function normalizeCraftTypes(
  types: readonly (string | null | undefined)[] | null | undefined,
  legacySingle?: string | null,
): CraftType[] {
  const out: CraftType[] = [];
  for (const raw of [...(types ?? []), ...(legacySingle ? [legacySingle] : [])]) {
    if (raw == null || raw === "") continue;
    const craft = normalizeCraftType(raw);
    if (!craft) throw new Error(`Unknown craft type "${raw}" — not a specialist craft.`);
    if (!out.includes(craft)) out.push(craft);
  }
  return out;
}

export function memberCraftTypes(member: {
  specialistTypes?: readonly string[] | null;
  specialistType?: string | null;
  specialist?: string | null;
}): CraftType[] {
  return normalizeCraftTypes(member.specialistTypes, member.specialistType ?? member.specialist);
}

/** A member may open every dashboard for a craft they hold (content+shoot
 *  = both queues, one login); preview sessions are validated elsewhere. */
export function canOpenCraftDashboard(
  member: { specialistTypes?: readonly string[] | null; specialistType?: string | null; specialist?: string | null },
  wanted: CraftType,
): boolean {
  return memberCraftTypes(member).includes(wanted);
}

/** True only for crafts in the shared SPECIALIST_TYPES list (the type
 *  guard's promise). FINANCE_OPS is in the DB enum (R26-B) but not yet
 *  in shared, so it deliberately returns false here. */
export function isDbSpecialistType(craft: CraftType): craft is SpecialistType {
  return (SPECIALIST_TYPES as readonly string[]).includes(craft);
}

// --- Minimum craft entities (B-05/B-29) -----------------------------------
// Scoped models, honestly labelled: EXISTING_TABLE where Prisma already has
// the row (Task/Ticket/Approval), MODEL_ONLY_SCHEMA_PENDING where no table
// exists yet — validation law is real, persistence is not claimed.
export interface CraftEntitySpec {
  kind: string;
  craft: CraftType;
  requiredFields: readonly string[];
  persistence: "EXISTING_TABLE" | "MODEL_ONLY_SCHEMA_PENDING";
}
const spec = (kind: string, craft: CraftType, requiredFields: string[],
  persistence: CraftEntitySpec["persistence"] = "MODEL_ONLY_SCHEMA_PENDING"): CraftEntitySpec =>
  ({ kind, craft, requiredFields: ["tenantId", "title", ...requiredFields], persistence });

export const CRAFT_ENTITIES: readonly CraftEntitySpec[] = [
  spec("keyword", "SEO", ["keyword", "targetUrl", "intent"], "EXISTING_TABLE"),
  spec("seo-audit-item", "SEO", ["url", "finding", "severity"]),
  spec("design-asset", "DESIGNER", ["format", "briefTaskId"]),
  spec("shoot", "SHOOT", ["scheduledAt", "location"], "EXISTING_TABLE"),
  spec("shot", "SHOOT", ["shootId", "description"]),
  spec("content-calendar-item", "CONTENT", ["channel", "publishAt", "status"], "EXISTING_TABLE"),
  spec("podcast-episode", "CONTENT", ["guestOrTopic", "recordAt"], "EXISTING_TABLE"),
  spec("campaign", "ADS", ["platform", "objective", "dailyBudgetPaise"], "EXISTING_TABLE"),
  spec("site-page", "WEBSITE", ["url", "purpose"], "EXISTING_TABLE"),
  spec("site-change", "WEBSITE", ["url", "changeSummary"]),
  spec("brand-asset", "BRANDING", ["assetKind", "version"]),
  spec("ticket", "SUPPORT", ["category", "priority"], "EXISTING_TABLE"),
  spec("whatsapp-template", "SUPPORT", ["templateName", "category", "language"], "EXISTING_TABLE"),
  spec("finance-check", "FINANCE_OPS", ["checkKind", "period"]),
  spec("ops-checklist-item", "FINANCE_OPS", ["checklist", "dueAt"]),
];

export function craftEntitiesFor(craft: CraftType): CraftEntitySpec[] {
  return CRAFT_ENTITIES.filter((e) => e.craft === craft);
}

/** Validate a craft-entity payload against its minimum shape. Returns the
 *  list of problems (empty = valid); never coerces or invents fields. */
export function validateCraftEntity(
  craft: CraftType, kind: string, payload: Record<string, unknown>,
): string[] {
  const found = CRAFT_ENTITIES.find((e) => e.craft === craft && e.kind === kind);
  if (!found) return [`"${kind}" is not a ${craft} entity`];
  const problems: string[] = [];
  for (const field of found.requiredFields) {
    const v = payload[field];
    if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) {
      problems.push(`${field} is required`);
    }
  }
  if (kind === "campaign" && payload.dailyBudgetPaise !== undefined &&
      (!Number.isSafeInteger(payload.dailyBudgetPaise) || (payload.dailyBudgetPaise as number) < 0)) {
    problems.push("dailyBudgetPaise must be non-negative integer paise");
  }
  return problems;
}
