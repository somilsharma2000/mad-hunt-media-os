#!/usr/bin/env node
// Run 16 Worker D — Local API end-to-end + frontend read wiring proof.
//
// THREE layers, labelled by what each actually proves. Nothing here is a
// live/backend-connected claim; the public deployment stays unconfigured
// (NEXT_PUBLIC_API_BASE_URL unset => zero fetches, setup-pending copy).
//
// Layer A — REAL Nest API (apps/api/dist via scripts/run16-nest-launcher.cjs
//   shim for two packaging defects): boots locally, /health 200,
//   /api/health/ready 503 (DB/queue/auth not configured), domain clients
//   401 without a token, 503 with a token but no Keycloak configured.
//   Authenticated reads are NOT proven here: no Docker/Postgres/Keycloak/
//   Valkey on this machine. The Prisma client is the lazy adapter client
//   (tenant.prisma.ts, no longer a stub) but Layer A runs it with
//   DATABASE_URL unset, so it fails closed by design; the domain
//   repository is in-memory, seeded with the 9 setup-pending roster
//   clients (seedRosterRepository) and labelled dummy staff users.
// Layer B — REAL PostgreSQL (PGlite WASM) seeded with the 9 evidenced
//   roster entries, all SETUP_PENDING, zero retainers/invoices (zero
//   rupees). Role-scoped SQL reads mirror the policy law (SA/Admin all,
//   AM/Team assigned-only, Client own-only, money column SA-only).
//   This proves seed shape + scope predicates, NOT RLS (DB worker owns
//   that proof) and NOT the Nest/Prisma path.
// Layer C — REAL frontend API client (apps/web/src/lib/api compiled with
//   tsc) over real HTTP to a local contract harness that serves Layer B's
//   scoped rows. The harness actor header is a TEST DOUBLE for server
//   authz — it proves frontend transport/validation/money-stripping/
//   honest error states, not server-side authorization (Layer A proves
//   the real guard fails closed; authenticated server authz remains
//   blocked on Keycloak + DB-backed repository).
//
// Usage: node scripts/run16-api-e2e.mjs [--skip-nest]
// Exit 1 if any check FAILs. Prints PASS/FAIL/NOT-RUN counts + JSON line.
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skipNest = process.argv.includes("--skip-nest");
let pass = 0, fail = 0, notRun = 0;
const results = [];
function check(name, ok, detail = "") {
  if (ok) { pass++; results.push(`PASS ${name}`); }
  else { fail++; results.push(`FAIL ${name} ${detail}`); }
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}
function nr(name, why) { notRun++; results.push(`NOT-RUN ${name} ${why}`); console.log(`NOT-RUN ${name} — ${why}`); }

