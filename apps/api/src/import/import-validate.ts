// R30-B data import: per-row validation + normalisation + natural keys.
// Pure, no DB. Every row is judged independently and ALL its errors are
// collected (row-level errors, never "first error wins" for the file),
// so one dry-run shows the operator everything to fix in the source.
// Create-only law: validation never decides update-vs-create; the
// service compares against existing rows and a mismatch is a conflict.
import { createHash } from "node:crypto";
import { canonical } from "../audit/audit";
import type { ImportEntity, RawRow } from "./import-parse";

export interface RowError { field: string; code: string; message: string }

export interface ClientImportRow {
  kind: "clients";
  legalName: string; brandName: string;
  gstin: string | null; placeOfSupply: string | null;
  timezone: string; currency: string;
  status: "SETUP_PENDING" | "ONBOARDING";
  relationshipKind: string; evidenceKind: string; evidenceNote: string | null;
}
export interface ContactImportRow {
  kind: "contacts";
  name: string; email: string | null; phone: string | null;
  contactType: string; isPrimary: boolean; isActive: boolean;
}
export interface TaskImportRow {
  kind: "tasks";
  projectId: string; title: string;
  briefInternal: string; briefVendor: string | null;
  status: string; priority: string;
  dueDate: string | null; estimateHours: number | null;
  outOfScope: boolean; blockedReason: string | null; completedAt: string | null;
}
export interface InvoiceImportRow {
  kind: "invoices";
  externalNumber: string;
  baseAmountPaise: number; cgstPaise: number; sgstPaise: number;
  igstPaise: number; totalPaise: number;
  status: string; currency: string;
  dueDate: string; issuedAt: string | null;
  sacCode: string | null; placeOfSupply: string | null;
}
export type NormalizedRow =
  | ClientImportRow | ContactImportRow | TaskImportRow | InvoiceImportRow;

export interface ValidatedRow {
  /** 1-based data-row number (header excluded) — what the operator
   *  sees in their spreadsheet below the header. */
  rowNumber: number;
  row: NormalizedRow | null;
  errors: RowError[];
  /** Dedupe identity inside the file + against the DB. Null if invalid. */
  naturalKey: string | null;
}

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const EXTERNAL_NUMBER_RE = /^[A-Za-z0-9][A-Za-z0-9/_-]{0,63}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;

export const normKeyPart = (v: string): string =>
  v.trim().toLowerCase().replace(/\s+/g, " ");

export function naturalKeyOf(row: NormalizedRow): string {
  switch (row.kind) {
    case "clients":
      return row.gstin
        ? `gstin:${row.gstin}`
        : `name:${normKeyPart(row.brandName)}|${normKeyPart(row.legalName)}`;
    case "contacts":
      return row.email
        ? `email:${row.email}`
        : `namephone:${normKeyPart(row.name)}|${row.phone ?? ""}`;
    case "tasks":
      return `task:${row.projectId}|${normKeyPart(row.title)}|${row.dueDate?.slice(0, 10) ?? ""}`;
    case "invoices":
      return `invoice:${row.externalNumber}`;
  }
}

/** Content fingerprint of the whole batch. Commit must present the
 *  hash the dry-run returned, so the file cannot change between
 *  preview and commit (bait-and-switch / stale-tab protection). */
export function importContentHash(
  entity: ImportEntity, tenantId: string | null, rows: RawRow[],
): string {
  return createHash("sha256")
    .update(canonical({ entity, tenantId, rows }))
    .digest("hex");
}

