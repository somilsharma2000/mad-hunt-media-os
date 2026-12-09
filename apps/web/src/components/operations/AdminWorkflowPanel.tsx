"use client";
// R29-C admin/workflow panel (+R36-A dispute resolve/credit notes):
// client setup + money, proposals,
// F-120/outbox, Super-Admin assignments/members/power/break-glass,
// threads, notification preferences, handoffs, dashboards. Each
// block is separate; every row/success comes from a validated API
// response via lib/api/admin-workflows. Unconfigured API => every
// action disabled with a visible reason and zero fetches. Surfaces
// that are NOT_CONNECTED/duplicate/internal (vault, file upload,
// preview-as-member, lead conversion, metric ingest, outbox
// enqueue) are shown disabled-with-reason, never as dead buttons.
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { isApiConfigured } from "@/lib/api/client";
import { getCurrentIdentity } from "@/lib/api/auth";
import type { ApiResult } from "@/lib/api/contracts";
import {
  listSliceClients, listSliceProjects, listSliceTasks,
  type SliceClient, type SliceProject, type SliceTask,
} from "@/lib/api/vertical-slice";
import { listOpsLeads, listOpsUsers, type OpsLead, type OpsUser }
  from "@/lib/api/operations";
import {
  approveBreakGlass, assignAdminClient, assignAdminSpecialist,
  assignAdminTask, assignWfAccountManager, changeAdminMemberRole,
  createAdminHandoff, createAdminMember, createAdminThread,
  createWfBusinessUnit, createWfContact, createWfContract,
  createWfF120Item, createWfInvoice, createWfProposal, createWfRetainer,
  createWfTaxProfile, deactivateWfContact, decideAdminHandoff,
  deliverAdminHandoff, disputeDeepLink, disputeWfInvoice,
  generateWfRetainerInvoice,
  getAmDashboard, getSpecialistDashboard, getWfClient,
  getWfF120Summary, getWfFinanceSummary, getWfInvoice,
  getWfOnboardingChecklist, getWfRetainer, grantAdminPower,
  issueWfInvoice, linkAdminMemberIdentity, listAdminAssignmentHistory,
  listAdminPowerGrants, listAdminThreadMessages, listBreakGlassPendingReviews,
  listUnsentNotifications, listWfBusinessUnits, listWfContacts,
  listWfContracts, listWfCreditNotes, listWfF120Items, listWfInvoices,
  listWfMetrics,
  listWfOutbox, listWfTaxProfiles, offboardAdminMember,
  postAdminThreadMessage, reassignAdminClient, reassignAdminTask,
  reactivateAdminMember, recordWfCost, recordWfPayment, refundWfPayment,
  rejectBreakGlass, replayWfOutbox, requestBreakGlass, resolveWfDispute,
  reviewBreakGlass, revokeAdminMemberSessions, revokeAdminPower,
  revokeBreakGlass, setNotificationPreference, submitAdminHandoff,
  suspendAdminMember, transitionWfClient, transitionWfF120Item,
  transitionWfProposal, transitionWfRetainer, unassignAdminClient,
  voidWfInvoice,
  type AdminAssignmentEvent, type AdminBreakGlass, type AdminDashboard,
  type AdminHandoff, type AdminPowerGrant, type AdminThread,
  type AdminThreadMessage, type AdminUnsentNotification,
  type WfBusinessUnit, type WfChecklist, type WfContact, type WfContract,
  type WfCreditNote,
  type WfF120Item, type WfF120Summary, type WfFinanceSummary,
  type WfInvoice, type WfMetric, type WfOutboxEvent, type WfProposal,
  type WfRetainer, type WfTaxProfile, type WfTenant,
} from "@/lib/api/admin-workflows";

const newKey = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
type Notice = { kind: "ok" | "pending" | "error"; text: string } | null;
/** R36-A evidence snapshot: decision unlocks only for the exact
 *  client + invoice this evidence was loaded for. */
type DisputeEvidence = {
  tenantId: string; invoice: WfInvoice; creditNotes: WfCreditNote[];
};

function Field({ id, label, hint, children }: {
  id: string; label: string; hint?: string; children: React.ReactNode;
}) {
  return (
    <div className="mh-field">
      <label className="mh-field-label" htmlFor={id}>{label}</label>
      {children}
      {hint ? <p className="mh-field-hint">{hint}</p> : null}
    </div>
  );
}

