#!/usr/bin/env node
// Run18 Worker D — PGlite (PG17.5 WASM, NOT PG18.6) + pglite-socket TCP
// server child process for apps/api/test/run18-db-runtime.spec.ts.
// Runs outside Jest's VM (PGlite's CJS entry dynamic-imports its WASM
// loader, which Jest blocks without --experimental-vm-modules).
// Usage: node scripts/run18-db/pglite-server.mjs <port>
// Prints "READY <port>" once listening; SIGTERM/SIGINT stops it.
import { readdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const port = Number(process.argv[2]);
if (!port) { console.error("usage: pglite-server.mjs <port>"); process.exit(2); }

function findPkg(prefix, pkg) {
  const store = join(repoRoot, "node_modules", ".pnpm");
  const hit = readdirSync(store).filter((d) => d.startsWith(prefix)).sort().at(-1);
  if (!hit) throw new Error(`package not in pnpm store: ${prefix}`);
  const p = join(store, hit, "node_modules", ...pkg.split("/"), "dist", "index.js");
  if (!existsSync(p)) throw new Error(`entry not found: ${p}`);
  return pathToFileURL(p).href;
}

const { PGlite } = await import(findPkg("@electric-sql+pglite@", "@electric-sql/pglite"));
const { PGLiteSocketServer } = await import(
  findPkg("@electric-sql+pglite-socket@", "@electric-sql/pglite-socket"));

const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1" });
await server.start();
console.log(`READY ${port}`);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  try { await server.stop(); } catch { /* ignore */ }
  try { await db.close(); } catch { /* ignore */ }
  process.exit(0);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