class RowValidator {
  readonly errors: RowError[] = [];
  constructor(private readonly raw: RawRow) {}
  private err(field: string, code: string, message: string): void {
    this.errors.push({ field, code, message });
  }
  private present(field: string): unknown {
    const v = this.raw[field];
    if (v === undefined || v === null) return undefined;
    if (typeof v === "string" && v.trim() === "") return undefined;
    return v;
  }
  reqString(field: string, max = 300): string {
    const v = this.present(field);
    if (v === undefined) { this.err(field, "REQUIRED", `${field} is required`); return ""; }
    if (typeof v !== "string") { this.err(field, "TYPE", `${field} must be a string`); return ""; }
    const s = v.trim();
    if (s.length > max) this.err(field, "TOO_LONG", `${field} exceeds ${max} characters`);
    return s;
  }
  optString(field: string, max = 300): string | null {
    const v = this.present(field);
    if (v === undefined) return null;
    if (typeof v !== "string") { this.err(field, "TYPE", `${field} must be a string`); return null; }
    const s = v.trim();
    if (s.length > max) this.err(field, "TOO_LONG", `${field} exceeds ${max} characters`);
    return s;
  }
  enum(field: string, allowed: readonly string[], fallback: string): string {
    const v = this.optString(field, 64);
    if (v === null) return fallback;
    const up = v.toUpperCase();
    if (!allowed.includes(up)) {
      this.err(field, "ENUM", `${field} must be one of ${allowed.join(", ")}`);
      return fallback;
    }
    return up;
  }
  bool(field: string, fallback: boolean): boolean {
    const v = this.present(field);
    if (v === undefined) return fallback;
    if (typeof v === "boolean") return v;
    if (typeof v === "string") {
      const s = v.trim().toLowerCase();
      if (["true", "yes", "1"].includes(s)) return true;
      if (["false", "no", "0"].includes(s)) return false;
    }
    this.err(field, "TYPE", `${field} must be true/false`);
    return fallback;
  }
  /** Integer paise. A decimal here is the classic rupees-vs-paise 100x
   *  money mistake, so it is rejected loudly, never rounded. */
  paise(field: string, required: boolean): number {
    const v = this.present(field);
    if (v === undefined) {
      if (required) this.err(field, "REQUIRED", `${field} is required (integer paise)`);
      return 0;
    }
    const n = typeof v === "number" ? v
      : typeof v === "string" && /^-?\d+$/.test(v.trim()) ? Number(v.trim())
      : NaN;
    if (!Number.isInteger(n)) {
      this.err(field, "PAISE", `${field} must be an integer number of paise (no decimals, no rupee amounts)`);
      return 0;
    }
    if (n < 0) this.err(field, "PAISE", `${field} cannot be negative`);
    if (n > 2_147_483_647) this.err(field, "PAISE", `${field} exceeds the stored integer range`);
    return n;
  }
  number(field: string, min: number, max: number): number | null {
    const v = this.present(field);
    if (v === undefined) return null;
    const n = typeof v === "number" ? v
      : typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v.trim())
      : NaN;
    if (!Number.isFinite(n) || n < min || n > max) {
      this.err(field, "NUMBER", `${field} must be a number between ${min} and ${max}`);
      return null;
    }
    return n;
  }
  /** YYYY-MM-DD (stored UTC midnight) or full ISO datetime. Impossible
   *  dates (2027-02-30) are rejected, never rolled over by Date. */
  date(field: string, required: boolean): string | null {
    const v = this.optString(field, 64);
    if (v === null) {
      if (required) this.err(field, "REQUIRED", `${field} is required (YYYY-MM-DD)`);
      return null;
    }
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (day) {
      const d = new Date(Date.UTC(+day[1], +day[2] - 1, +day[3]));
      if (d.getUTCFullYear() !== +day[1] || d.getUTCMonth() !== +day[2] - 1 || d.getUTCDate() !== +day[3]) {
        this.err(field, "DATE", `${field} is not a real calendar date`);
        return null;
      }
      return d.toISOString();
    }
    const parsed = new Date(v);
    if (!/^\d{4}-\d{2}-\d{2}T/.test(v) || Number.isNaN(parsed.getTime())) {
      this.err(field, "DATE", `${field} must be YYYY-MM-DD or an ISO datetime`);
      return null;
    }
    return parsed.toISOString();
  }
  fail(field: string, code: string, message: string): void {
    this.err(field, code, message);
  }
}

