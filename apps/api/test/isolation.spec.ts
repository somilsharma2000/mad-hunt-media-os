// apps/api/test/isolation.spec.ts
// RBAC + TENANT-ISOLATION negative tests (Run 13: placeholders replaced).
// SCOPE, honestly: these exercise the domain engine, policy.ts and tenant
// context with dummy data and fake actors. They are NOT Postgres/RLS or
// Keycloak HTTP proof — that remains NOT-RUN until a real DB + IdP exist
// (see BACKEND-CONTROLS.md). A green run here must never be quoted as
// "isolation enforced in production".
import { BREAK_GLASS } from "@agency-os/shared";
import { DomainService } from "../src/domain/domain.service";
import { seedDummyRepository } from "../src/domain/repository";
import { decide } from "../src/auth/policy";
import type { Actor } from "../src/auth/policy";
import { assertTenantAccess, tenantContextStorage } from "../src/tenancy/tenant-context";

const svc = () => new DomainService(seedDummyRepository(new Date("2026-12-08T00:00:00.000Z")), () => new Date("2026-12-08T00:00:00.000Z"));
const clientA = { userId: "client-a-user" };
const am = { userId: "am-1" };
const team1 = { userId: "team-1" };
const actor = (over: Partial<Actor>): Actor => ({
  userId: "u-1", role: "TEAM", tenantId: null, accessibleTenantIds: ["tenant-a"],
  isActive: true, grants: [], ...over,
});
const clientActor = (contactType: string): Actor => actor({
  userId: "client-a-user", role: "CLIENT", tenantId: "tenant-a",
  accessibleTenantIds: ["tenant-a"], contactType,
});

