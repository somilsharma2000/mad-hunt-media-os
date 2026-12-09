// Run16 Fix Loop B2 — backend wiring: roster seed, home summary,
// AM assigned-money source, lazy Prisma client fail-closed.
// Local in-memory only; no DB, no live claim.
import { DomainService } from "../src/domain/domain.service";
import { seedDummyRepository, seedRosterRepository } from "../src/domain/repository";
import { getPrismaClient } from "../src/tenancy/tenant.prisma";

const sa = { userId: "sa-1" }, admin = { userId: "admin-1" }, am = { userId: "am-1" };

describe("roster seed (runtime default)", () => {
  it("9 evidenced clients, all SETUP_PENDING, zero money, no assignments invented", () => {
    const s = new DomainService(seedRosterRepository());
    const clients = s.listClients(sa);
    expect(clients).toHaveLength(9);
    expect(clients.every((c) => c.status === "SETUP_PENDING")).toBe(true);
    expect(clients.every((c) => c.retainerAmount === null)).toBe(true);
    expect(clients.map((c) => c.id)).toContain("skilluplemon");
    expect(s.listClients(am)).toEqual([]); // no assignment evidence invented
    expect(s.getClientMoney(sa, "skilluplemon")).toEqual(
      { clientId: "skilluplemon", retainerAmount: null, currency: "INR" });
  });
  it("home summary: setupPending 9, retainerTotal null (never zero total)", () => {
    const s = new DomainService(seedRosterRepository());
    expect(s.getHomeSummary(sa)).toMatchObject({
      rosterTotal: 9, setupPending: 9, active: 0,
      retainerTotal: null, currency: null, source: "LOCAL_ROSTER_SEED",
    });
    expect(s.getHomeSummary(admin).retainerTotal).toBeNull();
    expect(s.getHomeSummary(am)).toMatchObject({ rosterTotal: 0, retainerTotal: null });
  });
  it("default DomainService repo is the roster, not dummy retainers", () => {
    expect(new DomainService().listClients(sa)).toHaveLength(9);
  });
});

describe("AM assigned-money API source (dummy fixture)", () => {
  it("AM reads assigned client money; unassigned opaque; Admin denied", () => {
    const s = new DomainService(seedDummyRepository());
    expect(s.getClientMoney(am, "client-a").retainerAmount).toBe(100000);
    expect(() => s.getClientMoney(am, "client-b")).toThrow();
    expect(() => s.getClientMoney(admin, "client-a")).toThrow(/Super Admin \/ assigned AM/);
    // list/detail projection stays SA-only for AM
    expect("retainerAmount" in s.getClient(am, "client-a")).toBe(false);
    expect(s.getHomeSummary(am)).toMatchObject({ rosterTotal: 1, retainerTotal: 100000 });
    expect(s.getHomeSummary(admin).retainerTotal).toBeNull();
  });
});

describe("lazy Prisma client", () => {
  it("fails closed with named error when DATABASE_URL unset; refuses owner login", () => {
    const prev = process.env.DATABASE_URL;
    try {
      delete process.env.DATABASE_URL;
      expect(() => getPrismaClient()).toThrow(/DATABASE_NOT_CONFIGURED/);
      process.env.DATABASE_URL = "postgresql://postgres:x@127.0.0.1:5432/db";
      expect(() => getPrismaClient()).toThrow(/DATABASE_ROLE_FORBIDDEN/);
    } finally {
      if (prev === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prev;
    }
  });
});