// ---------------------------------------------------------------- Layer A
async function layerA() {
  if (skipNest) { nr("A nest boot/health/guard", "--skip-nest"); return; }
  const port = 3101;
  const child = spawn("node", [join(repoRoot, "scripts/run16-nest-launcher.cjs")], {
    cwd: join(repoRoot, "apps/api"),
    env: { ...process.env, API_PORT: String(port), KEYCLOAK_URL: "", KEYCLOAK_REALM: "", DATABASE_URL: "", VALKEY_HOST: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  try {
    let health = null;
    for (let i = 0; i < 60 && !health; i++) {
      try { const r = await fetch(`${base}/health`); if (r.ok) health = await r.json(); } catch { /* booting */ }
      if (!health) await new Promise((r) => setTimeout(r, 500));
    }
    check("A1 nest boots, GET /health 200", health?.status === "ok", JSON.stringify(health));
    if (!health) { console.log(log.slice(-2000)); return; }
    const ready = await fetch(`${base}/api/health/ready`);
    const readyBody = await ready.json().catch(() => ({}));
    check("A2 GET /api/health/ready 503 not-configured (honest, not fake-ready)",
      ready.status === 503, `${ready.status} ${JSON.stringify(readyBody.checks ?? readyBody)}`);
    const noAuth = await fetch(`${base}/api/domain/clients`);
    check("A3 GET /api/domain/clients no token -> 401", noAuth.status === 401, String(noAuth.status));
    const fake = await fetch(`${base}/api/domain/clients`, { headers: { authorization: "Bearer fake" } });
    const fakeBody = await fake.json().catch(() => ({}));
    check("A4 GET /api/domain/clients token but Keycloak unconfigured -> 503 fail-closed",
      fake.status === 503, `${fake.status} ${fakeBody.message ?? ""}`);
    const detail = await fetch(`${base}/api/domain/clients/skilluplemon`);
    check("A5 GET /api/domain/clients/:id no token -> 401", detail.status === 401, String(detail.status));
    nr("A6 authenticated Nest roster read", "no Keycloak/DB locally; Prisma lazy adapter unconfigured in Layer A; domain repo in-memory 9-roster seed, dummy staff ids");
  } finally {
    child.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 300));
    child.kill("SIGKILL");
  }
}

// ---------------------------------------------------------------- Layer B
const ROSTER = [
  ["cloudsetu", "CloudSetu", "WEBSITE_LOGO_ROSTER", "WEBSITE_LOGO"],
  ["sina", "Sina", "WEBSITE_LOGO_ROSTER", "WEBSITE_LOGO"],
  ["gudha-gems", "Gudha Gems", "WEBSITE_LOGO_ROSTER", "WEBSITE_LOGO"],
  ["ananta-diagnostics", "Ananta Diagnostics", "WEBSITE_LOGO_ROSTER", "WEBSITE_LOGO"],
  ["propil", "PROPIL", "WEBSITE_LOGO_ROSTER", "WEBSITE_LOGO"],
  ["roop-by-manisha", "Roop by Manisha", "CONFIRMED_CLIENT", "WEBSITE_LOGO_AND_CASE_STUDY"],
  ["skilluplemon", "SkillUpLemon", "HOUSE_CLIENT", "WEBSITE_CASE_STUDY"],
  ["tr-health-club", "TR Health Club", "SOCIAL_EVIDENCE_CLIENT", "SOCIAL_EVIDENCE"],
  ["vaanijyam", "Vaanijyam", "SOCIAL_EVIDENCE_CLIENT", "SOCIAL_EVIDENCE"],
];
async function loadPGlite() {
  if (process.env.PGLITE_PATH) return (await import(pathToFileURL(process.env.PGLITE_PATH).href)).PGlite;
  try { return (await import("@electric-sql/pglite")).PGlite; } catch { /* pnpm store scan */ }
  const store = join(repoRoot, "node_modules", ".pnpm");
  const hit = existsSync(store) && readdirSync(store).filter((d) => d.startsWith("@electric-sql+pglite@")).sort().at(-1);
  if (hit) {
    const entry = join(store, hit, "node_modules", "@electric-sql", "pglite", "dist", "index.js");
    if (existsSync(entry)) return (await import(pathToFileURL(entry).href)).PGlite;
  }
  throw new Error("PGlite not found in node_modules");
}

async function layerB() {
  const PGlite = await loadPGlite();
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE tenants (id text PRIMARY KEY, brand_name text NOT NULL,
      status text NOT NULL DEFAULT 'SETUP_PENDING', relationship_kind text NOT NULL,
      evidence_kind text NOT NULL, currency text NOT NULL DEFAULT 'INR');
    CREATE TABLE users (id text PRIMARY KEY, role text NOT NULL, tenant_id text REFERENCES tenants(id));
    CREATE TABLE client_assignments (user_id text NOT NULL, tenant_id text NOT NULL,
      kind text NOT NULL, unassigned_at timestamptz);
    CREATE TABLE retainers (tenant_id text NOT NULL, amount_paise bigint NOT NULL);
    CREATE TABLE invoices (tenant_id text NOT NULL, total_paise bigint NOT NULL);
  `);
  for (const [id, name, rel, ev] of ROSTER) {
    await db.query("INSERT INTO tenants VALUES ($1,$2,'SETUP_PENDING',$3,$4,'INR')", [id, name, rel, ev]);
  }
  await db.exec(`
    INSERT INTO users VALUES
      ('sa','SUPER_ADMIN',NULL),('admin','ADMIN',NULL),('am','ACCOUNT_MANAGER',NULL),
      ('team','TEAM',NULL),('client','CLIENT','skilluplemon');
    INSERT INTO client_assignments VALUES
      ('am','skilluplemon','ACCOUNT_MANAGER',NULL),
      ('team','cloudsetu','TEAM',NULL);
  `);
  const count = async (sql, params = []) => Number((await db.query(sql, params)).rows[0].n);
  check("B1 seed: 9 roster tenants", await count("SELECT count(*) n FROM tenants") === 9);
  check("B2 seed: all 9 SETUP_PENDING",
    await count("SELECT count(*) n FROM tenants WHERE status='SETUP_PENDING'") === 9);
  check("B3 seed: zero retainers + zero invoices (zero rupees)",
    await count("SELECT (SELECT count(*) FROM retainers)+(SELECT count(*) FROM invoices) n") === 0);

  // Role-scoped read mirroring policy law; money column selected SA-only.
  async function scopedClients(actorId) {
    const u = (await db.query("SELECT * FROM users WHERE id=$1", [actorId])).rows[0];
    if (!u) return null;
    const money = u.role === "SUPER_ADMIN"
      ? ", (SELECT sum(amount_paise) FROM retainers r WHERE r.tenant_id=t.id) AS retainer_amount" : "";
    const cols = `t.id, t.brand_name AS name, t.status, t.currency,
      t.relationship_kind AS "relationshipKind", t.evidence_kind AS "evidenceKind"${money}`;
    let rows;
    if (u.role === "SUPER_ADMIN" || u.role === "ADMIN") {
      rows = (await db.query(`SELECT ${cols} FROM tenants t ORDER BY t.brand_name`)).rows;
    } else if (u.role === "CLIENT") {
      rows = (await db.query(`SELECT ${cols} FROM tenants t WHERE t.id=$1`, [u.tenant_id])).rows;
    } else {
      rows = (await db.query(
        `SELECT ${cols} FROM tenants t JOIN client_assignments a ON a.tenant_id=t.id
         WHERE a.user_id=$1 AND a.unassigned_at IS NULL ORDER BY t.brand_name`, [actorId])).rows;
    }
    return rows.map((r) => ({
      id: r.id, name: r.name, status: r.status, currency: r.currency,
      relationshipKind: r.relationshipKind, evidenceKind: r.evidenceKind,
      ...(u.role === "SUPER_ADMIN" ? { retainerAmount: r.retainer_amount === null ? null : Number(r.retainer_amount) } : {}),
    }));
  }
  const sa = await scopedClients("sa"), admin = await scopedClients("admin");
  const am = await scopedClients("am"), team = await scopedClients("team"), client = await scopedClients("client");
  check("B4 SA scoped read = 9, retainer null on all (never 0)",
    sa.length === 9 && sa.every((c) => c.retainerAmount === null && c.status === "SETUP_PENDING"));
  check("B5 Admin scoped read = 9, no money field at all",
    admin.length === 9 && admin.every((c) => !("retainerAmount" in c)));
  check("B6 AM assigned-only = 1 (skilluplemon)", am.length === 1 && am[0].id === "skilluplemon");
  check("B7 Team assigned-only = 1 (cloudsetu)", team.length === 1 && team[0].id === "cloudsetu");
  check("B8 Client own-only = 1 (skilluplemon)", client.length === 1 && client[0].id === "skilluplemon");
  return { db, scopedClients };
}

// ---------------------------------------------------------------- Layer C
async function layerC(scopedClients) {
  let hits = 0;
  const server = createServer(async (req, res) => {
    hits++;
    const actor = req.headers["x-run16-test-actor"];
    const send = (code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (!actor) return send(401, { message: "unauthorized (harness)" });
    if (actor === "malformed") return send(200, [{ id: "x", name: "X", status: "BOGUS", currency: "INR" }]);
    if (actor === "admin-money") { // synthetic mis-projection: frontend must strip for Admin
      const rows = await scopedClients("admin");
      return send(200, rows.map((r, i) => i === 0 ? { ...r, retainerAmount: 12345 } : r));
    }
    const rows = await scopedClients(actor);
    if (!rows) return send(401, { message: "unknown actor (harness)" });
    const m = req.url.match(/^\/api\/domain\/clients\/(.+)$/);
    if (m) {
      const row = rows.find((r) => r.id === decodeURIComponent(m[1]));
      return row ? send(200, row) : send(404, { message: "not found (harness, opaque)" });
    }
    if (req.url === "/api/domain/clients") return send(200, rows);
    return send(404, { message: "no route (harness)" });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;

  // Compile the real frontend api lib with the web app's tsc.
  const tmp = mkdtempSync(join(tmpdir(), "run16-api-"));
  writeFileSync(join(tmp, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      target: "ES2022", module: "commonjs", moduleResolution: "node",
      strict: true, skipLibCheck: true, esModuleInterop: true,
      outDir: join(tmp, "out"), rootDir: join(repoRoot, "apps/web/src"),
      baseUrl: join(repoRoot, "apps/web"), paths: { "@/*": ["src/*"] },
      types: ["node"], typeRoots: [join(repoRoot, "apps/api/node_modules/@types")],
    },
    files: ["contracts.ts", "client.ts", "roster.ts", "index.ts"]
      .map((f) => join(repoRoot, "apps/web/src/lib/api", f)),
  }));
  execFileSync(join(repoRoot, "apps/web/node_modules/.bin/tsc"), ["-p", join(tmp, "tsconfig.json")],
    { stdio: "pipe" });
  const rosterPath = join(tmp, "out/lib/api/roster.js");

  // Unconfigured child: no env => setup_pending, zero HTTP hits.
  const before = hits;
  const childOut = execFileSync("node", ["-e",
    `const r=require(${JSON.stringify(rosterPath)});r.getRosterClients("super_admin").then(x=>console.log(JSON.stringify(x)))`],
    { env: { ...process.env, NEXT_PUBLIC_API_BASE_URL: "" }, encoding: "utf8" });
  check("C1 unconfigured frontend read = setup_pending, zero network requests",
    JSON.parse(childOut).status === "setup_pending" && hits === before, childOut.trim());

  process.env.NEXT_PUBLIC_API_BASE_URL = base;
  // Fresh require in a child per actor is cleanest (env read at module load,
  // actor passed via accessToken slot reused as harness header is NOT what
  // client sends — client sends Authorization; harness reads test header.
  // So drive fetch-level actor selection through a tiny wrapper: we set
  // global fetch to inject the harness header, transport stays real HTTP.)
  const { createRequire } = await import("node:module");
  const roster = createRequire(import.meta.url)(rosterPath);
  const realFetch = globalThis.fetch;
  async function asActor(actor, fn) {
    globalThis.fetch = (url, opts = {}) => realFetch(url, {
      ...opts, headers: { ...(opts.headers ?? {}), "x-run16-test-actor": actor },
    });
    try { return await fn(); } finally { globalThis.fetch = realFetch; }
  }
  const saHome = await asActor("sa", () => roster.getHomeSummary("super_admin"));
  check("C2 SA home summary via HTTP: total 9, setupPending 9, retainerTotal null",
    saHome.status === "ok" && saHome.data.rosterTotal === 9 &&
    saHome.data.setupPending === 9 && saHome.data.retainerTotal === null,
    JSON.stringify(saHome.data ?? saHome));
  const adminList = await asActor("admin", () => roster.getRosterClients("admin"));
  check("C3 Admin clients via HTTP: 9, every retainer null",
    adminList.status === "ok" && adminList.data.length === 9 &&
    adminList.data.every((c) => c.retainerAmount === null));
  const strip = await asActor("admin-money", () => roster.getRosterClients("admin"));
  check("C4 mis-projected money stripped for Admin by frontend mapper",
    strip.status === "ok" && strip.data.every((c) => c.retainerAmount === null));
  const amList = await asActor("am", () => roster.getRosterClients("account_manager"));
  check("C5 AM clients via HTTP: assigned-only 1", amList.status === "ok" && amList.data.length === 1);
  const clientList = await asActor("client", () => roster.getRosterClients("client"));
  check("C6 Client clients via HTTP: own-only 1 (skilluplemon)",
    clientList.status === "ok" && clientList.data.length === 1 && clientList.data[0].id === "skilluplemon");
  const own = await asActor("client", () => roster.getRosterClient("client", "skilluplemon"));
  check("C7 Client detail own = ok SETUP_PENDING",
    own.status === "ok" && own.data.status === "SETUP_PENDING");
  const foreign = await asActor("client", () => roster.getRosterClient("client", "cloudsetu"));
  check("C8 Client detail foreign = error not_found (opaque)",
    foreign.status === "error" && foreign.kind === "not_found", JSON.stringify(foreign));
  const bad = await asActor("malformed", () => roster.getRosterClients("super_admin"));
  check("C9 malformed row poisons whole read = invalid_response, nothing rendered",
    bad.status === "error" && bad.kind === "invalid_response");
  const unauth = await roster.getRosterClients("super_admin"); // no actor header injected
  check("C10 no credentials = error unauthorized", unauth.status === "error" && unauth.kind === "unauthorized");
  server.close();
}

const { scopedClients } = await layerB().catch((e) => { check("B layer", false, e.message); return {}; });
if (scopedClients) await layerC(scopedClients).catch((e) => check("C layer", false, e.message));
await layerA().catch((e) => check("A layer", false, e.message));
console.log(`\nrun16-api-e2e: PASS ${pass} / FAIL ${fail} / NOT-RUN ${notRun}`);
console.log(JSON.stringify({ pass, fail, notRun }));
process.exit(fail ? 1 : 0);
