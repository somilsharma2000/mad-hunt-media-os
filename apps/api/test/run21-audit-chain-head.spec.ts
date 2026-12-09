// Run21 Worker C — F-371 closure attempt.
// (a) Global chain head: auditChainTipRaw now reads
//     app_audit_chain_head() (SECURITY DEFINER, migration
//     20261209030000) instead of the RLS-visible tip anti-join, so
//     Admin/non-SA appenders chain onto the GLOBAL tip.
// (b) Separate-tx AuditService.log() callers rewired to logInTx
//     inside their mutation tx (crm/specialists/assignments/
//     threads/vault — 22 sites; representative same-tx proof here).
// Fake tests touch NO database. The gated block applies ALL
// migrations to PGlite PG17.5 WASM only — PG18.6/PgBouncer/
// login-auth/role-pin NOT-RUN. Run it with:
//   RUN21_AUDIT_DB=1 NODE_OPTIONS=--experimental-vm-modules \
//     npx jest --testPathPatterns=run21-audit-chain-head --runInBand
// (PGlite dynamic-imports its WASM; plain jest VM crashes.)
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { AuditService } from "../src/audit/audit.service";
import { auditChainTipRaw } from "../src/domain/stale-client-adapter";
import { CrmService } from "../src/crm/crm.service";
import { VaultService } from "../src/vault/vault.service";
import { prisma } from "../src/tenancy/tenant.prisma";
import {
  tenantContextStorage, type TenantContext,
} from "../src/tenancy/tenant-context";

type Row = Record<string, unknown>;
const ctx = (over: Partial<TenantContext>): TenantContext => ({
  userId: "sa-1", keycloakId: "k-sa", role: "SUPER_ADMIN", tenantId: null,
  accessibleTenantIds: null, isActive: true, grants: [], ...over,
});
const as = <T>(c: TenantContext, fn: () => Promise<T>): Promise<T> =>
  tenantContextStorage.run(c, fn);

afterAll(() => {
  const p = prisma as unknown as Record<string, unknown>;
  for (const key of Object.keys(p)) delete p[key];
});

