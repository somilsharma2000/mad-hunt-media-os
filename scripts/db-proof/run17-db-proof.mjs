#!/usr/bin/env node
// Run 17 Track C — DB proof strengthening when Docker/PG18.6 is unavailable.
//
// Environment fact (2026-12-09): no docker/podman/nerdctl/psql in this VM,
// no /var/run/docker.sock. Native apt candidates exist (postgresql-16,
// pgbouncer 1.22) but installing them needs an approval that timed out;
// PGDG (postgresql-18) index fetch failed. So this harness does the
// strongest proof possible WITHOUT a real networked Postgres, and labels
// every limit instead of laundering it into a pass:
//
//  PROVEN here (PGlite PG17.5 WASM behind pglite-socket, real TCP wire):
//   - all 6 migrations apply over TCP; 54/54 tables RLS ENABLE+FORCE
//   - agency_app / agency_app_login catalog shape (NOBYPASSRLS, membership)
//   - Prisma 7 runtime via @prisma/adapter-pg (the app's exact adapter +
//     `-c role=agency_app` pin) executing scoped queries: tenant A/B,
//     no-GUC deny, SA wide, Admin zero-money, cross-tenant create denied
//   - pg Pool reuse: 60 sequential alternating-scope transactions, no leak;
//     SET LOCAL gone after COMMIT and after ROLLBACK/abort
//   - negative controls proving the leak detectors are not vacuous:
//     session SET leaks, set_config(...,false) leaks, temp table and
//     session advisory lock persist on a reused connection (the exact
//     PgBouncer transaction-mode hazards the app must never rely on)
//
//  NOT PROVEN here (needs real postgres:18.6 + PgBouncer, see README):
//   - login-role password authentication: pglite-socket IGNORES auth —
//     a wrong-password / nonexistent-user DSN still connects as the
//     superuser `postgres` (measured below as LIMIT, not PASS). The
//     `-c role=agency_app` pin is what enforces RLS in this harness.
//   - true concurrent transactions: pglite-socket multiplexes onto one
//     WASM backend. The concurrency probe at the end measures this with
//     a timeout and reports LIMIT if interleaved BEGINs cannot proceed.
//   - PgBouncer transaction-mode behaviour itself.
//
// Usage: node scripts/db-proof/run17-db-proof.mjs [--port 55435] [--json]
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const require_ = createRequire(import.meta.url);
const port = Number(process.argv[process.argv.indexOf("--port") + 1]) || 55435;
const jsonOut = process.argv.includes("--json");

function findPkg(prefix, pkg, entry = "dist/index.js") {
  const store = join(repoRoot, "node_modules", ".pnpm");
  const hit = readdirSync(store).filter((d) => d.startsWith(prefix)).sort().at(-1);
  if (!hit) throw new Error(`package not in pnpm store: ${prefix}`);
  const p = join(store, hit, "node_modules", ...pkg.split("/"), entry);
  if (!existsSync(p)) throw new Error(`entry not found: ${p}`);
  return pathToFileURL(p).href;
}

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const U = {
  sa: "00000000-0000-4000-8000-000000000001",
  admin: "00000000-0000-4000-8000-000000000002",
  clientA: "00000000-0000-4000-8000-000000000006",
  clientB: "00000000-0000-4000-8000-000000000008",
};
const NOW = "2026-12-08T00:00:00Z";
const results = [];
const record = (id, desc, status, observed) => {
  // status: PASS | FAIL | LIMIT (measured platform limit, not a pass)
  results.push({ id, desc, status, observed });
  if (!jsonOut) console.log(`${status} ${id} ${desc} — ${observed}`);
};
const check = (id, desc, cond, observed) => record(id, desc, cond ? "PASS" : "FAIL", observed);

const GUC_KEYS = ["app.tenant_id", "app.user_id", "app.role", "app.agency_wide",
  "app.auth_keycloak_id", "app.webhook", "app.webhook_invoice_id"];
