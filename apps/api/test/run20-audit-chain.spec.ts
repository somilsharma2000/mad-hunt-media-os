// Run20 Worker D — F-371 AuditService port to advisory-lock + tip
// anti-join (shared appendAuditChain with the repository), genesis
// swallow removed, same-tx logInTx, non-SA chain-head limit.
// Fake delegates + fake raw tx only: NO real database is touched.
// Real-DB/PGlite proof scope is stated in run20/D-audit-db.md.
import { AuditService } from "../src/audit/audit.service";
import {
  WorkflowRepository, type WorkflowActor,
} from "../src/domain/db-workflow-repository";
import {
  taxProfilePresent, type RawTx,
} from "../src/domain/stale-client-adapter";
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
const sa: WorkflowActor = { id: "sa-1", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null };

/** Fake auditLog delegate over shared rows. `visible` models RLS:
 *  SA/Auditor agency scope sees all rows, everyone else own-authored. */
function auditDelegate(rows: Row[], visible: (r: Row) => boolean = () => true) {
  return {
    findMany: async () => rows.filter(visible).map((r) => ({ ...r })),
    findFirst: async ({ where }: { where: Row }) =>
      rows.filter(visible).find((r) =>
        Object.entries(where).every(([k, v]) => r[k] === v)) ?? null,
    create: async ({ data }: { data: Row }) => {
      const row = { id: `audit-${rows.length + 1}`, ...data };
      rows.push(row);
      return { ...row };
    },
  };
}

/** Install a fake Prisma singleton: $transaction hands fn one fake tx
 *  (no $queryRawUnsafe => fake-mutex path), GUCs captured from
 *  set_config calls so RLS visibility can be modelled per scope. */
function installFakePrisma(rows: Row[]) {
  const gucs: Record<string, string> = {};
  let txCount = 0;
  const visible = (r: Row): boolean =>
    (gucs["app.agency_wide"] === "true" &&
      (gucs["app.role"] === "SUPER_ADMIN" || gucs["app.role"] === "AUDITOR")) ||
    r.actorId === gucs["app.user_id"];
  const tx = {
    $executeRawUnsafe: async (_sql: string, key: string, value: string) => {
      gucs[key] = value;
    },
    auditLog: auditDelegate(rows, visible),
  };
  const p = prisma as unknown as Record<string, unknown>;
  for (const key of Object.keys(p)) delete p[key];
  p.$transaction = async (fn: (t: unknown) => unknown) => {
    txCount += 1;
    return fn(tx);
  };
  return { gucs, txCount: () => txCount };
}

afterAll(() => {
  const p = prisma as unknown as Record<string, unknown>;
  for (const key of Object.keys(p)) delete p[key];
});

