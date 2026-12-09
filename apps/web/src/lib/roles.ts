// apps/web/src/lib/roles.ts
// ROLE SEPARATION — single source of truth (run10, ROLE-SEPARATION-SPEC.md;
// run11: DESIGN-SYSTEM-RUN11 + SCREEN-F-NAVIGATION).
// Every shell/section decision about what a role may see reads THIS file —
// no section re-implements role logic from memory. The founder's rule:
// pick a role, see ONLY that role's world. Super Admin sees everything but
// ORGANISED; every other role sees its own world and nothing else.
//
// NV-10 FIX (run11): ROLE_SECTIONS and ROLE_NAV_GROUPS were two hand-synced
// maps of the same list. There is now ONE canonical map — ROLE_NAV_GROUPS —
// and ROLE_SECTIONS is derived from it (flattened in group order). An edit
// that adds a section to a role touches one place; a section can no longer
// be reachable-but-unlisted or listed-but-refused by a forgotten second edit.
// The scope line (ROLE_SCOPE_LINE) is the one remaining hand-written
// artefact — re-check it in the same edit (review gate, SCREEN-F §4.5).
//
// The role switcher is a preview stand-in for login (F-271); the real
// build enforces roles server-side from the Keycloak session. Nothing here
// is an auth control — it is presentation-layer separation of seed data.
// Run13 adds the visibility helpers at the bottom of this file (money,
// settings administration, client scope, report visibility) so sections
// stop re-deriving those rules inline.
import type { Role } from "./theme";

export type Section =
  | "dashboard"
  | "clients"
  | "finance"
  | "approvals"
  | "integrations"
  | "reports"
  | "tickets"
  | "team"
  | "settings";

export const ALL_SECTIONS: Section[] = [
  "dashboard",
  "clients",
  "finance",
  "approvals",
  "integrations",
  "reports",
  "tickets",
  "team",
  "settings",
];

/** Sidebar groups per role — the CANONICAL nav map (SCREEN-F §3.1, run11).
 *  Run11 changes vs the Guardian-cleared run10 map (D-RS-03), recorded by
 *  the run11 BUILD coordinator (DESIGN-SYSTEM-RUN11.md DS-D-09…DS-D-13):
 *  - Super Admin: "Agency" → "Clients & Money"; "System" → "Connections"
 *    (NV-11 — Integrations is connections/data-sync, not system settings);
 *    Work group in daily-work order (approvals, tickets daily; team daily;
 *    reports weekly, last); Settings joins the Connections group ABOVE
 *    Integrations (SCREEN-D §5); Integrations stays last.
 *  - Client GAINS "approvals" (DS-D-11 / RP-10): the client must approve
 *    in-OS; without it the portal's "Review → Approvals" links bounce to
 *    Dashboard (Guardian O-2). Client approvals are title/file/version/
 *    status only — no maker/approver chips (F-304).
 *  - Admin / Account Manager gain "settings" (Settings is a real screen
 *    in run11, IS-05). Team / Client do not.
 *  - Client keeps the sidebar in run11 (DS-D-09): no top-nav design
 *    exists yet; removing the sidebar would strand client navigation. */
export const ROLE_NAV_GROUPS: Record<
  Role,
  { label: string; sections: Section[] }[]
> = {
  super_admin: [
    { label: "Overview", sections: ["dashboard"] },
    { label: "Clients & Money", sections: ["clients", "finance"] },
    { label: "Work", sections: ["approvals", "tickets", "team", "reports"] },
    { label: "Connections", sections: ["settings", "integrations"] },
  ],
  admin: [
    {
      label: "Workspace",
      sections: ["dashboard", "team", "approvals", "tickets", "clients", "settings"],
    },
  ],
  team: [{ label: "My work", sections: ["dashboard", "tickets", "team"] }],
  client: [
    {
      label: "Your business",
      sections: ["dashboard", "clients", "finance", "reports", "approvals", "tickets"],
    },
  ],
  account_manager: [
    {
      label: "My clients",
      sections: [
        "dashboard",
        "clients",
        "approvals",
        "reports",
        "tickets",
        "team",
        "finance",
        "settings",
      ],
    },
  ],
};

/** Sections each role's sidebar offers, in display order — DERIVED from
 *  ROLE_NAV_GROUPS (NV-10). Do not hand-maintain a second list. */
