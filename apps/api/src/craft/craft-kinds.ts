// R27-C: craft entity registry for CRUD routes. Schema-backed kinds map
// 1:1 to R26-B Prisma models. DESIGNER/BRANDING have NO R26 model
// (design-asset/brand-asset were MODEL_ONLY_SCHEMA_PENDING in
// work/craft-registry.ts) — they are registered here so routes/authz/
// validation exist, but the production repository fails closed
// SCHEMA_PENDING for them; no schema is invented in this run.
import type { SpecialistType } from "@agency-os/shared";

export type CraftFieldType = "string" | "int" | "bool" | "date" | "stringArray";
export interface CraftFieldSpec {
  type: CraftFieldType;
  required?: boolean;
  enum?: readonly string[];
  max?: number;
  /** Money-adjacent (ad budget): break-glass/Admin zero-money law applies. */
  money?: boolean;
}

export interface CraftKindSpec {
  craftSlug: string;
  kind: string;
  craft: SpecialistType;
  /** Prisma delegate name, or null when no schema model exists. */
  delegate: string | null;
  defaultStatus: string;
  fields: Record<string, CraftFieldSpec>;
}

const s = (required = false, max = 500): CraftFieldSpec => ({ type: "string", required, max });
const d = (required = false): CraftFieldSpec => ({ type: "date", required });

export const CRAFT_STATUSES = ["DRAFT", "SCHEDULED", "ACTIVE", "PAUSED", "DONE", "ARCHIVED"] as const;
/** Status machine: ARCHIVED is terminal; no skipping back to DRAFT. */
export const CRAFT_TRANSITIONS: Record<string, readonly string[]> = {
  DRAFT: ["SCHEDULED", "ACTIVE", "ARCHIVED"],
  SCHEDULED: ["ACTIVE", "PAUSED", "ARCHIVED"],
  ACTIVE: ["PAUSED", "DONE", "ARCHIVED"],
  PAUSED: ["ACTIVE", "ARCHIVED"],
  DONE: ["ARCHIVED"],
  ARCHIVED: [],
};
/** CraftStatus values a client may ever see (subset of policy.ts
 *  CLIENT_VISIBLE_STATUSES intersected with CraftStatus). */
export const CLIENT_VISIBLE_CRAFT_STATUSES: ReadonlySet<string> = new Set(["ACTIVE", "DONE"]);

export const CRAFT_KINDS: readonly CraftKindSpec[] = [
  { craftSlug: "seo", kind: "keyword-sets", craft: "SEO", delegate: "keywordSet", defaultStatus: "DRAFT",
    fields: { title: s(true), keywords: { type: "stringArray" }, intent: s(true, 200), targetUrl: s(false, 2000), locale: s(false, 50) } },
  { craftSlug: "design", kind: "design-assets", craft: "DESIGNER", delegate: null, defaultStatus: "DRAFT",
    fields: { title: s(true), format: s(true, 100), briefTaskId: s(false, 100), assetUrl: s(false, 2000) } },
  { craftSlug: "content", kind: "calendar-items", craft: "CONTENT", delegate: "contentCalendarItem", defaultStatus: "DRAFT",
    fields: { title: s(true), channel: s(true, 100), publishAt: d(true), approvalId: s(false, 100), claimId: s(false, 100) } },
  { craftSlug: "content", kind: "podcast-episodes", craft: "CONTENT", delegate: "podcastEpisode", defaultStatus: "DRAFT",
    fields: { title: s(true), guestOrTopic: s(true), recordAt: d(), publishAt: d() } },
  { craftSlug: "shoot", kind: "shoots", craft: "SHOOT", delegate: "shoot", defaultStatus: "SCHEDULED",
    fields: { title: s(true), scheduledAt: d(true), location: s(true), consentConfirmed: { type: "bool" } } },
  { craftSlug: "ads", kind: "ad-campaigns", craft: "ADS", delegate: "adCampaign", defaultStatus: "DRAFT",
    fields: { title: s(true), platform: { type: "string", required: true, enum: ["META", "GOOGLE", "OTHER"] },
      objective: s(true, 200), dailyBudgetPaise: { type: "int", money: true },
      externalId: s(false, 200), startsAt: d(), endsAt: d() } },
  { craftSlug: "website", kind: "page-tasks", craft: "WEBSITE", delegate: "websitePageTask", defaultStatus: "DRAFT",
    fields: { title: s(true), url: s(true, 2000), purpose: s(true), changeSummary: s(false, 2000) } },
  { craftSlug: "branding", kind: "brand-assets", craft: "BRANDING", delegate: null, defaultStatus: "DRAFT",
    fields: { title: s(true), assetKind: s(true, 100), assetVersion: s(true, 50), assetUrl: s(false, 2000) } },
  { craftSlug: "support", kind: "whatsapp-template-slots", craft: "SUPPORT", delegate: "whatsAppTemplateSlot", defaultStatus: "DRAFT",
    fields: { title: s(true), templateName: s(true, 200), category: s(true, 100), language: s(true, 50),
      flowName: s(false, 200), providerStatus: s(false, 50) } },
];

export function findCraftKind(craftSlug: string, kind: string): CraftKindSpec | null {
  return CRAFT_KINDS.find((k) => k.craftSlug === craftSlug && k.kind === kind) ?? null;
}
