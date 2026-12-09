// R31-B import wire types + validators. Pure (no imports) so node
// tests can import it directly — same pattern as
// operations-contracts.ts. Shapes mirror apps/api/src/import
// (ImportTemplate / ImportReport); anything else is rejected, never
// rendered as server truth.

export type ImportEntity = "clients" | "contacts" | "tasks" | "invoices";
export const IMPORT_ENTITIES: ImportEntity[] = [
  "clients",
  "contacts",
  "tasks",
  "invoices",
];

export type ImportTemplate = {
  entity: ImportEntity;
  tenantScoped: boolean;
  requiredColumns: string[];
  optionalColumns: string[];
  naturalKey: string;
  notes: string[];
  exampleCsv: string;
};

export type ImportRowOutcome = {
  row: number;
  action: "create" | "skip" | "conflict" | "error";
  errors: { field: string; code: string; message: string }[];
  note?: string;
};

export type ImportReport = {
  entity: ImportEntity;
  tenantId: string | null;
  mode: "dry-run" | "commit";
  format: "csv" | "json";
  contentHash: string;
  committed: boolean;
  replayed: boolean;
  counts: {
    total: number;
    create: number;
    skip: number;
    conflict: number;
    error: number;
  };
  rows: ImportRowOutcome[];
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");
const isEntity = (v: unknown): v is ImportEntity =>
  typeof v === "string" && (IMPORT_ENTITIES as string[]).includes(v);

export function parseImportTemplate(body: unknown): ImportTemplate | null {
  if (!isRecord(body) || !isEntity(body.entity)) return null;
  if (
    typeof body.tenantScoped !== "boolean" ||
    !isStringArray(body.requiredColumns) ||
    !isStringArray(body.optionalColumns) ||
    typeof body.naturalKey !== "string" ||
    !isStringArray(body.notes) ||
    typeof body.exampleCsv !== "string"
  )
    return null;
  return {
    entity: body.entity,
    tenantScoped: body.tenantScoped,
    requiredColumns: body.requiredColumns,
    optionalColumns: body.optionalColumns,
    naturalKey: body.naturalKey,
    notes: body.notes,
    exampleCsv: body.exampleCsv,
  };
}

export function parseImportReport(body: unknown): ImportReport | null {
  if (!isRecord(body) || !isEntity(body.entity)) return null;
  if (
    (body.tenantId !== null && typeof body.tenantId !== "string") ||
    (body.mode !== "dry-run" && body.mode !== "commit") ||
    (body.format !== "csv" && body.format !== "json") ||
    typeof body.contentHash !== "string" ||
    !body.contentHash ||
    typeof body.committed !== "boolean" ||
    typeof body.replayed !== "boolean" ||
    !isRecord(body.counts) ||
    !Array.isArray(body.rows)
  )
    return null;
  const counts = body.counts;
  for (const k of ["total", "create", "skip", "conflict", "error"] as const) {
    if (typeof counts[k] !== "number" || !Number.isFinite(counts[k]))
      return null;
  }
  const rows: ImportRowOutcome[] = [];
  for (const r of body.rows) {
    if (
      !isRecord(r) ||
      typeof r.row !== "number" ||
      !["create", "skip", "conflict", "error"].includes(String(r.action)) ||
      !Array.isArray(r.errors)
    )
      return null;
    const errors: ImportRowOutcome["errors"] = [];
    for (const e of r.errors) {
      if (
        !isRecord(e) ||
        typeof e.field !== "string" ||
        typeof e.code !== "string" ||
        typeof e.message !== "string"
      )
        return null;
      errors.push({ field: e.field, code: e.code, message: e.message });
    }
    rows.push({
      row: r.row,
      action: r.action as ImportRowOutcome["action"],
      errors,
      ...(typeof r.note === "string" ? { note: r.note } : {}),
    });
  }
  return {
    entity: body.entity,
    tenantId: body.tenantId as string | null,
    mode: body.mode,
    format: body.format,
    contentHash: body.contentHash,
    committed: body.committed,
    replayed: body.replayed,
    counts: {
      total: counts.total as number,
      create: counts.create as number,
      skip: counts.skip as number,
      conflict: counts.conflict as number,
      error: counts.error as number,
    },
    rows,
  };
}