export const ROLE_SECTIONS: Record<Role, Section[]> = Object.fromEntries(
  (Object.entries(ROLE_NAV_GROUPS) as [Role, { sections: Section[] }[]][]).map(
    ([role, groups]) => [
      role,
      groups.flatMap((g) => g.sections),
    ],
  ),
) as Record<Role, Section[]>;

/** Per-role nav labels in the viewer's own language. Only the client role
 *  relabels today ("Clients" → "My organisation", "Finance" → "My
 *  invoices"); every other role uses the section's default label. */
export const ROLE_SECTION_LABELS: Partial<
  Record<Role, Partial<Record<Section, string>>>
> = {
  client: { clients: "My organisation", finance: "My invoices" },
};

/** One-line scope statement per role, shown in the topbar under the
 *  section title (D-RS-05). It must stay true to ROLE_NAV_GROUPS above —
 *  if a section is added to a role, this line is updated in the same edit. */
export const ROLE_SCOPE_LINE: Record<Role, string> = {
  super_admin:
    "Everything — all clients, money, team and systems, organised by section.",
  admin: "Team and workload — approvals, tickets and clients, no money.",
  team: "Only your assigned work and tickets — nothing else.",
  client: "Only your business — your invoices, reports, approvals and tickets.",
  account_manager:
    "Your clients end to end — work, approvals, tickets and billing.",
};

/** Roles that see the "Not built yet" group (Projects — disabled row).
 *  Team and Client never see agency-internal gaps. Settings left this
 *  group in run11 (IS-05 — it is a real screen now). */
export const STAFF_ROLES: Role[] = ["super_admin", "admin", "account_manager"];

/** Standalone staff routes (separate Next.js routes, not sections).
 *  R31-B: these links rendered unconditionally in the sidebar, so the
 *  client role saw "Client work slice / Operations" staff surfaces
 *  (R30-E Devil S1) — presentation leak against the "only your
 *  business" promise. Staff routes follow STAFF_ROLES; Team and
 *  Client never see them in nav, and RouteShell refuses the route
 *  itself for those roles. Server RBAC remains the real control. */
export type StaffRouteId = "operations" | "vertical-slice" | "premium-fixture";

export function canViewStaffRoute(role: Role, route: StaffRouteId): boolean {
  void route; // both staff routes share the STAFF_ROLES gate today
  return STAFF_ROLES.includes(role);
}

/** "Not built yet" rows (NV-15 — scope defined now so the build phase
 *  doesn't invent it twice). Projects is a client's body of work across
 *  services — it must not duplicate Clients or Tickets. */
export const NOT_BUILT_SECTIONS: {
  id: string;
  label: string;
  scope: string;
}[] = [
  {
    id: "projects",
    label: "Projects",
    scope: "A client's body of work across services — not a second Clients or Tickets list.",
  },
];

export function canViewSection(role: Role, section: string): section is Section {
  return (ROLE_SECTIONS[role] as string[]).includes(section);
}

/** Canonicalise a raw `?section=` value. The dashboard's visible name is
 *  "Home" (pageTitleFor), so `section=home` is a valid deep link to it —
 *  R29 human-eye: it landed on Home yet showed the false banner "That
 *  page isn't part of your view." because the notice check compared the
 *  raw string against section ids. Returns null for unknown values. */
export function canonicalSectionParam(v: string | null): Section | null {
  if (!v) return null;
  if (v === "home") return "dashboard";
  return (ALL_SECTIONS as string[]).includes(v) ? (v as Section) : null;
}

/** True only when a raw `?section=` asks for a page this role may not
 *  see (unknown value, or a real section outside the role's nav) — the
 *  one condition for the generic "isn't part of your view" notice. */
export function sectionParamRefused(role: Role, v: string | null): boolean {
  if (!v) return false;
  const canonical = canonicalSectionParam(v);
  return canonical === null || !canViewSection(role, canonical);
}

export function sectionLabelFor(
  role: Role,
  section: Section,
  defaultLabel: string,
): string {
  return ROLE_SECTION_LABELS[role]?.[section] ?? defaultLabel;
}

/** Short scope for narrow screens (SCREEN-F NV-05): the full scope line is
 *  unreadable at ≤480px, so the top bar shows the role name only there. */
export function shortScopeFor(role: Role): string {
  return (
    { super_admin: "Super Admin", admin: "Admin", team: "Team", client: "Client", account_manager: "Account Manager" } as Record<Role, string>
  )[role];
}

