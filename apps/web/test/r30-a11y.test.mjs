// R30-A a11y regressions (R29 axe: label-content-name-mismatch x48,
// region x30, landmark x6; false deep-link banner; sidebar truncation).
// Pure logic imported directly; landmark/label structure is source-checked
// (no DOM test runner in this repo — rendered proof is the axe re-run).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  canonicalSectionParam,
  sectionParamRefused,
} from "../src/lib/roles.ts";

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

test("section=home is the dashboard deep link, never refused", () => {
  assert.equal(canonicalSectionParam("home"), "dashboard");
  for (const role of ["super_admin", "admin", "team", "client", "account_manager"]) {
    assert.equal(sectionParamRefused(role, "home"), false, role);
    assert.equal(sectionParamRefused(role, "dashboard"), false, role);
    assert.equal(sectionParamRefused(role, null), false, role);
  }
});

test("unknown or out-of-role sections are still refused", () => {
  assert.equal(canonicalSectionParam("bogus"), null);
  assert.equal(sectionParamRefused("super_admin", "bogus"), true);
  assert.equal(sectionParamRefused("client", "settings"), true);
  assert.equal(sectionParamRefused("team", "finance"), true);
  assert.equal(sectionParamRefused("super_admin", "finance"), false);
});

test("page notice checks use the canonical refused check, not raw strings", () => {
  const page = src("app/page.tsx");
  assert.match(page, /sectionParamRefused\(initialRole, requestedSection\)/);
  assert.match(page, /sectionParamRefused\(serverRole, requestedSection\)/);
  assert.doesNotMatch(page, /canViewSection\((initialRole|serverRole|role|url\.role), (requestedSection|requested)\)/);
});

test("one main landmark: gate, auth card, operations route", () => {
  assert.match(src("app/page.tsx"), /<main[\s\S]*?Mad Hunt Media OS/);
  assert.match(src("app/auth/AuthCard.tsx"), /<main/);
  assert.match(src("components/shell/RouteShell.tsx"), /<main[\s\S]*?id="mh-main"/);
  for (const panel of [
    "components/operations/OperationsPanel.tsx",
    "components/operations/AdminWorkflowPanel.tsx",
  ]) {
    assert.doesNotMatch(src(panel), /<main[\s>]/, panel);
  }
});

test("shell topbar is a header landmark; panels only referenced when open", () => {
  const shell = src("components/shell/Shell.tsx");
  assert.match(shell, /<header className="mh-topbar">/);
  assert.doesNotMatch(shell, /aria-controls="mh-(search-panel|role-switcher)"/);
  assert.doesNotMatch(shell, /aria-label=\{chipAriaLabel\}/);
});

test("row/pagination buttons take their name from visible text", () => {
  assert.doesNotMatch(src("components/sections/ClientsSection.tsx"), /aria-label=\{`Open \$\{c\.name\}/);
  assert.doesNotMatch(src("components/sections/HomeSection.tsx"), /aria-label=\{?isSetupPending\(c\) \? `Review/);
  assert.doesNotMatch(src("components/ui/ListPrimitives.tsx"), /aria-label="(Previous|Next) page"/);
});

test("sidebar label can shrink and tag cannot crowd it out", () => {
  const sidebar = src("components/shell/Sidebar.tsx");
  assert.match(sidebar, /\.mh-nav-label \{ flex: 1 1 auto; min-width: 0;/);
  assert.match(sidebar, /\.mh-nav-tag \{ flex: 0 0 auto; white-space: nowrap;/);
});
