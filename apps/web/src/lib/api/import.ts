// apps/web/src/lib/api/import.ts — R31-B web caller for the R30-B
// import service (the 5 routes that shipped disabled-with-reason:
// template + clients dry-run/commit + tenant dry-run/commit).
//
// Honesty contract (same as client.ts): unconfigured API =>
// setup_pending with ZERO fetches; only a validated server report is
// "ok". A blocked commit answers 409 + full report (nothing written,
// all-or-nothing) — parseErrorBody surfaces that report so the UI
// shows row errors instead of a generic failure, and `committed`
// stays false so no success can be claimed from it.
import { apiGet, apiPost } from "./client";
import type { ApiResult } from "./contracts";
import {
  parseImportReport,
  parseImportTemplate,
  type ImportEntity,
  type ImportReport,
  type ImportTemplate,
} from "./import-contracts";

export {
  IMPORT_ENTITIES,
  parseImportReport,
  parseImportTemplate,
  type ImportEntity,
  type ImportReport,
  type ImportRowOutcome,
  type ImportTemplate,
} from "./import-contracts";

export type ImportPayload = { format: "csv" | "json"; content: string };

/** GET the server template (columns/notes/example) for one entity. */
export function getImportTemplate(
  entity: ImportEntity,
): Promise<ApiResult<ImportTemplate>> {
  return apiGet(`/api/import/templates/${entity}`, parseImportTemplate);
}

const importBody = (
  payload: ImportPayload,
  commit?: { idempotencyKey: string; expectedContentHash: string },
) => ({ ...payload, ...(commit ?? {}) });

// Blocked commit = 409 + full report; dry-run never 409s, but
// accepting the same shape there is harmless and honest.
const importOpts = {
  parseErrorBody: (status: number, body: unknown) =>
    status === 409 ? parseImportReport(body) : null,
};

/** Clients import creates tenants agency-wide (no tenant in path).
 *  Paths stay literal inside apiPost(...) — the caller-coverage gate
 *  matches method + literal path, a variable path would not count. */
export function dryRunClientImport(
  payload: ImportPayload,
): Promise<ApiResult<ImportReport>> {
  return apiPost("/api/import/clients/dry-run", importBody(payload), parseImportReport, importOpts);
}
export function commitClientImport(
  payload: ImportPayload,
  commit: { idempotencyKey: string; expectedContentHash: string },
): Promise<ApiResult<ImportReport>> {
  return apiPost("/api/import/clients/commit", importBody(payload, commit), parseImportReport, importOpts);
}

/** Contacts/tasks/invoices import INTO one named tenant. */
export function dryRunTenantImport(
  tenantId: string,
  entity: Exclude<ImportEntity, "clients">,
  payload: ImportPayload,
): Promise<ApiResult<ImportReport>> {
  return apiPost(`/api/import/tenants/${encodeURIComponent(tenantId)}/${entity}/dry-run`, importBody(payload), parseImportReport, importOpts);
}
export function commitTenantImport(
  tenantId: string,
  entity: Exclude<ImportEntity, "clients">,
  payload: ImportPayload,
  commit: { idempotencyKey: string; expectedContentHash: string },
): Promise<ApiResult<ImportReport>> {
  return apiPost(`/api/import/tenants/${encodeURIComponent(tenantId)}/${entity}/commit`, importBody(payload, commit), parseImportReport, importOpts);
}
