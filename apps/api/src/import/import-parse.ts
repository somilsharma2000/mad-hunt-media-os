// R30-B data import: payload parsing (CSV / JSON) + import templates.
// Pure, no DB. Mistakes designed against (D-25, run29 "import service
// DOES NOT EXIST"):
//  - A spreadsheet export is untrusted input: hard caps on bytes/rows/
//    columns/cell length so one file cannot OOM or hang the API.
//  - CSV is RFC 4180 (quoted commas, quotes, CRLF, embedded newlines);
//    a naive split(",") silently shifts money columns — never do that.
//  - Unknown / duplicate / missing-required headers fail the WHOLE file
//    before any row is judged; a renamed column must not import as nulls.
//  - Caller-supplied ids are never accepted (see import-validate.ts):
//    importing another tenant's id is the data-mix vector.
// No new dependency: the parser is small, fully tested, and a CSV lib
// would still need the same caps/validation around it.
import { validation } from "../domain/errors";

export type ImportEntity = "clients" | "contacts" | "tasks" | "invoices";
export type ImportFormat = "csv" | "json";

export const IMPORT_ENTITIES: readonly ImportEntity[] = [
  "clients", "contacts", "tasks", "invoices",
];

/** Caps. Content cap stays under Fastify's default 1MB body limit
 *  (coordinator: raise bodyLimit on the import routes if bigger files
 *  are ever approved — do not raise this alone). */
export const IMPORT_MAX_CONTENT_CHARS = 1_000_000;
export const IMPORT_MAX_ROWS = 1_000;
export const IMPORT_MAX_COLUMNS = 32;
export const IMPORT_MAX_CELL_CHARS = 4_000;

export interface ImportTemplate {
  entity: ImportEntity;
  /** Tenant-scoped entities import INTO one named tenant (path param);
   *  clients import creates tenants agency-wide. */
  tenantScoped: boolean;
  requiredColumns: string[];
  optionalColumns: string[];
  naturalKey: string;
  notes: string[];
  exampleCsv: string;
}

export const IMPORT_TEMPLATES: Record<ImportEntity, ImportTemplate> = {
  clients: {
    entity: "clients",
    tenantScoped: false,
    requiredColumns: ["legalName", "brandName"],
    optionalColumns: [
      "gstin", "placeOfSupply", "timezone", "currency", "status",
      "relationshipKind", "evidenceKind", "evidenceNote",
    ],
    naturalKey: "gstin when present, else normalised brandName+legalName",
    notes: [
      "status may only be SETUP_PENDING or ONBOARDING — import never creates an ACTIVE client; the onboarding gate decides ACTIVE.",
      "Create-only: an existing client with different details is a conflict, never silently overwritten.",
    ],
    exampleCsv:
      "legalName,brandName,gstin,placeOfSupply,timezone,currency,status\n" +
      "\"Example Legal Pvt Ltd\",Example Brand,,Rajasthan,Asia/Kolkata,INR,SETUP_PENDING\n",
  },
  contacts: {
    entity: "contacts",
    tenantScoped: true,
    requiredColumns: ["name"],
    optionalColumns: [
      "tenantId", "email", "phone", "contactType", "isPrimary", "isActive",
    ],
    naturalKey: "tenant + lower(email), else tenant + normalised name+phone",
    notes: [
      "At least one of email/phone is required (it is the dedupe key).",
      "A tenantId column, if present, must equal the target tenant or the row is rejected — a file for client A can never land in client B.",
      "isPrimary=true conflicts if the tenant already has a different primary contact; import never demotes anyone silently.",
    ],
    exampleCsv:
      "name,email,phone,contactType,isPrimary\n" +
      "Example Owner,owner@example.com,+919999999999,OWNER,true\n",
  },
  tasks: {
    entity: "tasks",
    tenantScoped: true,
    requiredColumns: ["projectId", "title", "briefInternal"],
    optionalColumns: [
      "tenantId", "briefVendor", "status", "priority", "dueDate",
      "estimateHours", "outOfScope", "blockedReason", "completedAt",
    ],
    naturalKey: "tenant + projectId + normalised title + dueDate (date part)",
    notes: [
      "projectId must belong to the target tenant; another client's project id is an opaque row error.",
      "Assignees/owners are not imported (user ids in a file are a data-mix risk) — assign in the OS after import.",
      "Two genuinely identical tasks (same project/title/due date) collapse to one; vary the title or due date to import both.",
    ],
    exampleCsv:
      "projectId,title,briefInternal,status,priority,dueDate\n" +
      "<project-uuid>,Example task,Internal brief text,TODO,MEDIUM,2027-01-15\n",
  },
  invoices: {
    entity: "invoices",
    tenantScoped: true,
    requiredColumns: ["externalNumber", "baseAmountPaise", "totalPaise", "dueDate"],
    optionalColumns: [
      "tenantId", "cgstPaise", "sgstPaise", "igstPaise", "status",
      "currency", "issuedAt", "sacCode", "placeOfSupply",
    ],
    naturalKey: "externalNumber (the historical invoice number from the source system)",
    notes: [
      "SUPER_ADMIN only (Admin zero-money law), dry-run included.",
      "Amounts are integer paise; totalPaise must equal base+cgst+sgst+igst; CGST/SGST and IGST cannot both be non-zero.",
      "PAID / PARTIALLY_PAID are rejected: payment truth is a verified payment/webhook row, never an import flag.",
      "Imported rows get number IMPORT-<externalNumber> and never consume the gap-free InvoiceSequence series.",
    ],
    exampleCsv:
      "externalNumber,baseAmountPaise,cgstPaise,sgstPaise,igstPaise,totalPaise,dueDate,status\n" +
      "INV-2026-001,100000,9000,9000,0,118000,2027-01-31,UNPAID\n",
  },
};