function validateClient(v: RowValidator): ClientImportRow {
  const legalName = v.reqString("legalName");
  const brandName = v.reqString("brandName");
  const gstinRaw = v.optString("gstin", 15);
  const gstin = gstinRaw ? gstinRaw.toUpperCase() : null;
  if (gstin && !GSTIN_RE.test(gstin))
    v.fail("gstin", "GSTIN", "gstin is not a valid 15-character GSTIN");
  const timezone = v.optString("timezone", 64) ?? "Asia/Kolkata";
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); }
  catch { v.fail("timezone", "TIMEZONE", `timezone "${timezone}" is not a known IANA timezone`); }
  const currency = (v.optString("currency", 3) ?? "INR").toUpperCase();
  if (!CURRENCY_RE.test(currency))
    v.fail("currency", "CURRENCY", "currency must be a 3-letter ISO code");
  const statusRaw = v.enum(
    "status",
    ["SETUP_PENDING", "ONBOARDING", "ACTIVE", "PAUSED", "OFFBOARDING", "ARCHIVED", "CHURNED"],
    "SETUP_PENDING",
  );
  if (statusRaw !== "SETUP_PENDING" && statusRaw !== "ONBOARDING")
    v.fail("status", "ONBOARDING_GATE",
      "import creates SETUP_PENDING/ONBOARDING clients only; ACTIVE is decided by the onboarding gate, never by a file");
  return {
    kind: "clients", legalName, brandName, gstin,
    placeOfSupply: v.optString("placeOfSupply", 100),
    timezone, currency,
    status: statusRaw === "ONBOARDING" ? "ONBOARDING" : "SETUP_PENDING",
    relationshipKind: v.enum("relationshipKind",
      ["UNKNOWN", "WEBSITE_LOGO_ROSTER", "CONFIRMED_CLIENT", "HOUSE_CLIENT", "SOCIAL_EVIDENCE_CLIENT"],
      "UNKNOWN"),
    evidenceKind: v.enum("evidenceKind",
      ["NONE", "WEBSITE_LOGO", "WEBSITE_LOGO_AND_CASE_STUDY", "WEBSITE_CASE_STUDY", "SOCIAL_EVIDENCE"],
      "NONE"),
    evidenceNote: v.optString("evidenceNote", 1000),
  };
}

function validateContact(v: RowValidator): ContactImportRow {
  const name = v.reqString("name");
  const emailRaw = v.optString("email", 254);
  const email = emailRaw ? emailRaw.toLowerCase() : null;
  if (email && !EMAIL_RE.test(email))
    v.fail("email", "EMAIL", "email is not a valid email address");
  const phoneRaw = v.optString("phone", 32);
  const phone = phoneRaw ? phoneRaw.replace(/[\s()-]/g, "") : null;
  if (phone && !/^\+?\d{7,15}$/.test(phone))
    v.fail("phone", "PHONE", "phone must be 7-15 digits, optional leading +");
  if (!email && !phone)
    v.fail("email", "CONTACT_KEY",
      "at least one of email/phone is required (it is the dedupe key; name-only contacts cannot be imported safely)");
  return {
    kind: "contacts", name, email, phone,
    contactType: v.enum("contactType",
      ["OWNER", "APPROVER", "BILLING", "STAFF", "VIEWER"], "STAFF"),
    isPrimary: v.bool("isPrimary", false),
    isActive: v.bool("isActive", true),
  };
}

function validateTask(v: RowValidator): TaskImportRow {
  const status = v.enum("status",
    ["TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED", "DONE", "CANCELLED"], "TODO");
  const blockedReason = v.optString("blockedReason", 1000);
  if (status === "BLOCKED" && !blockedReason)
    v.fail("blockedReason", "REQUIRED", "blockedReason is required when status is BLOCKED");
  const completedAt = v.date("completedAt", false);
  if (completedAt && status !== "DONE")
    v.fail("completedAt", "STATE", "completedAt is only allowed when status is DONE");
  return {
    kind: "tasks",
    projectId: v.reqString("projectId", 64),
    title: v.reqString("title", 300),
    briefInternal: v.reqString("briefInternal", 4000),
    briefVendor: v.optString("briefVendor", 4000),
    status,
    priority: v.enum("priority", ["LOW", "MEDIUM", "HIGH", "URGENT"], "MEDIUM"),
    dueDate: v.date("dueDate", false),
    estimateHours: v.number("estimateHours", 0, 10_000),
    outOfScope: v.bool("outOfScope", false),
    blockedReason, completedAt,
  };
}

