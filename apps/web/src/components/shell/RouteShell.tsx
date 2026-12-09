// apps/web/src/components/shell/RouteShell.tsx — R31-B.
// App shell for the standalone staff routes (/operations,
// /vertical-slice). R30-E Devil S1: both routes rendered as raw
// stacked forms with no sidebar/topbar/role context — an internal
// dev page, not the product. This reuses the real Sidebar + the same
// topbar/content chrome as Shell.tsx so the routes feel like the
// same calm ivory/maroon workspace on phone and laptop.
//
// Role handling mirrors the home page's F-271 rule: the remembered
// workspace view (sessionStorage, read after mount so SSR never
// diverges) decides the sidebar; nobody is silently Super Admin.
// Client/Team (and no chosen view) get an honest refusal inside the
// shell chrome — staff panels never render for them here. This is
// presentation separation only; the API enforces real RBAC.
"use client";

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Role } from "@/lib/theme";
import { canViewStaffRoute, type StaffRouteId } from "@/lib/roles";
import { readStoredRole } from "@/lib/navigation";
import { ROLE_LABELS } from "./RoleSwitcher";
import { Sidebar, DEMO_IDENTITY } from "./Sidebar";

// R32-D lint fix: sessionStorage is an external store — read it via
// useSyncExternalStore (server snapshot null, so SSR/first paint never
// diverges) instead of setState-in-effect. Same pattern as Sidebar's
// collapsed preference. The stored role only changes on the home gate,
// which navigates here fresh, so a noop subscribe is correct.
const subscribeNoop = () => () => {};
const getRoleSnapshot = (): Role | "none" => readStoredRole() ?? "none";
const getRoleServerSnapshot = (): Role | "none" | null => null;

export function RouteShell({
  title,
  activeRoute,
  children,
}: {
  title: string;
  activeRoute: StaffRouteId;
  children: ReactNode;
}) {
  // null = not read yet (SSR/first paint); "none" = no view chosen.
  const role = useSyncExternalStore(
    subscribeNoop,
    getRoleSnapshot,
    getRoleServerSnapshot,
  );
  const router = useRouter();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const hamburgerRef = useRef<HTMLButtonElement | null>(null);
  const wasDrawerOpen = useRef(false);

  useEffect(() => {
    document.title = `${title} · Mad Hunt Media OS`;
  }, [title]);

  // Drawer focus return + desktop-breakpoint close, same contract as
  // Shell.tsx (inert/scroll-lock can never strand the app).
  useEffect(() => {
    if (wasDrawerOpen.current && !drawerOpen) {
      const btn = hamburgerRef.current;
      if (btn && btn.offsetParent !== null) btn.focus();
    }
    wasDrawerOpen.current = drawerOpen;
  }, [drawerOpen]);
  useEffect(() => {
    if (!drawerOpen) return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setDrawerOpen(false);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [drawerOpen]);

  const staffRole =
    role !== null && role !== "none" && canViewStaffRoute(role, activeRoute)
      ? role
      : null;
  // Sidebar needs a role for its nav; a refused viewer still gets the
  // shell chrome with THEIR role's nav (client sees only client nav —
  // staff links are gated inside Sidebar). No chosen view: no sidebar
  // until they pick one on the home gate.
  const sidebarRole = role !== null && role !== "none" ? role : null;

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
        .mh-shell .mh-page-title { font-size: 18px; line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin: 0; }
        .mh-shell .mh-content { padding: 24px; max-width: 1080px; width: 100%; margin: 0 auto; box-sizing: border-box; display: grid; gap: 20px; align-content: start; }
        .mh-shell .mh-hamburger { display: none; }
        .mh-shell .mh-route-chip { display: inline-flex; align-items: center; gap: 8px; height: 44px; box-sizing: border-box; padding: 5px 12px 5px 6px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-card); color: var(--text-primary); font-size: 13px; font-weight: 600; white-space: nowrap; }
        .mh-shell .mh-back-link { display: inline-flex; align-items: center; min-height: 44px; padding: 6px 10px; border-radius: var(--radius-control); color: var(--maroon); font-size: 13px; font-weight: 600; text-decoration: none; white-space: nowrap; }
        .mh-shell .mh-back-link:hover { background: var(--rose); }
        @media (max-width: 1023px) {
          .mh-shell .mh-content { padding: 20px 16px; }
          .mh-shell .mh-hamburger { display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; flex: 0 0 auto; border-radius: var(--radius-control); border: 1px solid var(--border); background: var(--surface-card); color: var(--text-primary); cursor: pointer; }
          .mh-shell .mh-hamburger:hover { background: var(--rose); border-color: var(--clay); }
        }
        @media (max-width: 640px) {
          .mh-shell .mh-topbar { padding: 6px 10px; gap: 4px; }
          .mh-shell .mh-page-title { font-size: 17px; }
          .mh-shell .mh-route-chip-label { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
          .mh-shell .mh-route-chip { padding: 5px; width: 44px; justify-content: center; }
        }
        @media (max-width: 480px) {
          .mh-shell .mh-content { padding: 16px 12px; }
        }
      `}</style>

      <a className="mh-skip-link" href="#mh-main">
        Skip to main content
      </a>

      {sidebarRole ? (
        <Sidebar
          role={sidebarRole}
          section=""
          activeRoute={activeRoute}
          onSectionChange={(s) => {
            router.push(`/?role=${sidebarRole}&section=${s}`);
          }}
          drawerOpen={drawerOpen}
          onDrawerClose={() => setDrawerOpen(false)}
        />
      ) : null}

      <div className="mh-main" inert={drawerOpen ? true : undefined}>
        <header className="mh-topbar">
          {sidebarRole ? (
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
          ) : null}
          <div className="mh-title-block">
            <h1 id="mh-page-title" tabIndex={-1} className="mh-page-title">
              {title}
            </h1>
          </div>
          <Link className="mh-back-link" href="/">
            Workspace
          </Link>
          {sidebarRole ? (
            <span className="mh-route-chip">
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
                {DEMO_IDENTITY[sidebarRole].charAt(0)}
              </span>
              <span className="mh-route-chip-label">
                {DEMO_IDENTITY[sidebarRole]} · {ROLE_LABELS[sidebarRole]}
              </span>
            </span>
          ) : null}
        </header>

        <main
          id="mh-main"
          className="mh-content"
          tabIndex={-1}
          aria-labelledby="mh-page-title"
        >
          {role === null ? (
            <p role="status" style={{ margin: 0, fontSize: 14 }}>
              Loading your workspace view…
            </p>
          ) : staffRole ? (
            children
          ) : (
            <section className="mh-card" aria-label="Staff area">
              <h2 style={{ marginTop: 0 }}>This is a staff area</h2>
              <p style={{ fontSize: 14, lineHeight: 1.55 }}>
                {role === "none"
                  ? "Pick a workspace view first — this page opens inside your chosen view, never silently as Super Admin."
                  : `The ${ROLE_LABELS[role]} view does not include ${title}. Your own workspace has everything for your role.`}
              </p>
              <Link className="mh-back-link" href="/">
                Go to workspace
              </Link>
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
