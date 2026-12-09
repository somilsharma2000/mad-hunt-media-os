// R31-B regressions: staff-route shell + client nav leak (R30-E S1),
// fake red urgency + disabled-look-enabled (S2), import UI caller for
// the 5 disabled-with-reason routes (R30-B). Pure logic imported
// directly; structure source-checked (rendered proof = axe/screenshot
// probe in run31-b-web).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canViewStaffRoute } from "../src/lib/roles.ts";
import {
  parseImportReport,
  parseImportTemplate,
} from "../src/lib/api/import-contracts.ts";

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

test("staff routes: client/team never, staff roles yes", () => {
  for (const route of ["operations", "vertical-slice"]) {
    assert.equal(canViewStaffRoute("client", route), false, route);
    assert.equal(canViewStaffRoute("team", route), false, route);
    for (const role of ["super_admin", "admin", "account_manager"]) {
      assert.equal(canViewStaffRoute(role, route), true, `${role} ${route}`);
    }
  }
});

test("sidebar staff links are role-gated, honest tag, active state", () => {
  const sidebar = src("components/shell/Sidebar.tsx");
  assert.match(sidebar, /canViewStaffRoute\(role, "operations"\)/);
  assert.match(sidebar, /isApiConfigured\(\) \? "Live data" : "Pending"/);
  assert.match(sidebar, /aria-current=\{activeRoute === id \? "page" : undefined\}/);
});

test("operations + vertical-slice render inside RouteShell, one main/h1", () => {
  assert.match(src("app/operations/page.tsx"), /<RouteShell title="Operations" activeRoute="operations">/);
  assert.match(src("app/vertical-slice/page.tsx"), /<RouteShell title="Client work slice" activeRoute="vertical-slice">/);
  const shell = src("components/shell/RouteShell.tsx");
  assert.match(shell, /<header className="mh-topbar">/);
  assert.match(shell, /<main[\s\S]*?id="mh-main"/);
  assert.match(shell, /canViewStaffRoute\(role, activeRoute\)/);
  assert.match(shell, /This is a staff area/);
  for (const panel of [
    "components/operations/OperationsPanel.tsx",
    "components/operations/AdminWorkflowPanel.tsx",
    "components/operations/ImportPanel.tsx",
    "components/vertical-slice/VerticalSlicePanel.tsx",
  ]) {
    assert.doesNotMatch(src(panel), /<main[\s>]/, panel);
    assert.doesNotMatch(src(panel), /<h1[\s>]/, panel);
  }
});

test("fake red urgency: demo items calm amber, red only when real", () => {
  const data = src("lib/data.ts");
  assert.match(data, /urgencyText = DEMO_SEED_ACTIVE \? "var\(--warning\)" : "var\(--danger\)"/);
  assert.match(data, /urgencyPillClass = DEMO_SEED_ACTIVE/);
  const helpers = src("components/sections/homeHelpers.ts");
  assert.doesNotMatch(helpers, /"pill pill-overdue"/);
  assert.doesNotMatch(helpers, /kickerTone: \(t\.[a-zA-Z]+ < todayIst \? "p1"/);
  for (const section of [
    "ClientsSection", "FinanceSection", "TicketsSection",
    "ApprovalsSection", "IntegrationsSection", "ReportsSection",
  ]) {
    const s = src(`components/sections/${section}.tsx`);
    assert.doesNotMatch(s, /danger: "var\(--danger\)"/, section);
    assert.match(s, /urgencyText/, section);
  }
});

test("disabled buttons look disabled: opacity/cursor/aria + reason", () => {
  const css = src("app/globals.css");
  assert.match(css, /button:disabled:not\(\.mh-switch\) \{\s*opacity: 0\.55;\s*cursor: not-allowed;/);
  assert.match(css, /\.mh-btn:disabled,[\s\S]*?border-style: dashed;[\s\S]*?opacity: 0\.55;/);
  assert.match(src("components/ui/Button.tsx"), /aria-disabled=\{isDisabled \|\| locked \? true : undefined\}/);
  for (const section of ["IntegrationsSection", "FinanceSection", "ReportsSection", "ClientsSection"]) {
    assert.match(src(`components/sections/${section}.tsx`), /disabled aria-disabled="true"|disabled\s*\n\s*aria-disabled="true"/, section);
  }
  // No section may re-force disabled opacity back to enabled-looking.
  for (const section of ["TicketsSection", "ApprovalsSection", "IntegrationsSection", "SettingsSection"]) {
    assert.doesNotMatch(src(`components/sections/${section}.tsx`), /button:disabled[^}]*opacity: 1|cursor: "not-allowed", opacity: 1/, section);
  }
});

test("import caller: all 5 routes literal in apiGet/apiPost", () => {
  const api = src("lib/api/import.ts");
  assert.match(api, /apiGet\(`\/api\/import\/templates\/\$\{entity\}`/);
  assert.match(api, /apiPost\("\/api\/import\/clients\/dry-run"/);
  assert.match(api, /apiPost\("\/api\/import\/clients\/commit"/);
  assert.match(api, /apiPost\(`\/api\/import\/tenants\/\$\{encodeURIComponent\(tenantId\)\}\/\$\{entity\}\/dry-run`/);
  assert.match(api, /apiPost\(`\/api\/import\/tenants\/\$\{encodeURIComponent\(tenantId\)\}\/\$\{entity\}\/commit`/);
  // Blocked commit 409 report surfaced, committed stays false.
  assert.match(api, /status === 409 \? parseImportReport\(body\) : null/);
});

test("import panel: dry-run binds commit, setup-pending honest", () => {
  const panel = src("components/operations/ImportPanel.tsx");
  assert.match(panel, /checkedPayload !== payloadKey/);
  assert.match(panel, /expectedContentHash: report\.contentHash/);
  assert.match(panel, /Not sent — setup pending/);
  assert.match(panel, /Nothing was written/);
  assert.doesNotMatch(panel, /committed: true|setReport\(\{[^}]*committed/);
});

test("import parsers validate server shapes, reject junk", () => {
  const report = {
    entity: "clients", tenantId: null, mode: "dry-run", format: "csv",
    contentHash: "abc", committed: false, replayed: false,
    counts: { total: 1, create: 1, skip: 0, conflict: 0, error: 0 },
    rows: [{ row: 1, action: "create", errors: [] }],
  };
  assert.equal(parseImportReport(report)?.counts.create, 1);
  assert.equal(parseImportReport({ ...report, committed: "yes" }), null);
  assert.equal(parseImportReport({ ...report, entity: "bogus" }), null);
  assert.equal(parseImportReport(null), null);
  const template = {
    entity: "contacts", tenantScoped: true, requiredColumns: ["name"],
    optionalColumns: ["email"], naturalKey: "email", notes: [],
    exampleCsv: "name\n",
  };
  assert.equal(parseImportTemplate(template)?.entity, "contacts");
  assert.equal(parseImportTemplate({ ...template, notes: [1] }), null);
});