export function isImportEntity(v: unknown): v is ImportEntity {
  return typeof v === "string" && (IMPORT_ENTITIES as readonly string[]).includes(v);
}

export type RawRow = Record<string, unknown>;

/** Parse one CSV document into header + string rows. Throws DomainError
 *  (validation) on structural problems; per-cell judgement is later. */
export function parseCsv(content: string): { headers: string[]; rows: RawRow[] } {
  const text = content.replace(/^\uFEFF/, ""); // Excel BOM
  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let inQuotes = false;
  let quotedField = false;
  const endField = () => { record.push(field); field = ""; quotedField = false; };
  const endRecord = () => { endField(); records.push(record); record = []; };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === "" && !quotedField) { inQuotes = true; quotedField = true; continue; }
    if (ch === ",") { endField(); continue; }
    if (ch === "\r") { if (text[i + 1] === "\n") i++; endRecord(); continue; }
    if (ch === "\n") { endRecord(); continue; }
    field += ch;
    if (field.length > IMPORT_MAX_CELL_CHARS)
      throw validation(`CSV cell exceeds ${IMPORT_MAX_CELL_CHARS} characters`, "IMPORT_TOO_LARGE");
  }
  if (inQuotes) throw validation("CSV has an unterminated quoted field", "IMPORT_CSV");
  if (field !== "" || record.length > 0) endRecord();

  // Drop fully-empty trailing/blank records (spreadsheet exports add them).
  const nonEmpty = records.filter((r) => r.some((c) => c.trim() !== ""));
  if (nonEmpty.length === 0) throw validation("CSV file is empty", "IMPORT_EMPTY");
  const headers = nonEmpty[0].map((h) => h.trim());
  if (headers.length > IMPORT_MAX_COLUMNS)
    throw validation(`CSV has more than ${IMPORT_MAX_COLUMNS} columns`, "IMPORT_TOO_LARGE");
  const dataRecords = nonEmpty.slice(1);
  if (dataRecords.length > IMPORT_MAX_ROWS)
    throw validation(`Import is capped at ${IMPORT_MAX_ROWS} rows per file`, "IMPORT_TOO_LARGE");
  const rows = dataRecords.map((cells, idx) => {
    if (cells.length > headers.length)
      throw validation(
        `CSV data row ${idx + 1} has ${cells.length} cells for ${headers.length} headers`,
        "IMPORT_CSV",
      );
    const row: RawRow = {};
    headers.forEach((h, i) => { row[h] = (cells[i] ?? "").trim(); });
    return row;
  });
  return { headers, rows };
}

