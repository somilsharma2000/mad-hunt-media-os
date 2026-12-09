// R27-C: craft CRUD / competitor / claims-gate / KPI template service +
// controller, fake-DB repository only. Production Prisma path is
// NOT-RUN here (stale generated client + no DB) and must fail closed —
// asserted below against PrismaCraftRepository with no DB configured.
import { CraftService, type CraftActor } from "../src/craft/craft.service";
import { CraftController } from "../src/craft/craft.controller";
import {
  PrismaCraftRepository, type CraftRepository, type CraftRow,
} from "../src/craft/craft-repository";
import { tenantContextStorage } from "../src/tenancy/tenant-context";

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

const T = "tenant-a", OTHER = "tenant-b";
const sa: CraftActor = { id: "sa-1", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null, isActive: true };
const admin: CraftActor = { id: "admin-1", role: "ADMIN", tenantId: null, accessibleTenantIds: null, isActive: true };
const am: CraftActor = { id: "am-1", role: "ACCOUNT_MANAGER", tenantId: null, accessibleTenantIds: [T], assignedTenantIds: [T], isActive: true };
const amBgOnly: CraftActor = { ...am, id: "am-bg", assignedTenantIds: [] }; // break-glass-conferred tenant
const seo: CraftActor = { id: "seo-1", role: "TEAM", tenantId: null, accessibleTenantIds: [T], specialistTypes: ["SEO"], isActive: true };
const designer: CraftActor = { ...seo, id: "des-1", specialistTypes: ["DESIGNER"] };
const client: CraftActor = { id: "cl-1", role: "CLIENT", tenantId: T, accessibleTenantIds: [T], contactType: "OWNER", isActive: true };
const FUTURE = new Date(Date.now() + 30 * 86400_000).toISOString();

const svc = () => new CraftService(new FakeRepo());

