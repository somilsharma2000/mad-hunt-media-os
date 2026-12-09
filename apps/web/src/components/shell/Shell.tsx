// apps/web/src/components/shell/Shell.tsx
// App shell: sidebar (components/shell/Sidebar.tsx owns its markup/CSS)
// + compact topbar + content. Run16 U1 (audits 13/14/16/18/19/20/23):
// - Topbar is ONE 56px sticky row at every width: menu (mobile) · page
//   title (the single H1) · search · notifications · one identity chip.
//   No scope line, no second identity line, no title wrap row — the
//   oversized two-line chip + squeezed H1 the founder photographed.
// - Identity appears ONCE: avatar + one label (identity if it differs
//   from the role name, else the role name); avatar-only ≤640px. Full
//   identity stays in the accessible name + switcher panel. No login
//   exists yet (F-271), so the name says "Workspace access".
// - Search is an honest in-app surface over already-loaded,
//   role-scoped records only — no fake global search. R40-B: the
//   bell panel also carries the real Notifications block
//   (InboxNotifications.tsx, R39-B inbox routes) as a separate
//   single-purpose section under the decisions queue — configured
//   API only; unconfigured = setup-pending, zero fetches, no unread
//   count claimed. No email/WhatsApp delivery claim.
// Run16 W2 (fix-u2/u3 residuals):
// - Identity once in detail: topbar H1 is always the section context,
//   never the record name (the detail header H2 owns identity).
//   detailTitle feeds document.title + AT announcement only.
// - Bell badge/inbox = the SAME ranked queue as Home
//   (buildRankedDecisions) — badge count matches Home decisions.
// - Exact-object deep links land focused + outlined on the record row.
// - Section/detail change: focus → H1, document.title updates, polite
//   AT announcement (role switch already did this; sections didn't).
// - Skip link is the first focusable element. Drawer auto-closes at
//   the desktop breakpoint (Sidebar guards too) so inert/scroll-lock
//   can never strand the app. Toast: bottom-right above the safe
//   area, dismissible, pauses on hover/focus; client role gets no
//   visible toast at all (page.tsx) — aria-live only.
"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Role } from "@/lib/theme";
import { ROLE_LABELS, RoleSwitchPanel, identityLabelFor } from "./RoleSwitcher";
import { canViewSection, ROLE_NAV_GROUPS, sectionLabelFor } from "@/lib/roles";
import {
  documentTitleFor,
  pageTitleFor,
  type ObjectTarget,
} from "@/lib/navigation";
import {
  approvals,
  clients,
  DEMO_SEED_ACTIVE,
  integrations,
  invoices,
  reports,
  tasks,
  teamMembers,
  tickets,
} from "@/lib/data";
import {
  buildRankedDecisions,
  homeClock,
  type NeedItem,
} from "@/components/sections/homeHelpers";
import { Form, SearchInput } from "@/components/ui/Form";
import { isApiConfigured } from "@/lib/api/client";
import { getInboxUnreadCount } from "@/lib/api/inbox";
import { badgeLabelFor } from "@/lib/api/inbox-contracts";
import { InboxNotifications } from "./InboxNotifications";
import { useLocalDraft } from "@/components/ui/useLocalDraft";
import {
  Sidebar,
  SECTIONS,
  DEMO_IDENTITY,
  DEMO_IDS,
  BUILD_ID,
} from "./Sidebar";

export { SECTIONS, DEMO_IDENTITY, DEMO_IDS, BUILD_ID };
export type { Section } from "./Sidebar";

type PanelKind = "switcher" | "search" | "inbox" | null;

type InboxItem = {
  id: string;
  title: string;
  detail: string;
  actionLabel: string;
  section: string;
  /** Counts toward the badge — ranked decisions only, never FYI
   *  (13 J-08). FYI rows render below the queue, uncounted. */
  actionable: boolean;
  clientId?: string;
  objectId?: string;
  /** Rank 1 = P1 (overdue money / breached SLA) — badge goes red
   *  only then (audit 16 §2.2); setup/due-soon stays amber. */
  rank?: number;
};

