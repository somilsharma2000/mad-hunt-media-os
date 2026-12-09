// R28-B: duplicate/dead route retirement + retainer catch-up scan.
// Retired HTTP surfaces must stay gone (canonical owners named in the
// controller comments); the scan plans only and creates nothing.
import { SpecialistsController } from "../src/specialists/specialists.controller";
import { AuthController } from "../src/auth/auth.controller";
import { DomainController } from "../src/domain/domain.controller";
import { DbWorkflowController } from "../src/domain/db-workflow.controller";
import { PureLogicService } from "../src/wiring/pure-logic.service";
import { WiringJobs } from "../src/wiring/wiring-jobs";
import type { WiringDataPort } from "../src/wiring/wiring-data";

const NOW = new Date("2026-12-09T04:30:00Z");
const proto = (c: unknown) => c as Record<string, unknown>;

describe("R28-B retired duplicate routes", () => {
  it("/powers aliases gone; canonical /power-grants handlers remain", () => {
    expect(proto(SpecialistsController.prototype).listPowers).toBeUndefined();
    expect(proto(SpecialistsController.prototype).grantPower).toBeUndefined();
    expect(proto(SpecialistsController.prototype).revokePower).toBeUndefined();
    expect(typeof proto(AuthController.prototype).listPowerGrants).toBe("function");
    expect(typeof proto(AuthController.prototype).grantPower).toBe("function");
    expect(typeof proto(AuthController.prototype).revokePower).toBe("function");
  });
  it("domain grant writes + domain user creation gone; grants read stays", () => {
    expect(proto(DomainController.prototype).grant).toBeUndefined();
    expect(proto(DomainController.prototype).revokeGrant).toBeUndefined();
    expect(proto(DomainController.prototype).createUser).toBeUndefined();
    expect(typeof proto(DomainController.prototype).listGrants).toBe("function");
    expect(typeof proto(DomainController.prototype).listUsers).toBe("function");
  });
  it("invoice /send (fake SENT flip) gone; honest delivery slot stays", () => {
    expect(proto(DbWorkflowController.prototype).send).toBeUndefined();
    expect(typeof proto(DbWorkflowController.prototype).invoiceDelivery).toBe("function");
    expect(typeof proto(DbWorkflowController.prototype).invoicePdf).toBe("function");
    expect(typeof proto(DbWorkflowController.prototype).invoicePaymentLink).toBe("function");
  });
});

const fakeData = (over: Partial<WiringDataPort> = {}): WiringDataPort => ({
  recordedPayments: async () => [],
  retainer: async () => null,
  activeRetainers: async () => [
    { retainer: { id: "r1", tenantId: "t1", amountPaise: 100000, billingCycle: "MONTHLY",
        status: "ACTIVE", startDate: "2026-10-01T00:00:00Z",
        nextInvoiceAt: "2026-10-01T00:00:00Z", endDate: null },
      invoices: [{ retainerId: "r1", periodKey: "r1:2026-10-01", status: "SENT",
        totalPaise: 100000, dueDate: "2026-10-01T00:00:00Z" }] },
    { retainer: { id: "r2", tenantId: "t2", amountPaise: 50000, billingCycle: "MONTHLY",
        status: "ACTIVE", startDate: "2026-12-01T00:00:00Z",
        nextInvoiceAt: "2027-01-01T00:00:00Z", endDate: null },
      invoices: [] },
  ],
  costs: async () => [],
  dunningInvoices: async () => [],
  recipient: async () => null,
  competitors: async () => [],
  createCompetitorObservation: async () => null,
  claims: async () => [],
  claim: async () => null,
  createClaim: async () => ({ id: "c1", status: "DRAFT" }),
  userExists: async () => false,
  connections: async () => [],
  latestReconciliationRun: async () => null,
  ...over,
});
const svc = (over: Partial<WiringDataPort> = {}) =>
  new PureLogicService({ data: fakeData(over), now: () => NOW });

describe("R28-B retainer catch-up scan", () => {
  it("plans missed periods only, creates zero invoices", async () => {
    const r = await svc().retainerCatchUpScan();
    expect(r.state).toBe("RAN");
    expect(r.retainersScanned).toBe(2);
    expect(r.invoicesCreated).toBe(0);
    expect(r.plans.map((p) => p.periodKey)).toEqual(["r1:2026-11-01", "r1:2026-12-01"]);
    expect(r.plans[0].idempotencyKey).toBe("retainer-invoice:r1:2026-11-01");
  });
  it("DB unreadable => NOT_CONNECTED, nothing planned/created", async () => {
    const r = await svc({
      activeRetainers: async () => { throw new Error("DATABASE_NOT_CONFIGURED"); },
    }).retainerCatchUpScan();
    expect(r).toMatchObject({ state: "NOT_CONNECTED", retainersScanned: 0,
      plans: [], invoicesCreated: 0 });
  });
  it("cron adapter runs without throwing and creates nothing", async () => {
    const out = await new WiringJobs(svc()).retainerCatchUpDaily();
    expect(out).toBeUndefined();
  });
});
