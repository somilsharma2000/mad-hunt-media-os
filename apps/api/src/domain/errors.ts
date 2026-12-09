// Error taxonomy for domain/workflows/ops (R25, audit D-30):
//   validation 400 — malformed/unknown-field/wrong-type DTO, bad enum
//   forbidden  403 — authenticated actor, role-only denial
//   not_found  404 — missing OR outside actor scope (opaque, identical)
//   conflict   409 — invalid transition, stale version, idempotency clash
//   unavailable 503 — canonical DB not configured/unreachable; the
//                     surface fails closed, never serves seed as truth
export type DomainErrorCode =
  | "forbidden" | "not_found" | "conflict" | "validation" | "unavailable";
const STATUS: Record<DomainErrorCode, number> = {
  forbidden: 403, not_found: 404, conflict: 409, validation: 400, unavailable: 503,
};
export class DomainError extends Error {
  readonly httpStatus: number;
  constructor(readonly code: DomainErrorCode, message: string, readonly reason?: string) {
    super(message); this.name = "DomainError"; this.httpStatus = STATUS[code];
  }
  toJSON(): { error: { code: DomainErrorCode; message: string; reason?: string } } {
    return { error: { code: this.code, message: this.message, ...(this.reason ? { reason: this.reason } : {}) } };
  }
}
export const forbidden = (m = "Forbidden", r?: string): DomainError => new DomainError("forbidden", m, r);
export const notFound = (m = "Not found"): DomainError => new DomainError("not_found", m);
// Deliberately identical for missing vs forbidden-by-isolation entities, so
// cross-client existence is never leaked through error shape.
export const notFoundOpaque = (): DomainError => new DomainError("not_found", "Not found");
export const conflict = (m: string, r?: string): DomainError => new DomainError("conflict", m, r);
export const validation = (m: string, r?: string): DomainError => new DomainError("validation", m, r);
export const unavailable = (m: string, r?: string): DomainError => new DomainError("unavailable", m, r);

/** Map infrastructure failures to the taxonomy instead of leaking a
 *  raw 500: DB-not-configured is a named 503. Anything else rethrows. */
export function mapInfraError(e: unknown): unknown {
  if (e instanceof Error && /DATABASE_NOT_CONFIGURED|DATABASE_ROLE_FORBIDDEN/.test(e.message)) {
    return unavailable(
      "Canonical database is not configured — this surface serves DB truth only, no seed fallback.",
      "DATABASE_NOT_CONFIGURED",
    );
  }
  return e;
}
