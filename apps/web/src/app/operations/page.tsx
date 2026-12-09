// R28-A operations route: leads/reports/agreements/files/people/
// settings/audit wired to canonical /api/domain/* routes. R29-C adds
// the admin/workflow panel; R31-B adds the import panel and puts the
// whole route inside the app shell (RouteShell: sidebar/topbar/
// landmarks, staff-only). Unconfigured deployments render honest
// Not sent / setup-pending states in every panel.
// R42 (Run41 Operations): sticky in-page jump bar for the long stacked
// panels, and Import last — bulk/destructive-ish action after the
// read-mostly panels, never promoted above them.
import { RouteShell } from "@/components/shell/RouteShell";
import { OperationsPanel } from "@/components/operations/OperationsPanel";
import { AdminWorkflowPanel } from "@/components/operations/AdminWorkflowPanel";
import { ImportPanel } from "@/components/operations/ImportPanel";
import { CraftWiringPanel } from "@/components/operations/CraftWiringPanel";

// Jump targets are wrappers in this file only; panels keep their own
// headings/ids. Labels name what each panel actually contains.
const JUMPS = [
  { href: "#operations-overview", label: "Overview" },
  { href: "#operations-admin", label: "Admin & money" },
  { href: "#operations-craft", label: "Craft & wiring" },
  { href: "#operations-import", label: "Import" },
] as const;

// 56px sticky shell topbar + ~65px jump bar + breathing room, so a
// jumped-to panel head is never hidden under either sticky bar.
const TARGET_STYLE = { scrollMarginTop: 133 } as const;

export default function OperationsPage() {
  // RouteShell owns the route's one <main> + <h1>; panels start at h2.
  return (
    <RouteShell title="Operations" activeRoute="operations">
      {/* One full-height wrapper: RouteShell content is a grid, and a
          sticky grid item can only travel inside its own row — the
          jump bar must share a parent with every panel it navigates. */}
      <div style={{ display: "grid", gap: 20, minWidth: 0 }}>
        {/* R43 grammar: setup-pending panels render 100+ disabled
            fields whose inline beige fill reads as enabled. Dashed
            border = unavailable, consistent with disabled buttons
            elsewhere. Scoped to this route only. */}
        <style>{`
          input:disabled, select:disabled, textarea:disabled {
            border-style: dashed !important;
            cursor: not-allowed;
          }
        `}</style>
        <nav
          aria-label="Operations sections"
          className="mh-sticky-toolbar"
          style={{
            // mh-sticky-toolbar reads --mh-topbar-height (never set
            // globally); pin under the 56px topbar explicitly.
            top: 56,
            flexWrap: "nowrap",
            overflowX: "auto",
            scrollbarWidth: "thin",
          }}
        >
          {JUMPS.map((jump) => (
            <a
              key={jump.href}
              href={jump.href}
              style={{
                display: "inline-flex",
                alignItems: "center",
                minHeight: 44,
                padding: "8px 14px",
                borderRadius: 999,
                border: "1px solid var(--border)",
                background: "var(--surface-card)",
                color: "var(--text-primary)",
                fontSize: 13,
                fontWeight: 650,
                textDecoration: "none",
                whiteSpace: "nowrap",
                flex: "0 0 auto",
              }}
            >
              {jump.label}
            </a>
          ))}
        </nav>
        <div id="operations-overview" style={TARGET_STYLE}>
          <OperationsPanel />
        </div>
        <div id="operations-admin" style={TARGET_STYLE}>
          <AdminWorkflowPanel />
        </div>
        <div id="operations-craft" style={TARGET_STYLE}>
          <CraftWiringPanel />
        </div>
        {/* Import last (R42): bulk action after read-mostly panels. */}
        <div id="operations-import" style={TARGET_STYLE}>
          <ImportPanel />
        </div>
      </div>
    </RouteShell>
  );
}
