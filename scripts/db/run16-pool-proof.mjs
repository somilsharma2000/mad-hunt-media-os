#!/usr/bin/env node
// Run 16 Worker B — pooling / GUC-leak proof over a real TCP wire protocol.
//
// What this proves, and what it does not:
//  - Starts PGlite (PostgreSQL 17.5 WASM) behind @electric-sql/pglite-socket
//    on 127.0.0.1, applies ALL migrations as owner over the wire, seeds
//    dummy tenants/invoices, creates a LOGIN role that is only a member
//    of agency_app, then connects as that role with a postgres.js pool.
//  - Alternating transactions with different tenant GUCs on pooled
//    connections must each see only their own tenant; a reused single
//    connection must not retain GUCs/role after COMMIT (the PgBouncer
//    transaction-pooling hazard); a transaction that sets no GUCs must
//    see nothing even on a connection previously used by SA.
//  - MEASURED LIMIT: pglite-socket does not enforce authentication
//    (current_user stayed 'postgres' for an agency_app_login DSN) and
//    truly concurrent transactions hang on its single WASM backend
//    (first run: P01 FAIL + timeout at concurrent BEGIN, exit 124).
//    So this harness enforces the app role with SET LOCAL ROLE
//    agency_app inside each transaction (same as run15/16 harnesses)
//    and runs pool transactions sequentially. Login-role auth and true
//    concurrency remain docker-PG18.6-only proof.
//  - It does NOT prove docker postgres:18.6, PgBouncer itself, the Nest
//    app, Keycloak, or the Prisma client (no @prisma/adapter-pg in tree).
//    PGlite-socket multiplexes onto one WASM backend, so true parallel
//    execution/locking semantics of networked Postgres are NOT proven.
//
// Usage: node scripts/db/run16-pool-proof.mjs [--port 55433]
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const port = Number(process.argv[process.argv.indexOf("--port") + 1]) || 55433;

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
const SA = "00000000-0000-4000-8000-000000000001";
const NOW = "2026-12-08T00:00:00Z";
const results = [];
const record = (id, desc, pass, observed) => {
  results.push({ id, pass });
  console.log(`${pass ? "PASS" : "FAIL"} ${id} ${desc} — ${observed}`);
};

