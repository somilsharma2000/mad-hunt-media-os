// apps/web/src/components/shell/Sidebar.tsx
// RUN 11 — the laptop-style sidebar. Single owner of sidebar markup and
// sidebar CSS. Mounted by Shell.tsx; page.tsx never touches it directly.
// Desktop (≥1024px): 248px fixed column inside the shell flex row, sticky,
// full viewport height, pinned footer. Opt-in collapse (desktop only):
// 64px icon-only — width switches instantly, labels fade via opacity only;
// width is NEVER animated (DS-18). Mobile (<1024px): the SAME sidebar
// becomes the drawer — whole drawer scrolls as one region (NV-07: no
// nested-scroll trap), scrim maroon-950 at 72%, body scroll locks, focus is
// trapped, Esc / scrim tap / nav-item tap closes, focus returns to the
// hamburger (NV-09). NO bottom tab bar (DS-D-01 — drawer wins).
// ROUTES: this prototype is a single-page app — there are NO real Next.js
// routes (only app/page.tsx; sections are useState switches in page.tsx).
// Sections switch state, they are NOT links. Run13 (placement D-01/D-02/
// D-05/D-09): identity lives ONLY in the topbar chip — no sidebar scope
// line, no footer identity block; Settings is a pinned bottom utility;
// not-built items (Projects) are NOT daily-nav rows. Display order below
// is intersected with lib/roles.ts ROLE_NAV_GROUPS, so a section the role
// may not see can never render here (separation by construction).
// RUN 12 theme: deep
// charcoal-plum sidebar (the one dark brand anchor against the ivory
// workspace), ivory text, soft clay-rose active pill, brass wordmark
// label, no true red anywhere in the sidebar.
"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Role } from "@/lib/theme";
import { BUILD_ID, theme } from "@/lib/theme";
import {
  NOT_BUILT_SECTIONS,
  ROLE_NAV_GROUPS,
  canViewStaffRoute,
  sectionLabelFor,
  type Section,
  type StaffRouteId,
} from "@/lib/roles";
import { isApiConfigured } from "@/lib/api/client";

export type { Section };

export const SECTIONS: { id: Section; label: string; icon: string }[] = [
  { id: "dashboard", label: "Dashboard", icon: "grid" },
  { id: "clients", label: "Clients", icon: "users" },
  { id: "finance", label: "Finance", icon: "wallet" },
  { id: "approvals", label: "Approvals", icon: "check" },
  { id: "integrations", label: "Integrations", icon: "plug" },
  { id: "settings", label: "Settings", icon: "gear" },
  { id: "reports", label: "Reports", icon: "chart" },
  { id: "tickets", label: "Tickets", icon: "ticket" },
  { id: "team", label: "Team", icon: "team" },
];

/** Sections the founder asked for that do NOT exist yet — no section
 *  component, no route, no data. Rendered disabled in the sidebar so the
 *  gap is visible instead of faked with a dead link. Scope per item is
 *  defined in lib/roles.ts NOT_BUILT_SECTIONS (NV-15). */
export const MISSING_SECTIONS: { id: string; label: string; icon: string }[] =
  NOT_BUILT_SECTIONS.map((s) => ({
    id: s.id,
    label: s.label,
    icon: s.id === "projects" ? "folder" : "gear",
  }));

/** Demo-preview identity shown in the pinned footer chip. Single source of
 *  truth — page.tsx filters role homes by the same ids (see DEMO_IDS). */
export const DEMO_IDENTITY: Record<Role, string> = {
  super_admin: "Founder",
  admin: "Admin",
  // F-309 (run10) — NO hardcoded person: the Team chip shows the picked
  // member's name (identityName prop, from page state) or this fallback
  // before a name is picked. The old "Sana — Content" labelled every Team
  // viewer as Sana whatever they picked.
  team: "Team — pick your name",
  client: "SkillUpLemon",
  account_manager: "Priya — Account Manager",
};

/** Seed ids the role homes filter by. Client = SkillUpLemon
 *  (skilluplemon), the evidenced house client. Account Manager = Priya;
 *  client assignments are setup pending. No teamMember id: the Team
 *  home no longer hardcodes a person (F-280 — shared "Viewing as" picker,
 *  nothing pre-selected), so a teamMember entry here would be a dead
 *  hardcode waiting to be reused. Removed run9 round 2. */