/** Parse a JSON payload: an array of row objects, or { rows: [...] }. */
export function parseJsonRows(content: string): { headers: string[]; rows: RawRow[] } {
  let parsed: unknown;
  try { parsed = JSON.parse(content); }
  catch { throw validation("JSON content does not parse", "IMPORT_JSON"); }
  return rowsFromUnknown(parsed);
}

export function rowsFromUnknown(parsed: unknown): { headers: string[]; rows: RawRow[] } {
  const arr = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === "object" && Array.isArray((parsed as { rows?: unknown }).rows)
      ? (parsed as { rows: unknown[] }).rows
      : null);
  if (!arr)
    throw validation("JSON import must be an array of row objects or { rows: [...] }", "IMPORT_JSON");
  if (arr.length > IMPORT_MAX_ROWS)
    throw validation(`Import is capped at ${IMPORT_MAX_ROWS} rows per file`, "IMPORT_TOO_LARGE");
  const headers: string[] = [];
  const rows = arr.map((item, idx) => {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw validation(`JSON row ${idx + 1} is not an object`, "IMPORT_JSON");
    const row = item as RawRow;
    for (const [k, v] of Object.entries(row)) {
      if (!headers.includes(k)) headers.push(k);
      if (typeof v === "string" && v.length > IMPORT_MAX_CELL_CHARS)
        throw validation(`JSON row ${idx + 1} field ${k} exceeds ${IMPORT_MAX_CELL_CHARS} characters`, "IMPORT_TOO_LARGE");
      if (v !== null && typeof v === "object")
        throw validation(`JSON row ${idx + 1} field ${k} must be a scalar`, "IMPORT_JSON");
    }
    return row;
  });
  if (headers.length > IMPORT_MAX_COLUMNS)
    throw validation(`Import has more than ${IMPORT_MAX_COLUMNS} columns`, "IMPORT_TOO_LARGE");
  return { headers, rows };
}

/** Whole-file header law: no duplicates, no unknown columns, all
 *  required columns present. Runs before any row validation. */
export function assertHeaders(entity: ImportEntity, headers: string[]): void {
  const t = IMPORT_TEMPLATES[entity];
  const allowed = new Set([...t.requiredColumns, ...t.optionalColumns]);
  const seen = new Set<string>();
  for (const h of headers) {
    if (!h) throw validation("Import has an empty column header", "IMPORT_HEADERS");
    if (seen.has(h)) throw validation(`Duplicate column header: ${h}`, "IMPORT_HEADERS");
    seen.add(h);
    if (!allowed.has(h))
      throw validation(
        `Unknown column "${h}" for ${entity} import. Allowed: ${[...allowed].join(", ")}`,
        "IMPORT_HEADERS",
      );
  }
  for (const req of t.requiredColumns) {
    if (!seen.has(req))
      throw validation(`Missing required column "${req}" for ${entity} import`, "IMPORT_HEADERS");
  }
}

export interface ParsedImport {
  entity: ImportEntity;
  format: ImportFormat;
  rows: RawRow[];
}

/** Entry point used by the service. `content` is the raw file text for
 *  both formats; JSON callers may instead pass `rows` directly. */
export function parseImportPayload(
  entity: ImportEntity,
  input: { format?: unknown; content?: unknown; rows?: unknown },
): ParsedImport {
  const format = input.format;
  if (format !== "csv" && format !== "json")
    throw validation('format must be "csv" or "json"', "IMPORT_FORMAT");
  let parsed: { headers: string[]; rows: RawRow[] };
  if (format === "json" && input.rows !== undefined) {
    parsed = rowsFromUnknown(input.rows);
  } else {
    if (typeof input.content !== "string" || input.content.trim() === "")
      throw validation("content (the file text) is required", "IMPORT_EMPTY");
    if (input.content.length > IMPORT_MAX_CONTENT_CHARS)
      throw validation(`Import content exceeds ${IMPORT_MAX_CONTENT_CHARS} characters`, "IMPORT_TOO_LARGE");
    parsed = format === "csv" ? parseCsv(input.content) : parseJsonRows(input.content);
  }
  if (parsed.rows.length === 0)
    throw validation("Import contains no data rows", "IMPORT_EMPTY");
  assertHeaders(entity, parsed.headers);
  return { entity, format, rows: parsed.rows };
}