describe("craft CRUD + tenant isolation + own-craft law", () => {
  it("SEO specialist creates/reads/updates/archives own craft; other craft denied", async () => {
    const s = svc();
    const created = await s.createCraft(seo, T, "seo", "keyword-sets",
      { title: "Jaipur gym keywords", intent: "transactional", keywords: ["gym jaipur"] });
    expect(created).toMatchObject({ status: "DRAFT", ownerId: "seo-1", version: 1 });
    await expect(s.createCraft(seo, T, "ads", "ad-campaigns",
      { title: "x", platform: "META", objective: "leads" })).rejects.toThrow(/own craft/);
    await expect(s.listCraft(designer, T, "seo", "keyword-sets")).rejects.toThrow(/own craft/);
    const updated = await s.updateCraft(seo, T, "seo", "keyword-sets", created.id as string,
      { status: "ACTIVE", expectedVersion: 1 });
    expect(updated).toMatchObject({ status: "ACTIVE", version: 2 });
    await expect(s.updateCraft(seo, T, "seo", "keyword-sets", created.id as string,
      { title: "stale", expectedVersion: 1 })).rejects.toThrow(/stale version/);
    const archived = await s.archiveCraft(seo, T, "seo", "keyword-sets", created.id as string);
    expect(archived.status).toBe("ARCHIVED");
    await expect(s.updateCraft(seo, T, "seo", "keyword-sets", created.id as string,
      { status: "ACTIVE" })).rejects.toThrow(/not an allowed transition/);
  });

  it("cross-tenant access is opaque not_found; client sees ACTIVE only, no internals", async () => {
    const s = svc();
    const draft = await s.createCraft(am, T, "content", "calendar-items",
      { title: "Draft post", channel: "instagram", publishAt: FUTURE });
    const live = await s.createCraft(am, T, "content", "calendar-items",
      { title: "Live post", channel: "instagram", publishAt: FUTURE, status: "ACTIVE" });
    await expect(s.getCraft(am, OTHER, "content", "calendar-items", live.id as string))
      .rejects.toMatchObject({ code: "not_found" });
    await expect(s.getCraft(client, OTHER, "content", "calendar-items", live.id as string))
      .rejects.toMatchObject({ code: "not_found" });
    await expect(s.getCraft(client, T, "content", "calendar-items", draft.id as string))
      .rejects.toMatchObject({ code: "not_found" });
    const seen = await s.getCraft(client, T, "content", "calendar-items", live.id as string);
    expect(seen.title).toBe("Live post");
    expect(seen).not.toHaveProperty("ownerId");
    await expect(s.createCraft(client, T, "content", "calendar-items",
      { title: "x", channel: "ig", publishAt: FUTURE })).rejects.toThrow(/may not write/);
  });

  it("all 8 crafts have kinds; design/branding work via fake repo (prod SCHEMA_PENDING)", async () => {
    const s = svc();
    const cases: [CraftActor, string, string, Record<string, unknown>][] = [
      [seo, "seo", "keyword-sets", { title: "k", intent: "info" }],
      [designer, "design", "design-assets", { title: "Poster", format: "1080x1350" }],
      [am, "content", "podcast-episodes", { title: "Ep1", guestOrTopic: "Founder story" }],
      [am, "shoot", "shoots", { title: "Shoot", scheduledAt: FUTURE, location: "Studio" }],
      [sa, "ads", "ad-campaigns", { title: "Camp", platform: "META", objective: "leads" }],
      [am, "website", "page-tasks", { title: "Landing", url: "https://example.com", purpose: "convert" }],
      [am, "branding", "brand-assets", { title: "Logo", assetKind: "logo", assetVersion: "v2" }],
      [am, "support", "whatsapp-template-slots",
        { title: "Reminder", templateName: "reminder_1", category: "UTILITY", language: "en" }],
    ];
    for (const [actor, craft, kind, body] of cases) {
      const row = await s.createCraft(actor, T, craft, kind, body);
      expect(row.tenantId).toBe(T);
      expect((await s.listCraft(actor, T, craft, kind)).items).toHaveLength(1);
    }
    await expect(s.createCraft(am, T, "seo", "keyword-sets",
      { title: "x", intent: "y", hacker: true })).rejects.toThrow(/unknown field/);
    await expect(s.createCraft(am, T, "seo", "keyword-sets",
      { title: "call 98765 43210", intent: "y" })).rejects.toThrow(/identifiable|phone/);
  });

  it("budget is money: Admin/Team stripped+denied, break-glass AM denied, assigned AM + SA allowed", async () => {
    const s = svc();
    const camp = await s.createCraft(sa, T, "ads", "ad-campaigns",
      { title: "Camp", platform: "GOOGLE", objective: "leads", dailyBudgetPaise: 50000 });
    expect(camp.dailyBudgetPaise).toBe(50000);
    expect(await s.getCraft(admin, T, "ads", "ad-campaigns", camp.id as string))
      .not.toHaveProperty("dailyBudgetPaise");
    expect(await s.getCraft(am, T, "ads", "ad-campaigns", camp.id as string))
      .toMatchObject({ dailyBudgetPaise: 50000 });
    expect(await s.getCraft(amBgOnly, T, "ads", "ad-campaigns", camp.id as string))
      .not.toHaveProperty("dailyBudgetPaise");
    await expect(s.updateCraft(admin, T, "ads", "ad-campaigns", camp.id as string,
      { dailyBudgetPaise: 1 })).rejects.toThrow(/never confer money/);
    await expect(s.updateCraft(amBgOnly, T, "ads", "ad-campaigns", camp.id as string,
      { dailyBudgetPaise: 1 })).rejects.toThrow(/never confer money/);
    // Break-glass AM can still do scoped work (non-money edit).
    expect((await s.updateCraft(amBgOnly, T, "ads", "ad-campaigns", camp.id as string,
      { title: "Renamed in incident" })).title).toBe("Renamed in incident");
  });

  it("shoot consent + WhatsApp provider gates block ACTIVE", async () => {
    const s = svc();
    const shoot = await s.createCraft(am, T, "shoot", "shoots",
      { title: "Shoot", scheduledAt: FUTURE, location: "Gym" });
    await expect(s.updateCraft(am, T, "shoot", "shoots", shoot.id as string, { status: "ACTIVE" }))
      .rejects.toThrow(/consent/);
    const slot = await s.createCraft(am, T, "support", "whatsapp-template-slots",
      { title: "R", templateName: "r1", category: "UTILITY", language: "en" });
    await expect(s.updateCraft(am, T, "support", "whatsapp-template-slots", slot.id as string,
      { status: "ACTIVE" })).rejects.toThrow(/provider approval/);
    await expect(s.updateCraft(am, T, "support", "whatsapp-template-slots", slot.id as string,
      { providerStatus: "APPROVED" })).rejects.toThrow(/Super Admin only/);
    await s.updateCraft(sa, T, "support", "whatsapp-template-slots", slot.id as string,
      { providerStatus: "APPROVED" });
    expect((await s.updateCraft(am, T, "support", "whatsapp-template-slots", slot.id as string,
      { status: "ACTIVE" })).status).toBe("ACTIVE");
  });
});