function validateInvoice(v: RowValidator): InvoiceImportRow {
  const externalNumber = v.reqString("externalNumber", 64);
  if (externalNumber && !EXTERNAL_NUMBER_RE.test(externalNumber))
    v.fail("externalNumber", "EXTERNAL_NUMBER",
      "externalNumber may contain letters, digits, /, _ and - (max 64 chars)");
  const baseAmountPaise = v.paise("baseAmountPaise", true);
  const cgstPaise = v.paise("cgstPaise", false);
  const sgstPaise = v.paise("sgstPaise", false);
  const igstPaise = v.paise("igstPaise", false);
  const totalPaise = v.paise("totalPaise", true);
  if ((cgstPaise > 0 || sgstPaise > 0) && igstPaise > 0)
    v.fail("igstPaise", "GST_SPLIT",
      "CGST/SGST and IGST cannot both be non-zero on one invoice");
  if (totalPaise !== baseAmountPaise + cgstPaise + sgstPaise + igstPaise)
    v.fail("totalPaise", "TOTAL_MISMATCH",
      "totalPaise must equal baseAmountPaise + cgstPaise + sgstPaise + igstPaise");
  const status = v.enum("status",
    ["DRAFT", "ISSUED", "SENT", "PARTIALLY_PAID", "UNPAID", "PAID", "OVERDUE", "DISPUTED", "VOID"],
    "UNPAID");
  if (status === "PAID" || status === "PARTIALLY_PAID")
    v.fail("status", "MONEY_TRUTH",
      "PAID/PARTIALLY_PAID cannot be imported: payment truth is a verified payment/webhook row, not an import flag");
  const currency = (v.optString("currency", 3) ?? "INR").toUpperCase();
  if (!CURRENCY_RE.test(currency))
    v.fail("currency", "CURRENCY", "currency must be a 3-letter ISO code");
  return {
    kind: "invoices", externalNumber,
    baseAmountPaise, cgstPaise, sgstPaise, igstPaise, totalPaise,
    status, currency,
    dueDate: v.date("dueDate", true) ?? "",
    issuedAt: v.date("issuedAt", false),
    sacCode: v.optString("sacCode", 16),
    placeOfSupply: v.optString("placeOfSupply", 100),
  };
}

/** Validate every row. Tenant-scoped rows may carry a tenantId column
 *  only as a guard: if it names any tenant other than the target, the
 *  row is rejected (wrong-file protection) — it is never honoured as
 *  a destination. */
export function validateRows(
  entity: ImportEntity, rows: RawRow[], targetTenantId: string | null,
): ValidatedRow[] {
  return rows.map((raw, i) => {
    const v = new RowValidator(raw);
    if (targetTenantId !== null) {
      const claimed = raw.tenantId;
      if (claimed !== undefined && claimed !== null && String(claimed).trim() !== ""
        && String(claimed).trim() !== targetTenantId) {
        v.fail("tenantId", "TENANT_MISMATCH",
          "row names a different tenant than the import target; row rejected, never retargeted");
      }
    }
    const row = entity === "clients" ? validateClient(v)
      : entity === "contacts" ? validateContact(v)
      : entity === "tasks" ? validateTask(v)
      : validateInvoice(v);
    const ok = v.errors.length === 0;
    return {
      rowNumber: i + 1,
      row: ok ? row : null,
      errors: v.errors,
      naturalKey: ok ? naturalKeyOf(row) : null,
    };
  });
}
