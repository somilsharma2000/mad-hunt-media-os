// R35-A web callers for the R27-C craft (24) + R27-B wiring (10)
// routes that shipped disabled-with-reason. Honesty contract
// (client.ts): unconfigured API => setup_pending, zero fetches; only
// a validated server body is "ok". Paths stay literal inside
// apiGet/apiPost/apiPatch/apiDelete — caller-coverage gate matches
// method + literal path. Tenant scope is server-enforced (opaque
// 404 outside scope); money/wiring triggers are Super Admin only
// server-side, revenue-truth sync likewise.
import { apiDelete, apiGet, apiPatch, apiPost } from "./client";
import type { ApiResult } from "./contracts";
import {
  parseCraftItems, parseCraftPage, parseCraftRow, parseDeletedAck,
  parseKpiTemplate, parseKpiTemplates, parseWiringReport,
  type CraftPage, type CraftRow, type DeletedAck, type KpiTemplate,
  type WiringReport,
} from "./craft-wiring-contracts";

export {
  craftDeepLink, parseCraftItems, parseCraftPage, parseCraftRow,
  parseDeletedAck, parseKpiTemplate, parseKpiTemplates, parseWiringReport,
  type CraftPage, type CraftRow, type DeletedAck, type KpiSlot,
  type KpiTemplate, type WiringReport,
} from "./craft-wiring-contracts";

const enc = encodeURIComponent;

// --- Craft kinds registry mirror (apps/api craft-kinds.ts) ---------
export type CraftField = {
  name: string; type: "string" | "int" | "bool" | "date" | "stringArray";
  required?: boolean; enum?: string[]; schemaPending?: boolean;
};
export type CraftKind = { craft: string; kind: string; label: string; fields: CraftField[] };
const s = (name: string, required = false): CraftField => ({ name, type: "string", required });
export const CRAFT_KINDS: CraftKind[] = [
  { craft: "seo", kind: "keyword-sets", label: "SEO keyword sets", fields: [s("title", true), { name: "keywords", type: "stringArray" }, s("intent", true), s("targetUrl"), s("locale")] },
  { craft: "design", kind: "design-assets", label: "Design assets (schema pending server-side)", fields: [s("title", true), s("format", true), s("briefTaskId"), s("assetUrl")] },
  { craft: "content", kind: "calendar-items", label: "Content calendar items", fields: [s("title", true), s("channel", true), { name: "publishAt", type: "date", required: true }, s("approvalId"), s("claimId")] },
  { craft: "content", kind: "podcast-episodes", label: "Podcast episodes", fields: [s("title", true), s("guestOrTopic", true), { name: "recordAt", type: "date" }, { name: "publishAt", type: "date" }] },
  { craft: "shoot", kind: "shoots", label: "Shoots", fields: [s("title", true), { name: "scheduledAt", type: "date", required: true }, s("location", true), { name: "consentConfirmed", type: "bool" }] },
  { craft: "ads", kind: "ad-campaigns", label: "Ad campaigns", fields: [s("title", true), { name: "platform", type: "string", required: true, enum: ["META", "GOOGLE", "OTHER"] }, s("objective", true), { name: "dailyBudgetPaise", type: "int" }, s("externalId"), { name: "startsAt", type: "date" }, { name: "endsAt", type: "date" }] },
  { craft: "website", kind: "page-tasks", label: "Website page tasks", fields: [s("title", true), s("url", true), s("purpose", true), s("changeSummary")] },
  { craft: "branding", kind: "brand-assets", label: "Brand assets (schema pending server-side)", fields: [s("title", true), s("assetKind", true), s("assetVersion", true), s("assetUrl")] },
  { craft: "support", kind: "whatsapp-template-slots", label: "WhatsApp template slots", fields: [s("title", true), s("templateName", true), s("category", true), s("language", true), s("flowName"), s("providerStatus")] },
];
export const CRAFT_STATUSES = ["DRAFT", "SCHEDULED", "ACTIVE", "PAUSED", "DONE", "ARCHIVED"];
export const CLAIM_TYPES = ["TREATMENT", "TRANSFORMATION", "RESULTS_PLACEMENT", "PRICE_OFFER", "STARTING_PRICE", "GENERAL"];
export const COMPETITOR_SOURCES = ["MANUAL_PUBLIC_PAGE", "MANUAL_IN_PERSON", "MANUAL_CLIENT_REPORTED", "MANUAL_OTHER"];
export const NOTIFICATION_CATEGORIES = ["DUE_SOON", "OVERDUE", "APPROVAL_WAITING", "CLIENT_WAITING", "TOKEN_EXPIRY", "INVOICE_DUE", "RENEWAL_DUE", "SECURITY_ALERT"];
export const NOTIFICATION_CHANNELS = ["IN_APP", "EMAIL", "WHATSAPP"];
export const REVENUE_TRUTH_TYPES = ["GOOGLE_BUSINESS_PROFILE", "SEARCH_CONSOLE", "INSTAGRAM", "WEBSITE", "STORE_ORDERS", "CRM_ADMISSIONS"];

