#!/usr/bin/env node
// R28-E backup/restore drill — LOCAL-ONLY evidence, scratch PGlite.
// Applies every Prisma migration to an in-memory PGlite (PG17.5 WASM,
// NOT production PG18.6), seeds synthetic rows, dumps the data dir
// (dumpDataDir tar), sha256s it, restores into a FRESH PGlite instance
// (loadDataDir), and verifies table/RLS/policy counts + seeded rows
// match. Each phase is timed.
//
// What this proves: migrations + schema + seeded data survive a
// dump/restore round-trip locally, with measured local timings.
// What it does NOT prove: production RTO 4h / RPO 1h (ADR-005 requires a
// timed restore on a second host from the real backup), pg_dump/WAL/PITR,
// off-site/immutable copies, or restore under real data volume.
// No credentials, no network, artifact written only with --out <path>.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outIdx = process.argv.indexOf("--out");
const OUT = outIdx >= 0 ? process.argv[outIdx + 1] : null;
const MARKER_ROWS = 1000;

function findPglite() {
  const store = join(repoRoot, "node_modules", ".pnpm");
  const hit = readdirSync(store).filter((d) => d.startsWith("@electric-sql+pglite@")).sort().at(-1);
  if (!hit) throw new Error("@electric-sql/pglite not in pnpm store");
  const p = join(store, hit, "node_modules", "@electric-sql", "pglite", "dist", "index.js");
  if (!existsSync(p)) throw new Error(`pglite entry not found: ${p}`);
  return pathToFileURL(p).href;
}
const timed = async (fn) => { const t0 = performance.now(); const v = await fn(); return [v, Math.round(performance.now() - t0)]; };
const one = async (db, sql) => (await db.query(sql)).rows[0];
const catalog = (db) => one(db, `
  SELECT
    (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind='r') AS tables,
    (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity) AS rls_forced,
    (SELECT count(*)::int FROM pg_policies WHERE schemaname='public') AS policies,
    (SELECT count(*)::int FROM "Tenant") AS tenants,
    (SELECT count(*)::int FROM obs_backup_marker) AS marker_rows,
    (SELECT coalesce(sum(n),0)::bigint FROM obs_backup_marker) AS marker_sum`);

const result = { drill: "backup-r28", scope: "LOCAL_ONLY_PGLITE_SCRATCH", at: new Date().toISOString(), phasesMs: {} };
let src, dst;
try {
  const { PGlite } = await import(findPglite());
  const migDir = join(repoRoot, "packages/db/prisma/migrations");
  const migrations = readdirSync(migDir, { withFileTypes: true })
    .filter((d) => d.isDirectory()).map((d) => d.name).sort();
  result.migrations = migrations.length;

  [src, result.phasesMs.sourceBoot] = await timed(() => PGlite.create());
  result.postgresVersion = (await one(src, "SELECT version() AS v")).v;
  [, result.phasesMs.applyMigrations] = await timed(async () => {
    for (const name of migrations) await src.exec(readFileSync(join(migDir, name, "migration.sql"), "utf8"));
  });
  [, result.phasesMs.seed] = await timed(() => src.exec(`
    INSERT INTO "Tenant" (id,"legalName","brandName","updatedAt") VALUES
      ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','R28 Drill Dummy A','R28 Drill Dummy A','2026-12-09T00:00:00Z'),
      ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','R28 Drill Dummy B','R28 Drill Dummy B','2026-12-09T00:00:00Z');
    CREATE TABLE obs_backup_marker (id int PRIMARY KEY, n bigint NOT NULL, payload text NOT NULL);
    INSERT INTO obs_backup_marker SELECT g, g, repeat('r28-drill-', 8) FROM generate_series(1, ${MARKER_ROWS}) g;`));
  result.before = await catalog(src);

  const [blob, dumpMs] = await timed(() => src.dumpDataDir("gzip"));
  result.phasesMs.dump = dumpMs;
  const bytes = Buffer.from(await blob.arrayBuffer());
  result.artifactBytes = bytes.length;
  result.artifactSha256 = createHash("sha256").update(bytes).digest("hex");
  if (OUT) writeFileSync(OUT, bytes);
  result.artifactWritten = OUT ?? null;
  await src.close(); src = null;

  // Restore = fresh instance from the artifact bytes only.
  [dst, result.phasesMs.restoreBoot] = await timed(() =>
    PGlite.create({ loadDataDir: new Blob([bytes], { type: "application/gzip" }) }));
  result.after = await catalog(dst);
  result.match = JSON.stringify(result.before) === JSON.stringify(result.after);
  result.phasesMs.totalDrill = Object.values(result.phasesMs).reduce((a, b) => a + b, 0);
  // Local RTO/RPO labelling: restoreBoot is the local analogue of
  // time-to-serving for this scratch artifact; RPO here is 0 by
  // construction (dump taken after seed, nothing written after).
  result.localRestoreMs = result.phasesMs.restoreBoot;
  result.localRpo = "0 by construction (no writes after dump); production RPO NOT-RUN";
  result.productionRtoRpo = "NOT-RUN (ADR-005: timed restore on second host from real backup)";
  result.verdict = result.match ? "LOCAL_PASS" : "FAIL_MISMATCH";
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.match ? 0 : 1;
} catch (err) {
  result.verdict = "FAIL";
  result.error = String(err?.message || err).slice(0, 500);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = 1;
} finally {
  await src?.close().catch(() => {});
  await dst?.close().catch(() => {});
}
