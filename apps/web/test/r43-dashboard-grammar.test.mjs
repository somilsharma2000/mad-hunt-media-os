// R43 Team A: dashboard grammar across roles/states.
// Answer first, search inside its block, demo stated once (chip),
// disabled primaries demoted below their list, no duplicate headings.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const approvals = read("components/sections/ApprovalsSection.tsx");
const tickets = read("components/sections/TicketsSection.tsx");
const clients = read("components/sections/ClientsSection.tsx");
const reports = read("components/sections/ReportsSection.tsx");
const home = read("components/sections/HomeSection.tsx");
const detail = read("components/clients/ClientDetail.tsx");
const ops = read("app/operations/page.tsx");

test("approvals/tickets: answer counts lead status line, demo not repeated", () => {
  assert.ok(approvals.includes("waiting${longestWait"));
  assert.ok(!approvals.includes("Approvals below are demo data."));
  assert.match(tickets, /breached · \$\{open\} open/);
  assert.ok(!tickets.includes("Tickets and SLA figures below are demo data."));
  // Search stays in the sticky toolbar directly above its queue.
  assert.ok(approvals.indexOf("longest ${longestWait.waitingHours}") < approvals.indexOf('id="appr-search"'));
  assert.ok(tickets.indexOf("breached ·") < tickets.indexOf('id="tik-search"'));
});

test("disabled primaries sit below their list, reason adjacent", () => {
  assert.ok(clients.indexOf("Showing {filtered.length}") < clients.indexOf("Add client\n"));
  assert.ok(clients.includes("Client onboarding isn't available yet."));
  assert.ok(reports.indexOf("Report list pages") < reports.indexOf("Create report"));
});

test("reports chooser labels do not duplicate the report H2", () => {
  assert.ok(!reports.includes("`Your ${r.month} report`}</span>"));
  assert.match(reports, /claim \? "Website case study" : r\.month/);
});

test("home: demo once, label-in-name, team no-name is not 'All clear'", () => {
  assert.ok(!home.includes("Demo data — assumed"));
  assert.match(home, /Assumed figures — not measured or owed\./);
  assert.match(home, /actionLabel\}\$\{primary \? " →" : ""\}/);
  assert.match(home, /"Pick your name"/);
});

test("client detail dl has no bare button children; ops disabled fields dashed", () => {
  assert.ok(!/<\/dd>\s*\{!isClient \? \(\s*<button/.test(detail));
  assert.match(ops, /input:disabled, select:disabled, textarea:disabled/);
  assert.match(ops, /border-style: dashed !important/);
});