describe("app_audit_chain_head wiring (fake raw)", () => {
  it("non-SA appender chains onto the GLOBAL head returned by the definer function", async () => {
    const rows: Row[] = [
      { actorId: "sa-1", entryHash: "sa-tip", prevHash: "sa-prev" },
    ];
    const sqls: string[] = [];
    const tx = {
      // Delegate visibility model: AM sees none of the SA rows. The
      // raw head read must not consult visible rows at all.
      auditLog: {
        findMany: async () => [],
        findFirst: async () => null,
        create: async ({ data }: { data: Row }) => { rows.push({ ...data }); return data; },
      },
      $queryRawUnsafe: async (sql: string) => {
        sqls.push(sql);
        if (sql.includes("pg_advisory_xact_lock")) return [{ locked: null }];
        if (sql.includes("app_audit_chain_head")) return [{ head: "sa-tip" }];
        throw new Error(`unmodelled raw query: ${sql.slice(0, 60)}`);
      },
      $executeRawUnsafe: async () => 0,
    };
    const svc = new AuditService();
    const am = ctx({ userId: "am-1", role: "ACCOUNT_MANAGER", accessibleTenantIds: ["tenant-a"] });
    await as(am, () => svc.logInTx(tx as never, "AM-APPEND", {}));
    expect(rows[1].prevHash).toBe("sa-tip"); // was null (own-tip fork) pre-Run21
    expect(sqls).toHaveLength(2);
    expect(sqls[0]).toContain("pg_advisory_xact_lock");
    expect(sqls[1]).toContain("app_audit_chain_head()");
  });

  it("malformed head fails closed, never resets to genesis", async () => {
    for (const result of [[{ head: 42 }], [{ head: "" }], []]) {
      const raw = {
        $queryRawUnsafe: async () => result,
        $executeRawUnsafe: async () => 0,
      };
      await expect(auditChainTipRaw(raw as never)).rejects.toThrow(/malformed head/);
    }
    const rawNull = {
      $queryRawUnsafe: async () => [{ head: null }],
      $executeRawUnsafe: async () => 0,
    };
    await expect(auditChainTipRaw(rawNull as never)).resolves.toBe(null); // empty chain
  });

  it("missing migration (undefined function) fails closed with NO anti-join fallback", async () => {
    const sqls: string[] = [];
    let created = false;
    const tx = {
      auditLog: {
        findMany: async () => [],
        findFirst: async () => null,
        create: async () => { created = true; },
      },
      $queryRawUnsafe: async (sql: string) => {
        sqls.push(sql);
        if (sql.includes("pg_advisory_xact_lock")) return [{ locked: null }];
        throw new Error('function app_audit_chain_head() does not exist');
      },
      $executeRawUnsafe: async () => 0,
    };
    const svc = new AuditService();
    await expect(as(ctx({}), () => svc.logInTx(tx as never, "X", {})))
      .rejects.toThrow(/does not exist/);
    expect(created).toBe(false);
    expect(sqls.some((s) => s.includes("NOT EXISTS"))).toBe(false);
  });

  it("migration: definer + pinned search_path + grants + non-unique prevHash index + no fork repair", () => {
    const sql = readFileSync(
      resolve(__dirname, "../../../packages/db/prisma/migrations/20261209030000_run21_audit_chain_head/migration.sql"),
      "utf8",
    );
    expect(sql).toContain("SECURITY DEFINER SET search_path = public, pg_temp");
    expect(sql).toContain("REVOKE EXECUTE ON FUNCTION app_audit_chain_head() FROM PUBLIC");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION app_audit_chain_head() TO agency_app");
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS "AuditLog_prevHash_idx"');
    expect(sql).not.toContain("CREATE UNIQUE INDEX");
    // Owner-bypass fail-closed check + GUC gate present.
    expect(sql).toContain("rolsuper OR rolbypassrls");
    expect(sql).toContain("app_role() IS NULL OR app_user_id() IS NULL");
    // No silent repair of pre-existing forks.
    expect(sql).not.toMatch(/UPDATE\s+"AuditLog"|DELETE\s+FROM\s+"AuditLog"/);
  });
});

describe("log() callers rewired to logInTx in mutation tx (fake prisma)", () => {
  function installFakePrisma(fakes: Record<string, unknown>) {
    const gucs: Record<string, string> = {};
    let txCount = 0;
    const p = prisma as unknown as Record<string, unknown>;
    for (const key of Object.keys(p)) delete p[key];
    p.$transaction = async (fn: (t: unknown) => unknown) => {
      txCount += 1;
      return fn(prisma);
    };
    p.$executeRawUnsafe = async (_sql: string, key: string, value: string) => {
      gucs[key] = value;
    };
    Object.assign(p, fakes);
    return { gucs, txCount: () => txCount };
  }
  const auditRows: Row[] = [];
  const auditLogFake = () => ({
    findMany: async () => auditRows.map((r) => ({ ...r })),
    findFirst: async () => null,
    create: async ({ data }: { data: Row }) => { auditRows.push({ ...data }); return data; },
  });

  it("vault createDocument: mutation + audit in ONE tx", async () => {
    auditRows.length = 0;
    const fake = installFakePrisma({
      vaultDocument: { create: async () => ({ id: "doc-1", tenantId: "tenant-a" }) },
      auditLog: auditLogFake(),
    });
    const svc = new VaultService(new AuditService());
    const out = await as(ctx({}), () =>
      svc.createDocument({ tenantId: "tenant-a", type: "AGREEMENT", title: "MSA" }));
    expect(out.id).toBe("doc-1");
    expect(fake.txCount()).toBe(1); // was 2 (mutation tx + audit tx)
    expect(auditRows.map((r) => r.action)).toEqual(["VAULT_DOCUMENT_CREATED"]);
  });

  it("crm changeNiche: mutation + audit in ONE tx", async () => {
    auditRows.length = 0;
    const fake = installFakePrisma({
      businessUnit: { update: async () => ({ id: "bu-1", niche: "GYM" }) },
      auditLog: auditLogFake(),
    });
    const svc = new CrmService(new AuditService());
    await as(ctx({}), () => svc.changeNiche("tenant-a", "bu-1", "GYM" as never, "reason"));
    expect(fake.txCount()).toBe(1);
    expect(auditRows.map((r) => r.action)).toEqual(["NICHE_CHANGED"]);
  });

  it("audit failure inside mutation tx rejects the whole call (same tx, no separate commit)", async () => {
    const fake = installFakePrisma({
      vaultDocument: { create: async () => ({ id: "doc-2", tenantId: "tenant-a" }) },
      auditLog: {
        findMany: async () => [],
        findFirst: async () => null,
        create: async () => { throw new Error("audit insert denied"); },
      },
    });
    const svc = new VaultService(new AuditService());
    await expect(as(ctx({}), () =>
      svc.createDocument({ tenantId: "tenant-a", type: "AGREEMENT", title: "MSA" })))
      .rejects.toThrow("audit insert denied");
    // Fake tx cannot roll back; on a real DB this single tx is what
    // makes mutation+audit atomic (gated block below is PGlite SQL,
    // not Prisma tx rollback — stated in run21/C-audit.md).
    expect(fake.txCount()).toBe(1);
  });
});

