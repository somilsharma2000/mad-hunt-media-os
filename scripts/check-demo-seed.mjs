// scripts/check-demo-seed.mjs — invariant check for the wired demo seed
// (04-SEED-ARCHITECTURE §10, T1-T14; vendored into the repo Run16 Loop4
// Y1 so CI can gate it — previously it lived only in research notes,
// outside the repo, so no CI job could run it).
// No test runner in apps/web: transpiles data/demo-seed/roles/theme with
// the web app's own typescript into a temp dir and asserts over a fixed
// anchor. Requires pnpm install first (typescript from apps/web).
// Run: node scripts/check-demo-seed.mjs   (exit 1 on any failure)
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const web = join(here, "../apps/web");
const require = createRequire(join(web, "package.json"));
const ts = require("typescript");
const out = mkdtempSync(join(tmpdir(), "demo-seed-check-"));
for (const name of ["data", "demo-seed", "roles", "theme"]) {
  const src = readFileSync(join(web, "src/lib", `${name}.ts`), "utf8");
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  writeFileSync(join(out, `${name}.js`), js);
}
const data = require(join(out, "data.js"));
const seed = require(join(out, "demo-seed.js"));
const roles = require(join(out, "roles.js"));

const anchor = new Date("2026-12-09T06:30:00Z"); // 12:00 IST
const rosterBefore = JSON.stringify(data.rosterClients);
const claimBefore = JSON.stringify(data.baseReports);
const pack = seed.buildDemoSeed(data.rosterClients, data.rosterTeam, anchor);
const pack2 = seed.buildDemoSeed(data.rosterClients, data.rosterTeam, anchor);
const today = "2026-12-09";
let pass = 0, fail = 0;
const check = (id, name, ok, extra = "") => {
  if (ok) { pass++; console.log(`PASS ${id} ${name}`); }
  else { fail++; console.log(`FAIL ${id} ${name} ${extra}`); }
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// T1 roster truth preserved
check("T1", "9 clients, roster ids, evidence/relationship/contacts unchanged",
  pack.clients.length === 9 &&
  pack.clients.every((c, i) => {
    const r = data.rosterClients[i];
    return c.id === r.id && c.name === r.name && c.evidence === r.evidence &&
      c.relationship === r.relationship && c.contactName === r.contactName &&
      c.gstin === r.gstin && c.phone === r.phone && c.email === r.email &&
      c.setupStatus === "setup_pending";
  }));
const sina = pack.clients.find((c) => c.id === "sina");
check("T1b", "Sina greyed: setup_pending, no retainer/services/story records",
  sina.status === "setup_pending" && sina.retainerBase === null &&
  sina.services.length === 0 &&
  !pack.invoices.some((x) => x.clientId === "sina") &&
  !pack.tasks.some((x) => x.clientId === "sina") &&
  !JSON.stringify(pack).toLowerCase().includes("sinabeach"));

// T2 labelling + demo- ids (integrations/audit numeric 900+ by type)
const labelled = [...pack.clients, ...pack.invoices, ...pack.tasks,
  ...pack.approvals, ...pack.tickets, ...pack.reports, ...pack.integrations,
  ...pack.teamMembers, ...pack.auditLog, ...pack.projects, ...pack.payments,
  ...pack.notifications, ...pack.timeline, ...pack.health,
  ...pack.nextDeliverables];
check("T2", "every record demo-labelled with assumptionNote",
  labelled.every((r) => r.demo?.dataOrigin === "demo_seed" &&
    r.demo.demoPackVersion === seed.DEMO_PACK_VERSION &&
    typeof r.demo.assumptionNote === "string" && r.demo.assumptionNote.length > 0));
const idRows = [...pack.invoices, ...pack.tasks, ...pack.approvals,
  ...pack.tickets, ...pack.reports, ...pack.projects, ...pack.payments,
  ...pack.notifications, ...pack.timeline, ...pack.nextDeliverables];
check("T2b", "demo- id prefix; integration/audit ids in 900+ block",
  idRows.every((r) => r.id.startsWith("demo-")) &&
  pack.integrations.every((r) => r.id > 900) &&
  pack.auditLog.every((r) => r.id > 900));

// T3 invoice math + GST
check("T3", "invoice math; CGST/SGST only (Jaipur HQ evidenced, no IGST story)",
  pack.invoices.every((i) => i.total === i.base + i.tax &&
    i.tax === Math.round(i.base * 0.18) && i.gst.ratePct === 18 &&
    i.gst.cgst + i.gst.sgst === i.tax && i.gst.igst === 0 &&
    /Rajasthan/.test(i.gst.placeOfSupply)) &&
  pack.invoices.filter((i) => i.clientId === "cloudsetu")
    .every((i) => i.gst.cgst > 0 && i.gst.igst === 0));

// T4 payments/dunning/reconciliation
const stageFor = (d) => d >= 30 ? "day30" : d >= 14 ? "day14" : d >= 7 ? "day7" : d >= 3 ? "day3" : "day0";
check("T4", "paid=>captured payment=total; overdue=>dunning matches; else none; recon honest",
  pack.invoices.every((i) => {
    if (i.status === "paid")
      return i.payments.length === 1 && i.payments[0].status === "captured" &&
        i.payments[0].amount === i.total && i.dunningStage === "none";
    if (i.status === "overdue") {
      const days = Math.round((Date.parse(today) - Date.parse(i.dueDate)) / 864e5);
      return i.dunningStage === stageFor(days) && i.payments.length === 0;
    }
    return i.dunningStage === "none" && i.payments.length === 0;
  }) &&
  pack.invoices.filter((i) => i.status === "overdue").length === 1 &&
  pack.invoices.filter((i) => i.reconciliation === "variance_flagged").length === 1 &&
  pack.invoices.filter((i) => i.reconciliation === "variance_flagged")
    .every((i) => i.status === "paid" && /variance \d+ \(\d+% of total/.test(i.demo.assumptionNote)) &&
  !pack.invoices.some((i) => i.reconciliation === "matched"));

// T5 approvals
check("T5", "maker!=approver; superseded<current; approved=>lockedAt",
  pack.approvals.every((a) => a.maker !== a.approver &&
    a.versionLock.supersededVersions.every((v) => v < a.version) &&
    (a.status !== "approved" || a.versionLock.lockedAt !== null) &&
    a.fileName.includes("(demo)")) &&
  pack.approvals.some((a) => a.versionLock.supersededVersions.length === 1));

// T6 tickets
check("T6", "slaBreached derived; exactly 1 breached; 1 paused with reason",
  pack.tickets.every((t) =>
    t.slaBreached === (today > t.slaDue && t.status !== "resolved")) &&
  pack.tickets.filter((t) => t.slaBreached).length === 1 &&
  pack.tickets.filter((t) => t.slaPausedReason).length === 1);

// T7 reports gate + claim report untouched
const draft = pack.reports.find((r) => r.status === "draft");
check("T7", "published demo reports pass gate; draft fails; claim report untouched",
  pack.reports.filter((r) => r.status === "published")
    .every((r) => data.reportPublishGate(r).passes) &&
  draft && !data.reportPublishGate(draft).passes &&
  JSON.stringify(data.baseReports) === claimBefore &&
  data.baseReports.length === 1 && data.baseReports[0].id === "skilluplemon-seo-journey" &&
  !pack.reports.some((r) => r.id === "skilluplemon-seo-journey") &&
  pack.reports.every((r) => r.figures.every((f) =>
    f.source.includes("assumed") && f.status === "Demo assumption")));

// T8 dates anchor-relative
const allDates = [...pack.invoices.flatMap((i) => [i.issuedDate, i.dueDate]),
  ...pack.tasks.map((t) => t.dueDate), ...pack.tickets.map((t) => t.slaDue),
  ...pack.timeline.map((t) => t.at), ...pack.nextDeliverables.map((d) => d.dueDate)];
check("T8", "dates within anchor-65d..anchor+21d; current invoices in anchor month",
  allDates.every((d) => d >= "2026-10-05" && d <= "2026-12-30") &&
  pack.invoices.filter((i) => i.id.endsWith("-02"))
    .every((i) => i.issuedDate.startsWith("2026-12")));

// T9 AM subset + team coverage
const priya = pack.teamMembers.find((m) => m.id === "priya");
check("T9", "Priya exactly 5 incl SkillUpLemon; craft members have tasks, none all 9",
  priya.clients.length === 5 && priya.clients.includes("skilluplemon") &&
  pack.teamMembers.filter((m) => m.id !== "priya").every((m) =>
    pack.tasks.some((t) => t.assignee === m.name) && m.clients.length <= 6));

// T10 prose leak scan: no currency, no other-client name in prose fields
const names = data.rosterClients.map((c) => c.name);
const proseOf = (rows, fields) => rows.flatMap((r) =>
  fields.map((f) => [r.clientId ?? null, String(r[f] ?? "")]));
const prose = [
  ...proseOf(pack.tasks, ["title"]), ...proseOf(pack.approvals, ["title", "fileName"]),
  ...proseOf(pack.tickets, ["title"]), ...proseOf(pack.projects, ["name"]),
  ...proseOf(pack.nextDeliverables, ["title"]),
  ...proseOf(pack.notifications, ["title"]),
  ...pack.reports.flatMap((r) => [[r.clientId, r.verdict],
    ...(r.sections ?? []).map((s) => [r.clientId, s.body])]),
  ...pack.integrations.map((r) => [r.clientId, `${r.platform} ${r.note}`]),
  ...pack.clients.map((r) => [r.id, r.setupNotes]),
  ...pack.timeline.map((r) => [r.clientId, `${r.title} ${r.actor}`]),
  ...pack.health.flatMap((r) => r.inputs.map((i) => [r.clientId, `${i.name} ${i.value}`])),
  ...pack.approvals.map((r) => [r.clientId, `${r.maker} ${r.approver}`]),
  ...pack.reports.flatMap((r) => r.figures.map((f) => [r.clientId, `${f.label} ${f.source}`])),
  ...pack.auditLog.map((r) => [null, `${r.action} ${r.detail}`]),
];
const leak = prose.filter(([cid, text]) =>
  /₹|\bRs\b|\bINR\b/.test(text) ||
  names.some((n) => text.includes(n) &&
    data.rosterClients.find((c) => c.name === n).id !== cid));
check("T10", "no currency / other-client name in prose", leak.length === 0,
  JSON.stringify(leak.slice(0, 3)));

// T11 notifications
check("T11", "dedupe binds subject; IST datetimes; deferred+P1+cancelled+dead_letter+client exist",
  new Set(pack.notifications.map((n) => n.dedupeKey)).size === pack.notifications.length &&
  pack.notifications.every((n) => n.subjectId && n.dedupeKey.includes(n.subjectId) &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+05:30$/.test(n.scheduledFor) &&
    (n.quietHours.deferredUntil === null ||
      /^\d{4}-\d{2}-\d{2}T09:00:00\+05:30$/.test(n.quietHours.deferredUntil))) &&
  pack.notifications.some((n) => n.quietHours.deferredUntil) &&
  pack.notifications.some((n) => n.quietHours.p1Override &&
    Number(n.scheduledFor.slice(11, 13)) >= 19) &&
  pack.notifications.some((n) => n.status === "cancelled_state_changed") &&
  pack.notifications.some((n) => n.status === "dead_letter") &&
  pack.notifications.some((n) => n.recipientRole === "client" &&
    n.recipientId === "skilluplemon") &&
  !pack.notifications.some((n) => /_in_app/.test(n.category)));

// T12 integrations never connected
check("T12", "integrations all Setup pending; no token/account-id/last-sync strings",
  pack.integrations.every((i) => i.status === "Setup pending") &&
  !/token|accountId|account id|lastSync|last sync|last-sync/i.test(JSON.stringify(pack.integrations)));

// T13 determinism + roster input unmutated (removal path = flag off)
check("T13", "deterministic deep-equal; roster input unmutated",
  eq(pack, pack2) && JSON.stringify(data.rosterClients) === rosterBefore);

// T14 role filters over pack
const amScope = roles.clientScopeFor("account_manager", { assignedClientIds: priya.clients });
const clientScope = roles.clientScopeFor("client", { ownClientId: "skilluplemon" });
check("T14", "AM scope=5 clients (4 with finance rows; house has none); Client own published-only; Admin/Team no money/reports",
  new Set(roles.filterByClientScope(pack.invoices, amScope).map((i) => i.clientId)).size === 4 &&
  new Set(roles.filterByClientScope(pack.tasks, amScope).map((i) => i.clientId)).size === 5 &&
  roles.filterVisibleReports("client", pack.reports, { ownClientId: "skilluplemon" })
    .every((r) => r.clientId === "skilluplemon" && r.status === "published") &&
  roles.filterByClientScope(pack.tasks, clientScope)
    .every((t) => t.clientId === "skilluplemon") &&
  !roles.canViewMoney("admin") && !roles.canViewMoney("team") &&
  roles.filterVisibleReports("admin", pack.reports).length === 0 &&
  roles.filterVisibleReports("team", pack.reports).length === 0);

// Extra: services only from verified list; scenario rotation complete
check("TX", "services subset of verified list; 9 distinct scenarios",
  pack.profiles.every((p) => p.primaryServices.every((s) =>
    seed.MAD_HUNT_SERVICES.includes(s))) &&
  new Set(pack.profiles.map((p) => p.scenario)).size === 9 &&
  pack.health.every((h) => h.label.startsWith("EXPERIMENTAL")));


// --- F-checks: Devil/Guardian regression invariants (07) ---
const byClient = (rows, id) => rows.filter((r) => r.clientId === id);
const profileOf = (id) => pack.profiles.find((x) => x.clientId === id);

// F1 Guardian veto: every client setup_pending, story beneath honest status
check("F1", "all 9 clients setup_pending (overlay-active vetoed)",
  pack.clients.every((c) => c.status === "setup_pending" && c.setupStatus === "setup_pending") &&
  pack.projects.filter((x) => ["logo_only","social_evidence","contested_social"]
    .includes(profileOf(x.clientId).storyCertainty)).every((x) => x.status === "paused"));

// F2 TR contested: digitalfry flag, Paid-Ads-only, no retainer certainty
const tr = pack.clients.find((c) => c.id === "tr-health-club");
check("F2", "TR digitalfry competing-agency flag; contested; no retainer/full-service",
  /digitalfry/.test(tr.setupNotes) && /digitalfry/.test(profileOf("tr-health-club").evidenceLabel) &&
  tr.retainerBase === null && eq(tr.services, ["Paid Ads (Meta+Google)"]) &&
  byClient(pack.invoices, "tr-health-club").every((i) => i.base === 1000) &&
  pack.invoices.filter((i) => i.clientId === "tr-health-club")
    .every((i) => /digitalfry/.test(i.demo.assumptionNote)));

// F3 logo/social brands: no retainer, demo-scale fixture only, totals small
const fixtureIds = pack.profiles.filter((x) =>
  ["logo_only","social_evidence","contested_social"].includes(x.storyCertainty))
  .map((x) => x.clientId);
const billed = pack.invoices.reduce((s2, i) => s2 + i.total, 0);
const collected = pack.invoices.filter((i) => i.status === "paid")
  .reduce((s2, i) => s2 + i.total, 0);
check("F3", "unverified brands: retainer null + base-1000 fixture; wired totals demo-scale",
  fixtureIds.every((id) => pack.clients.find((c) => c.id === id).retainerBase === null &&
    byClient(pack.invoices, id).every((i) => i.base === 1000 &&
      /not a retainer/.test(i.description))) &&
  billed < 200000 && collected < 200000,
  `billed=${billed} collected=${collected}`);

// F4 SkillUpLemon house: no retainer/invoices/payments, SEO only
check("F4", "SkillUpLemon house account: no billing story, evidenced SEO only",
  pack.clients.find((c) => c.id === "skilluplemon").retainerBase === null &&
  byClient(pack.invoices, "skilluplemon").length === 0 &&
  !pack.payments.some((x) => x.invoiceId.includes("skilluplemon")) &&
  eq(pack.clients.find((c) => c.id === "skilluplemon").services, ["SEO"]));

// F5 Priya authorship: nothing for unassigned clients
const unassigned = pack.profiles.filter((x) => !x.amAssigned).map((x) => x.clientId);
const priyaFree = (rows, fields) => rows
  .filter((r) => unassigned.includes(r.clientId))
  .every((r) => fields.every((f) => !/Priya/.test(String(r[f] ?? ""))));
check("F5", "Priya authors/signs/receives nothing for unassigned clients",
  priyaFree(pack.approvals, ["maker", "approver"]) &&
  priyaFree(pack.projects, ["owner"]) &&
  priyaFree(pack.reports, ["verdictBy", "publishedBy"]) &&
  priyaFree(pack.timeline, ["actor"]) &&
  pack.notifications.filter((n) => unassigned.includes(n.clientId))
    .every((n) => n.recipientId !== "priya") &&
  pack.tasks.filter((t) => unassigned.includes(t.clientId))
    .every((t) => t.assignee !== "Priya"));

// F6 Admin money-state prose + role scoping on seed-only surfaces
const moneyWord = /invoice|payment|retainer|dunning|overdue|₹|\bRs\b|\bINR\b/i;
check("F6", "no money-state prose in health/timeline/notifications; scoped from Admin",
  pack.health.every((h) => !h.visibleToRoles.includes("admin") &&
    h.inputs.every((i) => !moneyWord.test(`${i.name} ${i.value}`))) &&
  pack.timeline.every((t) => !moneyWord.test(t.title) &&
    (t.kind !== "invoice" || !t.visibleToRoles.includes("admin"))) &&
  pack.notifications.every((n) => !moneyWord.test(`${n.category} ${n.title}`) &&
    (!/follow_up|record_review/.test(n.category) || !n.visibleToRoles.includes("admin"))));

// F7 multi-anchor coherence: month-end, month-start, year boundary, Sunday
const anchorCases = [
  ["2026-12-01T06:30:00Z", "2026-12-01"], ["2026-12-31T06:30:00Z", "2026-12-31"],
  ["2027-01-01T06:30:00Z", "2027-01-01"], ["2026-12-13T06:30:00Z", "2026-12-13"],
];
check("F7", "date-derived status/dunning/reports/quiet-hours at edge anchors",
  anchorCases.every(([iso, day]) => {
    const pk = seed.buildDemoSeed(data.rosterClients, data.rosterTeam, new Date(iso));
    return pk.invoices.every((i) =>
        !(i.status === "pending" && day > i.dueDate) &&
        (i.status !== "overdue" || i.dunningStage === stageFor(
          Math.round((Date.parse(day) - Date.parse(i.dueDate)) / 864e5))) &&
        (i.reconciliation !== "variance_flagged" || i.status === "paid")) &&
      pk.reports.filter((r) => r.status === "published")
        .every((r) => r.publishedAt <= day && r.id.endsWith("-01")) &&
      pk.reports.filter((r) => r.id.endsWith("-02"))
        .every((r) => r.status === "draft" && r.publishedAt === null) &&
      pk.notifications.every((n) => !(n.status === "sent" && n.channel !== "in_app" &&
          n.quietHours.deferredUntil) &&
        (n.quietHours.deferredUntil === null ||
        n.quietHours.deferredUntil.slice(0, 10) > day ||
        n.quietHours.deferredUntil.slice(11, 16) === "09:00"));
  }));

// F8 reports: prior published, current draft, Vaanijyam draft category
check("F8", "prior-month published only; current draft; no draft-as-published notice",
  pack.reports.filter((r) => r.status === "published")
    .every((r) => r.month === "November 2026" && r.publishedAt <= today) &&
  pack.reports.filter((r) => r.month === "December 2026")
    .every((r) => r.status === "draft") &&
  pack.notifications.filter((n) => n.clientId === "vaanijyam")
    .every((n) => n.category !== "report_published") &&
  pack.notifications.some((n) => n.category === "follow_up_due" &&
    n.subjectId === "demo-inv-propil-01"));

// F9 version lock: content-bound tokens, no duplicate artefact, loops close
const tokens = pack.approvals.map((a) => a.versionLock.sha256Demo);
check("F9", "version tokens unique 64-hex; SkillUp artefacts distinct; v1 records exist",
  new Set(tokens).size === tokens.length &&
  tokens.every((t) => /^demo-sha256:[0-9a-f]{64}$/.test(t)) &&
  new Set(byClient(pack.approvals, "skilluplemon").map((a) => a.title)).size === 2 &&
  ["gudha-gems", "vaanijyam"].every((id) => {
    const rows = byClient(pack.approvals, id);
    return rows.some((a) => a.version === 1 && a.status === "changes_requested") &&
      rows.some((a) => a.version === 2 && a.status === "waiting" &&
        a.versionLock.supersededVersions.includes(1));
  }));

// F10 benchmarks + KPI sanity
check("F10", "benchmarkRefs filled from research inputs; percent KPIs bounded; varied outcomes",
  pack.profiles.every((x) => x.kpiSlots.every((k) => k.benchmarkRef &&
    (k.unit !== "percent" || (k.demoValue <= 100 && k.demoTarget <= 100)))) &&
  pack.reports.every((r) => r.figures.every((f) =>
    !/^(1\d\d|[2-9]\d\d) percent/.test(f.value))) &&
  pack.profiles.some((x) => x.kpiSlots.some((k) => k.demoValue >= k.demoTarget)) &&
  pack.profiles.some((x) => x.kpiSlots.some((k) => k.demoValue < k.demoLastMonth)));

// F11 health consistency
check("F11", "blocked/variance/missing/draft clients never healthy; score penalises inputs",
  pack.health.every((h) => {
    const bad = h.inputs.some((i) => i.flag === "red" || i.flag === "missing");
    return (!bad || h.band !== "healthy") &&
      h.score === Math.max(35, 100 - h.inputs.reduce((s2, i) =>
        s2 + (i.flag === "red" ? 22 : i.flag === "missing" ? 12 : i.flag === "watch" ? 8 : 0), 0));
  }) &&
  pack.health.find((h) => h.clientId === "gudha-gems").band === "watch" &&
  pack.health.find((h) => h.clientId === "cloudsetu").score < 80 &&
  pack.health.find((h) => h.clientId === "tr-health-club").band !== "healthy");

// F12 immutability + unknown/duplicate roster throws
let mutationSafe, unknownThrows = false, dupeThrows = false;
try {
  const pk = seed.buildDemoSeed(data.rosterClients, data.rosterTeam, anchor);
  pk.profiles[0].nicheSlot = "MUTATED";
  pk.invoices[0].gst.cgst = -1;
  const pk2 = seed.buildDemoSeed(data.rosterClients, data.rosterTeam, anchor);
  mutationSafe = pk2.profiles[0].nicheSlot !== "MUTATED" &&
    seed.DEMO_PROFILES[0].nicheSlot !== "MUTATED" &&
    Object.isFrozen(seed.DEMO_PROFILES) &&
    pk.invoices[0].gst !== pk.invoices[1].gst &&
    pk2.invoices[0].gst.cgst !== -1;
} catch { mutationSafe = false; }
try {
  seed.buildDemoSeed([...data.rosterClients,
    { ...data.rosterClients[0], id: "unknown-brand" }], data.rosterTeam, anchor);
} catch (e) { unknownThrows = /unknown-brand/.test(String(e)); }
try {
  seed.buildDemoSeed([...data.rosterClients, data.rosterClients[0]], data.rosterTeam, anchor);
} catch (e) { dupeThrows = /duplicate/.test(String(e)); }
check("F12", "profiles frozen/copied; gst unshared; unknown+duplicate roster throw",
  mutationSafe && unknownThrows && dupeThrows);


// --- R-checks: Devil/Guardian residual regression invariants (10) ---
// R-3 no future-dated captured payment at any anchor (Roop current month)
check("R3", "capturedAt never after anchor day nor before issuedDate, all anchors",
  [...anchorCases, ["2026-12-09T06:30:00Z", today]].every(([iso, day]) => {
    const pk = seed.buildDemoSeed(data.rosterClients, data.rosterTeam, new Date(iso));
    const invById = new Map(pk.invoices.map((i) => [i.id, i]));
    return pk.payments.every((pay) => pay.capturedAt <= day &&
      pay.capturedAt >= invById.get(pay.invoiceId).issuedDate);
  }) &&
  pack.payments.find((x) => x.invoiceId === "demo-inv-roop-by-manisha-02")
    .capturedAt <= today);

// R-4 visibility is recipient/assignment-scoped, never role-broad
check("R4", "notifications SA+recipient only; health/timeline AM only where assigned",
  pack.notifications.every((n) =>
    n.visibleToRoles.includes(n.recipientRole) &&
    n.visibleToRoles.every((r) => r === "super_admin" || r === n.recipientRole) &&
    !n.visibleToRoles.includes("admin") && !n.visibleToRoles.includes("team") &&
    (n.recipientRole === "client" || !n.visibleToRoles.includes("client")) &&
    (profileOf(n.clientId).amAssigned ||
      !n.visibleToRoles.includes("account_manager"))) &&
  pack.health.every((h) => profileOf(h.clientId).amAssigned
    ? eq(h.visibleToRoles, ["super_admin", "account_manager"])
    : eq(h.visibleToRoles, ["super_admin"])) &&
  pack.timeline.every((t) =>
    (profileOf(t.clientId).amAssigned ||
      !t.visibleToRoles.includes("account_manager")) &&
    (t.kind !== "invoice" ||
      (!t.visibleToRoles.includes("admin") &&
       !t.visibleToRoles.includes("client")))));

// R-6 subset/empty roster throws naming the missing ids (no silent vanish)
let subsetThrows = false, emptyThrows = false;
try {
  seed.buildDemoSeed(data.rosterClients.filter((c) => c.id !== "vaanijyam"),
    data.rosterTeam, anchor);
} catch (e) { subsetThrows = /missing/.test(String(e)) && /vaanijyam/.test(String(e)); }
try {
  seed.buildDemoSeed([], data.rosterTeam, anchor);
} catch (e) {
  emptyThrows = /missing/.test(String(e)) &&
    seed.DEMO_PROFILES.every((x) => String(e).includes(x.clientId));
}
check("R6", "subset and empty roster throw naming missing client ids",
  subsetThrows && emptyThrows);

// R-7 Gudha has no profile KPI (no handle); TR story is Paid-Ads-only
const trStoryText = [
  ...byClient(pack.tasks, "tr-health-club").map((t) => t.title),
  ...byClient(pack.approvals, "tr-health-club").map((a) => a.title),
  ...byClient(pack.tickets, "tr-health-club").map((t) => t.title),
  ...byClient(pack.nextDeliverables, "tr-health-club").map((d) => d.title),
  ...profileOf("tr-health-club").kpiSlots.map((k) => k.label),
].join(" | ");
check("R7", "Gudha no profile KPI/handle; TR ads-only artefacts, tasks todo while paused",
  !profileOf("gudha-gems").publicRefs.some((r) => r.kind === "instagram") &&
  profileOf("gudha-gems").kpiSlots.every((k) => !/profile/i.test(k.label)) &&
  eq(tr.services, ["Paid Ads (Meta+Google)"]) &&
  !/facility|amenity|reel|content|motivational|graphic|post series/i.test(trStoryText) &&
  /Meta Ads/.test(trStoryText) &&
  byClient(pack.tasks, "tr-health-club").every((t) => t.status === "todo") &&
  pack.projects.find((x) => x.clientId === "tr-health-club").status === "paused");

// R-8 nothing sent/recorded in the future at the anchor instant/day
check("R8", "sent/dead_letter <= anchor instant; timeline <= anchor day; P1 sent prior night",
  [...anchorCases, ["2026-12-09T06:30:00Z", today],
   ["2026-12-08T19:00:00Z", today]].every(([iso, day]) => {
    const pk = seed.buildDemoSeed(data.rosterClients, data.rosterTeam, new Date(iso));
    return pk.notifications.every((n) =>
        !(["sent", "dead_letter"].includes(n.status)) ||
        Date.parse(n.scheduledFor) <= Date.parse(iso)) &&
      pk.timeline.every((t) => t.at <= day);
  }) &&
  pack.notifications.filter((n) => n.category === "ticket_p1")
    .every((n) => n.status === "sent" &&
      n.scheduledFor === "2026-12-08T21:15:00+05:30"));

// R-9 publish gate not passed on a label: unassigned reports stay draft
check("R9", "published=AM-signed only (4/16); unassigned prior draft, gate sign-off fails",
  pack.reports.filter((r) => r.status === "published").length === 4 &&
  pack.reports.filter((r) => r.status === "draft").length === 12 &&
  pack.reports.filter((r) => r.status === "published")
    .every((r) => profileOf(r.clientId).amAssigned &&
      /Priya — Account Manager/.test(r.verdictBy) &&
      data.reportPublishGate(r).amSignoff) &&
  pack.reports.filter((r) => r.id.endsWith("-01") &&
      !profileOf(r.clientId).amAssigned)
    .every((r) => r.status === "draft" && r.publishedAt === null &&
      !/account manager/i.test(r.verdictBy) &&
      !data.reportPublishGate(r).amSignoff &&
      !data.reportPublishGate(r).passes) &&
  !pack.reports.some((r) => /super admin/i.test(r.verdictBy) &&
    /account manager/i.test(r.verdictBy)) &&
  !pack.notifications.some((n) => n.clientId === "tr-health-club" &&
    n.category === "report_published"));

// T15 screen-level demo contract (Run23 F-B02): demo state stated ONCE
// per screen via shared StatusLine; ordinary rows carry no chip; money
// figures keep the shared chip. Migrated screens must not re-define a
// local DemoDataChip. (Unmigrated sections are other tracks' files.)
{
  const read = (rel) => readFileSync(join(web, "src", rel), "utf8");
  const migrated = [
    "components/sections/HomeSection.tsx",
    "components/sections/ClientsSection.tsx",
    "components/clients/ClientDetail.tsx",
  ].map(read);
  const shared = read("components/ui/DemoDataChip.tsx");
  check("T15", "screen-level demo marking: shared StatusLine, no local chip copies, money chip retained",
    shared.includes("export function StatusLine") &&
    shared.includes("export function DemoDataChip") &&
    migrated.every((src) => src.includes("StatusLine") &&
      !/function DemoDataChip\(\)/.test(src)) &&
    migrated[0].includes("{moneyDemo ? <DemoDataChip /> : null}") &&
    migrated[2].includes("Monthly total"));
}

console.log(`\ncounts: clients=${pack.clients.length} invoices=${pack.invoices.length} tasks=${pack.tasks.length} approvals=${pack.approvals.length} tickets=${pack.tickets.length} reports=${pack.reports.length} reportsPublished=${pack.reports.filter((r) => r.status === 'published').length} reportsDraft=${pack.reports.filter((r) => r.status === 'draft').length} integrations=${pack.integrations.length} projects=${pack.projects.length} payments=${pack.payments.length} notifications=${pack.notifications.length} timeline=${pack.timeline.length} health=${pack.health.length} deliverables=${pack.nextDeliverables.length}`);
console.log(`totals: billed=${billed} collected=${collected}`);
console.log(`RESULT pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
