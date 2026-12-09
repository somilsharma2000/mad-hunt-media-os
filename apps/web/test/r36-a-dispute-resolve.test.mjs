// R36-A regressions: dispute-resolve + credit-note web callers
// (R35-D C-04 API). Parser honesty (integer paise, base+tax=total,
// tenant/invoice mixing poisons the read), exact deep link, literal
// callers, evidence-before-decision block, disabled-with-reason,
// route accounting entries removed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  disputeDeepLink, parseWfCreditNote, parseWfCreditNotes,
  parseWfDisputeResolution,
} from "../src/lib/api/admin-workflows-contracts.ts";

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const callers = src("lib/api/admin-workflows.ts");
const panel = src("components/operations/AdminWorkflowPanel.tsx");
const accounting = JSON.parse(readFileSync(
  new URL("../../../scripts/r26-route-accounting.json", import.meta.url), "utf8"));

const note = {
  id: "cn1", tenantId: "t1", invoiceId: "inv1", number: "CN/26-27/0001",
  basePaise: 84746, taxPaise: 15254, totalPaise: 100000,
  reason: "service not delivered", status: "ISSUED",
  issuedAt: "2026-12-09T00:00:00.000Z", version: 1,
};
const invoice = {
  id: "inv1", tenantId: "t1", number: "INV/26-27/0001", status: "SENT",
  baseAmountPaise: 100000, totalPaise: 118000, currency: "INR",
  dueDate: "2026-12-31T00:00:00.000Z",
};

test("credit note parser: strict paise, split, status", () => {
  assert.equal(parseWfCreditNote(note).totalPaise, 100000);
  assert.equal(parseWfCreditNote({ ...note, taxPaise: 1 }), null); // split
  assert.equal(parseWfCreditNote({ ...note, totalPaise: 100000.5 }), null);
  assert.equal(parseWfCreditNote({ ...note, basePaise: -1, taxPaise: 100001 }), null);
  assert.equal(parseWfCreditNote({ ...note, status: "PAID" }), null);
  assert.equal(parseWfCreditNote({ ...note, issuedAt: undefined }), null);
  assert.equal(parseWfCreditNote({ ...note, issuedAt: null }).issuedAt, null);
});

test("credit-note list: mixing tenants/invoices poisons the read", () => {
  assert.equal(parseWfCreditNotes([note]).length, 1);
  assert.deepEqual(parseWfCreditNotes([]), []);
  assert.equal(parseWfCreditNotes([note, { ...note, id: "cn2", tenantId: "t2" }]), null);
  assert.equal(parseWfCreditNotes([note, { ...note, id: "cn2", invoiceId: "inv2" }]), null);
  assert.equal(parseWfCreditNotes([note, { bad: true }]), null);
  assert.equal(parseWfCreditNotes({}), null);
});

test("resolution parser: cross-checked invoice + credit note", () => {
  const ok = parseWfDisputeResolution({ invoice, creditNote: note });
  assert.equal(ok.creditNote.number, "CN/26-27/0001");
  assert.equal(parseWfDisputeResolution({ invoice, creditNote: null }).creditNote, null);
  assert.equal(parseWfDisputeResolution({ invoice }), null); // key required
  assert.equal(parseWfDisputeResolution(
    { invoice, creditNote: { ...note, tenantId: "t2" } }), null);
  assert.equal(parseWfDisputeResolution(
    { invoice, creditNote: { ...note, invoiceId: "inv2" } }), null);
});

test("deep link is exact and encoded", () => {
  assert.equal(disputeDeepLink("t1", "inv1"),
    "/operations?disputeTenant=t1&disputeInvoice=inv1#invoice-dispute-resolution");
  assert.equal(disputeDeepLink("t 1", "i/1"),
    "/operations?disputeTenant=t+1&disputeInvoice=i%2F1#invoice-dispute-resolution");
});

test("both routes have literal method callers, accounting updated", () => {
  assert.ok(callers.includes(
    "apiPost(\n    `/api/workflows/clients/${enc(tenantId)}/invoices/${enc(id)}/dispute/resolve`"));
  assert.ok(callers.includes(
    "apiGet(\n    `/api/workflows/clients/${enc(tenantId)}/invoices/${enc(id)}/credit-notes`"));
  assert.ok(!("POST /api/workflows/clients/:tenantId/invoices/:id/dispute/resolve"
    in accounting.disabled));
  assert.ok(!("GET /api/workflows/clients/:tenantId/invoices/:id/credit-notes"
    in accounting.disabled));
});

test("panel: evidence-before-decision block, honest states", () => {
  assert.ok(panel.includes('id="invoice-dispute-resolution"'));
  assert.ok(panel.includes("Evidence before decision"));
  assert.ok(panel.includes("Load dispute evidence first"));
  assert.ok(panel.includes("remaining creditable"));
  assert.ok(panel.includes("disputeDeepLink(clientId, disputeInvoiceId)"));
  assert.ok(panel.includes('q.get("disputeTenant")'));
  assert.ok(panel.includes("disabledReason={reason}")); // actR wiring
  assert.ok(panel.includes("resolveReason"));
  assert.ok(panel.includes("evidenceReason"));
  assert.ok(panel.includes("no credit note issued"));
  assert.ok(!/successLabel/.test(panel), "no optimistic success");
  // Decision cannot unlock on stale evidence for another client/invoice.
  assert.ok(panel.includes("disputeEvidence.tenantId === clientId"));
  assert.ok(panel.includes("disputeEvidence.invoice.id === disputeInvoiceId"));
});