describe("competitor CRUD (manual dated source only)", () => {
  it("manual observation passes; scraped/estimated/future rejected; client projection strips internals", async () => {
    const s = svc();
    const comp = await s.createCompetitor(am, T,
      { name: "Rival Gym", internalNotes: "secret strategy", clientVisible: true });
    const obs = await s.addObservation(am, T, comp.id as string, {
      source: "MANUAL_PUBLIC_PAGE", sourceLabel: "their pricing page",
      observedAt: new Date().toISOString(), summary: "Plan listed", pricePaise: 99900,
      clientVisible: true,
    });
    expect(obs.observedById).toBe("am-1");
    await expect(s.addObservation(am, T, comp.id as string, {
      source: "SCRAPED", sourceLabel: "bot", observedAt: new Date().toISOString(), summary: "x",
    })).rejects.toThrow(/manual/);
    await expect(s.addObservation(am, T, comp.id as string, {
      source: "MANUAL_OTHER", sourceLabel: "x", observedAt: new Date().toISOString(),
      summary: "x", estimatedTraffic: 1000,
    })).rejects.toThrow(/forbidden/);
    await expect(s.addObservation(am, T, comp.id as string, {
      source: "MANUAL_OTHER", sourceLabel: "x", observedAt: FUTURE, summary: "x",
    })).rejects.toThrow(/future/);
    const projected = await s.getCompetitor(client, T, comp.id as string) as
      { observations: { label: string }[] };
    expect(JSON.stringify(projected)).not.toMatch(/secret|am-1/);
    expect(projected.observations[0].label).toMatch(/Manual observation.*not measured or scraped/);
    await expect(s.deleteCompetitor(am, T, comp.id as string)).rejects.toThrow(/Super Admin only/);
    expect(await s.deleteCompetitor(sa, T, comp.id as string)).toMatchObject({ deleted: true });
    await expect(s.getCompetitor(sa, T, comp.id as string)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("claims/compliance gate enforcement", () => {
  const claimBody = {
    claimType: "TRANSFORMATION", claimText: "Members lose weight with coaching",
    evidenceUrl: "https://example.com/study", disclaimer: "Results vary.",
    expiresAt: FUTURE, ownerId: "owner-1",
  };
  it("approve requires second reviewer != maker/owner + full gate; calendar ACTIVE blocked until approved", async () => {
    const s = svc();
    const maker: CraftActor = { ...am, id: "maker-1" };
    const claim = await s.createClaim(maker, T, claimBody);
    const item = await s.createCraft(am, T, "content", "calendar-items",
      { title: "Ad", channel: "instagram", publishAt: FUTURE, claimId: claim.id });
    await expect(s.updateCraft(am, T, "content", "calendar-items", item.id as string,
      { status: "ACTIVE" })).rejects.toThrow(/CLAIM|claim is DRAFT/);
    await s.submitClaim(maker, T, claim.id as string);
    await expect(s.approveClaim(maker, T, claim.id as string)).rejects.toThrow(/second reviewer/);
    const approved = await s.approveClaim(admin, T, claim.id as string);
    expect(approved).toMatchObject({ status: "APPROVED", secondReviewerId: "admin-1" });
    expect((await s.updateCraft(am, T, "content", "calendar-items", item.id as string,
      { status: "ACTIVE" })).status).toBe("ACTIVE");
    // Approved claim immutable + undeletable; client sees approved only.
    await expect(s.updateClaim(maker, T, claim.id as string, { claimText: "new" }))
      .rejects.toThrow(/immutable/);
    await expect(s.deleteClaim(sa, T, claim.id as string)).rejects.toThrow(/compliance record/);
    expect((await s.listClaims(client, T)).items).toHaveLength(1);
  });
  it("missing evidence/disclaimer blocks approval with named problems", async () => {
    const s = svc();
    const claim = await s.createClaim(am, T, {
      claimType: "TREATMENT", claimText: "Laser cures scars", expiresAt: FUTURE,
    });
    await s.submitClaim(am, T, claim.id as string);
    await expect(s.approveClaim(sa, T, claim.id as string)).rejects.toThrow(/evidence.*disclaimer|disclaimer/);
  });
});

describe("niche KPI template read/apply", () => {
  it("reads templates; apply validates source/lag labels and binds via repo", async () => {
    const s = svc();
    expect(s.listKpiTemplates(am, T).items.map((i) => i.niche)).toContain("GYM_FITNESS");
    expect(s.getKpiTemplate(client, T, "ECOMMERCE").slots.map((x) => x.slot)).toContain("roas");
    await expect(s.applyKpiTemplate(am, T, { niche: "ECOMMERCE", entries: [
      { slot: "revenue", sourceKind: "ADS_PLATFORM", sourceLabel: "Meta reported" },
    ] })).rejects.toThrow(/required source/);
    await expect(s.applyKpiTemplate(am, T, { niche: "COACHING_EDUCATION", entries: [
      { slot: "admissions", sourceKind: "CLIENT_REPORTED_AGGREGATE", sourceLabel: "Client-reported" },
    ] })).rejects.toThrow(/cohort/);
    const applied = await s.applyKpiTemplate(am, T, { niche: "GYM_FITNESS", entries: [
      { slot: "trial_bookings", sourceKind: "FORM_AGGREGATE", sourceLabel: "Lead forms" },
      { slot: "memberships_sold", sourceKind: "CLIENT_REPORTED_AGGREGATE",
        sourceLabel: "Client-reported aggregate", cohortLabel: "Nov trials" },
    ] });
    expect(applied.niche).toBe("GYM_FITNESS");
    expect((await s.listAppliedKpiTemplates(am, T)).items).toHaveLength(1);
    await expect(s.applyKpiTemplate(client, T, { niche: "GYM_FITNESS", entries: [
      { slot: "trial_bookings", sourceKind: "FORM_AGGREGATE", sourceLabel: "x" },
    ] })).rejects.toThrow(/Super Admin \/ Admin \/ assigned AM/);
  });
});

describe("production repository fails closed (NOT-RUN: stale client / schema pending)", () => {
  it("design/branding/KPI binding = SCHEMA_PENDING 503, never fake persistence", async () => {
    const repo = new PrismaCraftRepository();
    await expect(repo.list("design-assets", T, 10, 0))
      .rejects.toMatchObject({ code: "unavailable", reason: "SCHEMA_PENDING" });
    await expect(repo.list("kpi-template-bindings", T, 10, 0))
      .rejects.toMatchObject({ code: "unavailable", reason: "SCHEMA_PENDING" });
  });
});

describe("controller wiring (actor from tenant context only)", () => {
  it("routes through service; preview mutation refused; DTO body checked", async () => {
    const controller = new CraftController(svc());
    const ctx = {
      userId: "seo-1", keycloakId: "kc-1", role: "TEAM" as const, tenantId: null,
      accessibleTenantIds: [T], isActive: true, specialistType: "SEO",
    };
    const created = await tenantContextStorage.run(ctx, () =>
      controller.createCraft(T, "seo", "keyword-sets", { title: "k", intent: "info" }));
    expect(created).toMatchObject({ ownerId: "seo-1", status: "DRAFT" });
    await expect(tenantContextStorage.run({ ...ctx, isPreview: true,
      previewExpiresAt: new Date(Date.now() + 60000) }, () =>
      controller.createCraft(T, "seo", "keyword-sets", { title: "k", intent: "info" })))
      .rejects.toMatchObject({ status: 403 });
    await expect(tenantContextStorage.run(ctx, () =>
      controller.createCraft(T, "seo", "keyword-sets", "nope")))
      .rejects.toMatchObject({ status: 400 });
  });
});