describe("AuditService.log (F-371 port)", () => {
  it("lock+tip+insert in ONE tx; sequential appends chain, no genesis reuse", async () => {
    const rows: Row[] = [];
    const fake = installFakePrisma(rows);
    const svc = new AuditService();
    await as(ctx({}), async () => {
      await svc.log("ONE", { targetType: "T", targetId: "1" });
      await svc.log("TWO", { targetType: "T", targetId: "2" });
      await svc.log("THREE", { targetType: "T", targetId: "3" });
    });
    expect(fake.txCount()).toBe(3); // was 2 txs per log() pre-Run20
    expect(fake.gucs["app.agency_wide"]).toBe("true"); // SA agency scope
    expect(rows.map((r) => r.action)).toEqual(["ONE", "TWO", "THREE"]);
    expect(rows[0].prevHash).toBeNull();
    expect(rows[1].prevHash).toBe(rows[0].entryHash);
    expect(rows[2].prevHash).toBe(rows[1].entryHash);
  });

  it("head-read failure fails closed, never resets to genesis", async () => {
    const rows: Row[] = [];
    installFakePrisma(rows);
    const p = prisma as unknown as Record<string, unknown>;
    p.$transaction = async (fn: (t: unknown) => unknown) => fn({
      $executeRawUnsafe: async () => undefined,
      auditLog: {
        findMany: async () => { throw new Error("read denied"); },
        findFirst: async () => null,
        create: async () => { throw new Error("must not create"); },
      },
    });
    const svc = new AuditService();
    await expect(as(ctx({}), () => svc.log("X", {}))).rejects.toThrow("read denied");
    expect(rows).toHaveLength(0);
  });

  it("visible eventId replay is a no-op; invisible P2002 replay resolves; keyless P2002 throws", async () => {
    const rows: Row[] = [];
    installFakePrisma(rows);
    const svc = new AuditService();
    await as(ctx({}), async () => {
      await svc.log("EV", { eventId: "ev-1" });
      await svc.log("EV", { eventId: "ev-1" }); // pre-check hit, no dup
    });
    expect(rows).toHaveLength(1);

    // Invisible replay: pre-check sees nothing, insert hits P2002
    // outside-the-tx catch keeps pre-Run20 replay semantics.
    const p = prisma as unknown as Record<string, unknown>;
    const conflictTx = {
      $executeRawUnsafe: async () => undefined,
      auditLog: {
        findMany: async () => [],
        findFirst: async () => null,
        create: async () => {
          const err = new Error("Unique constraint failed") as Error & { code: string };
          err.code = "P2002";
          throw err;
        },
      },
    };
    p.$transaction = async (fn: (t: unknown) => unknown) => fn(conflictTx);
    await as(ctx({}), () => svc.log("EV", { eventId: "ev-hidden" }));
    await expect(as(ctx({}), () => svc.log("EV", {}))).rejects.toMatchObject({ code: "P2002" });
  });

  it("non-SA/Admin chain-head limit: own-authored tip only (per-actor fork, asserted not hidden)", async () => {
    const rows: Row[] = [];
    const fake = installFakePrisma(rows);
    const svc = new AuditService();
    // SA appends twice on the global chain.
    await as(ctx({}), async () => {
      await svc.log("SA-1", {});
      await svc.log("SA-2", {});
    });
    // AM (actor scope) cannot see SA rows: chains onto own tip
    // (genesis first, then own entry) — prevHash reuse vs global chain.
    const am = ctx({ userId: "am-1", role: "ACCOUNT_MANAGER", accessibleTenantIds: ["tenant-a"] });
    await as(am, async () => {
      await svc.log("AM-1", {});
      expect(fake.gucs["app.agency_wide"]).toBe("false");
      await svc.log("AM-2", {});
    });
    const byAction = Object.fromEntries(rows.map((r) => [r.action, r]));
    expect(byAction["AM-1"].prevHash).toBeNull(); // fork: second genesis
    expect(byAction["AM-2"].prevHash).toBe(byAction["AM-1"].entryHash);
    expect(byAction["AM-2"].prevHash).not.toBe(byAction["SA-2"].entryHash);
    // Admin runs agency scope but AuditLog_select excludes Admin:
    // own tip only, same limit.
    const admin = ctx({ userId: "admin-1", role: "ADMIN" });
    await as(admin, () => svc.log("ADMIN-1", {}));
    expect(fake.gucs["app.agency_wide"]).toBe("true");
    expect(rows[rows.length - 1].prevHash).toBeNull();
    // SA still chains onto the latest visible global tip, no reuse
    // within the visible set.
    await as(ctx({}), () => svc.log("SA-3", {}));
    const sa3 = rows[rows.length - 1];
    const hashes = new Set(rows.map((r) => r.entryHash));
    expect(hashes.has(sa3.prevHash as string)).toBe(true);
  });
});