// --- Generic craft CRUD (5) -----------------------------------------
export const listCraft = (t: string, craft: string, kind: string, offset = 0): Promise<ApiResult<CraftPage>> =>
  apiGet(`/api/craft/tenants/${enc(t)}/${enc(craft)}/${enc(kind)}?limit=50&offset=${offset}`, parseCraftPage);
export const createCraft = (t: string, craft: string, kind: string, body: Record<string, unknown>): Promise<ApiResult<CraftRow>> =>
  apiPost(`/api/craft/tenants/${enc(t)}/${enc(craft)}/${enc(kind)}`, body, parseCraftRow);
export const getCraft = (t: string, craft: string, kind: string, id: string): Promise<ApiResult<CraftRow>> =>
  apiGet(`/api/craft/tenants/${enc(t)}/${enc(craft)}/${enc(kind)}/${enc(id)}`, parseCraftRow);
export const updateCraft = (t: string, craft: string, kind: string, id: string, body: Record<string, unknown>): Promise<ApiResult<CraftRow>> =>
  apiPatch(`/api/craft/tenants/${enc(t)}/${enc(craft)}/${enc(kind)}/${enc(id)}`, body, parseCraftRow);
/** Server soft-archives; ack is the archived row, not a deletion. */
export const archiveCraft = (t: string, craft: string, kind: string, id: string): Promise<ApiResult<CraftRow>> =>
  apiDelete(`/api/craft/tenants/${enc(t)}/${enc(craft)}/${enc(kind)}/${enc(id)}`, parseCraftRow);

// --- Competitors + observations (7) ---------------------------------
export const listCompetitors = (t: string, offset = 0): Promise<ApiResult<CraftPage>> =>
  apiGet(`/api/craft/tenants/${enc(t)}/competitors?limit=50&offset=${offset}`, parseCraftPage);
export const createCompetitor = (t: string, body: Record<string, unknown>): Promise<ApiResult<CraftRow>> =>
  apiPost(`/api/craft/tenants/${enc(t)}/competitors`, body, parseCraftRow);
export const getCompetitor = (t: string, id: string): Promise<ApiResult<CraftRow>> =>
  apiGet(`/api/craft/tenants/${enc(t)}/competitors/${enc(id)}`, parseCraftRow);
export const updateCompetitor = (t: string, id: string, body: Record<string, unknown>): Promise<ApiResult<CraftRow>> =>
  apiPatch(`/api/craft/tenants/${enc(t)}/competitors/${enc(id)}`, body, parseCraftRow);
/** Hard delete, Super Admin only server-side. */
export const deleteCompetitor = (t: string, id: string): Promise<ApiResult<DeletedAck>> =>
  apiDelete(`/api/craft/tenants/${enc(t)}/competitors/${enc(id)}`, parseDeletedAck);
export const listObservations = (t: string, id: string): Promise<ApiResult<CraftRow[]>> =>
  apiGet(`/api/craft/tenants/${enc(t)}/competitors/${enc(id)}/observations`, parseCraftItems);
export const addObservation = (t: string, id: string, body: Record<string, unknown>): Promise<ApiResult<CraftRow>> =>
  apiPost(`/api/craft/tenants/${enc(t)}/competitors/${enc(id)}/observations`, body, parseCraftRow);

// --- Claims gate (8) --------------------------------------------------
export const listClaims = (t: string, offset = 0): Promise<ApiResult<CraftPage>> =>
  apiGet(`/api/craft/tenants/${enc(t)}/claims?limit=50&offset=${offset}`, parseCraftPage);
export const createClaim = (t: string, body: Record<string, unknown>): Promise<ApiResult<CraftRow>> =>
  apiPost(`/api/craft/tenants/${enc(t)}/claims`, body, parseCraftRow);
export const getClaim = (t: string, id: string): Promise<ApiResult<CraftRow>> =>
  apiGet(`/api/craft/tenants/${enc(t)}/claims/${enc(id)}`, parseCraftRow);