const scope = (over = {}) => Object.assign(
  Object.fromEntries(GUC_KEYS.map((k) => [k, k === "app.agency_wide" ? "false" : ""])), over);
const tenantScope = (user, tenant) =>
  scope({ "app.tenant_id": tenant, "app.user_id": user, "app.role": "CLIENT" });
const wideScope = (user, role) =>
  scope({ "app.user_id": user, "app.role": role, "app.agency_wide": "true" });

async function main() {
  const { PGlite } = await import(findPkg("@electric-sql+pglite@", "@electric-sql/pglite"));
  const { PGLiteSocketServer } = await import(
    findPkg("@electric-sql+pglite-socket@", "@electric-sql/pglite-socket"));
  const { Pool, Client } = require_(join(repoRoot, "apps/api/node_modules/pg"));
  const { PrismaClient } = require_(join(repoRoot, "packages/db"));
  const { PrismaPg } = require_(join(repoRoot, "apps/api/node_modules/@prisma/adapter-pg"));

  const db = await PGlite.create();
  const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1" });
  await server.start();
  const base = `127.0.0.1:${port}/postgres`;

  // ---- migrations + seed as owner over TCP --------------------------------
  const owner = new Pool({ connectionString: `postgresql://postgres@${base}`, max: 1 });
  const ver = (await owner.query("SELECT version() AS v")).rows[0].v;
  if (!jsonOut) console.log(`DB: ${ver}\nSocket: 127.0.0.1:${port}`);
  const migDir = join(repoRoot, "packages/db/prisma/migrations");
  const migrations = readdirSync(migDir, { withFileTypes: true })
    .filter((d) => d.isDirectory()).map((d) => d.name).sort();
  for (const name of migrations) {
    try {
      await owner.query(readFileSync(join(migDir, name, "migration.sql"), "utf8"));
      check(`MIG:${name}`, "applies over TCP as owner", true, "ok");
    } catch (e) {
      check(`MIG:${name}`, "applies over TCP as owner", false, String(e.message).slice(0, 200));
    }
  }
  await owner.query(`
    INSERT INTO "Tenant" (id,"legalName","brandName","updatedAt") VALUES
      ('${A}','Dummy A','Dummy A','${NOW}'), ('${B}','Dummy B','Dummy B','${NOW}');
    INSERT INTO "User" (id,"keycloakId",email,"displayName",role,"tenantId","contactType","updatedAt") VALUES
      ('${U.sa}','kc-sa','sa@dummy.invalid','Dummy SA','SUPER_ADMIN',NULL,NULL,'${NOW}'),
      ('${U.admin}','kc-admin','admin@dummy.invalid','Dummy Admin','ADMIN',NULL,NULL,'${NOW}'),
      ('${U.clientA}','kc-client-a','clienta@dummy.invalid','Dummy Client A','CLIENT','${A}','OWNER','${NOW}'),
      ('${U.clientB}','kc-client-b','clientb@dummy.invalid','Dummy Client B','CLIENT','${B}','OWNER','${NOW}');
    INSERT INTO "Invoice" (id,"tenantId",number,"baseAmountPaise","totalPaise",status,"dueDate","updatedAt") VALUES
      ('10000000-0000-4000-8000-000000000005','${A}','DUMMY-INV-A',100000,100000,'UNPAID','2026-12-31','${NOW}'),
      ('10000000-0000-4000-8000-000000000006','${B}','DUMMY-INV-B',200000,200000,'UNPAID','2026-12-31','${NOW}');
    INSERT INTO "Report" (id,"tenantId",title,status,"publishedAt","periodStart","periodEnd",source,"lastSyncAt",timezone,currency,"updatedAt") VALUES
      ('10000000-0000-4000-8000-000000000007','${A}','Dummy Draft A','DRAFT',NULL,'2026-11-01','2026-11-30','dummy','${NOW}','Asia/Kolkata','INR','${NOW}'),
      ('10000000-0000-4000-8000-000000000008','${A}','Dummy Published A','PUBLISHED','${NOW}','2026-11-01','2026-11-30','dummy','${NOW}','Asia/Kolkata','INR','${NOW}');
    CREATE ROLE agency_app_login LOGIN PASSWORD 'dummy-local-only' NOBYPASSRLS
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
    GRANT agency_app TO agency_app_login;
  `);
  check("SEED", "dummy fixtures + agency_app_login created", true, "ok");

  // ---- catalog shape -------------------------------------------------------
  const cat = (await owner.query(`
    SELECT
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relkind='r') AS tables,
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity) AS forced,
      (SELECT count(*)::int FROM pg_policies WHERE schemaname='public') AS policies,
      (SELECT rolsuper OR rolbypassrls OR rolcanlogin FROM pg_roles WHERE rolname='agency_app') AS app_strong,
      (SELECT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreatedb
              AND NOT rolcreaterole AND NOT rolreplication
         FROM pg_roles WHERE rolname='agency_app_login') AS login_shape,
      (SELECT count(*)::int FROM pg_auth_members m
         JOIN pg_roles r ON r.oid=m.member JOIN pg_roles g ON g.oid=m.roleid
        WHERE r.rolname='agency_app_login' AND g.rolname<>'agency_app') AS login_extra_memberships,
      has_table_privilege('agency_app','"AuditLog"','UPDATE') AS audit_update,
      has_table_privilege('agency_app','"AuditLog"','DELETE') AS audit_delete,
      has_table_privilege('agency_app','"Invoice"','SELECT') AS invoice_select
  `)).rows[0];
  check("CAT01", "54/54 public tables RLS ENABLE+FORCE",
    cat.tables === 54 && cat.forced === 54, `${cat.forced}/${cat.tables} tables, ${cat.policies} policies`);
  check("CAT02", "agency_app is NOLOGIN non-superuser NOBYPASSRLS",
    cat.app_strong === false, `super|bypass|login=${cat.app_strong}`);
  check("CAT03", "agency_app_login shape: LOGIN, no super/bypass/createdb/createrole/replication",
    cat.login_shape === true, `shape_ok=${cat.login_shape}`);
  check("CAT04", "agency_app_login member of agency_app ONLY",
    cat.login_extra_memberships === 0, `extra_memberships=${cat.login_extra_memberships}`);
  check("CAT05", "agency_app has no UPDATE/DELETE on AuditLog (append-only grant)",
    cat.audit_update === false && cat.audit_delete === false && cat.invoice_select === true,
    `audit_update=${cat.audit_update} audit_delete=${cat.audit_delete} invoice_select=${cat.invoice_select}`);
  await owner.end();

  // ---- login-auth limit (measured, NOT a pass) -----------------------------
  for (const [id, url, label] of [
    ["AUTH-LIMIT-1", `postgresql://agency_app_login:WRONG-PASSWORD@${base}`, "wrong password"],
    ["AUTH-LIMIT-2", `postgresql://no_such_user_xyz:whatever@${base}`, "nonexistent user"],
  ]) {
    const c = new Client({ connectionString: url, connectionTimeoutMillis: 10000 });
    try {
      await c.connect();
      const who = (await c.query("SELECT current_user AS u, session_user AS s")).rows[0];
      record(id, `pglite-socket ignores ${label} (login auth NOT proven)`, "LIMIT",
        `connected as current_user=${who.u} session_user=${who.s}`);
    } catch (e) {
      // Only a real SQLSTATE 28P01/28000 counts as auth rejection; a dropped
      // connection (pglite-socket choking on the auth exchange) proves nothing.
      if (e.code === "28P01" || e.code === "28000") {
        check(id, `login rejected for ${label}`, true, `SQLSTATE ${e.code}: ${String(e.message).slice(0, 120)}`);
      } else {
        record(id, `login auth for ${label} NOT proven`, "LIMIT",
          `connection failed without auth SQLSTATE (code=${e.code ?? "none"}): ${String(e.message).slice(0, 120)}`);
      }
    } finally { try { await c.end(); } catch { /* ignore */ } }
  }

  // ---- pg Pool with the app's role pin ------------------------------------
  const appUrl = `postgresql://agency_app_login:dummy-local-only@${base}`;
  const pool = new Pool({ connectionString: appUrl, max: 2, options: "-c role=agency_app" });
  const inTx = async (gucs, fn) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE agency_app");
      for (const [k, v] of Object.entries(gucs)) {
        await client.query("SELECT set_config($1,$2,true)", [k, v]);
      }
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (e) {
      try { await client.query("ROLLBACK"); } catch { /* ignore */ }
      throw e;
    } finally { client.release(); }
  };
  const invoices = async (client) =>
    (await client.query(`SELECT number FROM "Invoice" ORDER BY number`)).rows.map((r) => r.number);

  const who = (await pool.query("SELECT current_user AS u, session_user AS s")).rows[0];
  if (who.u === "agency_app") {
    check("POOL01", "role pin: current_user=agency_app on pooled connection", true,
      `current_user=${who.u} session_user=${who.s}`);
  } else {
    record("POOL01", "startup `-c role=agency_app` pin NOT applied by pglite-socket", "LIMIT",
      `current_user=${who.u} session_user=${who.s} — pin unverified until real PG; harness enforces SET LOCAL ROLE per tx instead. On real PG the login role itself is NOBYPASSRLS+agency_app-only, so RLS does not depend on the pin alone`);
  }

  // 60 sequential alternating-scope transactions on a max=2 pool.
  const scopes = [
    [tenantScope(U.clientA, A), ["DUMMY-INV-A"]],
    [tenantScope(U.clientB, B), ["DUMMY-INV-B"]],
    [wideScope(U.sa, "SUPER_ADMIN"), ["DUMMY-INV-A", "DUMMY-INV-B"]],
    [wideScope(U.admin, "ADMIN"), []],
    [scope(), []],
  ];
  let stressFail = 0;
  for (let i = 0; i < 60; i++) {
    const [gucs, expected] = scopes[i % scopes.length];
    const got = await inTx(gucs, invoices);
    if (JSON.stringify(got) !== JSON.stringify(expected)) {
      stressFail++;
      if (!jsonOut) console.log(`  stress iter ${i}: expected ${JSON.stringify(expected)} got ${JSON.stringify(got)}`);
    }
  }
  check("POOL02", "60 sequential alternating-scope txs on max=2 pool: no GUC bleed",
    stressFail === 0, `failures=${stressFail}/60 (A/B/SA-wide/Admin-wide/no-GUC rotation)`);

  // SET LOCAL must vanish after COMMIT and after abort/ROLLBACK.
  await inTx(wideScope(U.sa, "SUPER_ADMIN"), async () => {});
  const afterCommit = (await pool.query(
    `SELECT current_setting('app.agency_wide',true) AS w, current_setting('app.role',true) AS r`)).rows[0];
  check("POOL03", "SET LOCAL GUCs gone after COMMIT on reused connection",
    ["", null].includes(afterCommit.w) && ["", null].includes(afterCommit.r),
    `agency_wide=${JSON.stringify(afterCommit.w)} role=${JSON.stringify(afterCommit.r)}`);
  try {
    await inTx(wideScope(U.sa, "SUPER_ADMIN"), async (client) => {
      await client.query(`SELECT * FROM "NoSuchTableRun17"`);
    });
  } catch { /* expected abort */ }
  const afterAbort = await inTx(scope(), invoices);
  check("POOL04", "aborted SA tx leaves no GUCs: next no-GUC tx sees zero invoices",
    afterAbort.length === 0, `rows=${afterAbort.length}`);

  // Negative controls on ONE pinned client: detectors must catch leaks.
  const pinned = await pool.connect();
  try {
    await pinned.query("SET ROLE agency_app");
    await pinned.query(`SET app.agency_wide='true'; SET app.role='SUPER_ADMIN'; SET app.user_id='${U.sa}'`);
    await pinned.query("BEGIN");
    await pinned.query("SET LOCAL ROLE agency_app");
    const leaked = await invoices(pinned);
    await pinned.query("COMMIT");
    check("NEG01", "negative control: session SET leaks into next tx (detector works)",
      leaked.length === 2, `rows=${leaked.length}`);
    await pinned.query("RESET app.agency_wide; RESET app.role; RESET app.user_id");

    await pinned.query("BEGIN");
    await pinned.query("SELECT set_config('app.agency_wide','true',false), set_config('app.role','SUPER_ADMIN',false), set_config('app.user_id',$1,false)", [U.sa]);
    await pinned.query("COMMIT");
    await pinned.query("BEGIN");
    await pinned.query("SET LOCAL ROLE agency_app");
    const leaked2 = await invoices(pinned);
    await pinned.query("COMMIT");
    check("NEG02", "negative control: set_config(...,false) survives COMMIT (detector works)",
      leaked2.length === 2, `rows=${leaked2.length}`);
    await pinned.query("RESET app.agency_wide; RESET app.role; RESET app.user_id");

    await pinned.query("CREATE TEMP TABLE run17_leak_probe (x int)");
    await pinned.query("INSERT INTO run17_leak_probe VALUES (1)");
    const tempRows = (await pinned.query("SELECT count(*)::int AS n FROM run17_leak_probe")).rows[0].n;
    check("NEG03", "hazard: temp table persists on reused connection (PgBouncer txn-mode unsafe)",
      tempRows === 1, `temp_rows=${tempRows} — app must never use temp tables`);
    await pinned.query("DROP TABLE run17_leak_probe");

    await pinned.query("SELECT pg_advisory_lock(170017)");
    const lockHeld = (await pinned.query(
      `SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid()`)).rows[0].n;
    check("NEG04", "hazard: session advisory lock persists across txs on reused connection",
      lockHeld >= 1, `advisory_locks_on_backend=${lockHeld} — use pg_advisory_xact_lock only`);
    await pinned.query("SELECT pg_advisory_unlock(170017)");

    // Forged agency_wide with a confined role must still be confined.
    await pinned.query("BEGIN");
    await pinned.query("SET LOCAL ROLE agency_app");
    for (const [k, v] of Object.entries(wideScope(U.clientA, "CLIENT"))) {
      await pinned.query("SELECT set_config($1,$2,true)", [k, v]);
    }
    const forged = await invoices(pinned);
    await pinned.query("COMMIT");
    check("NEG05", "forged agency_wide=true + CLIENT role: still zero invoices",
      forged.length === 0, `rows=${forged.length}`);
  } finally {
    try { await pinned.query("RESET ROLE"); } catch { /* ignore */ }
    pinned.release();
  }
  await pool.end();
  await new Promise((r) => setTimeout(r, 1500)); // let socket backend settle

  // ---- Prisma runtime via adapter-pg (app's exact construction) -----------
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: appUrl, options: "-c role=agency_app", max: 1 }),
  });
  const prismaTx = (gucs, fn) => prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL ROLE agency_app");
    for (const [k, v] of Object.entries(gucs)) {
      await tx.$executeRawUnsafe("SELECT set_config($1,$2,true)", k, v);
    }
    return fn(tx);
  });
  try {
    const pWho = await prismaTx(scope(), (tx) => tx.$queryRawUnsafe(
      "SELECT current_user AS u, session_user AS s"));
    check("PRISMA01", "Prisma adapter-pg connects; SET LOCAL ROLE gives current_user=agency_app in tx",
      pWho[0].u === "agency_app",
      `current_user=${pWho[0].u} session_user=${pWho[0].s} (session_user=postgres shows socket auth limit; startup pin ignored, see POOL01)`);
    const pA = await prismaTx(tenantScope(U.clientA, A),
      (tx) => tx.invoice.findMany({ select: { number: true }, orderBy: { number: "asc" } }));
    check("PRISMA02", "Prisma tenant-A tx sees only invoice A",
      pA.length === 1 && pA[0].number === "DUMMY-INV-A", JSON.stringify(pA.map((r) => r.number)));
    const pB = await prismaTx(tenantScope(U.clientB, B),
      (tx) => tx.invoice.findMany({ select: { number: true } }));
    check("PRISMA03", "Prisma tenant-B tx sees only invoice B (no bleed from A)",
      pB.length === 1 && pB[0].number === "DUMMY-INV-B", JSON.stringify(pB.map((r) => r.number)));
    const pNone = await prismaTx(scope(), (tx) => tx.invoice.findMany());
    check("PRISMA04", "Prisma no-GUC tx sees zero invoices (fail closed)",
      pNone.length === 0, `rows=${pNone.length}`);
    const pSa = await prismaTx(wideScope(U.sa, "SUPER_ADMIN"), (tx) => tx.invoice.findMany());
    check("PRISMA05", "Prisma SA agency-wide tx sees both invoices",
      pSa.length === 2, `rows=${pSa.length}`);
    const pAdmin = await prismaTx(wideScope(U.admin, "ADMIN"), (tx) => tx.invoice.findMany());
    check("PRISMA06", "Prisma Admin agency-wide tx sees zero invoices (zero money)",
      pAdmin.length === 0, `rows=${pAdmin.length}`);
    const pReports = await prismaTx(tenantScope(U.clientA, A),
      (tx) => tx.report.findMany({ select: { title: true, status: true } }));
    check("PRISMA07", "Prisma Client A sees published report only (draft hidden)",
      pReports.length === 1 && pReports[0].status === "PUBLISHED",
      JSON.stringify(pReports.map((r) => r.status)));
    let createDenied = false;
    try {
      await prismaTx(tenantScope(U.clientA, A), (tx) => tx.invoice.create({
        data: {
          id: "10000000-0000-4000-8000-000000000099", tenantId: B, number: "DUMMY-X",
          baseAmountPaise: 1, totalPaise: 1, dueDate: new Date("2026-12-31"),
        },
      }));
    } catch { createDenied = true; }
    check("PRISMA08", "Prisma Client A cannot create invoice for tenant B",
      createDenied, `denied=${createDenied}`);
    // Sequential Prisma txs alternating scopes (concurrency is LIMIT below).
    let pStressFail = 0;
    for (let i = 0; i < 20; i++) {
      const [gucs, expected] = scopes[i % scopes.length];
      const got = await prismaTx(gucs, async (tx) =>
        (await tx.invoice.findMany({ select: { number: true }, orderBy: { number: "asc" } }))
          .map((r) => r.number));
      if (JSON.stringify(got) !== JSON.stringify(expected)) pStressFail++;
    }
    check("PRISMA09", "20 sequential alternating-scope Prisma txs: no GUC bleed",
      pStressFail === 0, `failures=${pStressFail}/20`);
  } finally {
    await prisma.$disconnect();
  }

  await server.stop();
  await db.close();

  // ---- true-concurrency probe on a FRESH instance (may hang: timeout) -----
  const db2 = await PGlite.create();
  const server2 = new PGLiteSocketServer({ db: db2, port: port + 1, host: "127.0.0.1" });
  await server2.start();
  const probe = async () => {
    const o = new Client({ connectionString: `postgresql://postgres@127.0.0.1:${port + 1}/postgres` });
    await o.connect();
    for (const name of migrations) {
      await o.query(readFileSync(join(migDir, name, "migration.sql"), "utf8"));
    }
    await o.query(`
      INSERT INTO "Tenant" (id,"legalName","brandName","updatedAt") VALUES
        ('${A}','Dummy A','Dummy A','${NOW}'), ('${B}','Dummy B','Dummy B','${NOW}');
      INSERT INTO "User" (id,"keycloakId",email,"displayName",role,"tenantId","contactType","updatedAt") VALUES
        ('${U.clientA}','kc-client-a','clienta@dummy.invalid','Dummy Client A','CLIENT','${A}','OWNER','${NOW}'),
        ('${U.clientB}','kc-client-b','clientb@dummy.invalid','Dummy Client B','CLIENT','${B}','OWNER','${NOW}');
      INSERT INTO "Invoice" (id,"tenantId",number,"baseAmountPaise","totalPaise",status,"dueDate","updatedAt") VALUES
        ('10000000-0000-4000-8000-000000000005','${A}','DUMMY-INV-A',100000,100000,'UNPAID','2026-12-31','${NOW}'),
        ('10000000-0000-4000-8000-000000000006','${B}','DUMMY-INV-B',200000,200000,'UNPAID','2026-12-31','${NOW}');
    `);
    await o.end();
    const mk = () => new Client({
      connectionString: `postgresql://agency_app_login:dummy-local-only@127.0.0.1:${port + 1}/postgres`,
      options: "-c role=agency_app",
    });
    const c1 = mk(); const c2 = mk();
    await c1.connect(); await c2.connect();
    // Interleave: both BEGIN + set opposite tenant GUCs before either reads.
    await c1.query("BEGIN");
    await c1.query("SET LOCAL ROLE agency_app");
    for (const [k, v] of Object.entries(tenantScope(U.clientA, A))) {
      await c1.query("SELECT set_config($1,$2,true)", [k, v]);
    }
    await c2.query("BEGIN");
    await c2.query("SET LOCAL ROLE agency_app");
    for (const [k, v] of Object.entries(tenantScope(U.clientB, B))) {
      await c2.query("SELECT set_config($1,$2,true)", [k, v]);
    }
    const r1 = (await c1.query(`SELECT number FROM "Invoice"`)).rows.map((r) => r.number);
    const r2 = (await c2.query(`SELECT number FROM "Invoice"`)).rows.map((r) => r.number);
    await c1.query("COMMIT"); await c2.query("COMMIT");
    await c1.end(); await c2.end();
    return { r1, r2 };
  };
  const outcome = await Promise.race([
    probe().then((r) => ({ ok: true, r }), (e) => ({ ok: false, err: String(e.message || e) })),
    new Promise((res) => setTimeout(() => res({ ok: false, timeout: true }), 20000)),
  ]);
  if (outcome.ok) {
    check("CONC01", "interleaved concurrent txs A/B: each sees only own invoice",
      JSON.stringify(outcome.r.r1) === '["DUMMY-INV-A"]' &&
      JSON.stringify(outcome.r.r2) === '["DUMMY-INV-B"]',
      `A=${JSON.stringify(outcome.r.r1)} B=${JSON.stringify(outcome.r.r2)}`);
  } else {
    record("CONC01", "true concurrent transactions (interleaved BEGINs, opposite GUCs)",
      "LIMIT",
      outcome.timeout
        ? "timed out after 20s: pglite-socket single WASM backend cannot interleave txs — concurrency NOT proven"
        : `probe error: ${outcome.err.slice(0, 160)} — concurrency NOT proven`);
  }

  const pass = results.filter((r) => r.status === "PASS").length;
  const fail = results.filter((r) => r.status === "FAIL").length;
  const limit = results.filter((r) => r.status === "LIMIT").length;
  if (jsonOut) {
    console.log(JSON.stringify({ db: ver, total: results.length, pass, fail, limit, results }, null, 2));
  } else {
    console.log(`\nTOTAL ${results.length} · PASS ${pass} · FAIL ${fail} · LIMIT ${limit} (LIMIT = measured platform limit, not proven)`);
  }
  // Force exit: a hung concurrency probe may hold sockets open.
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error("HARNESS ERROR:", e); process.exit(2); });