export function Shell({
  role,
  onRoleChange,
  onPickTeamMember,
  teamMemberId,
  section,
  onSectionChange,
  children,
  identityName,
  announcement,
  toastText,
  detailTitle,
  onOpenClient,
  onOpenMember,
  objectTarget,
  onOpenObject,
  onOpenReport,
  onToastDismiss,
}: {
  role: Role;
  onRoleChange: (r: Role) => void;
  /** Picking a team member IS the switch to Team (F-280). */
  onPickTeamMember: (memberId: string) => void;
  teamMemberId: string;
  section: string;
  onSectionChange: (s: string) => void;
  children: ReactNode;
  identityName?: string;
  /** Polite aria-live announcement, e.g. after a role switch. */
  announcement?: string | null;
  /** Short visible toast (never set for the client role). Shell owns
   *  its timer: 6s, paused on hover/focus, dismissible. */
  toastText?: string | null;
  /** Record name for level-2 screens — from the guarded selection.
   *  W2: document.title + AT announcement ONLY; the visible topbar H1
   *  stays the section context so identity renders once (detail H2). */
  detailTitle?: string | null;
  /** Search deep-links (exact object, not section-only). */
  onOpenClient?: (id: string) => void;
  onOpenMember?: (id: string) => void;
  /** Exact-object deep-link target to land on (page-validated). */
  objectTarget?: ObjectTarget | null;
  onOpenObject?: (section: ObjectTarget["section"], objectId: string) => void;
  /** Search report rows open the exact report detail (Run23 Track D). */
  onOpenReport?: (reportId: string) => void;
  onToastDismiss?: () => void;
}) {
  const sectionEntry = SECTIONS.find((s) => s.id === section);
  // Identity once: H1 = section context even in detail (Clients /
  // My organisation / Reports), record name lives in the detail H2.
  const pageTitle = sectionEntry
    ? pageTitleFor(role, sectionEntry.id, sectionEntry.label)
    : "Home";
  const announcedTitle = detailTitle ?? pageTitle;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [panel, setPanel] = useState<PanelKind>(null);
  // R27-F: search text is a session draft scoped per role — dismissing
  // the panel (Esc/scrim) no longer eats it; Clear below removes it.
  // Session storage only, expires via lib/drafts envelope.
  const searchDraft = useLocalDraft(`shell-search:${role}`);
  const query = searchDraft.text;
  const setQuery = searchDraft.setText;
  const [sectionAnnouncement, setSectionAnnouncement] = useState("");
  const hamburgerRef = useRef<HTMLButtonElement | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const searchBtnRef = useRef<HTMLButtonElement | null>(null);
  const inboxBtnRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const panelTrigger = useCallback((kind: PanelKind) => {
    if (kind === "switcher") return chipRef.current;
    if (kind === "search") return searchBtnRef.current;
    if (kind === "inbox") return inboxBtnRef.current;
    return null;
  }, []);

  const closePanel = useCallback(
    (returnFocus = true) => {
      setPanel((current) => {
        if (returnFocus) panelTrigger(current)?.focus();
        return null;
      });
      // Query draft intentionally kept (R27-F); Clear in the panel and
      // role-scoped storage bound it.
    },
    [panelTrigger],
  );

  // Drawer focus return — only when the hamburger is actually visible
  // (a resize-to-desktop close must not focus a hidden button).
  const wasDrawerOpen = useRef(false);
  useEffect(() => {
    if (wasDrawerOpen.current && !drawerOpen) {
      const btn = hamburgerRef.current;
      if (btn && btn.offsetParent !== null) btn.focus();
    }
    wasDrawerOpen.current = drawerOpen;
  }, [drawerOpen]);

  // Drawer resize guard (23 FAIL-1), shell side: crossing to desktop
  // closes the drawer so main inert + body scroll-lock always clear.
  useEffect(() => {
    if (!drawerOpen) return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setDrawerOpen(false);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [drawerOpen]);

  // Open panel: focus in (search input / active role row / first
  // action), Escape closes + focus returns, Tab trapped (D-15).
  useEffect(() => {
    if (!panel) return;
    const root = panelRef.current;
    const target =
      root?.querySelector<HTMLElement>("[data-autofocus]") ??
      root?.querySelector<HTMLElement>(
        'input, button:not([disabled]), [href]',
      );
    target?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closePanel();
        return;
      }
      if (e.key !== "Tab" || !panelRef.current) return;
      const items = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null);
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [panel, closePanel]);

  // Section/detail change (14 P1-2): document.title always tracks;
  // focus + AT announcement on change (not first mount, not role
  // switch — page.tsx focuses the H1 there). Declared after the drawer
  // effect so nav-from-drawer lands focus on the H1, not the hamburger.
  const prevNav = useRef<{ role: Role; section: string; detail: string } | null>(
    null,
  );
  useEffect(() => {
    // Tab title + announcement carry the record name; visible H1 does
    // not (identity once — detail H2 owns it).
    document.title = documentTitleFor(announcedTitle);
    // Next re-applies the layout metadata title after a fresh-load
    // navigation commit, overwriting the line above — re-assert once.
    const titleTimer = window.setTimeout(() => {
      document.title = documentTitleFor(announcedTitle);
    }, 600);
    const prev = prevNav.current;
    prevNav.current = { role, section, detail: detailTitle ?? "" };
    if (!prev || prev.role !== role)
      return () => window.clearTimeout(titleTimer);
    if (prev.section === section && prev.detail === (detailTitle ?? ""))
      return () => window.clearTimeout(titleTimer);
    setSectionAnnouncement("");
    const t = window.setTimeout(() => {
      setSectionAnnouncement(announcedTitle);
      // Exact-object landing owns focus when a target is set; detail
      // focus goes to the identity H2, else the section H1.
      if (objectTarget && objectTarget.section === section) return;
      const detailHeading = detailTitle
        ? document.getElementById("mh-client-title")
        : null;
      (detailHeading ?? document.getElementById("mh-page-title"))?.focus();
    }, 0);
    return () => {
      window.clearTimeout(t);
      window.clearTimeout(titleTimer);
    };
  }, [role, section, detailTitle, announcedTitle, objectTarget]);

  // Exact-object landing (W2; Run23 Track D): scroll the record row
  // into view, focus it, outline it briefly — and for approvals/
  // tickets EXPAND the detail, so the thing clicked is the thing open
  // (initialApprovalId does this inside ApprovalsSection; the toggle
  // click here is the fallback for sections without an initialId prop
  // and only fires while the row is still collapsed). The probe
  // retries for ~1s: a section that mounts/filters after the nav must
  // not silently strand the landing on the list. Team tasks expose no
  // row anchor yet, so the probe falls back to the task title text in
  // the list (TeamSection adding data-task-id would replace this).
  useEffect(() => {
    if (!objectTarget || objectTarget.section !== section) return;
    const { section: targetSection, objectId } = objectTarget;
    const selector =
      targetSection === "approvals"
        ? `[aria-controls="appr-detail-${CSS.escape(objectId)}"]`
        : targetSection === "tickets"
          ? `[aria-controls="tik-detail-${CSS.escape(objectId)}"]`
          : targetSection === "integrations"
            ? `#int-row-${CSS.escape(objectId)}`
            : targetSection === "team"
              ? `#team-reassign-${CSS.escape(objectId)}`
              : `[data-invoice-id="${CSS.escape(objectId)}"]`;
    const findTarget = (): HTMLElement | null => {
      const el = document.querySelector<HTMLElement>(selector);
      if (el) return el;
      if (targetSection === "team") {
        const task = tasks.find((t) => t.id === objectId);
        if (!task) return null;
        const rows = document.querySelectorAll<HTMLElement>("#mh-main li");
        for (const row of rows) {
          if (row.textContent?.includes(task.title)) return row;
        }
      }
      return null;
    };
    let outlined: HTMLElement | null = null;
    const clearOutline = () => {
      if (outlined) {
        outlined.style.outline = "";
        outlined.style.outlineOffset = "";
      }
    };
    let tries = 0;
    let t = 0;
    const probe = () => {
      const el = findTarget();
      if (!el) {
        if (tries++ < 20) t = window.setTimeout(probe, 50);
        return;
      }
      if (
        (targetSection === "approvals" || targetSection === "tickets") &&
        el.getAttribute("aria-expanded") === "false"
      ) {
        el.click();
      }
      el.scrollIntoView({ block: "center" });
      if (el.tabIndex < 0 && !el.hasAttribute("tabindex"))
        el.setAttribute("tabindex", "-1");
      el.focus({ preventScroll: true });
      outlined = el;
      // Outline holds while the record keeps focus (programmatic focus
      // does not reliably trigger :focus-visible); blur clears it.
      el.style.outline = "2px solid var(--maroon)";
      el.style.outlineOffset = "2px";
      el.addEventListener("blur", clearOutline, { once: true });
    };
    t = window.setTimeout(probe, 60);
    return () => {
      window.clearTimeout(t);
      outlined?.removeEventListener("blur", clearOutline);
      clearOutline();
    };
  }, [objectTarget, section]);

  // Toast timer: pausable (hover/focus), dismissible, never for client
  // (page.tsx does not set toastText there). Expiry clears via parent.
  const [toastPaused, setToastPaused] = useState(false);
  useEffect(() => {
    if (!toastText || toastPaused) return;
    const t = window.setTimeout(() => onToastDismiss?.(), 6000);
    return () => window.clearTimeout(t);
  }, [toastText, toastPaused, onToastDismiss]);

  const identity = identityName ?? DEMO_IDENTITY[role];
  const avatarInitial = identity.charAt(0);
  const identityLabel = identityLabelFor(role, teamMemberId);
  // One visible identity label: the person/org when it adds information,
  // otherwise the role name — never "Admin / Admin" (18 O-1).
  const chipLabel =
    identityLabel === ROLE_LABELS[role] ? ROLE_LABELS[role] : identityLabel;
  // Accessible name comes from the chip's visible label + this hidden
  // suffix (R29 axe label-content-name-mismatch: an aria-label that
  // reordered/prefixed the visible text failed WCAG label-in-name).
  const chipNameSuffix =
    identityLabel === ROLE_LABELS[role]
      ? ", choose a workspace view"
      : `, ${ROLE_LABELS[role]} — choose a workspace view`;

  // ---- role-scoped search + inbox data (loaded records only) ----
  const allowedSections = useMemo(
    () =>
      SECTIONS.filter((s) =>
        ROLE_NAV_GROUPS[role].some((g) => g.sections.includes(s.id)),
      ),
    [role],
  );
  const scopedClients = useMemo(() => {
    if (role === "super_admin" || role === "admin") return clients;
    if (role === "client")
      return clients.filter((c) => c.id === DEMO_IDS.clientId);
    if (role === "account_manager") {
      const assigned =
        teamMembers.find((m) => m.id === DEMO_IDS.accountManagerId)
          ?.clients ?? [];
      return clients.filter((c) => assigned.includes(c.id));
    }
    return [];
  }, [role]);
  const scopedMembers = useMemo(() => {
    if (role === "super_admin" || role === "admin" || role === "account_manager")
      return teamMembers;
    if (role === "team")
      return teamMembers.filter((m) => m.id === teamMemberId);
    return [];
  }, [role, teamMemberId]);

  // Bell/inbox = Home's ranked queue, same builder + same records
  // (W2): badge count == Home decision count for every role. FYI rows
  // (client setup state, team pick-your-name) sit below, uncounted —
  // they are agency-owned state, not decisions for the viewer.
  const inboxItems = useMemo<InboxItem[]>(() => {
    const clock = homeClock();
    const decisions: NeedItem[] = buildRankedDecisions({
      role,
      clients,
      invoices,
      tasks,
      approvals,
      tickets,
      teamMembers,
      integrations,
      teamMemberId,
      accountManagerId: DEMO_IDS.accountManagerId,
      nowMs: clock.nowMs,
      todayIst: clock.todayIst,
    });
    const items: InboxItem[] = decisions.map((d, i) => ({
      id: d.id,
      title: d.title,
      detail: [`${i + 1}`, d.kicker, d.clientName, d.context]
        .filter(Boolean)
        .join(" · "),
      actionLabel: d.actionLabel,
      section: d.section,
      actionable: true,
      clientId: d.clientId,
      // Run23 Track D: task decisions carry their task id (kind task,
      // id = task id) and the connections-setup decision lands on the
      // first connection needing action — exact objects, not doors.
      objectId:
        d.objectId ??
        (d.kind === "task"
          ? d.id
          : d.id === "setup-connections"
            ? String(
                (
                  integrations.find(
                    (i) => i.setupState === "Action needed",
                  ) ?? integrations.find((i) => i.setupState === "Setup pending") ?? integrations[0]
                )?.id ?? "",
              ) || undefined
            : undefined),
      rank: d.rank,
    }));
    if (role === "client") {
      const own = scopedClients[0];
      if (own && own.setupStatus === "setup_pending")
        items.push({
          id: "client-setup-own",
          title: "Your workspace setup is pending",
          detail: "Mad Hunt Media is completing setup — nothing for you to do.",
          actionLabel: "View my organisation",
          section: "clients",
          actionable: false,
        });
    } else if (role === "team" && !teamMemberId) {
      items.push({
        id: "team-pick-name",
        title: "Pick your name to see your work",
        detail: "Use the workspace access chip, top right.",
        actionLabel: "Go to my work",
        section: "dashboard",
        actionable: false,
      });
    }
    return items;
  }, [role, scopedClients, teamMemberId]);
  const actionableCount = inboxItems.filter((i) => i.actionable).length;
  // Run26-C: badge is never red — red is urgency inside the queue, not a
  // permanent alarm on the chrome (A-09/C-14). Count + label carry it.
  // R40-B: server unread count for the bell badge. Null = unknown
  // (unconfigured / loading / failed) and contributes NOTHING to the
  // badge or label — no fake zero, no fake count. Fetch runs only
  // when an API is configured; role switch clears + refetches so a
  // stale count is never attributed to another workspace view.
  // Count is tagged with the role it was fetched under; a role switch
  // derives back to unknown (null) until the refetch lands.
  const [unread, setUnread] = useState<{ role: Role; count: number | null }>({
    role,
    count: null,
  });
  const unreadCount = unread.role === role ? unread.count : null;
  const handleUnreadCount = useCallback(
    (count: number | null) => setUnread({ role, count }),
    [role],
  );
  useEffect(() => {
    if (!isApiConfigured()) return; // zero fetch when unconfigured
    let live = true;
    void getInboxUnreadCount().then((result) => {
      if (live)
        setUnread({ role, count: result.status === "ok" ? result.data : null });
    });
    return () => {
      live = false;
    };
  }, [role]);
  const badgeTotal = actionableCount + (unreadCount ?? 0);
  const badgeLabel = badgeLabelFor(badgeTotal > 0 ? badgeTotal : null);
  const bellLabel =
    `Decisions and notifications, ` +
    (actionableCount > 0
      ? `${actionableCount} decision${actionableCount === 1 ? "" : "s"} need${actionableCount === 1 ? "s" : ""} you${DEMO_SEED_ACTIVE ? " (demo data)" : ""}`
      : "nothing needs you") +
    (unreadCount === null
      ? ""
      : unreadCount > 0
        ? `, ${unreadCount} unread notification${unreadCount === 1 ? "" : "s"}`
        : ", no unread notifications");
  // F-B05 preserved inside the panel: on Home the decisions block is
  // a shortcut to the Needs block, never a second copy of the queue.
  const goToNeeds = () => {
    closePanel(false);
    const needs = document.querySelector<HTMLElement>(
      '[aria-label="Needs you now"]',
    );
    needs?.scrollIntoView({ block: "start" });
    needs?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  };

  const q = query.trim().toLowerCase();
  const searchSections = allowedSections.filter(
    (s) =>
      !q ||
      sectionLabelFor(role, s.id, s.label).toLowerCase().includes(q) ||
      s.label.toLowerCase().includes(q),
  );
  const searchClients = scopedClients.filter(
    (c) => !q || c.name.toLowerCase().includes(q),
  );
  const searchMembers = scopedMembers.filter(
    (m) => !q || `${m.name} ${m.role}`.toLowerCase().includes(q),
  );
  // Run23 Track D: search finds exact records, not only clients/team/
  // sections. Scope mirrors page.tsx deep-link validation (SA/Admin
  // all, AM assigned, Client own + published reports only, Team only
  // tickets assigned to the picked member) and the section must be in
  // the role's nav. Object groups appear once the user types, capped
  // per group so the panel stays scannable.
  const scopedClientIds = new Set(scopedClients.map((c) => c.id));
  const canSeeRecord = (clientId: string) =>
    role === "super_admin" || role === "admin"
      ? true
      : scopedClientIds.has(clientId);
  const pickedMemberName = teamMembers.find((m) => m.id === teamMemberId)?.name;
  const match = (text: string) => !!q && text.toLowerCase().includes(q);
  const allSearchApprovals = canViewSection(role, "approvals")
    ? approvals.filter(
        (a) =>
          canSeeRecord(a.clientId) &&
          match(`${a.title} ${a.clientName} ${a.fileName}`),
      )
    : [];
  const searchApprovals = allSearchApprovals.slice(0, 5);
  const allSearchTickets = canViewSection(role, "tickets")
    ? tickets.filter(
        (t) =>
          (role === "team"
            ? !!pickedMemberName && t.assignee === pickedMemberName
            : canSeeRecord(t.clientId)) &&
          match(`${t.title} ${t.clientName} ${t.id}`),
      )
    : [];
  const searchTickets = allSearchTickets.slice(0, 5);
  const allSearchInvoices = canViewSection(role, "finance")
    ? invoices.filter(
        (i) =>
          canSeeRecord(i.clientId) &&
          match(`${i.description} ${i.clientName} ${i.id} ${i.status}`),
      )
    : [];
  const searchInvoices = allSearchInvoices.slice(0, 5);
  const allSearchReports = canViewSection(role, "reports")
    ? reports.filter(
        (r) =>
          canSeeRecord(r.clientId) &&
          (role === "super_admin" ||
            role === "account_manager" ||
            (role === "client" && r.status === "published")) &&
          match(`${r.client} ${r.month} report`),
      )
    : [];
  const searchReports = allSearchReports.slice(0, 5);
  const searchEmpty =
    searchSections.length === 0 &&
    searchClients.length === 0 &&
    searchMembers.length === 0 &&
    searchApprovals.length === 0 &&
    searchTickets.length === 0 &&
    searchInvoices.length === 0 &&
    searchReports.length === 0;

  const goSection = (s: string) => {
    closePanel(false);
    onSectionChange(s);
  };
  const runInboxItem = (item: InboxItem) => {
    closePanel(false);
    if (item.objectId && onOpenObject)
      onOpenObject(item.section as ObjectTarget["section"], item.objectId);
    else if (item.clientId && onOpenClient) onOpenClient(item.clientId);
    else onSectionChange(item.section);
  };

  return (
    <div
      className="mh-shell"
      data-theme="light"
      style={{
        display: "flex",
        minHeight: "100dvh",
        background: "var(--surface-page)",
        color: "var(--text-primary)",
        fontFamily: "var(--font-sans)",
      }}
    >
      <style>{`
        .mh-shell .mh-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; }
        .mh-shell .mh-topbar { position: sticky; top: 0; z-index: 45; display: flex; align-items: center; gap: 8px; height: 56px; box-sizing: border-box; padding: 6px 16px; border-bottom: 1px solid var(--border); background: var(--surface-card); }
        .mh-shell .mh-title-block { flex: 1 1 auto; min-width: 0; }
        .mh-shell .mh-page-title { font-size: 18px; line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .mh-shell .mh-content { padding: 24px; max-width: 1080px; width: 100%; margin: 0 auto; box-sizing: border-box; }
        .mh-shell .mh-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px; }
        .mh-shell .mh-grid2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
        .mh-shell .mh-card { background: var(--surface-card); border: 1px solid var(--border); border-radius: var(--radius-card); box-shadow: var(--shadow-card); padding: 20px; }
        .mh-shell .mh-hamburger { display: none; }
        .mh-shell .mh-icon-btn { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; flex: 0 0 auto; border-radius: var(--radius-control); border: 1px solid transparent; background: transparent; color: var(--text-primary); cursor: pointer; transition: background-color var(--motion-fast) var(--ease-move), border-color var(--motion-fast) var(--ease-move); }
        .mh-shell .mh-icon-btn:hover { background: var(--rose); border-color: var(--clay); }
        .mh-shell .mh-icon-btn:active { background: var(--sunken); }
        .mh-shell .mh-badge { position: absolute; top: 4px; right: 4px; min-width: 18px; height: 18px; box-sizing: border-box; padding: 0 5px; border-radius: 999px; background: var(--warning-tint); color: var(--warning); border: 1px solid var(--warning); font-size: 11px; font-weight: 700; line-height: 16px; text-align: center; }
        .mh-shell .mh-chip-wrap { position: relative; flex: 0 1 auto; min-width: 0; }
        .mh-shell .mh-role-chip { display: inline-flex; align-items: center; gap: 8px; height: 44px; max-width: min(280px, 100%); box-sizing: border-box; padding: 5px 12px 5px 6px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-card); color: var(--text-primary); font-family: var(--font-sans); cursor: pointer; text-align: left; transition: background-color var(--motion-fast) var(--ease-move), border-color var(--motion-fast) var(--ease-move); }
        .mh-shell .mh-role-chip:hover { background: var(--rose); border-color: var(--clay); }
        .mh-shell .mh-role-chip:active { background: var(--sunken); }
        .mh-shell .mh-chip-label { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .mh-shell .mh-panel { position: absolute; right: 0; top: calc(100% + 8px); width: min(384px, calc(100vw - 24px)); max-height: min(85dvh, 620px); display: flex; flex-direction: column; overflow: hidden; background: var(--surface-card); border: 1px solid var(--border); border-radius: var(--radius-modal); padding: 12px; box-shadow: var(--shadow-pop); z-index: 51; transform-origin: top right; animation: mh-panel-in 180ms var(--ease-enter); }
        .mh-shell .mh-panel-scrim { position: fixed; inset: 0; background: transparent; border: none; padding: 0; cursor: default; z-index: 50; }
        .mh-shell .mh-panel > * { min-height: 0; }
        .mh-shell .mh-panel-scroll { overflow-y: auto; min-height: 0; scrollbar-gutter: stable; }
        .mh-shell .mh-toast { position: fixed; right: 16px; bottom: calc(16px + env(safe-area-inset-bottom, 0px)); z-index: 60; display: flex; align-items: center; gap: 10px; background: var(--surface-sidebar); color: var(--sidebar-text); border: 1px solid var(--sidebar-border); border-radius: 12px; padding: 8px 8px 8px 16px; font-size: 13px; box-shadow: var(--shadow-pop); max-width: min(340px, calc(100vw - 24px)); box-sizing: border-box; animation: mh-toast-in 200ms var(--ease-enter); }
        .mh-shell .mh-toast-close { flex: 0 0 auto; width: 44px; height: 44px; display: inline-flex; align-items: center; justify-content: center; border-radius: 8px; border: 1px solid var(--sidebar-border); background: transparent; color: var(--sidebar-text); font-size: 15px; cursor: pointer; }
        .mh-shell .mh-toast-close:hover { background: var(--sidebar-raised); }
        @media (max-width: 1023px) {
          .mh-shell .mh-content { padding: 20px 16px; }
          .mh-shell .mh-hamburger { display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; flex: 0 0 auto; border-radius: var(--radius-control); border: 1px solid var(--border); background: var(--surface-card); color: var(--text-primary); font-size: 20px; line-height: 1; cursor: pointer; transition: background-color var(--motion-fast) var(--ease-move), border-color var(--motion-fast) var(--ease-move); }
          .mh-shell .mh-hamburger:hover { background: var(--rose); border-color: var(--clay); }
          .mh-shell .mh-hamburger:active { background: var(--sunken); }
          .mh-shell .mh-panel { position: fixed; left: 0; right: 0; top: auto; bottom: 0; width: auto; max-height: 85dvh; border-radius: var(--radius-modal) var(--radius-modal) 0 0; padding-bottom: calc(12px + env(safe-area-inset-bottom, 0px)); transform-origin: bottom center; animation: mh-sheet-in 220ms var(--ease-enter); }
        }
        @media (max-width: 640px) {
          /* One row, always: menu · title · search · bell · avatar.
             Identity text hides (avatar + accessible name carry it);
             the title never wraps to a second chrome row. */
          .mh-shell .mh-topbar { padding: 6px 10px; gap: 4px; }
          .mh-shell .mh-chip-chevron { display: none; }
          /* Label leaves the visual row but stays the button's name. */
          .mh-shell .mh-chip-label { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
          .mh-shell .mh-role-chip { padding: 5px; width: 44px; justify-content: center; }
          .mh-shell .mh-page-title { font-size: 17px; }
          .mh-shell .mh-toast { right: 12px; left: 12px; max-width: none; }
        }
        @media (max-width: 480px) {
          .mh-shell .mh-content { padding: 16px 12px; }
          .mh-shell .mh-card { padding: 16px; }
          .mh-shell .mh-kpis, .mh-shell .mh-grid2 { grid-template-columns: minmax(0, 1fr); }
        }
      `}</style>

      <a className="mh-skip-link" href="#mh-main">
        Skip to main content
      </a>

      <Sidebar
        role={role}
        section={section}
        onSectionChange={onSectionChange}
        drawerOpen={drawerOpen}
        onDrawerClose={() => setDrawerOpen(false)}
        identityName={identityName}
      />

      <div className="mh-main" inert={drawerOpen ? true : undefined}>
        <header className="mh-topbar">
          <button
            ref={hamburgerRef}
            type="button"
            className="mh-hamburger"
            aria-label="Open navigation menu"
            aria-expanded={drawerOpen}
            aria-controls="mh-sidebar"
            onClick={() => setDrawerOpen(true)}
          >
            <svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
              <path d="M2 4h12M2 8h12M2 12h12" />
            </svg>
          </button>
          <div className="mh-title-block">
            <h1 id="mh-page-title" tabIndex={-1} className="mh-page-title">
              {pageTitle}
            </h1>
          </div>

          <button
            ref={searchBtnRef}
            type="button"
            className="mh-icon-btn"
            aria-label="Search records, clients, team and sections"
            aria-haspopup="dialog"
            aria-expanded={panel === "search"}
            aria-controls={panel === "search" ? "mh-search-panel" : undefined}
            onClick={() => setPanel(panel === "search" ? null : "search")}
          >
            <svg width="19" height="19" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
              <circle cx="7" cy="7" r="4.5" />
              <path d="M10.5 10.5L14 14" />
            </svg>
          </button>
          <button
            ref={inboxBtnRef}
            type="button"
            className="mh-icon-btn"
            aria-label={bellLabel}
            aria-haspopup="dialog"
            aria-expanded={panel === "inbox"}
            aria-controls={panel === "inbox" ? "mh-inbox-panel" : undefined}
            onClick={() => {
              // R40-B: the bell always opens the panel — Notifications
              // live there and must be reachable from Home too. F-B05
              // (no second copy of the queue on Home) is preserved
              // inside the panel as a shortcut row, see below.
              setPanel(panel === "inbox" ? null : "inbox");
            }}
          >
            <span className="mh-bell-icon">
              <svg width="19" height="19" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M8 2a4.5 4.5 0 0 1 4.5 4.5c0 3 .8 4 1.5 4.5H2c.7-.5 1.5-1.5 1.5-4.5A4.5 4.5 0 0 1 8 2z" />
                <path d="M6.5 13.5a1.8 1.8 0 0 0 3 0" />
              </svg>
              {badgeLabel ? (
                <span className="mh-badge" aria-hidden>
                  {badgeLabel}
                </span>
              ) : null}
            </span>
          </button>

          <div className="mh-chip-wrap">
            <button
              ref={chipRef}
              type="button"
              className="mh-role-chip"
              aria-haspopup="dialog"
              aria-expanded={panel === "switcher"}
              aria-controls={panel === "switcher" ? "mh-role-switcher" : undefined}
              onClick={() => setPanel(panel === "switcher" ? null : "switcher")}
            >
              <span
                aria-hidden
                style={{
                  flex: "0 0 auto",
                  width: 32,
                  height: 32,
                  borderRadius: "50%",
                  background: "var(--maroon)",
                  color: "var(--paper)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontWeight: 700,
                  fontSize: 13,
                }}
              >
                {avatarInitial}
              </span>
              <span className="mh-chip-label">{chipLabel}</span>
              <span className="mh-visually-hidden">{chipNameSuffix}</span>
              <span
                className="mh-chip-chevron"
                aria-hidden
                style={{
                  fontSize: 11,
                  transform:
                    panel === "switcher" ? "rotate(180deg)" : "rotate(0deg)",
                  transition: "transform var(--motion-fast) var(--ease-move)",
                }}
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M4 6l4 4 4-4" /></svg>
              </span>
            </button>
          </div>

          {panel ? (
            <>
              <button
                type="button"
                className="mh-panel-scrim"
                tabIndex={-1}
                aria-hidden
                onClick={() => closePanel()}
              />
              <div
                ref={panelRef}
                id={
                  panel === "switcher"
                    ? "mh-role-switcher"
                    : panel === "search"
                      ? "mh-search-panel"
                      : "mh-inbox-panel"
                }
                role="dialog"
                aria-label={
                  panel === "switcher"
                    ? "Choose a workspace view"
                    : panel === "search"
                      ? "Search"
                      : "Decisions and notifications"
                }
                className="mh-panel"
              >
                {panel === "switcher" ? (
                  <RoleSwitchPanel
                    role={role}
                    teamMemberId={teamMemberId}
                    onRoleChange={(r) => {
                      setPanel(null);
                      if (r !== role) onRoleChange(r);
                      else chipRef.current?.focus();
                    }}
                    onPickTeamMember={(memberId) => {
                      setPanel(null);
                      onPickTeamMember(memberId);
                    }}
                    onClose={() => closePanel()}
                  />
                ) : panel === "search" ? (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      minHeight: 0,
                    }}
                  >
                    <h2 className="mh-section-title" style={{ padding: "4px 10px 8px" }}>
                      Search
                    </h2>
                    <label
                      className="mh-visually-hidden"
                      htmlFor="mh-search-input"
                    >
                      Search records, clients, team and sections
                    </label>
                    <Form role="search" onSubmit={() => {}}>
                    <SearchInput
                      id="mh-search-input"
                      data-autofocus
                      label="Search records, clients, team and sections"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Search approvals, tickets, invoices, reports…"
                      style={{ margin: "0 2px 8px", width: "calc(100% - 4px)" }}
                    />
                    </Form>
                    {query ? (
                      <p style={{ margin: "0 2px 8px", fontSize: 12, color: "var(--text-secondary)", display: "flex", gap: 8, alignItems: "center" }}>
                        <span>{searchDraft.restored ? "Search restored from this session — kept on this device only." : "Search is kept on this device for this session only."}</span>
                        <button type="button" onClick={() => searchDraft.clear()} style={{ minHeight: 44, padding: "8px 12px" }}>
                          Clear search
                        </button>
                      </p>
                    ) : null}
                    <div className="mh-panel-scroll">
                      {searchEmpty ? (
                        <p
                          style={{
                            margin: 0,
                            padding: "10px",
                            fontSize: 13,
                            color: "var(--text-secondary)",
                          }}
                        >
                          No match in records, clients, team or sections.
                        </p>
                      ) : (
                        <>
                          <SearchGroup label="Sections">
                            {searchSections.map((s) => (
                              <SearchRow
                                key={s.id}
                                label={sectionLabelFor(role, s.id, s.label)}
                                onClick={() => goSection(s.id)}
                              />
                            ))}
                          </SearchGroup>
                          {searchClients.length > 0 ? (
                            <SearchGroup
                              label={role === "client" ? "My organisation" : "Clients"}
                            >
                              {searchClients.map((c) => (
                                <SearchRow
                                  key={c.id}
                                  label={c.name}
                                  onClick={() => {
                                    closePanel(false);
                                    if (onOpenClient) onOpenClient(c.id);
                                    else onSectionChange("clients");
                                  }}
                                />
                              ))}
                            </SearchGroup>
                          ) : null}
                          {searchApprovals.length > 0 ? (
                            <SearchGroup label="Approvals" shown={searchApprovals.length} total={allSearchApprovals.length}>
                              {searchApprovals.map((a) => (
                                <SearchRow
                                  key={a.id}
                                  label={`${a.title} — ${a.clientName}`}
                                  onClick={() => {
                                    closePanel(false);
                                    if (onOpenObject) onOpenObject("approvals", a.id);
                                    else onSectionChange("approvals");
                                  }}
                                />
                              ))}
                            </SearchGroup>
                          ) : null}
                          {searchTickets.length > 0 ? (
                            <SearchGroup label="Tickets" shown={searchTickets.length} total={allSearchTickets.length}>
                              {searchTickets.map((t) => (
                                <SearchRow
                                  key={t.id}
                                  label={`${t.title} — ${t.clientName}`}
                                  onClick={() => {
                                    closePanel(false);
                                    if (onOpenObject) onOpenObject("tickets", t.id);
                                    else onSectionChange("tickets");
                                  }}
                                />
                              ))}
                            </SearchGroup>
                          ) : null}
                          {searchInvoices.length > 0 ? (
                            <SearchGroup label="Invoices" shown={searchInvoices.length} total={allSearchInvoices.length}>
                              {searchInvoices.map((i) => (
                                <SearchRow
                                  key={i.id}
                                  label={`${i.description} — ${i.clientName} (${i.status})`}
                                  onClick={() => {
                                    closePanel(false);
                                    if (onOpenObject) onOpenObject("finance", i.id);
                                    else onSectionChange("finance");
                                  }}
                                />
                              ))}
                            </SearchGroup>
                          ) : null}
                          {searchReports.length > 0 ? (
                            <SearchGroup label="Reports" shown={searchReports.length} total={allSearchReports.length}>
                              {searchReports.map((r) => (
                                <SearchRow
                                  key={r.id}
                                  label={`${r.client} — ${r.month} report`}
                                  onClick={() => {
                                    closePanel(false);
                                    if (onOpenReport) onOpenReport(r.id);
                                    else onSectionChange("reports");
                                  }}
                                />
                              ))}
                            </SearchGroup>
                          ) : null}
                          {searchMembers.length > 0 ? (
                            <SearchGroup label="Team">
                              {searchMembers.map((m) => (
                                <SearchRow
                                  key={m.id}
                                  label={`${m.name} — ${m.role}`}
                                  onClick={() => {
                                    closePanel(false);
                                    if (onOpenMember) onOpenMember(m.id);
                                    else onSectionChange("team");
                                  }}
                                />
                              ))}
                            </SearchGroup>
                          ) : null}
                        </>
                      )}
                    </div>
                  </div>
                ) : (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      minHeight: 0,
                    }}
                  >
                    <h2 className="mh-section-title" style={{ padding: "4px 10px 8px", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <span>Needs you{actionableCount > 0 ? ` · ${actionableCount} ranked` : ""}</span>
                    </h2>
                    <div className="mh-panel-scroll">
                      {section === "dashboard" && actionableCount > 0 ? (
                        // F-B05: on Home, shortcut to the Needs block
                        // instead of duplicating the ranked queue here.
                        <div style={{ padding: "0 10px 10px" }}>
                          <p
                            style={{
                              margin: "0 0 8px",
                              fontSize: 13,
                              color: "var(--text-secondary)",
                            }}
                          >
                            {actionableCount} ranked decision
                            {actionableCount === 1 ? "" : "s"} in Needs you
                            now on this page.
                          </p>
                          <button
                            type="button"
                            className="mh-btn"
                            style={{
                              minHeight: 44,
                              padding: "6px 14px",
                              fontSize: 13,
                            }}
                            onClick={goToNeeds}
                          >
                            Go to Needs you now
                          </button>
                        </div>
                      ) : inboxItems.length === 0 ? (
                        <p
                          style={{
                            margin: 0,
                            padding: "10px",
                            fontSize: 13,
                            color: "var(--text-secondary)",
                          }}
                        >
                          Nothing needs you right now.
                        </p>
                      ) : (
                        inboxItems.map((item) => (
                          <div
                            key={item.id}
                            style={{
                              padding: "10px",
                              borderTop: "1px solid var(--border)",
                            }}
                          >
                            <p
                              style={{
                                margin: 0,
                                fontSize: 14,
                                fontWeight: 600,
                              }}
                            >
                              {item.title}
                            </p>
                            <p
                              style={{
                                margin: "2px 0 8px",
                                fontSize: 13,
                                color: "var(--text-secondary)",
                              }}
                            >
                              {item.detail}
                            </p>
                            <button
                              type="button"
                              className="mh-btn"
                              style={{
                                minHeight: 44,
                                padding: "6px 14px",
                                fontSize: 13,
                              }}
                              aria-label={`${item.actionLabel} — ${item.title}`}
                              onClick={() => runInboxItem(item)}
                            >
                              {item.actionLabel}
                            </button>
                          </div>
                        ))
                      )}
                      <div
                        style={{ borderTop: "1px solid var(--border)" }}
                      >
                        <InboxNotifications
                          unreadCount={unreadCount}
                          onUnreadCount={handleUnreadCount}
                        />
                      </div>
                    </div>
                    <p
                      style={{
                        margin: 0,
                        padding: "10px 10px 2px",
                        borderTop: "1px solid var(--border)",
                        fontSize: 12,
                        color: "var(--text-secondary)",
                        flex: "0 0 auto",
                      }}
                    >
                      In-app only — email/WhatsApp notifications are not
                      sending yet.
                    </p>
                  </div>
                )}
              </div>
            </>
          ) : null}
        </header>
        <main
          id="mh-main"
          className="mh-content"
          tabIndex={-1}
          aria-labelledby="mh-page-title"
        >
          {children}
        </main>
        {(role === "client" || role === "account_manager") ? (
          <nav className="mh-tabbar" aria-label="Primary">
            {(role === "client"
              ? [
                  ["dashboard", "Home"],
                  ["approvals", "Approvals"],
                  ["finance", "Invoices"],
                  ["reports", "Reports"],
                  ["tickets", "Tickets"],
                ]
              : [
                  ["dashboard", "Home"],
                  ["clients", "Clients"],
                  ["approvals", "Approvals"],
                  ["tickets", "Tickets"],
                  ["reports", "Reports"],
                ]
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-current={section === id ? "page" : undefined}
                onClick={() => onSectionChange(id)}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                  <circle cx="5" cy="5" r="3.5" fill={section === id ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.4" />
                </svg>
                {label}
              </button>
            ))}
          </nav>
        ) : null}
      </div>

      <div aria-live="polite" className="mh-visually-hidden">
        {announcement ?? ""}
      </div>
      <div aria-live="polite" className="mh-visually-hidden">
        {sectionAnnouncement}
      </div>
      {toastText ? (
        <div
          className="mh-toast"
          onMouseEnter={() => setToastPaused(true)}
          onMouseLeave={() => setToastPaused(false)}
          onFocus={() => setToastPaused(true)}
          onBlur={() => setToastPaused(false)}
        >
          <span aria-hidden>{toastText}</span>
          <button
            type="button"
            className="mh-toast-close"
            aria-label="Dismiss message"
            onClick={() => onToastDismiss?.()}
          >
            ✕
          </button>
        </div>
      ) : null}
    </div>
  );
}

function SearchGroup({
  label,
  shown,
  total,
  children,
}: {
  label: string;
  shown?: number;
  total?: number;
  children: ReactNode;
}) {
  const cap =
    shown !== undefined && total !== undefined && total > shown
      ? ` — ${shown} of ${total}, refine your search`
      : "";
  return (
    <div role="group" aria-label={label}>
      <p
        style={{
          margin: 0,
          padding: "8px 10px 4px",
          fontSize: 11,
          fontWeight: 700,
          letterSpacing: "0.07em",
          textTransform: "uppercase",
          color: "var(--text-muted)",
        }}
      >
        {label}
        {cap}
      </p>
      {children}
    </div>
  );
}

function SearchRow({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="mh-role-row"
      onClick={onClick}
      style={{
        display: "flex",
        alignItems: "center",
        width: "100%",
        minHeight: 44,
        padding: "8px 12px",
        borderRadius: 10,
        color: "var(--text-primary)",
        fontFamily: "var(--font-sans)",
        fontSize: 14,
        fontWeight: 500,
        textAlign: "left",
        cursor: "pointer",
      }}
    >
      {label}
    </button>
  );
}