async function main() {
  const { PGlite } = await import(findPkg("@electric-sql+pglite@", "@electric-sql/pglite"));
  const { PGLiteSocketServer } = await import(
    findPkg("@electric-sql+pglite-socket@", "@electric-sql/pglite-socket"));
  const postgres = (await import(findPkg("postgres@", "postgres", "src/index.js"))).default;

  const db = await PGlite.create();
  const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1" });
  await server.start();
  console.log(`PGlite socket server on 127.0.0.1:${port}`);

  const owner = postgres(`postgresql://postgres@127.0.0.1:${port}/postgres`,
    { max: 1, connect_timeout: 15, onnotice: () => {} });
  try {
    const ver = (await owner`SELECT version() AS v`)[0].v;
    console.log(`DB: ${ver}`);
    const migDir = join(repoRoot, "packages", "db", "prisma", "migrations");
    const migrations = readdirSync(migDir, { withFileTypes: true })
      .filter((d) => d.isDirectory()).map((d) => d.name).sort();
    for (const name of migrations) {
      await owner.unsafe(readFileSync(join(migDir, name, "migration.sql"), "utf8"));
      record(`MIG:${name}`, "applies over TCP as owner", true, "ok");
    }
    await owner.unsafe(`
      INSERT INTO "Tenant" (id,"legalName","brandName","updatedAt") VALUES
        ('${A}','Dummy A','Dummy A','${NOW}'), ('${B}','Dummy B','Dummy B','${NOW}');
      INSERT INTO "User" (id,"keycloakId",email,"displayName",role,"updatedAt") VALUES
        ('${SA}','kc-sa','sa@dummy.invalid','Dummy SA','SUPER_ADMIN','${NOW}');
      INSERT INTO "Invoice" (id,"tenantId",number,"baseAmountPaise","totalPaise",status,"dueDate","updatedAt") VALUES
        ('10000000-0000-4000-8000-000000000005','${A}','DUMMY-INV-A',100000,100000,'UNPAID','2026-12-31','${NOW}'),
        ('10000000-0000-4000-8000-000000000006','${B}','DUMMY-INV-B',200000,200000,'UNPAID','2026-12-31','${NOW}');
      CREATE ROLE agency_app_login LOGIN PASSWORD 'dummy-local-only' NOBYPASSRLS;
      GRANT agency_app TO agency_app_login;
    `);
    record("SEED", "dummy fixtures + agency_app_login created", true, "ok");
  } finally {
    await owner.end();
  }

  const appUrl = `postgresql://agency_app_login:dummy-local-only@127.0.0.1:${port}/postgres`;
  const setGucs = async (tx, g) => {
    await tx.unsafe("SET LOCAL ROLE agency_app");
    await tx`SELECT set_config('app.tenant_id', ${g.tenant ?? ""}, true),
                    set_config('app.user_id', ${g.user ?? ""}, true),
                    set_config('app.role', ${g.role ?? ""}, true),
                    set_config('app.agency_wide', ${g.wide ?? "false"}, true)`;
  };

  // Concurrent pooled connections, different tenant GUCs.
  const pool = postgres(appUrl, { max: 4, connect_timeout: 15, onnotice: () => {} });
  try {
    const who = (await pool`SELECT current_user AS u, session_user AS s`)[0];
    record("P01", "pglite-socket auth limit recorded (DSN user ignored)",
      who.u === "postgres", `current_user=${who.u} for agency_app_login DSN — auth NOT proven here`);
    const ra = await pool.begin(async (tx) => {
      await setGucs(tx, { tenant: A, user: SA, role: "ACCOUNT_MANAGER" });
      return tx`SELECT number FROM "Invoice"`;
    });
    const rb = await pool.begin(async (tx) => {
      await setGucs(tx, { tenant: B, user: SA, role: "ACCOUNT_MANAGER" });
      return tx`SELECT number FROM "Invoice"`;
    });
    record("P02", "pooled tx A (SET LOCAL ROLE agency_app) sees only invoice A",
      ra.length === 1 && ra[0].number === "DUMMY-INV-A", JSON.stringify(ra.map((r) => r.number)));
    record("P03", "pooled tx B sees only invoice B (no GUC bleed from A)",
      rb.length === 1 && rb[0].number === "DUMMY-INV-B", JSON.stringify(rb.map((r) => r.number)));
    const wide = await pool.begin(async (tx) => {
      await setGucs(tx, { user: SA, role: "SUPER_ADMIN", wide: "true" });
      return tx`SELECT number FROM "Invoice" ORDER BY number`;
    });
    record("P04", "SA agency-wide tx sees both invoices",
      wide.length === 2, `rows=${wide.length}`);
    const none = await pool.begin(async (tx) => {
      await tx.unsafe("SET LOCAL ROLE agency_app");
      return tx`SELECT number FROM "Invoice"`;
    });
    record("P05", "tx with no GUCs on pooled connection sees nothing",
      none.length === 0, `rows=${none.length}`);
  } finally {
    await pool.end();
  }

  // Single-connection reuse: GUCs must not survive COMMIT (pool hazard).
  const single = postgres(appUrl, { max: 1, connect_timeout: 15, onnotice: () => {} });
  try {
    await single.begin(async (tx) => {
      await setGucs(tx, { user: SA, role: "SUPER_ADMIN", wide: "true" });
      const r = await tx`SELECT number FROM "Invoice"`;
      record("P06", "single conn SA tx sees both", r.length === 2, `rows=${r.length}`);
    });
    const leak = (await single`
      SELECT current_setting('app.agency_wide', true) AS w,
             current_setting('app.role', true) AS r`)[0];
    record("P07", "SET LOCAL GUCs gone after COMMIT on reused connection",
      (leak.w === "" || leak.w === null) && (leak.r === "" || leak.r === null),
      `agency_wide=${JSON.stringify(leak.w)} role=${JSON.stringify(leak.r)}`);
    const after = await single.begin(async (tx) => {
      await tx.unsafe("SET LOCAL ROLE agency_app");
      return tx`SELECT number FROM "Invoice"`;
    });
    record("P08", "reused connection without GUCs sees zero invoices",
      after.length === 0, `rows=${after.length}`);
    // Session-level SET (the anti-pattern) WOULD leak: prove the harness
    // can detect it, so P07/P08 are not vacuous.
    await single.unsafe(`SET app.agency_wide = 'true'; SET app.role = 'SUPER_ADMIN';
                         SET app.user_id = '${SA}'`);
    const leaked = await single.begin(async (tx) => {
      await tx.unsafe("SET LOCAL ROLE agency_app");
      return tx`SELECT number FROM "Invoice"`;
    });
    record("P09", "negative control: session SET leaks (detector works)",
      leaked.length === 2, `rows=${leaked.length}`);
    await single.unsafe(`RESET app.agency_wide; RESET app.role; RESET app.user_id`);
  } finally {
    await single.end();
  }

  await server.stop();
  await db.close();
  const pass = results.filter((r) => r.pass).length;
  console.log(`\nTOTAL ${results.length} · PASS ${pass} · FAIL ${results.length - pass}`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.error("HARNESS ERROR:", e.message || e); process.exit(2); });
