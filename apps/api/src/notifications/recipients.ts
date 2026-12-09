// Shared recipient resolution (D-24): ONE resolver for the notification
// engine and the outbox processor, so the two systems can never disagree
// about who gets notified. Rules:
//  - Inactive / suspended / offboarded users never receive anything.
//  - CLIENT recipients: only users of that tenant; billing categories
//    (invoice/renewal) go to OWNER/BILLING contact types when typed,
//    falling back to all active client users only when nobody is typed
//    (an untyped roster must not silently swallow a billing alert).
//  - Staff recipients: SUPER_ADMIN always; AM/TEAM only via an active
//    ClientAssignment to the tenant (kind ACCOUNT_MANAGER for AM picks).
//  - Cross-tenant client addressing is impossible by construction here.
export interface ResolvableUser {
  id: string;
  role: string;
  tenantId: string | null;
  contactType?: string | null;
  isActive?: boolean | null;
  suspendedAt?: Date | string | null;
  offboardedAt?: Date | string | null;
  deactivatedAt?: Date | string | null;
  clientAssignments?: { tenantId: string; kind?: string | null; unassignedAt?: Date | string | null }[];
}

export function isReachableUser(u: ResolvableUser): boolean {
  return u.isActive !== false && !u.suspendedAt && !u.offboardedAt && !u.deactivatedAt;
}

export function resolveClientRecipients(
  users: readonly ResolvableUser[],
  tenantId: string,
  opts: { billing?: boolean } = {},
): string[] {
  const clients = users.filter(
    (u) => u.role === "CLIENT" && u.tenantId === tenantId && isReachableUser(u),
  );
  if (opts.billing) {
    const typed = clients.filter((u) => u.contactType === "OWNER" || u.contactType === "BILLING");
    if (typed.length > 0) return typed.map((u) => u.id);
  }
  return clients.map((u) => u.id);
}

export function resolveStaffRecipients(
  users: readonly ResolvableUser[],
  tenantId: string | null,
  opts: { accountManagersOnly?: boolean } = {},
): string[] {
  const out: string[] = [];
  for (const u of users) {
    if (!isReachableUser(u) || u.role === "CLIENT") continue;
    if (u.role === "SUPER_ADMIN") { out.push(u.id); continue; }
    if (opts.accountManagersOnly && u.role !== "ACCOUNT_MANAGER") continue;
    if (tenantId === null) continue; // agency-wide events: SA only here
    const assigned = (u.clientAssignments ?? []).some(
      (a) => a.tenantId === tenantId && !a.unassignedAt
        && (!opts.accountManagersOnly || a.kind === "ACCOUNT_MANAGER" || u.role === "ACCOUNT_MANAGER"),
    );
    if (assigned) out.push(u.id);
  }
  return out;
}

/** Tenant scope for one recipient (engine isolation input). */
export function tenantScopeOf(u: ResolvableUser): string[] | null {
  if (u.role === "SUPER_ADMIN") return null;
  if (u.role === "CLIENT") return u.tenantId ? [u.tenantId] : [];
  return [...new Set((u.clientAssignments ?? [])
    .filter((a) => !a.unassignedAt).map((a) => a.tenantId))];
}