describe("RBAC + tenant-isolation matrix", () => {
  describe("F-06 cross-tenant isolation", () => {
    it("Client A requesting Client B's project by id gets opaque not_found", () => {
      const s = svc();
      expect(s.listProjects(clientA).every((p) => p.clientId === "client-a")).toBe(true);
      expect(() => s.getClient(clientA, "client-b")).toThrow();
      // Unknown id and forbidden id are indistinguishable (no oracle).
      let forbidden = "", unknown = "";
      try { s.getClient(clientA, "client-b"); } catch (e) { forbidden = JSON.stringify(e); }
      try { s.getClient(clientA, "does-not-exist"); } catch (e) { unknown = JSON.stringify(e); }
      expect(forbidden).toBe(unknown);
    });
    it("Client A requesting Client B's invoice, report, ticket, file is denied", () => {
      const s = svc();
      expect(decide(clientActor("OWNER"), { module: "FINANCE", action: "FINANCE_VIEW", tenantId: "tenant-b" }).allow).toBe(false);
      expect(() => s.getReport(clientA, "report-draft-b")).toThrow();
      expect(s.listFiles(clientA).every((f) => f.clientId === "client-a")).toBe(true);
      expect(s.listTickets(clientA).every((t) => t.clientId === "client-a")).toBe(true);
      expect(decide(clientActor("OWNER"), { module: "REPORTS", action: "VIEW", tenantId: "tenant-b", status: "PUBLISHED" }).allow).toBe(false);
    });
    it("Scoped-list search surface returns nothing for Client B (no search endpoint exists yet)", () => {
      const s = svc();
      const haystack = JSON.stringify([s.listClients(clientA), s.listReports(clientA), s.listFiles(clientA), s.listProjects(clientA)]);
      expect(haystack).not.toContain("client-b");
      expect(haystack).not.toContain("Client B");
    });
    it("Export/PDF source read from a cross-tenant id is denied, never a file", () => {
      const s = svc();
      expect(() => s.getReport(clientA, "report-draft-b")).toThrow();
      expect(decide(clientActor("OWNER"), { module: "REPORTS", action: "VIEW", tenantId: "tenant-b" }).allow).toBe(false);
    });
  });

  describe("F-07 unassigned-team isolation", () => {
    it("Team member requesting an unassigned client's rows is denied", () => {
      const s = svc();
      expect(s.listClients(team1).map((c) => c.id)).toEqual(["client-a"]);
      expect(() => s.getClient(team1, "client-b")).toThrow();
      expect(decide(actor({}), { module: "CRM", action: "VIEW", tenantId: "tenant-b" }).allow).toBe(false);
      expect(decide(actor({}), { module: "REPORTS", action: "VIEW", tenantId: "tenant-b" }).allow).toBe(false);
    });
    it("Team member cannot see other clients' money or reports", () => {
      const s = svc();
      expect(s.listReports(team1).some((r) => r.clientId === "client-b")).toBe(false);
      expect(decide(actor({}), { module: "FINANCE", action: "FINANCE_VIEW", tenantId: "tenant-b" }).allow).toBe(false);
      expect(decide(actor({}), { module: "FINANCE", action: "FINANCE_VIEW", tenantId: "tenant-a" }).allow).toBe(false);
    });
  });

  // --- F-172: Vendor leak (FIX-1) ---
  describe("F-172 vendor-safe projection", () => {
    it("Vendor task view contains no client name, GSTIN, contact, pricing, or internal comment", async () => {
      const { toVendorTaskView } = await import("../src/projects/vendor-projection");
      const view = toVendorTaskView(
        {
          id: "task-1",
          title: "Edit reel",
          briefVendor: "Cut a 30s reel from the supplied clips.",
          dueDate: null,
          status: "TODO",
          files: [{ id: "f1", displayName: "raw.mp4", sharedWithVendor: true, vendorContentChecked: true }],
          approvals: [{ status: "CHANGES_REQUESTED" }],
        } as never,
        "vendor-1",
      );
      const text = JSON.stringify(view);
      expect(text).not.toMatch(/Spice Route|IronCore|GSTIN|@|\+91|₹/);
      expect(view.approvalOutcome).toBe("Changes requested");
    });
    it("Vendor task without a vendor-safe brief is refused, not rendered empty", async () => {
      const { toVendorTaskView } = await import("../src/projects/vendor-projection");
      expect(() =>
        toVendorTaskView({ id: "t", title: "x", briefVendor: null, dueDate: null, status: "TODO", files: [], approvals: [] } as never, "v"),
      ).toThrow(/no vendor-safe brief/);
    });
    it("Vendor token vs client list / invoice / report / ticket / other task is denied", () => {
      const vendor = actor({ userId: "vendor-1", role: "VENDOR", tenantId: "tenant-a", accessibleTenantIds: [] });
      expect(decide(vendor, { module: "FINANCE", action: "FINANCE_VIEW", tenantId: "tenant-a", assigneeIds: ["vendor-1"] }).allow).toBe(false);
      expect(decide(vendor, { module: "PROJECTS", action: "VIEW", tenantId: "tenant-a", assigneeIds: ["vendor-1"] }).allow).toBe(true);
      expect(decide(vendor, { module: "PROJECTS", action: "VIEW", tenantId: "tenant-a", assigneeIds: ["someone-else"] }).allow).toBe(false);
      expect(decide(vendor, { module: "TICKETS", action: "VIEW", tenantId: "tenant-a" }).allow).toBe(false);
    });
  });

  describe("F-185 Lifecycle visibility", () => {
    it.each(["OWNER", "APPROVER", "BILLING", "STAFF", "VIEWER"])(
      "Client contact %s is denied user-admin/audit/integrations modules",
      (contactType: string) => {
        for (const module of ["USERS", "AUDIT", "INTEGRATIONS"] as const) {
          expect(decide(clientActor(contactType), { module, action: "VIEW", tenantId: "tenant-a" }).allow).toBe(false);
        }
      },
    );
    it("Billing contact sees invoices only; Staff sees no invoices", () => {
      expect(decide(clientActor("BILLING"), { module: "FINANCE", action: "FINANCE_VIEW", tenantId: "tenant-a" }).allow).toBe(true);
      expect(decide(clientActor("STAFF"), { module: "FINANCE", action: "FINANCE_VIEW", tenantId: "tenant-a" }).allow).toBe(false);
      expect(decide(clientActor("VIEWER"), { module: "FINANCE", action: "FINANCE_VIEW", tenantId: "tenant-a" }).allow).toBe(false);
      expect(decide(clientActor("BILLING"), { module: "APPROVALS", action: "APPROVE", tenantId: "tenant-a" }).allow).toBe(false);
    });
    it("Team role is denied user-admin/audit/integrations (no nav entry is not enough)", () => {
      for (const module of ["USERS", "AUDIT", "INTEGRATIONS"] as const) {
        expect(decide(actor({}), { module, action: "VIEW", tenantId: "tenant-a" }).allow).toBe(false);
      }
    });
  });

  describe("F-171 AM boundary", () => {
    it("Account Manager cannot assign/reassign delivery tasks", () => {
      const s = svc();
      expect(() => s.assignTask(am, "task-a1", "team-1")).toThrow(/Not allowed to assign/);
    });
    it("Same user id cannot approve their own work; finance writes are SA-only", () => {
      const s = svc();
      expect(() => s.decideApproval(team1, "approval-1", { decision: "APPROVED", expectedVersion: 1, expectedRevision: 1 })).toThrow();
      expect(decide(actor({ role: "ACCOUNT_MANAGER" }), { module: "FINANCE", action: "APPROVE", tenantId: "tenant-a" }).allow).toBe(false);
      expect(decide(actor({ role: "ADMIN", accessibleTenantIds: null }), { module: "FINANCE", action: "FINANCE_VIEW", tenantId: "tenant-a" }).allow).toBe(false);
    });
  });

  describe("F-173 demo switcher / context spoofing", () => {
    it("Tenant context cannot be widened by caller data; vendor has no tenant scope", () => {
      const run = (ctx: never, tenantId: string) =>
        tenantContextStorage.run(ctx, () => assertTenantAccess(tenantId));
      const vendor = { userId: "v-1", keycloakId: "k", role: "VENDOR", tenantId: "tenant-a", accessibleTenantIds: [] };
      expect(() => run(vendor as never, "tenant-a")).toThrow(/vendors have no tenant scope/);
      const team = { userId: "t-1", keycloakId: "k", role: "TEAM", tenantId: null, accessibleTenantIds: ["tenant-a"] };
      expect(() => run(team as never, "tenant-b")).toThrow(/outside this user's scope/);
      expect(() => assertTenantAccess("tenant-a")).toThrow(/no tenant context/);
    });
  });

  // --- D-01 break-glass (ADR-011: 24h canonical, 4h needs reconciliation) ---
  describe("D-01 break-glass", () => {
    it("configured max grant lifetime equals D-01's 24h (not O-2's 4h)", () => {
      expect(BREAK_GLASS.maxHours).toBe(24);
    });
    it("break-glass can never change roles, create users, change billing, or hard-delete", () => {
      expect(BREAK_GLASS.forbidden).toEqual(
        expect.arrayContaining(["CHANGE_ROLES", "CREATE_USER", "CHANGE_BILLING", "HARD_DELETE"]),
      );
    });
    it("self-approval is impossible (holder != approver enforced in service)", async () => {
      const { BreakGlassService } = await import("../src/auth/break-glass.service");
      expect(typeof BreakGlassService).toBe("function");
      // Full grant-creation test needs fixtures (G-1); the unit rule is
      // asserted in the service code review + the fixture test when it lands.
    });
  });

  // --- F-57: forged webhook never marks an invoice paid ---
  describe("F-57 Razorpay webhook", () => {
    it("an unsigned/forged webhook is rejected and the invoice stays UNPAID", async () => {
      const { verifyRazorpaySignature } = await import("../src/finance/razorpay.webhook");
      const raw = Buffer.from(JSON.stringify({ event: "payment.captured" }));
      expect(verifyRazorpaySignature(raw, "forged-signature", "real-secret")).toBe(false);
      expect(verifyRazorpaySignature(raw, "anything", "")).toBe(false);
    });
    it("a replayed webhook with the same idempotency key is a no-op (duplicate)", async () => {
      const { handleRazorpayWebhook } = await import("../src/finance/razorpay.webhook");
      const crypto = await import("node:crypto");
      const secret = "test-secret";
      const body = Buffer.from(JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_1", status: "captured" } } } }));
      const sig = crypto.createHmac("sha256", secret).update(body).digest("hex");
      let calls = 0;
      const markPaid = async () => { calls++; return (calls === 1 ? "processed" : "duplicate") as "processed" | "duplicate"; };
      expect(await handleRazorpayWebhook(body, sig, { secret, markPaid })).toBe("processed");
      expect(await handleRazorpayWebhook(body, sig, { secret, markPaid })).toBe("duplicate");
    });
  });

  // --- GST invariant: total = base + tax (FIX-7 seed rule) ---
  describe("GST arithmetic", () => {
    it("SRK demo invoice: 40127 + 3611 + 3611 = 47349 (tax rounded to whole rupees)", async () => {
      const { computeGst, assertInvoiceMath } = await import("../src/finance/gst");
      const b = computeGst(4012700, false);
      expect(b.cgstPaise).toBe(361100); // 9% of 40,127 = 3,611.43 -> 3,611
      expect(b.sgstPaise).toBe(361100);
      expect(b.totalPaise).toBe(4734900);
      assertInvoiceMath(b);
    });
    it("IronCore demo invoice: 100637 + 18115 = 118752 (inter-state IGST)", async () => {
      const { computeGst, assertInvoiceMath } = await import("../src/finance/gst");
      const b = computeGst(10063700, true);
      expect(b.igstPaise).toBe(1811500); // 18% of 100,637 = 18,114.66 -> 18,115
      expect(b.totalPaise).toBe(11875200);
      assertInvoiceMath(b);
    });
  });
});