/** Money visibility (Run13). Admin is a team/workload role and Team sees
 *  only assigned work — neither ever sees money in any form (no retainer,
 *  invoice total or rupee figure), even inside a client record they can
 *  otherwise open. Super Admin sees all money; Account Manager sees money
 *  for assigned clients only; Client sees only their own money. The
 *  clientId scope itself comes from clientScopeFor below — this helper
 *  only answers whether money may render at all. */
export function canViewMoney(role: Role): boolean {
  return role === "super_admin" || role === "account_manager" || role === "client";
}

/** Settings section visibility — derived from the canonical nav map so it
 *  cannot drift from ROLE_NAV_GROUPS (Super Admin / Admin / Account
 *  Manager today; Team and Client never). */
export function canViewSettings(role: Role): boolean {
  return canViewSection(role, "settings");
}

/** Settings ADMINISTRATION (who-sees-what, break-glass, audit log) is
 *  Super Admin only. Admin / Account Manager may open Settings read-only
 *  for their own preferences; they never administer access. */
export function canAdministerSettings(role: Role): boolean {
  return role === "super_admin";
}

export function canViewAuditLog(role: Role): boolean {
  return role === "super_admin";
}

/** Which client records a role may see, as data instead of inline
 *  conditionals repeated per section:
 *  - super_admin: every client.
 *  - admin: every client record (workload view) — but canViewMoney(admin)
 *    is false, so money fields inside those records stay hidden.
 *  - account_manager: assigned clients only. A missing assignment list
 *    fails closed to no clients, never to all clients.
 *  - client: their own client record only. A missing own-client id fails
 *    closed to none.
 *  - team: no client records (their work is tasks, scoped by assignee). */
export type ClientScope =
  | { kind: "all" }
  | { kind: "assigned"; clientIds: readonly string[] }
  | { kind: "own"; clientId: string }
  | { kind: "none" };

export function clientScopeFor(
  role: Role,
  scope: { assignedClientIds?: readonly string[]; ownClientId?: string } = {},
): ClientScope {
  switch (role) {
    case "super_admin":
    case "admin":
      return { kind: "all" };
    case "account_manager":
      return { kind: "assigned", clientIds: scope.assignedClientIds ?? [] };
    case "client":
      return scope.ownClientId
        ? { kind: "own", clientId: scope.ownClientId }
        : { kind: "none" };
    case "team":
      return { kind: "none" };
  }
}

export function isClientInScope(scope: ClientScope, clientId: string): boolean {
  switch (scope.kind) {
    case "all":
      return true;
    case "assigned":
      return scope.clientIds.includes(clientId);
    case "own":
      return scope.clientId === clientId;
    case "none":
      return false;
  }
}

/** Filter any client-owned rows (invoices, tasks, approvals, tickets,
 *  reports, integrations with a non-null clientId) to a role's scope.
 *  Agency-level rows (clientId null) are never in any client scope. */
export function filterByClientScope<T extends { clientId: string | null }>(
  rows: readonly T[],
  scope: ClientScope,
): T[] {
  return rows.filter(
    (row) => row.clientId !== null && isClientInScope(scope, row.clientId),
  );
}

/** Report visibility (Run13) — the published-only client gate.
 *  - super_admin: every report, draft or published.
 *  - account_manager: assigned clients' reports, draft or published
 *    (they write and publish them).
 *  - client: ONLY their own report AND only when status is exactly
 *    "published". A draft, or a report whose status is missing/unknown,
 *    fails closed and never reaches the client.
 *  - admin / team: no reports (not part of their world; see nav map).
 *  Structural record type so this file stays free of a data.ts import;
 *  Report in lib/data.ts satisfies it. */
export type ReportVisibilityRecord = {
  clientId: string;
  status?: string | null;
};

export function canViewReport(
  role: Role,
  report: ReportVisibilityRecord,
  scope: { assignedClientIds?: readonly string[]; ownClientId?: string } = {},
): boolean {
  if (role === "client") {
    return (
      report.status === "published" &&
      isClientInScope(clientScopeFor(role, scope), report.clientId)
    );
  }
  if (role === "account_manager" || role === "super_admin") {
    return isClientInScope(clientScopeFor(role, scope), report.clientId);
  }
  return false;
}

export function filterVisibleReports<T extends ReportVisibilityRecord>(
  role: Role,
  reports: readonly T[],
  scope: { assignedClientIds?: readonly string[]; ownClientId?: string } = {},
): T[] {
  return reports.filter((report) => canViewReport(role, report, scope));
}
