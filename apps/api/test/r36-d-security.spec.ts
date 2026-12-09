// R36-D security/data-mix audit fixes:
//  1. Break-glass must never confer AM money/report-staff: when
//     assignedTenantIds was never supplied, inAssignedScope fails
//     closed instead of trusting the merged accessible list.
//  2. Calendar item claimId must be same-tenant in EVERY status.
//  3. Import/vault routes sit in the sensitive rate-limit bucket.
import { decideAuthz, inAssignedScope, type CanonicalActor } from "../src/domain/authz";
import { CraftService, type CraftActor } from "../src/craft/craft.service";
import type { CraftRepository, CraftRow } from "../src/craft/craft-repository";
import { classifyRoute } from "../src/security/http-hardening";

const T = "tenant-a";
const amMergedOnly: CanonicalActor = {
  id: "am-1", role: "ACCOUNT_MANAGER", tenantId: null,
  accessibleTenantIds: [T], isActive: true, // assignedTenantIds absent
};
const amAssigned: CanonicalActor = { ...amMergedOnly, assignedTenantIds: [T] };
const amBreakGlassOnly: CanonicalActor = {
  ...amMergedOnly, accessibleTenantIds: [T], assignedTenantIds: [],
};

describe("R36-D break-glass money fail-closed", () => {
  it("AM without assignedTenantIds gets no money/report-staff", () => {
    expect(inAssignedScope(amMergedOnly, T)).toBe(false);
    expect(decideAuthz(amMergedOnly, "money:read", T).allow).toBe(false);
    expect(decideAuthz(amMergedOnly, "report:staff", T).allow).toBe(false);
  });
  it("assigned AM keeps money; break-glass-only AM does not", () => {
    expect(decideAuthz(amAssigned, "money:read", T).allow).toBe(true);
    expect(decideAuthz(amBreakGlassOnly, "money:read", T).allow).toBe(false);
  });
  it("SA and client-billing money unaffected by absent list", () => {
    const sa: CanonicalActor = {
      id: "sa-1", role: "SUPER_ADMIN", tenantId: null,
      accessibleTenantIds: null, isActive: true,
    };
    const client: CanonicalActor = {
      id: "cl-1", role: "CLIENT", tenantId: T,
      accessibleTenantIds: [T], contactType: "BILLING", isActive: true,
    };
    expect(decideAuthz(sa, "money:read", T).allow).toBe(true);
    expect(decideAuthz(client, "money:read", T).allow).toBe(true);
    expect(decideAuthz(client, "money:read", "tenant-b").allow).toBe(false);
  });
});

class FakeRepo implements CraftRepository {
  store = new Map<string, CraftRow[]>();
  private rows(kind: string): CraftRow[] {
    if (!this.store.has(kind)) this.store.set(kind, []);
    return this.store.get(kind)!;
  }
  async list(kind: string, tenantId: string, limit: number, offset: number) {
    return this.rows(kind).filter((r) => r.tenantId === tenantId)
      .slice(offset, offset + limit).map((r) => ({ ...r }));
  }
  async get(kind: string, tenantId: string, id: string) {
    const row = this.rows(kind).find((r) => r.id === id && r.tenantId === tenantId);
    return row ? { ...row } : null;
  }
  async create(kind: string, row: CraftRow) { this.rows(kind).push({ ...row }); return { ...row }; }
  async update(kind: string, tenantId: string, id: string,
    patch: Record<string, unknown>, expectedVersion: number) {
    const row = this.rows(kind).find((r) => r.id === id && r.tenantId === tenantId);
    if (!row || row.version !== expectedVersion) throw new Error("VERSION conflict (fake)");
    Object.assign(row, patch, { version: expectedVersion + 1, updatedAt: new Date() });
    return { ...row };
  }
  async remove(kind: string, tenantId: string, id: string) {
    this.store.set(kind, this.rows(kind).filter((r) => !(r.id === id && r.tenantId === tenantId)));
  }
}

describe("R36-D calendar claim link tenant pin", () => {
  const am: CraftActor = {
    id: "am-1", role: "ACCOUNT_MANAGER", tenantId: null,
    accessibleTenantIds: [T], assignedTenantIds: [T], isActive: true,
  };
  const FUTURE = new Date(Date.now() + 30 * 86400_000).toISOString();
  it("DRAFT calendar item cannot link another tenant's claim", async () => {
    const repo = new FakeRepo();
    await repo.create("claims", {
      id: "claim-b", tenantId: "tenant-b", status: "APPROVED", version: 1,
    });
    const s = new CraftService(repo);
    await expect(s.createCraft(am, T, "content", "calendar-items", {
      title: "Post", channel: "instagram", publishAt: FUTURE, claimId: "claim-b",
    })).rejects.toMatchObject({ code: "not_found" });
    // Same-tenant claim links fine in DRAFT.
    await repo.create("claims", {
      id: "claim-a", tenantId: T, status: "DRAFT", version: 1,
    });
    const ok = await s.createCraft(am, T, "content", "calendar-items", {
      title: "Post", channel: "instagram", publishAt: FUTURE, claimId: "claim-a",
    });
    expect(ok.claimId).toBe("claim-a");
  });
});

describe("R36-D sensitive rate-limit bucket", () => {
  it("import + vault are sensitive, ordinary reads stay general", () => {
    expect(classifyRoute("POST", "/api/import/clients/commit")).toBe("sensitive");
    expect(classifyRoute("POST", "/api/vault/documents/x/access")).toBe("sensitive");
    expect(classifyRoute("GET", "/api/domain/clients")).toBe("general");
  });
});