describe("interleaved writers share one chain (F-371)", () => {
  it("20 parallel fake-path appends (AuditService.logInTx + repository) form one chain", async () => {
    const rows: Row[] = [];
    const tx = { auditLog: auditDelegate(rows) };
    const svc = new AuditService();
    const repo = new WorkflowRepository();
    await as(ctx({}), () => Promise.all(Array.from({ length: 20 }, (_, i) =>
      i % 2 === 0
        ? svc.logInTx(tx as never, `svc.${i}`, { targetType: "T", targetId: `${i}` })
        : repo.appendAudit(tx as never, sa, `repo.${i}`, { targetType: "T", targetId: `${i}` }))));
    expect(rows).toHaveLength(20);
    const prevs = rows.map((r) => r.prevHash);
    expect(new Set(prevs).size).toBe(20); // genesis once, rest unique
    const hashes = new Set(rows.map((r) => r.entryHash));
    for (const r of rows)
      if (r.prevHash !== null) expect(hashes.has(r.prevHash as string)).toBe(true);
  });

  it("raw path: advisory lock before chain-head read, interleaved writers chain", async () => {
    const rows: Row[] = [];
    const sqls: string[] = [];
    const tx = {
      auditLog: auditDelegate(rows),
      $queryRawUnsafe: async (sql: string) => {
        sqls.push(sql);
        if (sql.includes("pg_advisory_xact_lock")) return [{ locked: null }];
        // Run21: tip read is app_audit_chain_head() (global head);
        // this fake models the definer function over all rows.
        if (sql.includes("app_audit_chain_head")) {
          const referenced = new Set(rows.map((r) => r.prevHash).filter(Boolean));
          const tip = [...rows].reverse().find((r) => !referenced.has(r.entryHash));
          return [{ head: tip ? tip.entryHash : null }];
        }
        throw new Error(`unmodelled raw query: ${sql.slice(0, 60)}`);
      },
      $executeRawUnsafe: async () => 0,
    };
    const svc = new AuditService();
    const repo = new WorkflowRepository();
    await as(ctx({}), async () => {
      await svc.logInTx(tx as never, "svc.raw", { targetType: "T", targetId: "1" });
      await repo.appendAudit(tx as never, sa, "repo.raw", { targetType: "T", targetId: "2" });
      await svc.logInTx(tx as never, "svc.raw2", { targetType: "T", targetId: "3" });
    });
    // Every append: lock immediately before its tip query.
    expect(sqls).toHaveLength(6);
    for (let i = 0; i < sqls.length; i += 2) {
      expect(sqls[i]).toContain("pg_advisory_xact_lock(hashtext($1))");
      expect(sqls[i + 1]).toContain("app_audit_chain_head()");
    }
    expect(rows[0].prevHash).toBeNull();
    expect(rows[1].prevHash).toBe(rows[0].entryHash);
    expect(rows[2].prevHash).toBe(rows[1].entryHash);
  });

  it("incomplete fake without findMany: chain-walk tip, never ORDER BY head", async () => {
    const rows: Row[] = [
      { actorId: "sa-1", entryHash: "aaa", prevHash: null },
      { actorId: "sa-1", entryHash: "bbb", prevHash: "aaa" },
    ];
    const tx = {
      auditLog: {
        findFirst: async ({ where }: { where: Row }) =>
          rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) ?? null,
        create: async ({ data }: { data: Row }) => { rows.push({ ...data }); return data; },
      },
    };
    const svc = new AuditService();
    await as(ctx({}), () => svc.logInTx(tx as never, "walk", {}));
    expect(rows[2].prevHash).toBe("bbb");
  });
});

describe("adapter typed raw helpers (Run20)", () => {
  it("taxProfilePresent maps boolean (counter raw helper deleted R32-C, F-368)", async () => {
    const raw: RawTx = {
      $queryRawUnsafe: async (sql: string) =>
        sql.includes("app_tax_profile_present") ? [{ present: true }] : [{ present: false }],
      $executeRawUnsafe: async () => 0,
    };
    await expect(taxProfilePresent(raw, "tenant-a")).resolves.toBe(true);
  });
});