export function AdminWorkflowPanel() {
  const configured = isApiConfigured();
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const keysRef = useRef<Record<string, string>>({});
  const keyFor = (form: string): string => (keysRef.current[form] ??= newKey());
  const rotateKey = (form: string) => { keysRef.current[form] = newKey(); };
  // One flat form record: keys are field ids, values are raw user text.
  const [f, setF] = useState<Record<string, string>>({});
  const set = (k: string, v: string) => setF((s) => ({ ...s, [k]: v }));
  const val = (k: string) => f[k] ?? "";

  const [clients, setClients] = useState<SliceClient[]>([]);
  const [users, setUsers] = useState<OpsUser[]>([]);
  const [tasks, setTasks] = useState<SliceTask[]>([]);
  const [projects, setProjects] = useState<SliceProject[]>([]);
  const [leads, setLeads] = useState<OpsLead[]>([]);
  const [identityId, setIdentityId] = useState("");

  const [tenant, setTenant] = useState<WfTenant | null>(null);
  const [checklist, setChecklist] = useState<WfChecklist | null>(null);
  const [contacts, setContacts] = useState<WfContact[]>([]);
  const [units, setUnits] = useState<WfBusinessUnit[]>([]);
  const [taxProfiles, setTaxProfiles] = useState<WfTaxProfile[]>([]);
  const [contracts, setContracts] = useState<WfContract[]>([]);
  const [metrics, setMetrics] = useState<WfMetric[]>([]);
  const [invoices, setInvoices] = useState<WfInvoice[]>([]);
  const [retainer, setRetainer] = useState<WfRetainer | null>(null);
  const [finance, setFinance] = useState<WfFinanceSummary | null>(null);
  const [disputeEvidence, setDisputeEvidence] =
    useState<DisputeEvidence | null>(null);
  const [proposal, setProposal] = useState<WfProposal | null>(null);
  const [f120Items, setF120Items] = useState<WfF120Item[]>([]);
  const [f120Summary, setF120Summary] = useState<WfF120Summary | null>(null);
  const [outbox, setOutbox] = useState<WfOutboxEvent[]>([]);
  const [history, setHistory] = useState<AdminAssignmentEvent[]>([]);
  const [grants, setGrants] = useState<AdminPowerGrant[]>([]);
  const [pendingReviews, setPendingReviews] = useState<AdminBreakGlass[]>([]);
  const [thread, setThread] = useState<AdminThread | null>(null);
  const [messages, setMessages] = useState<AdminThreadMessage[]>([]);
  const [unsent, setUnsent] = useState<AdminUnsentNotification[]>([]);
  const [handoff, setHandoff] = useState<AdminHandoff | null>(null);
  const [dashboard, setDashboard] = useState<AdminDashboard | null>(null);

  const report = useCallback(<T,>(
    res: ApiResult<T>, okText: (data: T) => string,
  ): T | null => {
    if (res.status === "ok") {
      setNotice({ kind: "ok", text: okText(res.data) });
      return res.data;
    }
    if (res.status === "setup_pending") {
      setNotice({ kind: "pending", text: `Not sent — setup pending. ${res.message}` });
      return null;
    }
    setNotice({ kind: "error", text: `${res.message} Nothing was confirmed.` });
    return null;
  }, []);

  useEffect(() => {
    if (!configured) return;
    void (async () => {
      const [c, u, t, p, l, me] = await Promise.all([
        listSliceClients(), listOpsUsers(), listSliceTasks(),
        listSliceProjects(), listOpsLeads(), getCurrentIdentity(),
      ]);
      if (c.status === "ok") setClients(c.data);
      if (u.status === "ok") setUsers(u.data);
      if (t.status === "ok") setTasks(t.data);
      if (p.status === "ok") setProjects(p.data);
      if (l.status === "ok") setLeads(l.data);
      if (me.status === "ok") setIdentityId(me.data.userId);
    })();
  }, [configured]);

  // R36-A exact deep link: ?disputeTenant=&disputeInvoice= only
  // prefill selectors; server scope-checks, nothing trusted from URL.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const pre: Record<string, string> = {};
    if (q.get("disputeTenant")) pre.clientId = q.get("disputeTenant")!;
    if (q.get("disputeInvoice")) pre.invoiceId = q.get("disputeInvoice")!;
    if (Object.keys(pre).length) setF((prev) => ({ ...pre, ...prev }));
  }, []);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try { await fn(); } finally { setBusy(null); }
  };
  const writeReason = configured ? undefined
    : "Not sent — setup pending: no API is configured for this deployment.";
  const clientId = val("clientId");
  const clientName = (id: string) =>
    clients.find((c) => c.id === id)?.name ?? id;
  const userName = (id: string) =>
    users.find((u) => u.id === id)?.name ?? id;
  /** Integer paise or null (invalid => caller refuses, nothing sent). */
  const paise = (k: string): number | null => {
    const raw = val(k).trim();
    if (!/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) ? n : null;
  };
  const badPaise = (label: string) => setNotice({
    kind: "error",
    text: `${label} must be a whole number of paise (e.g. 500000 = ₹5,000) — nothing was sent.`,
  });

  const loadClient = useCallback(async () => {
    if (!clientId) return;
    const [t, cl, co, bu, tax, ct, me, inv] = await Promise.all([
      getWfClient(clientId), getWfOnboardingChecklist(clientId),
      listWfContacts(clientId), listWfBusinessUnits(clientId),
      listWfTaxProfiles(clientId), listWfContracts(clientId),
      listWfMetrics(clientId), listWfInvoices(clientId),
    ]);
    const failed: string[] = [];
    const take = <T,>(res: ApiResult<T>, name: string, apply: (d: T) => void) => {
      if (res.status === "ok") apply(res.data); else failed.push(name);
    };
    take(t, "client detail", setTenant);
    take(cl, "onboarding checklist", setChecklist);
    take(co, "contacts", setContacts);
    take(bu, "business units", setUnits);
    take(tax, "tax profiles (Super Admin only)", setTaxProfiles);
    take(ct, "contracts", setContracts);
    take(me, "metrics", setMetrics);
    take(inv, "invoices (money roles only)", setInvoices);
    setNotice(failed.length
      ? { kind: "error", text: `Could not load: ${failed.join(", ")}. Your role may not read those — shown lists may be incomplete, nothing was invented.` }
      : { kind: "ok", text: `client setup for ${clientName(clientId)} loaded from server.` });
    // clientName reads current clients; load is user-triggered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId, clients]);

  const text = (id: string, label: string, hint?: string) => (
    <Field id={`aw-${id}`} label={label} hint={hint}>
      <input disabled={!configured} id={`aw-${id}`} className="mh-input" value={val(id)}
        onChange={(e) => set(id, e.target.value)} />
    </Field>
  );
  const date = (id: string, label: string) => (
    <Field id={`aw-${id}`} label={label}>
      <input disabled={!configured} id={`aw-${id}`} className="mh-input" type="date" value={val(id)}
        onChange={(e) => set(id, e.target.value)} />
    </Field>
  );
  const select = (
    id: string, label: string,
    options: { value: string; label: string }[], hint?: string,
  ) => (
    <Field id={`aw-${id}`} label={label} hint={hint}>
      <select disabled={!configured} id={`aw-${id}`} className="mh-input" value={val(id)}
        onChange={(e) => set(id, e.target.value)}>
        <option value="">Select…</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </Field>
  );
  const clientOptions = clients.map((c) => ({ value: c.id, label: c.name }));
  const userOptions = users.map((u) => ({
    value: u.id, label: `${u.name} (${u.role})`,
  }));
  const taskOptions = tasks.map((t) => ({ value: t.id, label: t.title }));
  const act = (
    label: string, busyKey: string, fn: () => Promise<void>,
    variant?: "primary" | "danger",
  ) => (
    <Button variant={variant} disabled={!configured} aria-describedby={!configured ? "aw-setup-notice" : undefined}
      pending={busy === busyKey}
      onClick={() => void run(busyKey, fn)}>{label}</Button>
  );

  const actR = (
    label: string, busyKey: string, reason: string | undefined,
    fn: () => Promise<void>, variant?: "primary" | "danger",
  ) => {
    // R38-C: unconfigured reason is stated once in the panel banner
    // (#aw-setup-notice, aria-describedby) — not repeated under every
    // button. Specific reasons still show when an API is configured.
    if (!configured) reason = undefined;
    return (
    <Button variant={variant} disabled={!configured} aria-describedby={!configured ? "aw-setup-notice" : undefined} disabledReason={reason}
      pending={busy === busyKey}
      onClick={() => void run(busyKey, fn)}>{label}</Button>
    );
  };

  // R36-A dispute resolution: evidence before decision.
  const disputeInvoiceId = val("invoiceId").trim();
  const evidence = disputeEvidence && disputeEvidence.tenantId === clientId &&
    disputeEvidence.invoice.id === disputeInvoiceId ? disputeEvidence : null;
  const creditedPaise = evidence ? evidence.creditNotes
    .filter((n) => n.status === "ISSUED" || n.status === "APPLIED")
    .reduce((sum, n) => sum + n.totalPaise, 0) : 0;
  const creditRemainingPaise = evidence
    ? Math.max(0, evidence.invoice.totalPaise - creditedPaise) : 0;
  const disputeOutcome = val("disputeOutcome");
  const disputeCreditRaw = val("disputeCreditPaise").trim();
  const disputeCreditPaise = disputeCreditRaw
    ? paise("disputeCreditPaise") : undefined;
  const evidenceReason = writeReason ?? (clientId && disputeInvoiceId
    ? undefined
    : "Select a client and invoice first — dispute evidence is pinned to one client and never mixes.");
  const resolveReason = writeReason ?? evidenceReason ?? (!evidence
    ? "Load dispute evidence first — the decision stays disabled until the invoice and its credit notes are shown from the server."
    : evidence.invoice.status !== "DISPUTED"
      ? `Invoice is ${evidence.invoice.status}, not DISPUTED — the server only resolves a DISPUTED invoice.`
      : !disputeOutcome || !val("disputeNote").trim()
        ? "Choose an outcome and write the resolution note first."
        : disputeOutcome === "REJECT" && disputeCreditRaw
          ? "Credit is only valid with ACCEPT — clear the credit amount to reject."
          : disputeCreditRaw && (!disputeCreditPaise)
            ? "Credit must be a whole number of paise above 0 — nothing was sent."
            : disputeCreditPaise && disputeCreditPaise > creditRemainingPaise
              ? `Credit exceeds the remaining creditable ${creditRemainingPaise} paise on this invoice.`
              : undefined);
  const loadEvidence = async (quiet = false): Promise<boolean> => {
    if (!clientId || !disputeInvoiceId) return false;
    const [inv, notes] = await Promise.all([
      getWfInvoice(clientId, disputeInvoiceId),
      listWfCreditNotes(clientId, disputeInvoiceId),
    ]);
    if (inv.status === "ok" && notes.status === "ok" &&
        inv.data.tenantId === clientId && inv.data.id === disputeInvoiceId &&
        notes.data.every((n) => n.tenantId === clientId &&
          n.invoiceId === disputeInvoiceId)) {
      setDisputeEvidence(
        { tenantId: clientId, invoice: inv.data, creditNotes: notes.data });
      if (!quiet) setNotice({ kind: "ok",
        text: `dispute evidence loaded: invoice ${inv.data.number} is ${inv.data.status}, ${notes.data.length} credit note(s) returned by the server.` });
      return true;
    }
    setDisputeEvidence(null);
    const why = [inv, notes]
      .flatMap((r) => r.status === "ok" ? [] : [r.message]).join(" ");
    setNotice({ kind: "error",
      text: `${quiet ? "Resolution was server-confirmed, but evidence reload failed" : "Dispute evidence could not be loaded"} — ${why || "server returned rows for a different client/invoice; refused."} Decision stays disabled; nothing was invented.` });
    return false;
  };

  return (
    <div style={{ display: "grid", gap: 20 }}>
      <header>
        {/* h2: RouteShell topbar owns this route's one h1. */}
        <h2>Client setup, money &amp; admin</h2>
        <p>Server-persisted truth only. Money is entered in paise.
          Super-Admin-only surfaces refuse other roles on the server.</p>
        {!configured ? (
          <p role="status" id="aw-setup-notice"><strong>Not sent — setup pending.</strong> No API is
            configured for this deployment, so nothing entered here is saved or sent. Fields and actions below stay disabled until setup is complete.</p>
        ) : null}
        {notice ? (
          <p role="status"><strong>
            {notice.kind === "ok" ? "Server confirmed: " : notice.kind === "pending" ? "" : "Failed: "}
          </strong>{notice.text}</p>
        ) : null}
        {select("clientId", "Client (setup & money below)", clientOptions)}
        {act("Load client setup from server", "load-client", loadClient, "primary")}
      </header>

      <section className="mh-card" aria-label="Client setup">
        <h2>Client setup &amp; onboarding gate</h2>
        {tenant ? <p>{tenant.brandName} ({tenant.legalName}) — {tenant.status},
          version {tenant.version}, {tenant.currency}.</p> : null}
        {checklist ? (
          <p>Ready for ACTIVE: {checklist.readyForActive ? "yes" : "no"}
            {checklist.missing.length
              ? ` — missing: ${checklist.missing.join(", ")}` : ""}.{" "}
            {checklist.items.map((i) =>
              `${i.key}: ${i.count}`).join(" · ")}</p>
        ) : null}
        {select("clientTo", "Move client to", [
          "ONBOARDING", "ACTIVE", "PAUSED", "OFFBOARDING", "ARCHIVED", "CHURNED",
        ].map((s) => ({ value: s, label: s })),
        "ACTIVE is refused by the server until the checklist is complete.")}
        {act("Move client", "client-transition", async () => {
          if (!tenant) {
            setNotice({ kind: "error", text: "Load the client first — the move locks against its exact version. Nothing was sent." });
            return;
          }
          const data = report(
            await transitionWfClient(clientId, val("clientTo"), tenant.version),
            (d) => `${d.brandName} is ${d.status} (version ${d.version}).`);
          if (data) { setTenant(data); await loadClient(); }
        })}

        <h3>Contacts</h3>
        <ul>{contacts.map((c) => (
          <li key={c.id} style={{ marginBottom: 10 }}>
            {c.name} — {c.contactType}{c.isPrimary ? " · primary" : ""}
            {c.email ? ` · ${c.email}` : " · email not added"}
            {c.isActive ? "" : " · inactive"}{" "}
            {c.isActive ? act("Deactivate", `contact-off-${c.id}`, async () => {
              if (report(await deactivateWfContact(clientId, c.id),
                () => `contact ${c.name} deactivated; history retained.`))
                await loadClient();
            }) : null}
          </li>
        ))}</ul>
        {text("contactName", "Contact name")}
        {text("contactEmail", "Contact email (optional)")}
        {text("contactPhone", "Contact phone (optional)")}
        {select("contactType", "Contact type",
          ["OWNER", "APPROVER", "BILLING", "STAFF", "VIEWER"]
            .map((s) => ({ value: s, label: s })))}
        {act("Add contact", "contact-create", async () => {
          const data = report(await createWfContact(clientId, {
            name: val("contactName").trim(),
            ...(val("contactEmail").trim() ? { email: val("contactEmail").trim() } : {}),
            ...(val("contactPhone").trim() ? { phone: val("contactPhone").trim() } : {}),
            ...(val("contactType") ? { contactType: val("contactType") } : {}),
          }), (d) => `contact ${d.name} added (${d.contactType}).`);
          if (data) await loadClient();
        }, "primary")}

        <h3>Business units / services</h3>
        <ul>{units.map((u) => (
          <li key={u.id}>{u.name} — {u.niche} · headline KPI: {u.headlineKpi}</li>
        ))}</ul>
        {text("unitName", "Business unit name")}
        {select("unitNiche", "Niche", [
          "RESTAURANT_CAFE", "GYM_FITNESS", "REAL_ESTATE", "ECOMMERCE",
          "CLINIC_HEALTHCARE", "COACHING_EDUCATION", "LOCAL_SERVICE", "OTHER",
        ].map((s) => ({ value: s, label: s })))}
        {text("unitKpi", "Headline KPI")}
        {act("Add business unit", "unit-create", async () => {
          const data = report(await createWfBusinessUnit(clientId, {
            name: val("unitName").trim(), niche: val("unitNiche"),
            headlineKpi: val("unitKpi").trim(),
          }), (d) => `business unit ${d.name} added.`);
          if (data) await loadClient();
        }, "primary")}

        <h3>Tax profiles (Super Admin only)</h3>
        <ul>{taxProfiles.map((t) => (
          <li key={t.id}>{t.legalName ?? "legal name not added"} — GSTIN{" "}
            {t.gstin ?? "not added"}, place of supply{" "}
            {t.placeOfSupply ?? "not added"}, rate {t.gstRateBps} bps
            {t.isDefault ? " · default" : ""}</li>
        ))}</ul>
        {text("taxLegalName", "Legal name")}
        {text("taxGstin", "GSTIN", "Enter the client's real GSTIN only; it is never guessed.")}
        {text("taxPlace", "Place of supply (state code)")}
        {text("taxSac", "SAC code (optional)")}
        {act("Add tax profile", "tax-create", async () => {
          const data = report(await createWfTaxProfile(clientId, {
            ...(val("taxLegalName").trim() ? { legalName: val("taxLegalName").trim() } : {}),
            ...(val("taxGstin").trim() ? { gstin: val("taxGstin").trim() } : {}),
            ...(val("taxPlace").trim() ? { placeOfSupply: val("taxPlace").trim() } : {}),
            ...(val("taxSac").trim() ? { sacCode: val("taxSac").trim() } : {}),
          }), (d) => `tax profile saved (GSTIN ${d.gstin ?? "not added"}).`);
          if (data) await loadClient();
        }, "primary")}

        <h3>Contracts</h3>
        <ul>{contracts.map((c) => (
          <li key={c.id}>{c.status}{c.signed ? " · signed" : " · unsigned"} —{" "}
            {c.startDate.slice(0, 10)} to {c.endDate.slice(0, 10)}</li>
        ))}</ul>
        {date("contractStart", "Contract start")}
        {date("contractEnd", "Contract end")}
        {act("Add draft contract", "contract-create", async () => {
          const data = report(await createWfContract(clientId, {
            startDate: val("contractStart"), endDate: val("contractEnd"),
          }), (d) => `contract stored as ${d.status} — unsigned until provider signature proof exists; a staff click is not a signature.`);
          if (data) await loadClient();
        }, "primary")}

        <h3>Account manager</h3>
        {select("amUserId", "Account manager", userOptions)}
        {text("amReason", "Reason")}
        {act("Assign account manager", "am-assign", async () => {
          report(await assignWfAccountManager(clientId, {
            userId: val("amUserId"), reason: val("amReason").trim(),
          }), (d) => d.alreadyAssigned
            ? `${userName(d.userId)} was already the account manager.`
            : `${userName(d.userId)} assigned as account manager.`);
        }, "primary")}

        <h3>Metrics (read-only)</h3>
        <p className="mh-field-hint">Provider sync owns metric ingest;
          hand-entering analytics here would fake source data.</p>
        <ul>{metrics.slice(0, 50).map((m) => (
          <li key={m.id}>{m.platform} · {m.metric} · {m.date.slice(0, 10)} = {m.value}</li>
        ))}</ul>
        {metrics.length > 50
          ? <p>Showing first 50 of {metrics.length} metrics returned.</p> : null}
      </section>

      <section className="mh-card" aria-label="Money">
        <h2>Retainer, invoices &amp; payments (Super Admin money writes)</h2>
        {text("retainerPaise", "Retainer amount (paise)")}
        {select("retainerCycle", "Billing cycle",
          ["MONTHLY", "QUARTERLY", "ANNUAL"].map((s) => ({ value: s, label: s })))}
        {date("retainerStart", "Retainer start")}
        {act("Create retainer", "retainer-create", async () => {
          const amountPaise = paise("retainerPaise");
          if (amountPaise === null) { badPaise("Retainer amount"); return; }
          const data = report(await createWfRetainer(clientId, {
            amountPaise, billingCycle: val("retainerCycle"),
            startDate: val("retainerStart"),
          }), (d) => `retainer ${d.id} created (${d.status}, ${d.amountPaise} paise ${d.billingCycle}).`);
          if (data) { setRetainer(data); set("retainerId", data.id); }
        }, "primary")}
        {text("retainerId", "Retainer id")}
        {act("Read retainer", "retainer-get", async () => {
          const data = report(await getWfRetainer(clientId, val("retainerId").trim()),
            (d) => `retainer is ${d.status}, ${d.amountPaise} paise ${d.billingCycle}.`);
          if (data) setRetainer(data);
        })}
        {retainer ? <p>Retainer {retainer.id}: {retainer.status},{" "}
          {retainer.amountPaise} paise {retainer.billingCycle}.</p> : null}
        {select("retainerTo", "Move retainer to",
          ["ACTIVE", "PAUSED", "ENDED"].map((s) => ({ value: s, label: s })))}
        {act("Move retainer", "retainer-transition", async () => {
          const data = report(await transitionWfRetainer(
            clientId, val("retainerId").trim(), val("retainerTo")),
          (d) => `retainer is ${d.status}.`);
          if (data) setRetainer(data);
        })}
        {text("periodKey", "Invoice period key (e.g. 2026-12)")}
        {date("retainerInvoiceDue", "Retainer invoice due date")}
        {act("Generate retainer invoice", "retainer-invoice", async () => {
          const data = report(await generateWfRetainerInvoice(
            clientId, val("retainerId").trim(), {
              periodKey: val("periodKey").trim(),
              dueDate: val("retainerInvoiceDue"),
            }),
          (d) => `invoice ${d.number} generated (${d.status}, total ${d.totalPaise} paise).`);
          if (data) { set("invoiceId", data.id); await loadClient(); }
        })}

        <h3>Invoices</h3>
        <ul>{invoices.map((i) => (
          <li key={i.id} style={{ marginBottom: 10 }}>
            {i.number} — {i.status}, total {i.totalPaise} paise, due{" "}
            {i.dueDate.slice(0, 10)}{" "}
            <Button disabled={!configured} aria-describedby={!configured ? "aw-setup-notice" : undefined}
              onClick={() => set("invoiceId", i.id)}>Select</Button>
          </li>
        ))}</ul>
        {text("invoiceBasePaise", "New invoice base amount (paise, ex-GST)")}
        {date("invoiceDue", "New invoice due date")}
        {act("Create invoice", "invoice-create", async () => {
          const basePaise = paise("invoiceBasePaise");
          if (basePaise === null) { badPaise("Invoice base amount"); return; }
          const data = report(await createWfInvoice(clientId, {
            basePaise, dueDate: val("invoiceDue"),
            idempotencyKey: keyFor("invoice"),
          }), (d) => `invoice ${d.number} created (${d.status}, total ${d.totalPaise} paise incl. GST snapshot).`);
          if (data) {
            rotateKey("invoice"); set("invoiceId", data.id); await loadClient();
          }
        }, "primary")}
        {text("invoiceId", "Selected invoice id")}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {act("Read invoice", "invoice-get", async () => {
            report(await getWfInvoice(clientId, val("invoiceId").trim()),
              (d) => `invoice ${d.number} is ${d.status}, total ${d.totalPaise} paise.`);
          })}
          {act("Issue invoice", "invoice-issue", async () => {
            const data = report(
              await issueWfInvoice(clientId, val("invoiceId").trim()),
              (d) => `invoice ${d.number} is ${d.status}. Issuing sends nothing — PDF/delivery/payment-link providers are NOT_CONNECTED.`);
            if (data) await loadClient();
          })}
        </div>
        {text("invoiceReason", "Void / dispute reason")}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {act("Void invoice", "invoice-void", async () => {
            const data = report(await voidWfInvoice(
              clientId, val("invoiceId").trim(), val("invoiceReason").trim()),
            (d) => `invoice ${d.number} is ${d.status}.`);
            if (data) await loadClient();
          }, "danger")}
          {act("Dispute invoice", "invoice-dispute", async () => {
            const data = report(await disputeWfInvoice(
              clientId, val("invoiceId").trim(), val("invoiceReason").trim()),
            (d) => `invoice ${d.number} is ${d.status}.`);
            if (data) await loadClient();
          })}
        </div>

        <h3>Record captured payment / refund</h3>
        <p className="mh-field-hint">Recording only: this charges nobody.
          Enter a payment the provider already captured.</p>
        {text("paymentPaise", "Captured amount (paise)")}
        {text("paymentProvider", "Provider (e.g. razorpay, bank)")}
        {text("providerPaymentId", "Provider payment id")}
        {act("Record captured payment", "payment-record", async () => {
          const amountPaise = paise("paymentPaise");
          if (amountPaise === null) { badPaise("Captured amount"); return; }
          if (!val("providerPaymentId").trim()) {
            setNotice({ kind: "error", text: "Provider payment id is required here so a retry cannot double-credit — nothing was sent." });
            return;
          }
          const data = report(await recordWfPayment(
            clientId, val("invoiceId").trim(), {
              amountPaise, provider: val("paymentProvider").trim(),
              providerPaymentId: val("providerPaymentId").trim(),
            }),
          (d) => `payment ${d.payment.id} recorded; invoice ${d.invoice.number} is ${d.invoice.status}, unallocated ${d.unallocatedPaise} paise.`);
          if (data) { set("paymentId", data.payment.id); await loadClient(); }
        }, "primary")}
        {text("paymentId", "Payment id (for refund)")}
        {text("refundPaise", "Refund amount (paise)")}
        {text("refundReason", "Refund reason")}
        {act("Record refund", "payment-refund", async () => {
          const amountPaise = paise("refundPaise");
          if (amountPaise === null) { badPaise("Refund amount"); return; }
          const data = report(await refundWfPayment(
            clientId, val("paymentId").trim(), {
              amountPaise, idempotencyKey: keyFor("refund"),
              ...(val("refundReason").trim()
                ? { reason: val("refundReason").trim() } : {}),
            }),
          (d) => `payment is ${d.status}, refunded ${d.refundedPaise < 0 ? "amount not returned" : `${d.refundedPaise} paise`}.`);
          if (data) { rotateKey("refund"); await loadClient(); }
        }, "danger")}

        <h3>Costs &amp; finance summary</h3>
        {select("costCategory", "Cost category", [
          "STAFF_TIME", "FREELANCER", "AD_SPEND_PASS_THROUGH", "TOOLING",
          "PRODUCTION", "OTHER",
        ].map((s) => ({ value: s, label: s })))}
        {text("costPaise", "Cost amount (paise)")}
        {date("costDate", "Incurred on")}
        {text("costDescription", "Description (optional)")}
        {act("Record cost", "cost-record", async () => {
          const amountPaise = paise("costPaise");
          if (amountPaise === null) { badPaise("Cost amount"); return; }
          report(await recordWfCost(clientId, {
            category: val("costCategory"), amountPaise,
            incurredAt: val("costDate"),
            ...(val("costDescription").trim()
              ? { description: val("costDescription").trim() } : {}),
          }), (d) => `cost recorded (${d.category}, ${d.amountPaise} paise).`);
        }, "primary")}
        {act("Read finance summary", "finance-summary", async () => {
          const data = report(await getWfFinanceSummary(clientId),
            () => "finance summary loaded from server.");
          if (data) setFinance(data);
        })}
        {finance ? <p>Revenue ex-GST {finance.revenueExGstPaise} paise ·
          GST on issued {finance.gstOnIssuedPaise} · cash received{" "}
          {finance.cashReceivedPaise} · outstanding {finance.outstandingPaise}{" "}
          (overdue {finance.overduePaise}) · costs {finance.costPaise} ·
          margin {finance.marginPaise} paise.</p> : null}
      </section>

      <section className="mh-card" id="invoice-dispute-resolution"
        aria-label="Invoice dispute resolution">
        <h2>Invoice dispute resolution &amp; credit notes (Super Admin only)</h2>
        <p className="mh-field-hint">Evidence before decision: load the
          invoice and its existing credit notes from the server first.
          Resolving is Super Admin only on the server; ACCEPT may issue
          a credit note, REJECT re-derives the invoice status. Nothing
          here sends a PDF, email, WhatsApp or payment link.</p>
        {clientId && disputeInvoiceId ? (
          <p><a href={disputeDeepLink(clientId, disputeInvoiceId)}
            style={{ display: "inline-flex", minHeight: 44, alignItems: "center" }}>
            Exact link to this dispute block</a></p>
        ) : (
          <p className="mh-field-hint">Select a client and invoice above
            to get the exact link to this block.</p>
        )}
        {actR("Load dispute evidence", "dispute-evidence", evidenceReason,
          async () => { await loadEvidence(); }, "primary")}
        {evidence ? (
          <div>
            <h3>Evidence from server</h3>
            <p>Invoice {evidence.invoice.number} — {evidence.invoice.status},
              base {evidence.invoice.baseAmountPaise} paise, total{" "}
              {evidence.invoice.totalPaise} paise {evidence.invoice.currency},
              due {evidence.invoice.dueDate.slice(0, 10)}.</p>
            {evidence.creditNotes.length ? (
              <ul>{evidence.creditNotes.map((n) => (
                <li key={n.id} style={{ marginBottom: 10 }}>
                  Credit note {n.number} — {n.status}, total {n.totalPaise}{" "}
                  paise (base {n.basePaise} + tax {n.taxPaise})
                  {n.issuedAt ? `, issued ${n.issuedAt.slice(0, 10)}` : ", not issued"}
                  {n.reason ? ` — ${n.reason}` : " — reason not recorded"}
                </li>
              ))}</ul>
            ) : (
              <p>No credit notes returned by the server for this invoice.</p>
            )}
            <p>Already credited (ISSUED/APPLIED): {creditedPaise} paise ·
              remaining creditable: {creditRemainingPaise} paise. The
              server re-checks this cap; DRAFT/VOID notes never move money.</p>
          </div>
        ) : (
          <p className="mh-field-hint">No evidence loaded for the selected
            client + invoice yet — the decision below stays disabled.</p>
        )}
        {select("disputeOutcome", "Resolution outcome", [
          { value: "ACCEPT", label: "ACCEPT — dispute upheld" },
          { value: "REJECT", label: "REJECT — invoice stands" },
        ])}
        {text("disputeNote", "Resolution note (required)",
          "Stored in the audit trail and on any credit note issued.")}
        {text("disputeCreditPaise", "Credit note total (paise, optional, ACCEPT only)",
          "Leave blank to accept without a credit note. Tax split is derived server-side from the frozen GST snapshot.")}
        {actR("Resolve dispute", "dispute-resolve", resolveReason, async () => {
          const data = report(await resolveWfDispute(
            clientId, disputeInvoiceId, {
              outcome: disputeOutcome as "ACCEPT" | "REJECT",
              note: val("disputeNote").trim(),
              ...(disputeCreditPaise
                ? { creditTotalPaise: disputeCreditPaise } : {}),
              idempotencyKey: keyFor("dispute-resolve"),
            }),
          (d) => d.creditNote
            ? `dispute resolved: invoice ${d.invoice.number} is ${d.invoice.status}; credit note ${d.creditNote.number} issued, total ${d.creditNote.totalPaise} paise (base ${d.creditNote.basePaise} + tax ${d.creditNote.taxPaise}).`
            : `dispute resolved: invoice ${d.invoice.number} is ${d.invoice.status}; no credit note issued.`);
          if (data) {
            rotateKey("dispute-resolve");
            setDisputeEvidence(null);
            // Server-returned invoice refreshes the list row; a full
            // reload would clobber the credit-note confirmation text.
            setInvoices((prev) => prev.map((i) =>
              i.id === data.invoice.id ? data.invoice : i));
            await loadEvidence(true);
          }
        }, "danger")}
      </section>

      <section className="mh-card" aria-label="Proposals">
        <h2>Proposals</h2>
        {select("proposalLeadId", "Lead", leads.map((l) => ({
          value: l.id, label: `${l.name} (${l.status})`,
        })))}
        {text("proposalTitle", "Proposal title")}
        {text("proposalPaise", "Proposal amount (paise, optional)")}
        {date("proposalValidUntil", "Valid until (optional)")}
        {act("Create proposal", "proposal-create", async () => {
          const raw = val("proposalPaise").trim();
          const amountPaise = raw ? paise("proposalPaise") : undefined;
          if (raw && amountPaise === null) { badPaise("Proposal amount"); return; }
          const data = report(await createWfProposal(val("proposalLeadId"), {
            title: val("proposalTitle").trim(),
            ...(amountPaise !== undefined && amountPaise !== null
              ? { amountPaise } : {}),
            ...(val("proposalValidUntil")
              ? { validUntil: val("proposalValidUntil") } : {}),
          }), (d) => `proposal "${d.title}" created (${d.status}).`);
          if (data) { setProposal(data); set("proposalId", data.id); }
        }, "primary")}
        {text("proposalId", "Proposal id")}
        {proposal ? <p>Proposal {proposal.title}: {proposal.status}
          {proposal.amountPaise === null
            ? ", amount not added" : `, ${proposal.amountPaise} paise`}.</p> : null}
        <p className="mh-field-hint">Marking SENT is not offered — no
          delivery provider is connected, so a click must not claim the
          client received it.</p>
        {act("Withdraw proposal", "proposal-withdraw", async () => {
          const data = report(await transitionWfProposal(
            val("proposalId").trim(), "WITHDRAWN"),
          (d) => `proposal "${d.title}" is ${d.status}.`);
          if (data) setProposal(data);
        })}
        <p>
          <Button disabledReason="Lead conversion needs provider signature proof (e-sign NOT_CONNECTED) — a staff click is not a signature. Setup pending.">
            Convert lead to client
          </Button>
        </p>
      </section>

      <section className="mh-card" aria-label="F-120 and outbox">
        <h2>F-120 tracker &amp; notification outbox (Super Admin)</h2>
        {act("Load F-120 + outbox", "f120-load", async () => {
          const [items, summary, box] = await Promise.all([
            listWfF120Items(), getWfF120Summary(), listWfOutbox(),
          ]);
          const failed: string[] = [];
          if (items.status === "ok") setF120Items(items.data); else failed.push("F-120 items");
          if (summary.status === "ok") setF120Summary(summary.data); else failed.push("F-120 summary");
          if (box.status === "ok") setOutbox(box.data); else failed.push("outbox");
          setNotice(failed.length
            ? { kind: "error", text: `Could not load: ${failed.join(", ")} (Super Admin only).` }
            : { kind: "ok", text: "F-120 and outbox loaded from server." });
        }, "primary")}
        {f120Summary ? <p>{f120Summary.total} items · readiness{" "}
          {f120Summary.readiness}
          {f120Summary.readyPct === null ? "" : ` (${f120Summary.readyPct}%)`}
          {" "}· deadline {f120Summary.deadline.slice(0, 10)} (
          {f120Summary.daysToDeadline} days).</p> : null}
        {text("f120Surface", "Surface (account/asset to inventory)")}
        {text("f120Label", "Account label (optional)")}
        {date("f120Due", "Due date (optional)")}
        {act("Add F-120 item", "f120-create", async () => {
          const data = report(await createWfF120Item({
            surface: val("f120Surface").trim(),
            ...(val("f120Label").trim() ? { accountLabel: val("f120Label").trim() } : {}),
            ...(val("f120Due") ? { dueDate: val("f120Due") } : {}),
          }), (d) => `F-120 item "${d.surface}" added (${d.status}).`);
          if (data) setF120Items((s) => [...s, data]);
        }, "primary")}
        {text("f120Note", "Evidence note (VERIFIED) / blocked reason (BLOCKED)")}
        <ul>{f120Items.map((i) => (
          <li key={i.id} style={{ marginBottom: 10 }}>
            {i.surface}{i.accountLabel ? ` · ${i.accountLabel}` : ""} — {i.status}{" "}
            {(["INVENTORIED", "IN_PROGRESS", "VERIFIED", "BLOCKED", "NOT_APPLICABLE"] as const)
              .filter((to) => to !== i.status)
              .map((to) => (
                <span key={to}>{act(to, `f120-${i.id}-${to}`, async () => {
                  const note = val("f120Note").trim();
                  const data = report(await transitionWfF120Item(i.id, {
                    to, expectedVersion: i.version,
                    ...(to === "VERIFIED" && note ? { evidenceNote: note } : {}),
                    ...(to === "BLOCKED" && note ? { blockedReason: note } : {}),
                  }), (d) => `F-120 item "${d.surface}" is ${d.status}.`);
                  if (data) setF120Items((s) =>
                    s.map((x) => (x.id === data.id ? data : x)));
                })}{" "}</span>
              ))}
          </li>
        ))}</ul>
        <h3>Outbox</h3>
        {text("outboxReason", "Replay reason (dead letters only)")}
        <ul>{outbox.slice(0, 50).map((e) => (
          <li key={e.id} style={{ marginBottom: 10 }}>
            {e.eventType} · {e.aggregateType} — {e.status}, attempts {e.attempts}
            {e.lastError ? ` · last error: ${e.lastError}` : ""}{" "}
            {e.status === "DEAD_LETTER"
              ? act("Replay", `outbox-${e.id}`, async () => {
                const data = report(await replayWfOutbox(
                  e.id, val("outboxReason").trim()),
                (d) => `outbox event requeued (${d.status}). Replay sends nothing by itself — providers are NOT_CONNECTED.`);
                if (data) setOutbox((s) =>
                  s.map((x) => (x.id === data.id ? data : x)));
              }) : null}
          </li>
        ))}</ul>
        {outbox.length > 50
          ? <p>Showing first 50 of {outbox.length} outbox events returned.</p> : null}
      </section>

      <section className="mh-card" aria-label="Admin assignments">
        <h2>Assignments (Super Admin)</h2>
        {select("assignUserId", "Person", userOptions)}
        {select("assignClientId", "Client", clientOptions)}
        {text("assignReason", "Assign reason / handover note")}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {act("Assign to client", "assign-client", async () => {
            report(await assignAdminClient({
              userId: val("assignUserId"), tenantId: val("assignClientId"),
              reason: val("assignReason").trim(),
            }), (d) => `${userName(d.userId)} assigned to ${clientName(d.tenantId)} (${d.kind}).`);
          }, "primary")}
          {act("Unassign from client", "unassign-client", async () => {
            report(await unassignAdminClient({
              userId: val("assignUserId"), tenantId: val("assignClientId"),
              handoverNote: val("assignReason").trim(),
            }), (d) => `${userName(d.userId)} unassigned from ${clientName(d.tenantId)}; handover note recorded.`);
          })}
        </div>
        {select("reassignFromId", "Reassign client from", userOptions)}
        {select("reassignToId", "Reassign client to", userOptions)}
        {act("Reassign client", "reassign-client", async () => {
          report(await reassignAdminClient({
            fromUserId: val("reassignFromId"), toUserId: val("reassignToId"),
            tenantId: val("assignClientId"),
            handoverNote: val("assignReason").trim(),
          }), (d) => `${clientName(d.tenantId)} reassigned to ${userName(d.userId)} (${d.kind}).`);
        })}
        {select("assignTaskId", "Task", taskOptions)}
        {select("assignTaskUserId", "Assign task to", userOptions)}
        {date("assignTaskDue", "Task due date (optional)")}
        {select("assignTaskPriority", "Task priority (optional)",
          ["LOW", "MEDIUM", "HIGH", "URGENT"].map((s) => ({ value: s, label: s })))}
        {act("Assign task", "assign-task", async () => {
          report(await assignAdminTask({
            taskId: val("assignTaskId"), userId: val("assignTaskUserId"),
            ...(val("assignTaskDue") ? { dueDate: val("assignTaskDue") } : {}),
            ...(val("assignTaskPriority")
              ? { priority: val("assignTaskPriority") } : {}),
          }), (d) => `task "${d.title}" assigned (${d.status}).`);
        }, "primary")}
        {select("reassignTaskFromId", "Reassign task from", userOptions)}
        {act("Reassign task", "reassign-task", async () => {
          report(await reassignAdminTask({
            taskId: val("assignTaskId"),
            fromUserId: val("reassignTaskFromId"),
            toUserId: val("assignTaskUserId"),
            handoverNote: val("assignReason").trim(),
          }), (d) => `task "${d.title}" reassigned (${d.status}).`);
        })}
        {act("Load assignment history for selected client", "assign-history",
          async () => {
            const data = report(
              await listAdminAssignmentHistory(val("assignClientId")),
              (d) => `${d.length} assignment events returned.`);
            if (data) setHistory(data);
          })}
        <ul>{history.slice(0, 50).map((e) => (
          <li key={e.id}>{e.createdAt.slice(0, 10)} — {e.action}
            {e.fromUserId ? ` from ${userName(e.fromUserId)}` : ""}
            {e.toUserId ? ` to ${userName(e.toUserId)}` : ""}
            {e.handoverNote ? ` · ${e.handoverNote}` : ""}</li>
        ))}</ul>
      </section>

      <section className="mh-card" aria-label="Members and power">
        <h2>Members &amp; power grants (Super Admin)</h2>
        <p className="mh-field-hint">Creating a member stores a pending
          row only — no invite is sent. Identity linking needs the real
          Keycloak subject from provisioning.</p>
        {text("memberEmail", "New member email")}
        {text("memberName", "New member display name")}
        {select("memberRole", "New member role",
          ["ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT", "VENDOR"]
            .map((s) => ({ value: s, label: s })))}
        {select("memberTenantId", "Client (CLIENT/VENDOR only)", clientOptions)}
        {text("memberReason", "Reason (used by member actions below)")}
        {act("Create pending member", "member-create", async () => {
          const data = report(await createAdminMember({
            email: val("memberEmail").trim(),
            displayName: val("memberName").trim(), role: val("memberRole"),
            reason: val("memberReason").trim(),
            ...(val("memberTenantId") ? { tenantId: val("memberTenantId") } : {}),
          }), (d) => `pending member ${d.displayName} stored (${d.role}, active: ${d.isActive}). No invite was sent.`);
          if (data) set("memberId", data.id);
        }, "primary")}
        {select("memberId", "Member", userOptions)}
        {text("memberIdManual", "…or member id (new pending member)")}
        {text("keycloakSubject", "Keycloak subject (from provisioning)")}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {act("Link identity", "member-link", async () => {
            const id = val("memberIdManual").trim() || val("memberId");
            report(await linkAdminMemberIdentity(id, {
              keycloakSubject: val("keycloakSubject").trim(),
              reason: val("memberReason").trim(),
            }), (d) => `${d.displayName} linked and active: ${d.isActive}.`);
          })}
          {act("Reactivate", "member-reactivate", async () => {
            const id = val("memberIdManual").trim() || val("memberId");
            report(await reactivateAdminMember(id, val("memberReason").trim()),
              (d) => `${d.displayName} active: ${d.isActive}. Grants/assignments are not restored.`);
          })}
          {act("Revoke all sessions", "member-revoke-sessions", async () => {
            const id = val("memberIdManual").trim() || val("memberId");
            report(await revokeAdminMemberSessions(
              id, val("memberReason").trim()),
            (d) => `sessions revoked for ${d.displayName}.`);
          }, "danger")}
          {act("Suspend (atomic offboard)", "member-suspend", async () => {
            const id = val("memberIdManual").trim() || val("memberId");
            report(await suspendAdminMember(id, val("memberReason").trim()),
              (d) => `member suspended/offboarded: ${d.powerGrantsRevoked} grants revoked, ${d.assignmentsEnded} assignments ended, ${d.openHandoffsNeedingReassignment} open handoffs need reassignment.`);
          }, "danger")}
          {act("Offboard", "member-offboard", async () => {
            const id = val("memberIdManual").trim() || val("memberId");
            report(await offboardAdminMember(id, val("memberReason").trim()),
              (d) => `member offboarded: ${d.powerGrantsRevoked} grants revoked, ${d.assignmentsEnded} assignments ended, ${d.openHandoffsNeedingReassignment} open handoffs need reassignment.`);
          }, "danger")}
        </div>
        {select("newRole", "Change role to",
          ["ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT", "VENDOR"]
            .map((s) => ({ value: s, label: s })))}
        {act("Change role", "member-role", async () => {
          const id = val("memberIdManual").trim() || val("memberId");
          report(await changeAdminMemberRole(id, {
            role: val("newRole"), reason: val("memberReason").trim(),
            ...(val("memberTenantId") ? { tenantId: val("memberTenantId") } : {}),
          }), (d) => `${d.displayName} is now ${d.role}.`);
        })}
        {select("specialistType", "Specialist type (TEAM only)", [
          "SEO", "DESIGNER", "SHOOT", "CONTENT", "ADS", "WEBSITE",
          "BRANDING", "SUPPORT", "FINANCE_OPS",
        ].map((s) => ({ value: s, label: s })))}
        {act("Assign specialist type", "member-specialist", async () => {
          const id = val("memberIdManual").trim() || val("memberId");
          report(await assignAdminSpecialist(id, {
            specialistType: val("specialistType"),
            reason: val("memberReason").trim(),
          }), (d) => `${d.displayName} specialist: ${d.specialistType ?? "not set"}.`);
        })}
        <p>
          <Button disabledReason="Preview-as-member needs preview-session plumbing (header + banner) in the web client — setup pending; a session the UI cannot use must not be started.">
            Preview as member
          </Button>
        </p>

        <h3>Power grants for selected member</h3>
        {act("Load power grants", "grants-load", async () => {
          const id = val("memberIdManual").trim() || val("memberId");
          const data = report(await listAdminPowerGrants(id),
            (d) => `${d.length} power grants returned.`);
          if (data) setGrants(data);
        })}
        {text("grantRevokeReason", "Grant revoke reason")}
        <ul>{grants.map((g) => (
          <li key={g.id} style={{ marginBottom: 10 }}>
            {g.module} · {g.action}
            {g.tenantId ? ` · client ${clientName(g.tenantId)}` : " · agency-wide"}
            {g.active === undefined ? "" : g.active ? " · live" : " · not live"}
            {g.revokedAt ? ` · revoked ${g.revokedAt.slice(0, 10)}` : ""}{" "}
            {g.revokedAt ? null : act("Revoke", `grant-revoke-${g.id}`, async () => {
              const data = report(await revokeAdminPower(
                g.userId, g.id, val("grantRevokeReason").trim()),
              (d) => `power ${d.module}/${d.action} revoked.`);
              if (data) setGrants((s) =>
                s.map((x) => (x.id === data.id ? data : x)));
            }, "danger")}
          </li>
        ))}</ul>
        {select("grantModule", "Power module", [
          "SEO", "DESIGN", "SHOOT", "CONTENT", "ADS", "WEBSITE", "BRANDING",
          "CRM", "PROJECTS", "FINANCE", "APPROVALS", "REPORTS", "TICKETS",
        ].map((s) => ({ value: s, label: s })))}
        {select("grantAction", "Power action",
          ["VIEW", "CREATE", "EDIT", "APPROVE", "PUBLISH", "FINANCE_VIEW"]
            .map((s) => ({ value: s, label: s })),
          "FINANCE allows FINANCE_VIEW only; the server refuses the rest.")}
        {select("grantTenantId", "Client scope (optional)", clientOptions)}
        {text("grantReason", "Grant reason")}
        {act("Grant power", "grant-create", async () => {
          const id = val("memberIdManual").trim() || val("memberId");
          const data = report(await grantAdminPower(id, {
            module: val("grantModule"), action: val("grantAction"),
            reason: val("grantReason").trim(),
            ...(val("grantTenantId") ? { tenantId: val("grantTenantId") } : {}),
          }), (d) => `power ${d.module}/${d.action} granted.`);
          if (data) setGrants((s) => [data, ...s]);
        }, "primary")}
      </section>

      <section className="mh-card" aria-label="Break glass">
        <h2>Break-glass (second approver + post-use review)</h2>
        {select("bgHolderId", "Holder", userOptions)}
        {select("bgApproverId", "Named approver", userOptions)}
        {select("bgScopeType", "Scope type",
          ["CLIENT", "INTEGRATION"].map((s) => ({ value: s, label: s })))}
        {select("bgScopeClientId", "Scope client (CLIENT scope)", clientOptions)}
        {text("bgScopeId", "…or scope id (INTEGRATION scope)")}
        {text("bgReason", "Reason")}
        {text("bgIncidentId", "Incident id")}
        {act("Request break-glass", "bg-request", async () => {
          const scopeId = val("bgScopeType") === "CLIENT"
            ? val("bgScopeClientId") : val("bgScopeId").trim();
          const data = report(await requestBreakGlass({
            holderId: val("bgHolderId"), approverId: val("bgApproverId"),
            scopeType: val("bgScopeType") as "CLIENT" | "INTEGRATION",
            scopeId, reason: val("bgReason").trim(),
            incidentId: val("bgIncidentId").trim(),
          }), (d) => `break-glass ${d.id} is ${d.status} — unusable until the named approver personally approves.`);
          if (data) set("bgId", data.id);
        }, "primary")}
        {text("bgId", "Break-glass grant id")}
        {text("bgActionReason", "Reject / revoke reason, or review note")}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {act("Approve (named approver only)", "bg-approve", async () => {
            report(await approveBreakGlass(val("bgId").trim()),
              (d) => `break-glass is ${d.status}, expires ${d.expiresAt}.`);
          }, "primary")}
          {act("Reject", "bg-reject", async () => {
            report(await rejectBreakGlass(
              val("bgId").trim(), val("bgActionReason").trim()),
            (d) => `break-glass is ${d.status}.`);
          }, "danger")}
          {act("Revoke", "bg-revoke", async () => {
            report(await revokeBreakGlass(
              val("bgId").trim(), val("bgActionReason").trim()),
            (d) => `break-glass is ${d.status}.`);
          }, "danger")}
          {act("Record post-use review", "bg-review", async () => {
            report(await reviewBreakGlass(
              val("bgId").trim(), val("bgActionReason").trim()),
            (d) => `break-glass review recorded (${d.status}).`);
          })}
        </div>
        {act("Load pending reviews", "bg-pending", async () => {
          const data = report(await listBreakGlassPendingReviews(),
            (d) => `${d.length} break-glass grants awaiting post-use review.`);
          if (data) setPendingReviews(data);
        })}
        <ul>{pendingReviews.map((g) => (
          <li key={g.id} style={{ marginBottom: 10 }}>
            {g.scopeType} {g.scopeId} — holder {userName(g.holderId)},
            expired/revoked, review {g.reviewOverdue ? "OVERDUE" : "pending"}{" "}
            <Button disabled={!configured} aria-describedby={!configured ? "aw-setup-notice" : undefined}
              onClick={() => set("bgId", g.id)}>Select for review</Button>
          </li>
        ))}</ul>
      </section>

      <section className="mh-card" aria-label="Threads and notifications">
        <h2>Threads &amp; notifications</h2>
        {select("threadClientId", "Thread client", clientOptions)}
        {select("threadScopeType", "Thread scope",
          ["CLIENT", "TASK", "PROJECT"].map((s) => ({ value: s, label: s })))}
        {select("threadTaskId", "Task (TASK scope)", taskOptions)}
        {select("threadProjectId", "Project (PROJECT scope)",
          projects.map((p) => ({ value: p.id, label: p.title })))}
        {text("threadTitle", "Thread title")}
        {act("Create thread", "thread-create", async () => {
          const scopeType = val("threadScopeType");
          const scopeId = scopeType === "TASK" ? val("threadTaskId")
            : scopeType === "PROJECT" ? val("threadProjectId")
              : val("threadClientId");
          const data = report(await createAdminThread({
            tenantId: val("threadClientId"), scopeType, scopeId,
            title: val("threadTitle").trim(),
          }), (d) => `thread "${d.title}" created.`);
          if (data) { setThread(data); set("threadId", data.id); setMessages([]); }
        }, "primary")}
        {text("threadId", "Thread id")}
        {thread ? <p>Thread {thread.title} ({thread.scopeType}).</p> : null}
        {act("Load messages", "thread-load", async () => {
          const data = report(
            await listAdminThreadMessages(val("threadId").trim()),
            (d) => `${d.length} messages returned.`);
          if (data) setMessages(data);
        })}
        <ul>{messages.map((m) => (
          <li key={m.id}>{m.createdAt.slice(0, 16).replace("T", " ")} ·{" "}
            {userName(m.authorId)} ({m.channel}): {m.body}</li>
        ))}</ul>
        {text("threadMessage", "Message")}
        {act("Post message", "thread-post", async () => {
          const data = report(await postAdminThreadMessage(
            val("threadId").trim(), val("threadMessage").trim()),
          () => "message posted in-OS. WhatsApp delivery is NOT_CONNECTED — nothing was sent there.");
          if (data) { setMessages((s) => [...s, data]); set("threadMessage", ""); }
        }, "primary")}

        <h3>My notification preference</h3>
        <p className="mh-field-hint">Email/WhatsApp providers are
          NOT_CONNECTED; saving a preference sends nothing by itself.</p>
        {select("prefCategory", "Category", [
          "DUE_SOON", "OVERDUE", "APPROVAL_WAITING", "CLIENT_WAITING",
          "TOKEN_EXPIRY", "INVOICE_DUE", "RENEWAL_DUE", "SECURITY_ALERT",
        ].map((s) => ({ value: s, label: s })))}
        {select("prefChannel", "Channel",
          ["IN_APP", "EMAIL", "WHATSAPP"].map((s) => ({ value: s, label: s })))}
        {select("prefEnabled", "Enabled",
          [{ value: "true", label: "On" }, { value: "false", label: "Off" }])}
        {act("Save my preference", "pref-save", async () => {
          if (!identityId) {
            setNotice({ kind: "error", text: "Signed-in identity not loaded — preferences can only be changed for yourself. Nothing was sent." });
            return;
          }
          report(await setNotificationPreference({
            userId: identityId, category: val("prefCategory"),
            channel: val("prefChannel"), enabled: val("prefEnabled") === "true",
          }), (d) => `preference saved: ${d.category} on ${d.channel} is ${d.enabled ? "on" : "off"}.`);
        }, "primary")}
        {act("Load unsent outbound (Admin/Super Admin)", "unsent-load", async () => {
          const data = report(await listUnsentNotifications(),
            (d) => `${d.length} unsent outbound notifications returned — providers NOT_CONNECTED, none was sent.`);
          if (data) setUnsent(data);
        })}
        <ul>{unsent.slice(0, 50).map((n) => (
          <li key={n.id}>{n.category} · {n.channel} — {n.status}, scheduled{" "}
            {n.scheduledFor.slice(0, 10)}</li>
        ))}</ul>
      </section>

      <section className="mh-card" aria-label="Handoffs and dashboards">
        <h2>Handoffs &amp; dashboards</h2>
        {select("handoffTaskId", "Task", taskOptions)}
        {select("handoffReviewerId", "Reviewer", userOptions)}
        {date("handoffDeadline", "Handoff deadline")}
        {act("Create handoff", "handoff-create", async () => {
          const data = report(await createAdminHandoff({
            taskId: val("handoffTaskId"), reviewerId: val("handoffReviewerId"),
            deadline: val("handoffDeadline"),
          }), (d) => `handoff created (${d.stage}).`);
          if (data) { setHandoff(data); set("handoffId", data.id); }
        }, "primary")}
        {text("handoffId", "Handoff id")}
        {handoff ? <p>Handoff {handoff.id}: {handoff.stage}, reviewer{" "}
          {userName(handoff.reviewerId)}.</p> : null}
        {text("handoffApprovalId", "Approval gate id (decide, optional)")}
        {text("handoffNote", "Decision note (changes requested)")}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {act("Submit for review", "handoff-submit", async () => {
            const data = report(
              await submitAdminHandoff(val("handoffId").trim()),
              (d) => `handoff is ${d.stage}.`);
            if (data) setHandoff(data);
          })}
          {act("Approve handoff", "handoff-approve", async () => {
            const data = report(await decideAdminHandoff(
              val("handoffId").trim(), {
                decision: "APPROVE",
                ...(val("handoffApprovalId").trim()
                  ? { approvalId: val("handoffApprovalId").trim() } : {}),
              }), (d) => `handoff is ${d.stage}.`);
            if (data) setHandoff(data);
          }, "primary")}
          {act("Request changes", "handoff-changes", async () => {
            const data = report(await decideAdminHandoff(
              val("handoffId").trim(), {
                decision: "REQUEST_CHANGES",
                ...(val("handoffNote").trim()
                  ? { note: val("handoffNote").trim() } : {}),
              }), (d) => `handoff is ${d.stage}.`);
            if (data) setHandoff(data);
          })}
          {act("Deliver to client", "handoff-deliver", async () => {
            const data = report(
              await deliverAdminHandoff(val("handoffId").trim()),
              (d) => `handoff is ${d.stage}.`);
            if (data) setHandoff(data);
          })}
        </div>

        <h3>My dashboard</h3>
        {select("dashboardSlug", "Specialist dashboard", [
          "seo", "designer", "shoot", "content", "ads", "website",
          "branding", "support", "finance-ops",
        ].map((s) => ({ value: s, label: s })),
        "A specialist may open only their own craft; the server refuses others.")}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {act("Load specialist dashboard", "dashboard-specialist", async () => {
            const data = report(
              await getSpecialistDashboard(val("dashboardSlug")),
              () => "dashboard loaded from server.");
            if (data) setDashboard(data);
          })}
          {act("Load AM dashboard", "dashboard-am", async () => {
            const data = report(await getAmDashboard(),
              () => "AM dashboard loaded from server.");
            if (data) setDashboard(data);
          })}
        </div>
        {dashboard ? (
          <div>
            <p>{dashboard.label}
              {dashboard.counts
                ? `: ${dashboard.counts.total} tasks, ${dashboard.counts.overdue} overdue, ${dashboard.counts.inReview} in review, ${dashboard.counts.done} done.`
                : ""}
              {dashboard.note ? ` — ${dashboard.note}` : ""}</p>
            <ul>{dashboard.taskTitles.map((t, i) => <li key={i}>{t}</li>)}</ul>
          </div>
        ) : null}

        <h3>Not offered here</h3>
        <p>
          <Button disabledReason="Vault object storage and e-sign are NOT_CONNECTED — no document bytes can be stored or signed yet. Setup pending.">
            Vault document / e-sign
          </Button>{" "}
          <Button disabledReason="File upload is NOT_CONNECTED — no object storage is connected. Setup pending.">
            Upload file
          </Button>
        </p>
      </section>
    </div>
  );
}
