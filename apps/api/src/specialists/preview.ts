// apps/api/src/specialists/preview.ts
// Preview-as-member (D-15) — PURE functions. A preview is a Super Admin
// looking at the OS AS one member: logged, READ-ONLY, expiring. It is NOT
// a demo switcher and there is no client-side role switch anywhere:
//  - it needs a live Super Admin token + a real member id,
//  - it has an expiry (default 15 min, max 60 min — PREVIEW in shared),
//  - it can NEVER target SUPER_ADMIN or AUDITOR,
//  - every mutation refuses while a preview is active (assertNotPreviewMutation
//    in tenant-context.ts; services call it first — see G-13 for the scope gap).
import { PREVIEW } from "@agency-os/shared";
import type { Role } from "@agency-os/shared";

export interface PreviewSessionLike {
  id: string;
  adminId: string;
  targetUserId: string;
  expiresAt: Date;
  endedAt: Date | null;
}

/** Is this preview session live right now? Ended or expired = dead. */
export function isPreviewActive(session: PreviewSessionLike, now: Date = new Date()): boolean {
  if (session.endedAt) return false;
  return session.expiresAt.getTime() > now.getTime();
}

/** Validate a preview start request. Throws with the reason.
 *  - Only SUPER_ADMIN may start a preview (the controller enforces the
 *    role; this is the second, testable check).
 *  - Target must be a real member: TEAM / ADMIN / ACCOUNT_MANAGER / CLIENT
 *    / VENDOR. SUPER_ADMIN and AUDITOR can never be previewed — previewing
 *    the founder's own powers, or the auditor's read-all scope, would hand
 *    the previewer powers the target never had (F-173 family).
 *  - Duration is clamped to PREVIEW.maxMinutes; a request above the max is
 *    refused, not silently shortened (silent shortening would lie about the
 *    expiry the admin saw). */
export function assertPreviewCanStart(opts: {
  adminRole: Role;
  adminId: string;
  targetUserId: string;
  targetRole: Role;
  targetIsActive: boolean;
  minutesRequested?: number;
  now?: Date;
}): Date {
  if (opts.adminRole !== "SUPER_ADMIN") {
    throw new Error("Only Super Admin may preview as a member.");
  }
  if (opts.adminId === opts.targetUserId) {
    throw new Error("Cannot preview as yourself — a preview is for viewing another member's scope.");
  }
  if (opts.targetRole === "SUPER_ADMIN" || opts.targetRole === "AUDITOR") {
    throw new Error(`Cannot preview as ${opts.targetRole}: those scopes must never be impersonated, even read-only.`);
  }
  if (!opts.targetIsActive) {
    throw new Error("Cannot preview as a suspended/inactive member — their scope is empty by definition.");
  }
  const minutes = opts.minutesRequested ?? PREVIEW.defaultMinutes;
  if (minutes <= 0 || minutes > PREVIEW.maxMinutes) {
    throw new Error(`Preview duration must be 1–${PREVIEW.maxMinutes} minutes (requested ${minutes}).`);
  }
  return new Date((opts.now ?? new Date()).getTime() + minutes * 60_000);
}

/** A mutation attempted inside a preview. The service layer throws this
 *  before touching any data — the previewer sees the denial, not a silent
 *  no-op (a silent no-op would look like success). */
export function assertPreviewMutationBlocked(isPreview: boolean, previewSessionId?: string): void {
  if (isPreview) {
    throw new Error(
      `DENIED — preview session ${previewSessionId ?? "?"} is read-only. End the preview to make changes.`,
    );
  }
}
