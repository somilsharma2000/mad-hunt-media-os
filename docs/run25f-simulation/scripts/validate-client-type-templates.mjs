#!/usr/bin/env node
// Run25-F validator: client-type simulation templates vs real code.
// Checks completeness (5 types x 11 stages), that niches/services/connector
// statuses match inspected code, and that NO invented metric value exists
// (KPI slots carry a required source, never a number).
// Usage: node validate-client-type-templates.mjs [fixturePath]
// Env: AGENCY_OS_BUILD=/path/to/agency-os-build (optional cross-check)
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = process.argv[2] ?? resolve(here, "../fixtures/client-type-templates.json");
const fx = JSON.parse(readFileSync(fixturePath, "utf8"));
const problems = [];
const fail = (m) => problems.push(m);

const EXPECTED_NICHES = ["ECOMMERCE", "CLINIC_HEALTHCARE", "GYM_FITNESS", "COACHING_EDUCATION", "LOCAL_SERVICE"];
const STAGES = fx.meta?.stages ?? [];
if (STAGES.length !== 11) fail(`meta.stages must list 11 stages, got ${STAGES.length}`);
if (!/SIMULATED/.test(fx.meta?.label ?? "")) fail("meta.label must carry SIMULATED honesty label");

const niches = (fx.clientTypes ?? []).map((c) => c.niche);
for (const n of EXPECTED_NICHES) if (!niches.includes(n)) fail(`missing client type ${n}`);
if (niches.length !== EXPECTED_NICHES.length) fail(`expected 5 client types, got ${niches.length}`);

const STATUSES = new Set(Object.keys(fx.meta?.connectorStatusLegend ?? {}));
for (const c of fx.clientTypes ?? []) {
  for (const stage of STAGES) {
    const key = stage === "services" ? "services"
      : stage === "connectors" ? "connectors"
      : stage === "analyticsCompetitors" ? "analyticsCompetitors"
      : stage;
    const v = c[key];
    if (v === undefined || (Array.isArray(v) && v.length === 0)) fail(`${c.niche}: stage ${stage} empty`);
  }
  if (!c.complianceGuardrails?.length) fail(`${c.niche}: complianceGuardrails empty`);
  for (const kpi of c.analyticsCompetitors?.kpiSlots ?? []) {
    if (!kpi.slot || !kpi.requiredSource) fail(`${c.niche}: KPI slot missing slot/requiredSource`);
    for (const [k, v] of Object.entries(kpi))
      if (typeof v === "number") fail(`${c.niche}: KPI ${kpi.slot} carries invented numeric ${k}=${v}`);
  }
  for (const conn of c.connectors ?? [])
    if (!STATUSES.has(conn.status)) fail(`${c.niche}: connector ${conn.type} bad status ${conn.status}`);
}

// Cross-check against real code when the build tree is reachable.
const candidates = [process.env.AGENCY_OS_BUILD,
  resolve(here, "../../../../agency-os-build"), resolve(here, "../../../"),
  resolve(process.cwd(), "agency-os-build")].filter(Boolean);
const build = candidates.find((p) => existsSync(resolve(p, "packages/db/prisma/schema.prisma")));
if (build) {
  const schema = readFileSync(resolve(build, "packages/db/prisma/schema.prisma"), "utf8");
  const seed = readFileSync(resolve(build, "apps/web/src/lib/demo-seed.ts"), "utf8");
  const health = readFileSync(resolve(build, "apps/api/src/integrations/integration-health.ts"), "utf8");
  for (const c of fx.clientTypes) {
    if (!schema.includes(c.niche)) fail(`${c.niche} not in schema Niche enum`);
    for (const s of c.services) if (!seed.includes(`"${s}"`)) fail(`${c.niche}: service "${s}" not in MAD_HUNT_SERVICES`);
    for (const conn of c.connectors) {
      if (conn.status === "IN_ENUM_STUB" && !schema.includes(conn.type))
        fail(`${c.niche}: ${conn.type} claimed IN_ENUM_STUB but absent from schema`);
      if (conn.status === "SCHEMA_PENDING_MODELLED" && !health.includes(`"${conn.type}"`))
        fail(`${c.niche}: ${conn.type} claimed SCHEMA_PENDING_MODELLED but not in MISSING_CONNECTION_TYPES`);
      if (conn.status === "NOT_MODELLED" && schema.includes(`  ${conn.type}\n`))
        fail(`${c.niche}: ${conn.type} claimed NOT_MODELLED but present in schema`);
    }
  }
  console.log(`cross-checked against ${build}`);
} else {
  console.log("WARN: agency-os-build not found; structural checks only");
}

if (problems.length) { console.error("FAIL\n- " + problems.join("\n- ")); process.exit(1); }
console.log(`PASS: 5 client types x 11 stages, KPI slots value-free, connector statuses honest`);
