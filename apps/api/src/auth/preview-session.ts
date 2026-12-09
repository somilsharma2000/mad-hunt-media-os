// apps/api/src/auth/preview-session.ts
// Preview-as-member guard installation (D-15, Run16 Loop3 X2). Pure
// validation half; keycloak.guard.ts does the DB load + context install.
//
// Contract:
//  - The client presents the session id in `x-preview-session-id` on every
//    preview request, alongside the Super Admin's own bearer token. The
//    header alone grants nothing: the guard re-loads the PreviewSession
//    row, proves it belongs to the authenticated Super Admin, is live
//    (not ended, not expired, readOnly), and that the target is still an
//    active, previewable member — then installs the TARGET as the tenant
//    context (role/scope/grants/specialist type are the target's).
//  - Preview requests are read-only at the guard: any non-GET/HEAD/OPTIONS
//    method with the header is refused before the handler runs (service
//    assertNotPreviewMutation + policy.ts remain as second/third lines).
//  - Start/end preview routes are exempt from installation: they are
//    admin acts, executed and audited as the Super Admin.
//  - Every installed preview request writes a PREVIEW_ACCESSED audit row
//    (actor = the admin) in the same transaction that loads the session;
//    if the audit write fails, access fails closed.
export const PREVIEW_SESSION_HEADER = "x-preview-session-id";

export class PreviewSessionError extends Error {}

export interface PreviewSessionRow {
  id: string;
  adminId: string;
  targetUserId: string;
  readOnly: boolean;
  expiresAt: Date;
  endedAt: Date | null;
}

export interface PreviewTargetRow {
  id: string;
  role: string;
  isActive: boolean;
}

/** Extract the preview session id header. Absent = no preview. Present
 *  but malformed (array, blank, overlong, exotic characters) = denied,
 *  never silently ignored — a caller who asked for a preview must not
 *  unknowingly run as themselves. */
export function previewSessionIdFromHeaders(
  headers: Record<string, string | string[] | undefined>,
): string | null {
  const raw = headers[PREVIEW_SESSION_HEADER];
  if (raw === undefined) return null;
  if (typeof raw !== "string" || !/^[A-Za-z0-9-]{1,128}$/.test(raw)) {
    throw new PreviewSessionError("Malformed preview session header.");
  }
  return raw;
}

/** Start/end preview are admin acts: POST .../admin/preview and
 *  POST .../admin/preview/:id/end never install a preview context. */
export function isPreviewAdminRoute(method: string, url: string): boolean {
  if (method.toUpperCase() !== "POST") return false;
  const path = url.split("?")[0];
  return /(^|\/)admin\/preview(\/[^/]+\/end)?$/.test(path);
}

export function isReadOnlyMethod(method: string): boolean {
  return ["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
}

/** Validate a loaded session + target for THIS authenticated admin.
 *  Throws PreviewSessionError with the reason; returns nothing on pass. */
export function assertPreviewSessionUsable(opts: {
  session: PreviewSessionRow | null;
  target: PreviewTargetRow | null;
  adminId: string;
  now?: Date;
}): void {
  const { session, target, adminId } = opts;
  const now = opts.now ?? new Date();
  if (!session) throw new PreviewSessionError("Unknown preview session.");
  // R44-C: blank ids must never "match" each other into a session.
  if (!adminId?.trim() || !session.adminId?.trim() || !session.targetUserId?.trim()) {
    throw new PreviewSessionError("Preview session is malformed.");
  }
  if (session.adminId !== adminId) {
    throw new PreviewSessionError("Preview session belongs to another admin.");
  }
  if (session.readOnly !== true) {
    throw new PreviewSessionError("Preview session is not read-only — refused.");
  }
  if (session.endedAt) throw new PreviewSessionError("Preview session has ended.");
  if (!session.expiresAt || !Number.isFinite(session.expiresAt.getTime()) || session.expiresAt.getTime() <= now.getTime()) {
    throw new PreviewSessionError("Preview session expired.");
  }
  if (!target || target.id !== session.targetUserId) {
    throw new PreviewSessionError("Preview target no longer exists.");
  }
  if (target.id === adminId) throw new PreviewSessionError("Cannot preview as yourself.");
  if (target.role === "SUPER_ADMIN" || target.role === "AUDITOR") {
    throw new PreviewSessionError(`Cannot preview as ${target.role}.`);
  }
  if (!target.isActive) throw new PreviewSessionError("Preview target is inactive.");
}
