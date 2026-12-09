// R29-C tests: admin/workflow wire validators. Money stays integer
// paise, null stays null, one bad row poisons a list, dashboard
// shapes never invent counts. Pure-logic proof only — NOT rendered
// proof.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  listOf, parseAdminDashboard, parseAdminOffboarding, parseWfChecklist,
  parseWfFinanceSummary, parseWfInvoice, parseWfMetric, parseWfPayment,
  parseWfProposal, parseWfTaxProfile,
} from "../src/lib/api/admin-workflows-contracts.ts";

test("invoice/finance validators keep paise exact, reject floats-as-strings", () => {
  const inv = parseWfInvoice({
    id: "i1", tenantId: "t1", number: "INV/2026-27/0001", status: "DRAFT",
    baseAmountPaise: 500000, totalPaise: 590000, currency: "INR",
    dueDate: "2026-12-31T00:00:00.000Z",
  });
  assert.equal(inv.totalPaise, 590000);
  assert.equal(parseWfInvoice({ ...inv, totalPaise: "590000" }), null);
  assert.equal(parseWfFinanceSummary({
    tenantId: "t1", revenueExGstPaise: 1, gstOnIssuedPaise: 2,
    cashReceivedPaise: 3, outstandingPaise: 4, overduePaise: 5,
    costPaise: 6,
  }), null); // marginPaise missing — never derived client-side
});

test("null money/tax fields stay null, never coerced", () => {
  const tax = parseWfTaxProfile({
    id: "x1", tenantId: "t1", legalName: "Acme", gstin: null,
    placeOfSupply: null, gstRateBps: 1800, isDefault: false,
  });
  assert.equal(tax.gstin, null);
  const proposal = parseWfProposal({
    id: "p1", leadId: "l1", title: "T", status: "DRAFT",
    amountPaise: null, currency: "INR",
  });
  assert.equal(proposal.amountPaise, null);
});

test("payment refundedPaise absent is unknown (-1), not zero", () => {
  const pay = parseWfPayment({
    id: "pay1", tenantId: "t1", invoiceId: "i1", provider: "bank",
    amountPaise: 100, status: "CAPTURED", currency: "INR",
  });
  assert.equal(pay.refundedPaise, -1);
});

test("checklist/metric/offboarding shapes validate strictly", () => {
  assert.equal(parseWfChecklist({
    tenantId: "t1", status: "ONBOARDING", readyForActive: false,
    missing: ["contacts"],
    items: [{ key: "contacts", satisfied: false, count: 0 }],
  }).missing[0], "contacts");
  assert.equal(parseWfChecklist({
    tenantId: "t1", status: "ONBOARDING", readyForActive: "no",
    missing: [], items: [],
  }), null);
  // Decimal metric value keeps server text exactly.
  assert.equal(parseWfMetric({
    id: "m1", tenantId: "t1", platform: "meta", metric: "reach",
    date: "2026-12-01T00:00:00.000Z", value: "1234.5000",
  }).value, "1234.5000");
  assert.equal(parseAdminOffboarding({
    userId: "u1", isActive: true, powerGrantsRevoked: 0,
    assignmentsEnded: 0, openHandoffsNeedingReassignment: 0,
  }), null);
});

test("dashboard parser never invents counts for note-only shapes", () => {
  const finance = parseAdminDashboard({
    dashboard: "FINANCE_OPS", note: "queue wiring pending",
  });
  assert.equal(finance.counts, undefined);
  const specialist = parseAdminDashboard({
    tasks: [{ id: "t1", title: "SEO audit", status: "TODO" }],
    overdue: [], inReview: [],
    counts: { total: 1, overdue: 0, inReview: 0, done: 0 },
  });
  assert.equal(specialist.counts.total, 1);
  assert.equal(parseAdminDashboard({ dashboard: "X" }), null);
});

test("one bad row poisons a list read", () => {
  const parse = listOf(parseWfProposal);
  assert.equal(parse([{
    id: "p1", leadId: "l1", title: "T", status: "DRAFT",
    amountPaise: null, currency: "INR",
  }, { id: "p2" }]), null);
});