export const DEMO_IDS = {
  clientId: "skilluplemon",
  accountManagerId: "priya",
} as const;

/** Re-exported from lib/theme.ts (single source of truth, run16 dedupe —
 *  two hardcoded copies had already drifted a full run behind live). */
export { BUILD_ID };

/** Run13 display order (placement 01 D-02/D-03/D-05/D-11): daily-loop
 *  order per role, group headings only where real groups exist (Super
 *  Admin), Settings extracted to the pinned bottom utility. This is
 *  presentation order ONLY — every id is intersected with the role's
 *  allowed sections from lib/roles.ts before rendering, and the page
 *  guard still reads roles.ts. Coordinator: sync ROLE_NAV_GROUPS in
 *  roles.ts to this order so the two never drift. */
const DISPLAY_GROUPS: Record<
  Role,
  { label: string | null; sections: Section[] }[]
> = {
  super_admin: [
    { label: null, sections: ["dashboard"] },
    { label: "Clients & Money", sections: ["clients", "finance"] },
    { label: "Work", sections: ["approvals", "tickets", "team", "reports"] },
    { label: null, sections: ["integrations"] }, // F-B23: no group heading for one item
  ],
  admin: [
    {
      label: null,
      sections: ["dashboard", "approvals", "tickets", "team", "clients"],
    },
  ],
  team: [{ label: null, sections: ["dashboard", "tickets", "team"] }],
  client: [
    {
      label: null,
      sections: [
        "dashboard",
        "approvals",
        "tickets",
        "finance",
        "reports",
        "clients",
      ],
    },
  ],
  account_manager: [
    {
      label: null,
      sections: [
        "dashboard",
        "clients",
        "approvals",
        "tickets",
        "finance",
        "reports",
        "team",
      ],
    },
  ],
};

/** Nav label in the viewer's language. Team role: "Team" section is the
 *  member's own task list — "My tasks" (placement D-13; H1 follows via
 *  pageTitleFor in lib/navigation.ts). */
function navLabelFor(role: Role, id: Section, fallback: string): string {
  if (role === "team" && id === "team") return "My tasks";
  return sectionLabelFor(role, id, fallback);
}

/** Minimal 18px stroke icons — no emoji, no icon font, no extra dependency.
 *  stroke="currentColor" so the active state recolours them for free. */
