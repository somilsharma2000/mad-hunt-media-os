// apps/api/src/comms/thread-scope.ts
// In-OS communication threads (founder elaboration) — PURE rules.
// One thread per client, per task, or per project. A thread NEVER spans
// two clients: the tenant is part of the thread's identity, and every
// read/post checks it. WhatsApp messages land in the SAME thread
// (channel WHATSAPP), so the OS — not a phone — is the record.
//
// Isolation rule: a member may read/post ONLY if
//  1. the thread's tenant is in their accessible-tenant list (Super Admin:
//     null = all), AND
//  2. they are a participant of the thread, OR the caller is Super Admin /
//     Admin opening it for assignment (participants are added by the
//     service at creation: assignees + AM + Admin).
// A CLIENT user may only touch threads of their own tenant, and only
// threads they participate in — a client never sees internal task threads
// they were not invited to.
import type { Role, ThreadScope } from "@agency-os/shared";

export interface ThreadLike {
  id: string;
  tenantId: string;
  scopeType: ThreadScope;
  scopeId: string;
  participantUserIds: string[];
}

export interface ThreadAccessRequest {
  memberId: string;
  role: Role;
  /** null = Super Admin (all tenants). */
  accessibleTenantIds: string[] | null;
  thread: ThreadLike;
}

/** Can this member read (and post to) this thread? Returns false for every
 *  failure mode — the service turns false into a 403 with no detail about
 *  which check failed (a "wrong tenant" vs "not a participant" distinction
 *  would leak whether the thread exists). */
export function canAccessThread(req: ThreadAccessRequest): boolean {
  if (req.accessibleTenantIds !== null && !req.accessibleTenantIds.includes(req.thread.tenantId)) {
    return false; // wrong client — the thread isolation check
  }
  if (req.role === "SUPER_ADMIN" || req.role === "ADMIN") return true;
  return req.thread.participantUserIds.includes(req.memberId);
}

/** Assert access, throwing the generic denial. */
export function assertThreadAccess(req: ThreadAccessRequest): void {
  if (!canAccessThread(req)) {
    throw new Error("DENIED — you do not have access to this thread.");
  }
}

/** A new thread's scope must belong to its tenant: a TASK thread's task,
 *  a PROJECT thread's project, and a CLIENT thread's client must all carry
 *  the thread's tenantId. The service resolves the scope row and calls
 *  this before creating the thread — a thread whose scope belongs to
 *  another client cannot be created, so cross-client threads cannot exist
 *  even by a buggy caller. */
export function assertThreadScopeBelongsToTenant(opts: {
  scopeType: ThreadScope;
  scopeTenantId: string | null;
  threadTenantId: string;
}): void {
  if (!opts.scopeTenantId) {
    throw new Error(`Cannot create a ${opts.scopeType} thread: the scoped ${opts.scopeType.toLowerCase()} does not exist.`);
  }
  if (opts.scopeTenantId !== opts.threadTenantId) {
    throw new Error(`Cannot create a ${opts.scopeType} thread for another client: scope belongs to a different tenant.`);
  }
}
