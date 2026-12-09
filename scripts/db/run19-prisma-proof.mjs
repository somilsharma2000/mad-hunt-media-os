#!/usr/bin/env node
// Run19 Worker D — PGlite (PG17.5 WASM, NOT PG18.6) proof for the two
// raw-SQL paths that replaced stale-client fallbacks:
//   1. InvoiceSequence raw counter upsert (was max+1 scan, F-368):
//      SA agency-scope allocates 1,2; rolled-back allocation consumes
//      nothing; AM tenant-scope is denied by RLS (42501).
//   2. Audit chain advisory lock + tip query (F-371): sequential SA
//      appends with IDENTICAL createdAt chain without prevHash reuse;
//      a non-SA appender's tip is RLS-limited to its own rows (the
//      documented per-actor fork limit — asserted, not hidden).
// Applies ALL migrations in order, seeds dummy users as owner, runs
// checks as agency_app (SET LOCAL ROLE) with production GUC shapes.
// Does NOT prove: Prisma generate, PG18.6, PgBouncer, true parallel
// connections (PGlite single backend), login auth.
// Usage: node scripts/db/run19-prisma-proof.mjs
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

async function loadPGlite() {
  try {
    return (await import("@electric-sql/pglite")).PGlite;
  } catch { /* fall through to pnpm store scan */ }
  const store = join(repoRoot, "node_modules", ".pnpm");
  const hit = readdirSync(store)
    .filter((d) => d.startsWith("@electric-sql+pglite@")).sort().at(-1);
  if (!hit) throw new Error("PGlite not found in node_modules/.pnpm");
  const entry = join(store, hit, "node_modules", "@electric-sql", "pglite", "dist", "index.js");
  return (await import(pathToFileURL(entry).href)).PGlite;
}

const SA = "00000000-0000-4000-8000-000000000001";
const AM = "00000000-0000-4000-8000-000000000003";
const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
let passed = 0, failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passed += 1; else failed += 1;
};

const PGlite = await loadPGlite();
const db = await PGlite.create();
const migrationsDir = join(repoRoot, "packages/db/prisma/migrations");
const migrations = readdirSync(migrationsDir).filter((d) => /^\d/.test(d)).sort();
for (const m of migrations) {
  await db.exec(readFileSync(join(migrationsDir, m, "migration.sql"), "utf8"));
}
console.log(`migrations applied: ${migrations.length}`);
await db.exec(`
  INSERT INTO "Tenant" (id,"legalName","brandName","updatedAt")
    VALUES ('${TENANT}','Dummy A','Dummy A',now());
  INSERT INTO "User" (id,"keycloakId",email,"displayName",role,"updatedAt") VALUES
    ('${SA}','kc-sa','sa@dummy.invalid','Dummy SA','SUPER_ADMIN',now()),
    ('${AM}','kc-am','am@dummy.invalid','Dummy AM','ACCOUNT_MANAGER',now());
`);

// Exact SQL from db-workflow-repository.ts (keep in sync manually).
const COUNTER_SQL = `INSERT INTO "InvoiceSequence"
   (id, "agencyKey", series, "financialYear", "lastValue", version, "createdAt", "updatedAt")
 VALUES ($1,$2,$3,$4,1,1,now(),now())
 ON CONFLICT ("agencyKey", series, "financialYear")
 DO UPDATE SET "lastValue" = "InvoiceSequence"."lastValue" + 1,
               version = "InvoiceSequence".version + 1,
               "updatedAt" = now()
 RETURNING "lastValue"`;
const TIP_SQL = `SELECT a."entryHash" AS "entryHash" FROM "AuditLog" a
  WHERE a."entryHash" IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM "AuditLog" b WHERE b."prevHash" = a."entryHash")
  ORDER BY a."createdAt" DESC, a."entryHash" DESC LIMIT 1`;

async function asActor({ userId, role, agencyWide, tenantId = "" }, fn, commit = true) {
  await db.exec("BEGIN");
  try {
    await db.exec("SET LOCAL ROLE agency_app");
    for (const [k, v] of Object.entries({
      "app.tenant_id": tenantId, "app.user_id": userId, "app.role": role,
      "app.agency_wide": agencyWide ? "true" : "false",
      "app.auth_keycloak_id": "", "app.webhook": "", "app.webhook_invoice_id": "",
    })) await db.query("SELECT set_config($1,$2,true)", [k, v]);
    const out = await fn();
    await db.exec(commit ? "COMMIT" : "ROLLBACK");
    return out;
  } catch (err) {
    await db.exec("ROLLBACK").catch(() => {});
    throw err;
  }
}
const asSa = (fn, commit) => asActor({ userId: SA, role: "SUPER_ADMIN", agencyWide: true }, fn, commit);

// 1. Raw counter: SA allocates 1 then 2 across separate txs.
const alloc = () => db.query(COUNTER_SQL, [randomUUID(), "agency", "INV", "2026-27"])
  .then((r) => r.rows[0].lastValue);
check("counter SA alloc #1 = 1", (await asSa(alloc)) === 1);
check("counter SA alloc #2 = 2", (await asSa(alloc)) === 2);
// Rolled-back allocation consumes no number.
await asSa(alloc, false);
check("counter after rollback = 3 (no gap)", (await asSa(alloc)) === 3);
// AM tenant-scope denied by RLS.
let amError = null;
try {
  await asActor({ userId: AM, role: "ACCOUNT_MANAGER", agencyWide: false, tenantId: TENANT }, alloc);
} catch (err) { amError = err; }
check("counter AM denied (RLS)", amError !== null,
  amError ? `code=${amError.code ?? "?"} ${String(amError.message).slice(0, 80)}` : "no error");

// 2. Audit chain: identical createdAt, sequential SA appends.
const SAME_TS = "2026-12-09T00:00:00.000Z";
async function appendAudit(actor, entryHash) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1)) AS locked",
    ["agency-os:audit-chain"]);
  const tip = (await db.query(TIP_SQL)).rows[0]?.entryHash ?? null;
  await db.query(
    `INSERT INTO "AuditLog" (id,"actorId",action,"targetType","targetId","prevHash","entryHash","createdAt")
     VALUES ($1,$2,'run19.proof','Test',$3,$4,$5,$6)`,
    [randomUUID(), actor, entryHash, tip, entryHash, SAME_TS]);
  return tip;
}
const tips = [];
for (const h of ["hash-a", "hash-b", "hash-c"])
  tips.push(await asSa(() => appendAudit(SA, h)));
check("audit SA chain prevHash sequence", JSON.stringify(tips) === JSON.stringify([null, "hash-a", "hash-b"]),
  JSON.stringify(tips));
// Non-SA tip is RLS-limited to own rows: AM sees none of SA's chain,
// chains onto genesis — the documented fork limit, asserted here.
const amTip = await asActor(
  { userId: AM, role: "ACCOUNT_MANAGER", agencyWide: false, tenantId: TENANT },
  () => appendAudit(AM, "hash-am"));
check("audit AM tip RLS-limited to own rows (fork limit)", amTip === null,
  `amTip=${amTip}`);
const all = await db.query(
  `SELECT "prevHash", "entryHash" FROM "AuditLog" ORDER BY "entryHash"`);
console.log("audit rows:", JSON.stringify(all.rows));

await db.close();
console.log(`run19-prisma-proof: ${passed} pass / ${failed} fail (PGlite PG17.5 WASM)`);
process.exit(failed ? 1 : 0);