function NavIcon({ name }: { name: string }) {
  const common = {
    width: 18,
    height: 18,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (name) {
    case "grid":
      return (
        <svg {...common}>
          <rect x="1.5" y="1.5" width="5.5" height="5.5" rx="1" />
          <rect x="9" y="1.5" width="5.5" height="5.5" rx="1" />
          <rect x="1.5" y="9" width="5.5" height="5.5" rx="1" />
          <rect x="9" y="9" width="5.5" height="5.5" rx="1" />
        </svg>
      );
    case "users":
      return (
        <svg {...common}>
          <circle cx="5.5" cy="5.5" r="2.5" />
          <path d="M1.5 13.5c.5-2.5 2-3.5 4-3.5s3.5 1 4 3.5" />
          <circle cx="11.5" cy="6" r="2" />
          <path d="M11 10.2c1.8.2 3 1.2 3.5 3.3" />
        </svg>
      );
    case "wallet":
      return (
        <svg {...common}>
          <rect x="1.5" y="3.5" width="13" height="9" rx="1.5" />
          <path d="M1.5 6.5h13" />
          <circle cx="11.5" cy="9.5" r="0.75" fill="currentColor" stroke="none" />
        </svg>
      );
    case "check":
      return (
        <svg {...common}>
          <path d="M2.5 8.5l3.5 3.5 7-8" />
        </svg>
      );
    case "plug":
      return (
        <svg {...common}>
          <path d="M5.5 1.5v4M10.5 1.5v4M3.5 5.5h9v2a4.5 4.5 0 0 1-9 0v-2z" />
          <path d="M8 12v2.5" />
        </svg>
      );
    case "folder":
      return (
        <svg {...common}>
          <path d="M1.5 4.5a1.5 1.5 0 0 1 1.5-1.5h3l1.5 2H13a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 13 14H3a1.5 1.5 0 0 1-1.5-1.5v-8z" />
        </svg>
      );
    case "gear":
      // Toothed gear (the old spoke icon read as a sun at 18px — 23-8).
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="2.1" />
          <path d="M8 1.8l.9 1.9 2-.7.3 2.1 2.1.3-.7 2L14.5 8l-1.9.9.7 2-2.1.3-.3 2.1-2-.7L8 14.5l-.9-1.9-2 .7-.3-2.1-2.1-.3.7-2L1.5 8l1.9-.9-.7-2 2.1-.3.3-2.1 2 .7z" />
        </svg>
      );
    case "chart":
      return (
        <svg {...common}>
          <path d="M2 14.5h12" />
          <path d="M4 12V8.5M8 12V4.5M12 12V7" />
        </svg>
      );
    case "ticket":
      return (
        <svg {...common}>
          <path d="M2 5.5a1.5 1.5 0 0 1 1.5-1.5h9A1.5 1.5 0 0 1 14 5.5v1.5a2 2 0 0 0 0 4v1.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12.5V11a2 2 0 0 0 0-4V5.5z" />
          <path d="M10.5 4v1.5M10.5 10.5V12" strokeDasharray="0.1 2.4" />
        </svg>
      );
    case "team":
      return (
        <svg {...common}>
          <circle cx="8" cy="5" r="2.5" />
          <path d="M2.5 14c.6-3 2.7-4.5 5.5-4.5s4.9 1.5 5.5 4.5" />
        </svg>
      );
    default:
      return null;
  }
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// --- Collapse preference external store (localStorage-backed) ---
const COLLAPSED_KEY = "mh-sidebar-collapsed";
let collapsedOverride: boolean | null = null;
const collapsedListeners = new Set<() => void>();
function subscribeCollapsed(onChange: () => void) {
  collapsedListeners.add(onChange);
  return () => {
    collapsedListeners.delete(onChange);
  };
}
function getCollapsedSnapshot(): boolean {
  if (collapsedOverride !== null) return collapsedOverride;
  try {
    return window.localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}
function getCollapsedServerSnapshot(): boolean {
  return false;
}
function setCollapsedPreference(next: boolean) {
  collapsedOverride = next;
  try {
    window.localStorage.setItem(COLLAPSED_KEY, next ? "1" : "0");
  } catch {
    // Non-fatal: collapse still applies for this session via override.
  }
  collapsedListeners.forEach((l) => l());
}

export function Sidebar({
  role,
  section,
  onSectionChange,
  drawerOpen,
  onDrawerClose,
  activeRoute,
}: {
  role: Role;
  section: string;
  onSectionChange: (s: string) => void;
  drawerOpen: boolean;
  onDrawerClose: () => void;
  /** R31-B: standalone staff route currently open (RouteShell), so its
   *  nav link carries the active state + aria-current. */
  activeRoute?: StaffRouteId;
  // Run13: identity renders once, in the topbar chip. This prop is kept
  // for call-site compatibility and intentionally not rendered here.
  identityName?: string;
}) {
  // Desktop-only opt-in collapse: 248px → 64px icon-only. Width switches
  // instantly (never animated); labels fade via opacity only (DS-18).
  // Persist collapse across reloads (placement D-16) via an external
  // store: server snapshot is expanded (SSR/first paint never
  // mismatches), client snapshot reads localStorage after hydration.
  const collapsed = useSyncExternalStore(
    subscribeCollapsed,
    getCollapsedSnapshot,
    getCollapsedServerSnapshot,
  );
  const toggleCollapsed = () => {
    setCollapsedPreference(!collapsed);
  };
  const asideRef = useRef<HTMLElement | null>(null);
  // Run16 U1 (23-8): collapsed labels get a real tooltip (hover +
  // keyboard focus), not the native title attribute alone. Fixed
  // positioning escapes the sidebar's overflow clipping.
  const [railTip, setRailTip] = useState<{ label: string; top: number } | null>(
    null,
  );
  const showRailTip = (label: string) => (e: { currentTarget: HTMLElement }) => {
    if (!collapsed) return;
    const r = e.currentTarget.getBoundingClientRect();
    setRailTip({ label, top: r.top + r.height / 2 });
  };

  // Drawer: Escape closes, focus is trapped, body scroll locks (NV-09).
  // Focus return to the hamburger lives in Shell (it owns the button).
  useEffect(() => {
    if (!drawerOpen) return;
    // Run16 U1 (23 FAIL-1): the drawer only exists below 1024px. If the
    // viewport crosses to desktop while open (rotation / window drag),
    // close it — otherwise main stays inert, body stays scroll-locked
    // and no close control is visible: the app locks.
    const desktop = window.matchMedia("(min-width: 1024px)");
    if (desktop.matches) {
      onDrawerClose();
      return;
    }
    const onBreakpoint = (e: MediaQueryListEvent) => {
      if (e.matches) onDrawerClose();
    };
    desktop.addEventListener("change", onBreakpoint);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const aside = asideRef.current;
    // Move focus into the drawer on open — to the CURRENT section, not
    // the close button (14 P3-15); data-autofocus gives it a visible
    // ring for script focus (globals.css).
    const target =
      aside?.querySelector<HTMLElement>("[data-autofocus]") ??
      aside?.querySelector<HTMLElement>(FOCUSABLE);
    target?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onDrawerClose();
        return;
      }
      if (e.key !== "Tab" || !aside) return;
      const items = Array.from(aside.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => !el.hasAttribute("disabled") && el.offsetParent !== null,
      );
      if (items.length === 0) return;
      const firstItem = items[0];
      const lastItem = items[items.length - 1];
      if (e.shiftKey && document.activeElement === firstItem) {
        e.preventDefault();
        lastItem.focus();
      } else if (!e.shiftKey && document.activeElement === lastItem) {
        e.preventDefault();
        firstItem.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKey);
      desktop.removeEventListener("change", onBreakpoint);
    };
  }, [drawerOpen, onDrawerClose]);

  // Allowed sections for this role (lib/roles.ts is the authority);
  // display groups below are intersected with this set.
  const allowed = new Set<Section>(
    ROLE_NAV_GROUPS[role].flatMap((g) => g.sections),
  );
  const displayGroups = DISPLAY_GROUPS[role]
    .map((g) => ({
      label: g.label,
      sections: g.sections.filter((id) => allowed.has(id)),
    }))
    .filter((g) => g.sections.length > 0);
  const settingsEntry = allowed.has("settings")
    ? SECTIONS.find((x) => x.id === "settings")
    : undefined;

  const renderNavItem = (id: Section) => {
    const entry = SECTIONS.find((x) => x.id === id);
    if (!entry) return null;
    const active = entry.id === section;
    const label = navLabelFor(role, entry.id, entry.label);
    return (
      <li key={entry.id}>
        <button
          type="button"
          className={`mh-nav-item${active ? " is-active" : ""}`}
          aria-current={active ? "page" : undefined}
          aria-label={label}
          data-autofocus={active ? true : undefined}
          onMouseEnter={showRailTip(label)}
          onMouseLeave={() => setRailTip(null)}
          onFocus={showRailTip(label)}
          onBlur={() => setRailTip(null)}
          onClick={() => {
            onSectionChange(entry.id);
            onDrawerClose();
          }}
        >
          <NavIcon name={entry.icon} />
          <span className="mh-nav-label">{label}</span>
        </button>
      </li>
    );
  };

  return (
    <>
      <style>{`
        /* Run12: the sidebar re-scopes the semantic tokens to its dark
           values, so inline styles below (var(--text-primary) etc.) flip
           with it and no other component is affected. */
        .mh-sidebar { --surface-card: var(--sidebar); --surface-raised: var(--sidebar-raised); --surface-sunken: var(--sidebar-raised); --text-primary: var(--sidebar-text); --text-secondary: var(--sidebar-2); --text-muted: var(--sidebar-muted); --border: var(--sidebar-border); width: 248px; flex: 0 0 248px; display: flex; flex-direction: column; position: sticky; top: 0; height: 100dvh; background: var(--sidebar); color: var(--sidebar-text); border-right: 1px solid var(--sidebar-border); z-index: 40; overflow: hidden; }
        .mh-sidebar .mh-nav { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 2px; }
        .mh-sidebar .mh-footer { flex: 0 0 auto; border-top: 1px solid var(--sidebar-border); padding: 14px; }
        .mh-sidebar .mh-sidebar-head { flex: 0 0 auto; padding: 20px 12px 8px 16px; display: flex; align-items: flex-start; }
        .mh-sidebar .mh-footer-meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .mh-sidebar .mh-nav-group { font-size: 11px; font-weight: 700; letter-spacing: 0.07em; text-transform: uppercase; color: var(--sidebar-faint); padding: 14px 12px 6px; }
        .mh-sidebar .mh-nav-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
        .mh-sidebar .mh-nav-item { display: flex; align-items: center; gap: 11px; min-height: 44px; width: 100%; padding: 9px 12px; border-radius: var(--radius-control); border: 1px solid transparent; background: transparent; color: var(--sidebar-2); font-family: var(--font-sans); font-size: 14px; font-weight: 500; text-align: left; cursor: pointer; white-space: nowrap; transition: background-color var(--motion-base) var(--ease-move), color var(--motion-base) var(--ease-move); }
        .mh-sidebar .mh-nav-item:hover { background: var(--sidebar-raised); color: var(--sidebar-text); }
        .mh-sidebar .mh-nav-item:active { background: var(--sidebar-border); color: var(--sidebar-text); }
        .mh-sidebar .mh-nav-item.is-active:active { background: #e9d2cb; color: var(--ink); }
        .mh-sidebar .mh-nav-item.is-active { background: var(--rose); color: var(--ink); font-weight: 700; }
        .mh-sidebar .mh-nav-item.is-active svg { color: var(--maroon); }
        .mh-sidebar .mh-nav-item.is-disabled { cursor: not-allowed; color: var(--sidebar-faint); }
        .mh-sidebar .mh-nav-item.is-disabled:hover { background: transparent; color: var(--sidebar-faint); }
        .mh-sidebar .mh-nav-item svg { flex: 0 0 auto; }
        .mh-sidebar .mh-nav-label { flex: 1 1 auto; min-width: 0; transition: opacity var(--motion-fast) var(--ease-move); overflow: hidden; text-overflow: ellipsis; }
        .mh-sidebar .mh-nav-item--tagged { gap: 8px; padding-left: 10px; padding-right: 10px; }
        .mh-sidebar .mh-nav-tag { flex: 0 0 auto; white-space: nowrap; font-size: 10px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--sidebar-muted); border: 1px solid var(--sidebar-border); border-radius: 999px; padding: 1px 6px; }
        /* R31-B axe: active (rose) row + sidebar-muted tag = 1.89:1. */
        .mh-sidebar .mh-nav-item.is-active .mh-nav-tag { color: var(--maroon); border-color: var(--clay); }
        .mh-sidebar .mh-close { display: none; }
        .mh-sidebar .mh-collapse { display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; margin-left: auto; flex: 0 0 auto; border-radius: var(--radius-control); border: 1px solid var(--sidebar-border); background: transparent; color: var(--sidebar-2); font-size: 16px; cursor: pointer; flex: 0 0 auto; transition: background-color var(--motion-fast) var(--ease-move), color var(--motion-fast) var(--ease-move); }
        .mh-sidebar .mh-collapse:hover { background: var(--sidebar-raised); color: var(--sidebar-text); }
        .mh-sidebar .mh-collapse:active { background: var(--sidebar-border); color: var(--sidebar-text); }
        .mh-scrim { display: none; }
        .mh-sidebar.is-collapsed { width: 64px; flex-basis: 64px; }
        .mh-sidebar.is-collapsed .mh-nav-label { position: absolute; opacity: 0; visibility: hidden; pointer-events: none; }
        .mh-sidebar.is-collapsed .mh-nav-group,
        .mh-sidebar.is-collapsed .mh-nav-tag,
        .mh-sidebar.is-collapsed .mh-wordmark-text,
        .mh-sidebar.is-collapsed .mh-role-line,
        .mh-sidebar.is-collapsed .mh-footer-text { display: none; }
        .mh-sidebar.is-collapsed .mh-nav-item { justify-content: center; padding-left: 0; padding-right: 0; }
        .mh-sidebar.is-collapsed .mh-footer { padding: 14px 8px; }
        .mh-sidebar.is-collapsed .mh-sidebar-head { padding-left: 10px; padding-right: 10px; }
        .mh-sidebar.is-collapsed .mh-footer-meta { justify-content: center; }
        .mh-sidebar .mh-brand-mark { display: none; }
        .mh-sidebar.is-collapsed .mh-brand-mark { display: flex; align-items: center; justify-content: center; width: 36px; height: 36px; border-radius: 10px; background: var(--sidebar-raised); border: 1px solid var(--sidebar-border); color: var(--brass); font-family: var(--font-display); font-size: 19px; font-weight: 700; flex: 0 0 auto; }
        .mh-sidebar.is-collapsed .mh-sidebar-head { justify-content: center; }
        .mh-rail-tip { position: fixed; left: 72px; transform: translateY(-50%); z-index: 70; background: var(--sidebar); color: var(--sidebar-text); border: 1px solid var(--sidebar-border); border-radius: 8px; padding: 6px 10px; font-size: 13px; font-weight: 600; white-space: nowrap; box-shadow: var(--shadow-pop); pointer-events: none; }
        @media (max-width: 1023px) {
          /* Run16 X1 (P3 drawer-320): the drawer must sit ABOVE the
             sticky topbar (z 45) — at z 40 the topbar covered the
             brand head, clipping "AGENCY OS" behind it at 320px. */
          .mh-sidebar { position: fixed; top: 0; left: 0; bottom: 0; height: 100dvh; width: min(280px, 84vw); flex-basis: auto; z-index: 60; transform: translateX(-102%); visibility: hidden; transition: transform var(--motion-medium) var(--ease-move), visibility 0s linear var(--motion-medium); box-shadow: var(--shadow-pop); }
          .mh-sidebar.is-open { transform: translateX(0); visibility: visible; transition: transform var(--motion-medium) var(--ease-move), visibility 0s; }
          .mh-sidebar .mh-close { display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; margin-left: auto; border-radius: var(--radius-control); border: 1px solid var(--sidebar-border); background: transparent; color: var(--sidebar-text); font-size: 18px; cursor: pointer; flex: 0 0 auto; transition: background-color var(--motion-fast) var(--ease-move); }
          .mh-sidebar .mh-close:hover { background: var(--sidebar-raised); }
          .mh-sidebar .mh-close:active { background: var(--sidebar-border); }
          .mh-sidebar .mh-collapse { display: none; }
          .mh-scrim { display: block; position: fixed; inset: 0; background: rgb(42 32 39 / 0.56); border: none; padding: 0; cursor: pointer; z-index: 55; animation: mh-scrim-in 200ms var(--ease-move); }
          .mh-sidebar .mh-nav-item { min-height: 48px; }
          /* Persisted desktop collapse must never shrink the drawer. */
          .mh-sidebar.is-collapsed { width: min(280px, 84vw); flex-basis: auto; }
          .mh-sidebar.is-collapsed .mh-nav-label { position: static; opacity: 1; visibility: visible; }
          .mh-sidebar.is-collapsed .mh-nav-group, .mh-sidebar.is-collapsed .mh-wordmark-text, .mh-sidebar.is-collapsed .mh-footer-text { display: block; }
          .mh-sidebar.is-collapsed .mh-nav-item { justify-content: flex-start; padding-left: 12px; padding-right: 12px; }
          .mh-sidebar.is-collapsed .mh-brand-mark { display: none; }
          .mh-sidebar.is-collapsed .mh-sidebar-head { justify-content: flex-start; }
        }
        @media (max-width: 360px) {
          /* 320px drawer: brand + close must share 84vw without the
             wordmark pushing under the close button. */
          .mh-sidebar .mh-sidebar-head { padding: 16px 8px 8px 14px; }
          .mh-sidebar .mh-wordmark-name { font-size: 20px !important; }
        }
      `}</style>

      {drawerOpen ? (
        <button
          type="button"
          className="mh-scrim"
          aria-label="Close navigation menu"
          onClick={onDrawerClose}
        />
      ) : null}

      <aside
        ref={asideRef}
        id="mh-sidebar"
        className={`mh-sidebar${drawerOpen ? " is-open" : ""}${collapsed ? " is-collapsed" : ""}`}
        aria-label="Mad Hunt Media OS navigation"
        role={drawerOpen ? "dialog" : undefined}
        aria-modal={drawerOpen ? "true" : undefined}
      >
        <div className="mh-sidebar-head">
          <span className="mh-brand-mark" aria-hidden>
            M
          </span>
          <div className="mh-wordmark-text" style={{ minWidth: 0 }}>
            <div
              className="font-display mh-wordmark-name"
              style={{ fontSize: theme.type.pageTitle.size, lineHeight: 1.1, color: "var(--text-primary)", whiteSpace: "nowrap" }}
            >
              Mad Hunt Media
            </div>
            <div
              style={{
                marginTop: 3,
                fontSize: 11,
                fontWeight: 700,
                color: "var(--brass)",
                letterSpacing: "0.14em",
                textTransform: "uppercase",
              }}
            >
              Agency OS
            </div>
          </div>
          <button
            type="button"
            className="mh-close"
            aria-label="Close navigation menu"
            onClick={onDrawerClose}
          >
            ✕
          </button>
        </div>

        {/* Run13: no sidebar scope line, no footer identity — the topbar
            chip is the single identity surface (placement D-01). Nav
            order/groups per DISPLAY_GROUPS, intersected with the role's
            allowed sections; headings only for real groups (D-05). */}
        <nav className="mh-nav" aria-label="Sections">
          {displayGroups.map((group, gi) => {
            const groupId = group.label
              ? `mh-nav-group-${group.label.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`
              : undefined;
            return (
              <div key={group.label ?? `group-${gi}`}>
                {group.label ? (
                  <div className="mh-nav-group" id={groupId}>
                    {group.label}
                  </div>
                ) : null}
                <ul
                  className="mh-nav-list"
                  aria-labelledby={groupId}
                >
                  {group.sections.map(renderNavItem)}
                </ul>
              </div>
            );
          })}
        </nav>

        {/* Settings: pinned bottom utility above the footer for every
            role that has it (placement D-02) — never inside a work
            group. Team/Client have no Settings section in roles.ts, so
            nothing renders for them here. */}
        {/* R27-G persisted vertical slice + R28 operations: separate
            staff routes, not demo sections. R31-B: STAFF ONLY — the
            client/team sidebar must never show staff surfaces (R30-E
            Devil S1 leak). Tag is honest about wiring: "Setup
            pending" until an API is configured, never "Live data"
            over a page that says nothing is sent. */}
        {canViewStaffRoute(role, "operations") ? (
          <div style={{ flex: "0 0 auto", padding: "8px 12px", borderTop: "1px solid var(--sidebar-border)" }}>
            <ul className="mh-nav-list" aria-label="Staff tools">
              {(
                [
                  ["vertical-slice", "/vertical-slice", "Client work slice"],
                  ["operations", "/operations", "Operations"],
                ] as [StaffRouteId, string, string][]
              ).map(([id, href, label]) => (
                <li key={id}>
                  <a
                    className={`mh-nav-item mh-nav-item--tagged${activeRoute === id ? " is-active" : ""}`}
                    href={href}
                    aria-current={activeRoute === id ? "page" : undefined}
                    onClick={onDrawerClose}
                    style={{ textDecoration: "none" }}
                  >
                    <span className="mh-nav-label">{label}</span>
                    {/* Short tag: "Setup pending" re-truncated the
                        label (R30-A truncation regression); full
                        meaning rides in the accessible name. */}
                    <span className="mh-nav-tag">
                      {isApiConfigured() ? "Live data" : "Pending"}
                    </span>
                    {!isApiConfigured() ? (
                      <span className="mh-visually-hidden">
                        — setup pending, no API configured yet
                      </span>
                    ) : null}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {settingsEntry ? (
          <div
            style={{
              flex: "0 0 auto",
              padding: "8px 12px",
              borderTop: "1px solid var(--sidebar-border)",
            }}
          >
            <ul className="mh-nav-list" aria-label="Utility">
              {renderNavItem(settingsEntry.id)}
            </ul>
          </div>
        ) : null}

        {/* Footer: collapse control only (F-B23 — build label is dev
            metadata, belongs in Settings, not daily chrome). */}
        <div className="mh-footer">
          <div className="mh-footer-meta">
            <button
              type="button"
              className="mh-collapse"
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              aria-expanded={!collapsed}
              onMouseEnter={showRailTip("Expand sidebar")}
              onMouseLeave={() => setRailTip(null)}
              onFocus={showRailTip("Expand sidebar")}
              onBlur={() => setRailTip(null)}
              onClick={toggleCollapsed}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden style={{ transform: collapsed ? "rotate(180deg)" : undefined }}>
                <path d="M10 3L5 8l5 5" />
              </svg>
            </button>
          </div>
        </div>
      </aside>
      {collapsed && railTip ? (
        <span
          className="mh-rail-tip"
          aria-hidden
          style={{ top: railTip.top }}
        >
          {railTip.label}
        </span>
      ) : null}
    </>
  );
}
