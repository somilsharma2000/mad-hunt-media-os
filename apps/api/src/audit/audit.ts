// apps/api/src/audit/audit.ts
// Append-only audit primitives (pure, no DB). Every entry carries actor,
// action, entity, tenant, optional grant id, redacted detail, and SHA-256
// hashes of the before/after state (raw before/after are NEVER stored, so
// secrets in an entity cannot leak into the log). Entries form a hash chain:
// entryHash covers the canonical entry + prevHash, so editing or deleting a
// historical row breaks verification of every later entry.
import { createHash } from "node:crypto";
import type { Prisma } from "@agency-os/db";

const SECRET_KEY = /(pass(word)?|secret|token|authorization|cookie|ciphertext|nonce|api[-_]?key|private|credential|otp|pin\b)/i;
// R32-E: key-name redaction alone stored secret-shaped VALUES under
// innocent keys (detail.note = "token=…"). Mirror the structured
// logger's string patterns so audit detail gets the same floor.
const SECRET_IN_STRING =
  /\b(password|passwd|secret|token|api[-_]?key|authorization|credential)\s*[:=]\s*\S+/gi;
const BEARER_IN_STRING = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g;

export function redactSecrets(value: unknown): unknown {
  if (typeof value === "string")
    return value.replace(BEARER_IN_STRING, "Bearer [REDACTED]")
      .replace(SECRET_IN_STRING, "$1=[REDACTED]");
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value && typeof value === "object") {
    if (value instanceof Date) return value.toISOString();
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? "[REDACTED]" : redactSecrets(v);
    }
    return out;
  }
  return value;
}

/** Deterministic JSON: sorted keys, Dates as ISO, undefined dropped. */
export function canonical(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function hashState(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return createHash("sha256").update(canonical(redactSecrets(value))).digest("hex");
}

export interface AuditEntryInput {
  actorId: string;
  action: string;
  tenantId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  grantId?: string | null;
  /** Idempotency key: replaying the same event appends nothing twice. */
  eventId?: string | null;
  detail?: Record<string, unknown>;
  before?: unknown;
  after?: unknown;
  createdAt?: Date;
}

export interface AuditEntry {
  actorId: string;
  action: string;
  tenantId: string | null;
  targetType: string | null;
  targetId: string | null;
  grantId: string | null;
  eventId: string | null;
  /** JSON-normalized at build time (see toInputJsonObject), so an entry
   *  is directly assignable to AuditLog create input (detail Json?). */
  detail: Prisma.InputJsonObject;
  beforeHash: string | null;
  afterHash: string | null;
  prevHash: string | null;
  entryHash: string;
  createdAt: Date;
}

/** Normalize a redacted detail record to Prisma JSON input. Input detail
 *  stays Record<string, unknown> because callers legitimately pass Dates
 *  (redactSecrets already ISO-formats them); this drops undefined/function/
 *  symbol object values, nulls them in arrays, and nulls non-finite
 *  numbers (JSON.stringify semantics), so the stored detail matches what
 *  entryHash was computed over. BigInt throws, as it
 *  did via canonical()/JSON.stringify before. */
function toInputJsonValue(value: unknown): Prisma.InputJsonValue | null | undefined {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((v) => toInputJsonValue(v) ?? null);
  if (typeof value === "object") return toInputJsonObject(value as Record<string, unknown>);
  if (typeof value === "bigint") throw new TypeError("Audit detail cannot contain BigInt values.");
  return undefined;
}

function toInputJsonObject(record: Record<string, unknown>): Prisma.InputJsonObject {
  const out: Record<string, Prisma.InputJsonValue | null> = {};
  for (const [k, v] of Object.entries(record)) {
    const json = toInputJsonValue(v);
    if (json !== undefined) out[k] = json;
  }
  return out;
}

export function buildAuditEntry(input: AuditEntryInput, prevHash: string | null = null): AuditEntry {
  if (!input.actorId?.trim()) throw new Error("DENIED — audit entry needs an actor.");
  if (!input.action?.trim()) throw new Error("DENIED — audit entry needs an action.");
  const base = {
    actorId: input.actorId,
    action: input.action,
    tenantId: input.tenantId ?? null,
    targetType: input.targetType ?? null,
    targetId: input.targetId ?? null,
    grantId: input.grantId ?? null,
    eventId: input.eventId ?? null,
    detail: toInputJsonObject((redactSecrets(input.detail ?? {}) ?? {}) as Record<string, unknown>),
    beforeHash: hashState(input.before),
    afterHash: hashState(input.after),
    prevHash,
    createdAt: input.createdAt ?? new Date(),
  };
  const entryHash = createHash("sha256").update(canonical(base)).digest("hex");
  return { ...base, entryHash };
}

export function verifyAuditChain(entries: readonly AuditEntry[]): boolean {
  let prev: string | null = null;
  for (const e of entries) {
    if (e.prevHash !== prev) return false;
    const { entryHash, ...rest } = e;
    const recomputed = createHash("sha256").update(canonical(rest)).digest("hex");
    if (recomputed !== entryHash) return false;
    prev = entryHash;
  }
  return true;
}

/** In-memory append-only log (tests / local dummy mode). There is deliberately
 *  NO update or delete method; appended entries are frozen copies. */
export class InMemoryAuditLog {
  private readonly entries: AuditEntry[] = [];
  private readonly byEventId = new Map<string, AuditEntry>();

  append(input: AuditEntryInput): AuditEntry {
    if (input.eventId && this.byEventId.has(input.eventId)) {
      return this.byEventId.get(input.eventId)!; // idempotent replay
    }
    const prevHash = this.entries.length ? this.entries[this.entries.length - 1].entryHash : null;
    const entry = Object.freeze(buildAuditEntry(input, prevHash));
    this.entries.push(entry);
    if (entry.eventId) this.byEventId.set(entry.eventId, entry);
    return entry;
  }

  list(): readonly AuditEntry[] {
    return [...this.entries];
  }

  verify(): boolean {
    return verifyAuditChain(this.entries);
  }
}