export const updateClaim = (t: string, id: string, body: Record<string, unknown>): Promise<ApiResult<CraftRow>> =>
  apiPatch(`/api/craft/tenants/${enc(t)}/claims/${enc(id)}`, body, parseCraftRow);
/** Hard delete, Super Admin only, DRAFT/REJECTED only server-side. */
export const deleteClaim = (t: string, id: string): Promise<ApiResult<DeletedAck>> =>
  apiDelete(`/api/craft/tenants/${enc(t)}/claims/${enc(id)}`, parseDeletedAck);
export const submitClaim = (t: string, id: string): Promise<ApiResult<CraftRow>> =>
  apiPost(`/api/craft/tenants/${enc(t)}/claims/${enc(id)}/submit`, {}, parseCraftRow);
export const approveClaim = (t: string, id: string): Promise<ApiResult<CraftRow>> =>
  apiPost(`/api/craft/tenants/${enc(t)}/claims/${enc(id)}/approve`, {}, parseCraftRow);
export const rejectClaim = (t: string, id: string): Promise<ApiResult<CraftRow>> =>
  apiPost(`/api/craft/tenants/${enc(t)}/claims/${enc(id)}/reject`, {}, parseCraftRow);

// --- Niche KPI templates (4) ------------------------------------------
export const listKpiTemplates = (t: string): Promise<ApiResult<KpiTemplate[]>> =>
  apiGet(`/api/craft/tenants/${enc(t)}/kpi-templates`, parseKpiTemplates);
export const listAppliedKpiTemplates = (t: string): Promise<ApiResult<CraftRow[]>> =>
  apiGet(`/api/craft/tenants/${enc(t)}/kpi-templates/applied`, parseCraftItems);
export const getKpiTemplate = (t: string, niche: string): Promise<ApiResult<KpiTemplate>> =>
  apiGet(`/api/craft/tenants/${enc(t)}/kpi-templates/${enc(niche)}`, parseKpiTemplate);
export const applyKpiTemplate = (t: string, body: Record<string, unknown>): Promise<ApiResult<KpiTemplate>> =>
  apiPost(`/api/craft/tenants/${enc(t)}/kpi-templates/apply`, body, parseKpiTemplate);

// --- Wiring: money jobs, Super Admin only server-side (5) -------------
export const runReconciliation = (windowFrom: string, windowTo: string): Promise<ApiResult<WiringReport>> =>
  apiPost("/api/wiring/reconciliation/run", { windowFrom, windowTo }, parseWiringReport);
export const retainerCatchUpPlan = (id: string): Promise<ApiResult<WiringReport>> =>
  apiGet(`/api/wiring/retainers/${enc(id)}/catch-up-plan`, parseWiringReport);
export const retainerEconomics = (id: string, from: string, to: string): Promise<ApiResult<WiringReport>> =>
  apiGet(`/api/wiring/retainers/${enc(id)}/economics?periodFrom=${enc(from)}&periodTo=${enc(to)}`, parseWiringReport);
export const dunningPlan = (): Promise<ApiResult<WiringReport>> =>
  apiGet("/api/wiring/dunning/plan", parseWiringReport);
export const runDunning = (): Promise<ApiResult<WiringReport>> =>
  apiPost("/api/wiring/dunning/run", {}, parseWiringReport);

// --- Wiring: notification taxonomy (2) --------------------------------
export const notificationTaxonomy = (): Promise<ApiResult<WiringReport>> =>
  apiGet("/api/wiring/notifications/taxonomy", parseWiringReport);
export const taxonomyDecision = (body: Record<string, unknown>): Promise<ApiResult<WiringReport>> =>
  apiPost("/api/wiring/notifications/taxonomy/decision", body, parseWiringReport);

// --- Wiring: revenue truth (3) -----------------------------------------
export const revenueTruthStatus = (t: string): Promise<ApiResult<WiringReport>> =>
  apiGet(`/api/wiring/tenants/${enc(t)}/revenue-truth`, parseWiringReport);
/** Adapter is NOT_CONNECTED until a verified provider lands; the
 *  server says so and the UI must quote it, never claim synced. */
export const revenueTruthSync = (t: string, type: string): Promise<ApiResult<WiringReport>> =>
  apiPost(`/api/wiring/tenants/${enc(t)}/revenue-truth/${enc(type)}/sync`, {}, parseWiringReport);
export const revenueTruthEvaluate = (t: string, body: Record<string, unknown>): Promise<ApiResult<WiringReport>> =>
  apiPost(`/api/wiring/tenants/${enc(t)}/revenue-truth/evaluate`, body, parseWiringReport);