// ---- gated PGlite PG17.5: real migrations + RLS + definer function ----
const gated = process.env.RUN21_AUDIT_DB === "1";
const describeIf = gated ? describe : describe.skip;

describeIf("app_audit_chain_head on PGlite PG17.5 (gated)", () => {
  it("AM/Admin get global head; no-GUC null; fork orphan deterministic; NOBYPASSRLS owner raises", async () => {
    const repoRoot = resolve(__dirname, "../../..");
    let PGlite: new () => {
      exec(sql: string): Promise<unknown>;
      query(sql: string, params?: unknown[]): Promise<{ rows: Row[] }>;
      close(): Promise<void>;
    };
    try {
      PGlite = (await import("@electric-sql/pglite" as never) as { PGlite: typeof PGlite }).PGlite;
    } catch {
      const store = join(repoRoot, "node_modules", ".pnpm");
      const hit = existsSync(store)
        ? readdirSync(store).filter((d) => d.startsWith("@electric-sql+pglite@")).sort().at(-1)
        : undefined;
      if (!hit) throw new Error("PGlite not found in pnpm store");
      const entry = join(store, hit, "node_modules", "@electric-sql", "pglite", "dist", "index.js");
      PGlite = (await import(pathToFileURL(entry).href) as { PGlite: typeof PGlite }).PGlite;
    }
    const db = new PGlite();
    try {
      const migDir = join(repoRoot, "packages/db/prisma/migrations");
      const migrations = readdirSync(migDir, { withFileTypes: true })
        .filter((d) => d.isDirectory()).map((d) => d.name).sort();
      // R25-G: was at(-1) until Run24 added a later migration; the gate
      // is that the audit-head migration is present and all apply in order.
      expect(migrations).toContain("20261209030000_run21_audit_chain_head");
      for (const name of migrations)
        await db.exec(readFileSync(join(migDir, name, "migration.sql"), "utf8"));

      const SA = "00000000-0000-4000-8000-000000000001";
      const AM = "00000000-0000-4000-8000-000000000004";
      const ADMIN = "00000000-0000-4000-8000-000000000003";
      await db.query(
        `INSERT INTO "User" (id, "keycloakId", email, "displayName", role, "updatedAt") VALUES
         ($1,'k-sa','sa@x.test','SA','SUPER_ADMIN',now()),
         ($2,'k-am','am@x.test','AM','ACCOUNT_MANAGER',now()),
         ($3,'k-admin','admin@x.test','Admin','ADMIN',now())`,
        [SA, AM, ADMIN],
      );
      // SA chain: genesis -> sa-tip. Plus an OLDER orphan fork tip
      // (pre-existing fork evidence; must stay, must not win head).
      await db.query(
        `INSERT INTO "AuditLog" (id, "actorId", action, "prevHash", "entryHash", "createdAt") VALUES
         ('a1',$1,'SA-1',NULL,'h1','2026-12-09T00:00:00Z'),
         ('a2',$1,'SA-2','h1','sa-tip','2026-12-09T00:01:00Z'),
         ('a3',$2,'AM-OLD-FORK',NULL,'orphan-tip','2026-12-09T00:00:30Z')`,
        [SA, AM],
      );

      const asRole = async (gucs: Record<string, string>, sql: string, params: unknown[] = []) => {
        await db.exec("BEGIN");
        try {
          await db.exec("SET LOCAL ROLE agency_app");
          for (const [k, v] of Object.entries(gucs))
            await db.query("SELECT set_config($1,$2,true)", [k, v]);
          const out = await db.query(sql, params);
          await db.exec("COMMIT");
          return out.rows;
        } catch (e) {
          await db.exec("ROLLBACK").catch(() => undefined);
          throw e;
        }
      };
      const headAs = async (gucs: Record<string, string>) =>
        (await asRole(gucs, "SELECT app_audit_chain_head() AS head"))[0].head;

      // AM actor scope: sees only own rows via RLS, head is global.
      expect(await headAs({
        "app.user_id": AM, "app.role": "ACCOUNT_MANAGER",
        "app.agency_wide": "false", "app.tenant_id": "",
      })).toBe("sa-tip");
      // Admin agency scope (excluded from AuditLog_select): global.
      expect(await headAs({
        "app.user_id": ADMIN, "app.role": "ADMIN",
        "app.agency_wide": "true", "app.tenant_id": "",
      })).toBe("sa-tip");
      // No GUC actor: NULL, never a leaked head.
      expect(await headAs({
        "app.user_id": "", "app.role": "", "app.agency_wide": "false", "app.tenant_id": "",
      })).toBeNull();

      // AM appends chained on the global head under insert policy;
      // head advances to the AM entry (orphan stays orphaned).
      await asRole(
        { "app.user_id": AM, "app.role": "ACCOUNT_MANAGER", "app.agency_wide": "false", "app.tenant_id": "" },
        `INSERT INTO "AuditLog" (id, "actorId", action, "prevHash", "entryHash", "createdAt")
         VALUES ('a4',$1,'AM-APPEND','sa-tip','am-tip','2026-12-09T00:02:00Z')`,
        [AM],
      );
      expect(await headAs({
        "app.user_id": SA, "app.role": "SUPER_ADMIN",
        "app.agency_wide": "true", "app.tenant_id": "",
      })).toBe("am-tip");
      const orphan = await db.query(
        `SELECT "prevHash" FROM "AuditLog" WHERE id='a3'`);
      expect(orphan.rows[0].prevHash).toBeNull(); // not repaired

      // Index exists and is non-unique; function is SECURITY DEFINER.
      const idx = await db.query(
        `SELECT i.indisunique FROM pg_index i
          JOIN pg_class c ON c.oid = i.indexrelid
          WHERE c.relname = 'AuditLog_prevHash_idx'`);
      expect(idx.rows).toHaveLength(1);
      expect(idx.rows[0].indisunique).toBe(false);
      const fn = await db.query(
        `SELECT prosecdef FROM pg_proc WHERE proname='app_audit_chain_head'`);
      expect(fn.rows[0].prosecdef).toBe(true);

      // NOBYPASSRLS owner: function must RAISE, not return visible tip.
      await db.exec("ALTER FUNCTION app_audit_chain_head() OWNER TO agency_app");
      await expect(headAs({
        "app.user_id": AM, "app.role": "ACCOUNT_MANAGER",
        "app.agency_wide": "false", "app.tenant_id": "",
      })).rejects.toThrow(/cannot bypass RLS/);
    } finally {
      await db.close().catch(() => undefined);
    }
  }, 180_000);
});
