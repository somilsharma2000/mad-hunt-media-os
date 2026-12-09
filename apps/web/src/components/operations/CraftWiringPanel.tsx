"use client";
// R35-A craft/wiring panel: craft records, competitors, claims gate,
// niche KPI templates, Super-Admin money wiring, notification
// taxonomy, revenue truth. Each block is separate with its own exact
// deep link (/operations?craftTenant=…&competitor=…#craft-competitors).
// Every row/success comes from a validated API response via
// lib/api/craft-wiring. Unconfigured API => every action disabled
// with a visible reason and zero fetches. NOT_CONNECTED states are
// quoted from the server, never relabelled sent/synced/connected.
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { isApiConfigured } from "@/lib/api/client";
import type { ApiResult } from "@/lib/api/contracts";
import { listSliceClients, type SliceClient } from "@/lib/api/vertical-slice";
import {
  CLAIM_TYPES, COMPETITOR_SOURCES, CRAFT_KINDS, CRAFT_STATUSES,
  NOTIFICATION_CATEGORIES, NOTIFICATION_CHANNELS, REVENUE_TRUTH_TYPES,
  addObservation, approveClaim, applyKpiTemplate, archiveCraft,
  createClaim, createCompetitor, createCraft, craftDeepLink,
  deleteClaim, deleteCompetitor, dunningPlan, getClaim, getCompetitor,
  getCraft, getKpiTemplate, listAppliedKpiTemplates, listClaims,
  listCompetitors, listCraft, listKpiTemplates, listObservations,
  notificationTaxonomy, rejectClaim, retainerCatchUpPlan,
  retainerEconomics, revenueTruthEvaluate, revenueTruthStatus,
  revenueTruthSync, runDunning, runReconciliation, submitClaim,
  taxonomyDecision, updateClaim, updateCompetitor, updateCraft,
  type CraftPage, type CraftRow, type KpiTemplate, type WiringReport,
} from "@/lib/api/craft-wiring";

type Notice = { kind: "ok" | "pending" | "error"; text: string } | null;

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

export function CraftWiringPanel() {
  const configured = isApiConfigured();
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [f, setF] = useState<Record<string, string>>({});
  const set = (k: string, v: string) => setF((s) => ({ ...s, [k]: v }));
  const val = (k: string) => f[k] ?? "";
  const [clients, setClients] = useState<SliceClient[]>([]);
  const [craftPage, setCraftPage] = useState<CraftPage | null>(null);
  const [competitors, setCompetitors] = useState<CraftPage | null>(null);
  const [observations, setObservations] = useState<CraftRow[]>([]);
  const [claims, setClaims] = useState<CraftPage | null>(null);
  const [detail, setDetail] = useState<CraftRow | null>(null);
  const [templates, setTemplates] = useState<KpiTemplate[]>([]);
  const [applied, setApplied] = useState<CraftRow[]>([]);
  const [report, setReport] = useState<WiringReport | null>(null);

  const tenant = val("tenant");
  const kindSpec = CRAFT_KINDS.find(
    (k) => `${k.craft}/${k.kind}` === (val("kind") || "seo/keyword-sets")) ?? CRAFT_KINDS[0];

  const reportResult = useCallback(<T,>(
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

  const run = useCallback(async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try { await fn(); } finally { setBusy(null); }
  }, []);

  // Exact deep links: ?craftTenant=&kind=&craftRecord=&competitor=
  // &claim=&retainer= prefill selectors; the server still decides
  // scope (opaque 404 outside it), nothing is trusted from the URL.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const pre: Record<string, string> = {};
    const map: Record<string, string> = {
      craftTenant: "tenant", kind: "kind", craftRecord: "craftId",
      competitor: "competitorId", claim: "claimId", retainer: "retainerId",
    };
    for (const [param, field] of Object.entries(map)) {
      const v = q.get(param);
      if (v) pre[field] = v;
    }
    if (Object.keys(pre).length) setF((s) => ({ ...pre, ...s }));
    if (!configured) return;
    void listSliceClients().then((res) => {
      if (res.status === "ok") setClients(res.data);
    });
  }, [configured]);

  const setupReason = configured ? undefined
    : "Setup pending — no API configured for this deployment; nothing is sent or saved.";
  const tenantReason = setupReason ?? (tenant ? undefined
    : "Select a client first — craft data is pinned to one client and never mixes.");
  const need = (fields: string[], base = tenantReason): string | undefined =>
    base ?? (fields.every((x) => val(x).trim()) ? undefined
      : "Fill the required fields first.");

  const text = (id: string, label: string, hint?: string, type = "text") => (
    <Field id={`cw-${id}`} label={label} hint={hint}>
      <input disabled={!configured} id={`cw-${id}`} className="mh-input" type={type} value={val(id)}
        onChange={(e) => set(id, e.target.value)} />
    </Field>
  );
  const select = (id: string, label: string,
    options: { value: string; label: string }[], hint?: string) => (
    <Field id={`cw-${id}`} label={label} hint={hint}>
      <select disabled={!configured} id={`cw-${id}`} className="mh-input" value={val(id)}
        onChange={(e) => set(id, e.target.value)}>
        <option value="">Select…</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </Field>
  );
  const act = (label: string, key: string, reason: string | undefined,
    fn: () => Promise<void>, variant?: "primary" | "danger") => {
    // R38-C: unconfigured reason stated once in the banner above.
    if (!configured) reason = undefined;
    return (
    <Button variant={variant} disabled={!configured} aria-describedby={!configured ? "cw-setup-notice" : undefined} disabledReason={reason} pending={busy === key}
      onClick={() => void run(key, fn)}>{label}</Button>
    );
  };
  const rows = (page: CraftPage | null, link: (r: CraftRow) => string,
    onPick: (r: CraftRow) => void) => page ? (
    <>
      <ul>
        {page.items.map((r, i) => (
          <li key={r.id ?? i} style={{ marginBottom: 10 }}>
            <strong>{r.label}</strong>
            {r.status ? <> — {r.status}</> : null}
            {r.id ? <>{" "}<a href={link(r)} style={{ display: "inline-flex", minHeight: 44, alignItems: "center" }}
              onClick={() => onPick(r)}>Exact link</a></> : null}
          </li>
        ))}
      </ul>
      {page.items.length === 0 ? <p>Server returned no rows for this client.</p> : null}
      <p>{page.hasMore
        ? `More rows exist — next page starts at offset ${page.nextOffset}.`
        : "End of list (server hasMore: false)."}</p>
    </>
  ) : <p>Not loaded yet — nothing is shown until the server answers.</p>;

  const craftBody = (): Record<string, unknown> => {
    const body: Record<string, unknown> = {};
    for (const fld of kindSpec.fields) {
      const raw = val(`cf-${fld.name}`).trim();
      if (!raw) continue;
      body[fld.name] = fld.type === "int" ? Number(raw)
        : fld.type === "bool" ? raw === "true"
        : fld.type === "stringArray" ? raw.split(",").map((x) => x.trim()).filter(Boolean)
        : raw;
    }
    return body;
  };
  const loadCraft = async (offset: number) => {
    const data = reportResult(
      await listCraft(tenant, kindSpec.craft, kindSpec.kind, offset),
      (d) => `${d.items.length} ${kindSpec.label} row(s) loaded for this client.`);
    if (data) setCraftPage(data);
  };

  return (
    <div style={{ display: "grid", gap: 20 }}>
      <header>
        <h2>Craft, claims &amp; wiring</h2>
        <p>Separate blocks, server truth only. Money/wiring triggers and
          hard deletes are Super Admin only on the server; providers that
          are not connected say NOT_CONNECTED — never sent or synced.</p>
        {!configured ? (
          <p role="status" id="cw-setup-notice"><strong>Not sent — setup pending.</strong> No API is
            configured for this deployment, so nothing entered here is saved or sent. Fields and actions below stay disabled until setup is complete.</p>
        ) : null}
        {notice ? (
          <p role="status"><strong>
            {notice.kind === "ok" ? "Server confirmed: " : notice.kind === "pending" ? "" : "Failed: "}
          </strong>{notice.text}</p>
        ) : null}
        {select("tenant", "Client (all craft blocks below)",
          clients.map((c) => ({ value: c.id, label: c.name })),
          configured && clients.length === 0
            ? "No clients returned by the server yet." : undefined)}
      </header>

      <section className="mh-card" id="craft-records" aria-label="Craft records">
        <h2>Craft records</h2>
        {select("kind", "Craft / kind",
          CRAFT_KINDS.map((k) => ({ value: `${k.craft}/${k.kind}`, label: k.label })))}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {act("Load records", "craft-load", tenantReason, () => loadCraft(0), "primary")}
          {act("Load next page", "craft-next",
            tenantReason ?? (craftPage?.hasMore ? undefined : "Server said hasMore: false — no next page."),
            () => loadCraft(craftPage?.nextOffset ?? 0))}
        </div>
        {rows(craftPage,
          (r) => craftDeepLink({ craftTenant: tenant, kind: `${kindSpec.craft}/${kindSpec.kind}`, craftRecord: r.id ?? "" }, "craft-records"),
          (r) => set("craftId", r.id ?? ""))}
        {kindSpec.fields.map((fld) => fld.enum
          ? <span key={fld.name}>{select(`cf-${fld.name}`, `${fld.name}${fld.required ? " *" : ""}`,
              fld.enum.map((e) => ({ value: e, label: e })))}</span>
          : fld.type === "bool"
            ? <span key={fld.name}>{select(`cf-${fld.name}`, fld.name,
                [{ value: "true", label: "Yes" }, { value: "false", label: "No" }])}</span>
            : <span key={fld.name}>{text(`cf-${fld.name}`,
                `${fld.name}${fld.required ? " *" : ""}`,
                fld.type === "stringArray" ? "Comma-separated." : undefined,
                fld.type === "date" ? "datetime-local" : fld.type === "int" ? "number" : "text")}</span>)}
        {act("Create record", "craft-create",
          need(kindSpec.fields.filter((x) => x.required).map((x) => `cf-${x.name}`)),
          async () => {
            const data = reportResult(
              await createCraft(tenant, kindSpec.craft, kindSpec.kind, craftBody()),
              (d) => `created “${d.label}” (${d.status ?? "no status"}).`);
            if (data?.id) set("craftId", data.id);
          })}
        {text("craftId", "Record id (from list / exact link)")}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {act("Load record", "craft-get", need(["craftId"]), async () => {
            const data = reportResult(
              await getCraft(tenant, kindSpec.craft, kindSpec.kind, val("craftId")),
              (d) => `loaded “${d.label}”.`);
            if (data) setDetail(data);
          })}
          {act("Archive record", "craft-archive", need(["craftId"]), async () => {
            reportResult(
              await archiveCraft(tenant, kindSpec.craft, kindSpec.kind, val("craftId")),
              (d) => `archived “${d.label}” (soft-archive, history kept).`);
          }, "danger")}
        </div>
        {select("craftStatus", "New status (update)",
          CRAFT_STATUSES.map((s) => ({ value: s, label: s })))}
        {act("Update status", "craft-patch", need(["craftId", "craftStatus"]), async () => {
          const data = reportResult(
            await updateCraft(tenant, kindSpec.craft, kindSpec.kind, val("craftId"),
              { status: val("craftStatus"),
                ...(detail?.id === val("craftId") && detail.version
                  ? { expectedVersion: detail.version } : {}) }),
            (d) => `“${d.label}” is now ${d.status}.`);
          if (data) setDetail(data);
        })}
        {detail ? <p>Loaded: <strong>{detail.label}</strong>
          {detail.status ? ` — ${detail.status}` : ""}</p> : null}
      </section>

      <section className="mh-card" id="craft-competitors" aria-label="Competitors">
        <h2>Competitors (manual observations only)</h2>
        <p>No scraping, no estimated metrics — dated, source-labelled
          manual notes only. Hard delete is Super Admin only.</p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {act("Load competitors", "comp-load", tenantReason, async () => {
            const data = reportResult(await listCompetitors(tenant),
              (d) => `${d.items.length} competitor(s) loaded.`);
            if (data) setCompetitors(data);
          }, "primary")}
          {act("Load next page", "comp-next",
            tenantReason ?? (competitors?.hasMore ? undefined : "Server said hasMore: false — no next page."),
            async () => {
              const data = reportResult(
                await listCompetitors(tenant, competitors?.nextOffset ?? 0),
                (d) => `${d.items.length} competitor(s) loaded.`);
              if (data) setCompetitors(data);
            })}
        </div>
        {rows(competitors,
          (r) => craftDeepLink({ craftTenant: tenant, competitor: r.id ?? "" }, "craft-competitors"),
          (r) => set("competitorId", r.id ?? ""))}
        {text("compName", "Competitor name *")}
        {text("compUrl", "Website URL")}
        {text("compLocation", "Location label")}
        {select("compVisible", "Client-visible",
          [{ value: "false", label: "No — internal only" }, { value: "true", label: "Yes" }])}
        {act("Create competitor", "comp-create", need(["compName"]), async () => {
          const data = reportResult(await createCompetitor(tenant, {
            name: val("compName"),
            ...(val("compUrl") ? { websiteUrl: val("compUrl") } : {}),
            ...(val("compLocation") ? { locationLabel: val("compLocation") } : {}),
            clientVisible: val("compVisible") === "true",
          }), (d) => `competitor “${d.label}” created.`);
          if (data?.id) set("competitorId", data.id);
        })}
        {text("competitorId", "Competitor id (from list / exact link)")}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {act("Load competitor", "comp-get", need(["competitorId"]), async () => {
            const data = reportResult(await getCompetitor(tenant, val("competitorId")),
              (d) => `loaded “${d.label}”.`);
            if (data) setDetail(data);
          })}
          {act("Rename to name above", "comp-patch", need(["competitorId", "compName"]), async () => {
            reportResult(await updateCompetitor(tenant, val("competitorId"),
              { name: val("compName") }), (d) => `renamed to “${d.label}”.`);
          })}
          {act("Delete competitor (Super Admin)", "comp-delete", need(["competitorId"]), async () => {
            reportResult(await deleteCompetitor(tenant, val("competitorId")),
              (d) => `competitor ${d.id} deleted by the server.`);
          }, "danger")}
          {act("Load observations", "obs-load", need(["competitorId"]), async () => {
            const data = reportResult(
              await listObservations(tenant, val("competitorId")),
              (d) => `${d.length} observation(s) loaded.`);
            if (data) setObservations(data);
          })}
        </div>
        <ul>{observations.map((o, i) => (
          <li key={o.id ?? i} style={{ marginBottom: 10 }}>
            <strong>{o.label}</strong>
            {o.fields.observedAt ? <> — observed {o.fields.observedAt}</> : null}
            {o.fields.sourceLabel ? <> ({o.fields.sourceLabel})</> : null}
          </li>))}</ul>
        {select("obsSource", "Observation source *",
          COMPETITOR_SOURCES.map((s) => ({ value: s, label: s })))}
        {text("obsSourceLabel", "Where was this seen? *")}
        {text("obsAt", "Observed at *", undefined, "datetime-local")}
        {text("obsSummary", "Summary *")}
        {text("obsPrice", "Observed price (paise, optional)", undefined, "number")}
        {act("Add observation", "obs-create",
          need(["competitorId", "obsSource", "obsSourceLabel", "obsAt", "obsSummary"]),
          async () => {
            reportResult(await addObservation(tenant, val("competitorId"), {
              source: val("obsSource"), sourceLabel: val("obsSourceLabel"),
              observedAt: new Date(val("obsAt")).toISOString(),
              summary: val("obsSummary"),
              ...(val("obsPrice") ? { pricePaise: Number(val("obsPrice")) } : {}),
            }), (d) => `observation recorded: “${d.label}”.`);
          })}
      </section>

      <section className="mh-card" id="craft-claims" aria-label="Claims gate">
        <h2>Claims gate</h2>
        <p>Regulated claims need evidence, disclaimer, expiry and a second
          reviewer who is not the maker — the server enforces all of it.</p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {act("Load claims", "claim-load", tenantReason, async () => {
            const data = reportResult(await listClaims(tenant),
              (d) => `${d.items.length} claim(s) loaded.`);
            if (data) setClaims(data);
          }, "primary")}
          {act("Load next page", "claim-next",
            tenantReason ?? (claims?.hasMore ? undefined : "Server said hasMore: false — no next page."),
            async () => {
              const data = reportResult(
                await listClaims(tenant, claims?.nextOffset ?? 0),
                (d) => `${d.items.length} claim(s) loaded.`);
              if (data) setClaims(data);
            })}
        </div>
        {rows(claims,
          (r) => craftDeepLink({ craftTenant: tenant, claim: r.id ?? "" }, "craft-claims"),
          (r) => set("claimId", r.id ?? ""))}
        {select("claimType", "Claim type *",
          CLAIM_TYPES.map((s) => ({ value: s, label: s })))}
        {text("claimText", "Claim text *")}
        {text("claimEvidence", "Evidence URL (https)")}
        {text("claimDisclaimer", "Disclaimer")}
        {text("claimExpires", "Expires at *", undefined, "datetime-local")}
        {act("Create claim draft", "claim-create",
          need(["claimType", "claimText", "claimExpires"]), async () => {
            const data = reportResult(await createClaim(tenant, {
              claimType: val("claimType"), claimText: val("claimText"),
              ...(val("claimEvidence") ? { evidenceUrl: val("claimEvidence") } : {}),
              ...(val("claimDisclaimer") ? { disclaimer: val("claimDisclaimer") } : {}),
              expiresAt: new Date(val("claimExpires")).toISOString(),
            }), (d) => `claim draft created (${d.status}).`);
            if (data?.id) set("claimId", data.id);
          })}
        {text("claimId", "Claim id (from list / exact link)")}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {act("Load claim", "claim-get", need(["claimId"]), async () => {
            const data = reportResult(await getClaim(tenant, val("claimId")),
              (d) => `claim is ${d.status}.`);
            if (data) setDetail(data);
          })}
          {act("Update draft text", "claim-patch", need(["claimId", "claimText"]), async () => {
            reportResult(await updateClaim(tenant, val("claimId"),
              { claimText: val("claimText") }),
              (d) => `claim updated, back to ${d.status} for review.`);
          })}
          {act("Submit for review", "claim-submit", need(["claimId"]), async () => {
            reportResult(await submitClaim(tenant, val("claimId")),
              (d) => `claim submitted (${d.status}).`);
          })}
          {act("Approve (second reviewer)", "claim-approve", need(["claimId"]), async () => {
            reportResult(await approveClaim(tenant, val("claimId")),
              (d) => `claim ${d.status} — gate passed on the server.`);
          })}
          {act("Reject", "claim-reject", need(["claimId"]), async () => {
            reportResult(await rejectClaim(tenant, val("claimId")),
              (d) => `claim ${d.status}.`);
          }, "danger")}
          {act("Delete claim (Super Admin)", "claim-delete", need(["claimId"]), async () => {
            reportResult(await deleteClaim(tenant, val("claimId")),
              (d) => `claim ${d.id} deleted by the server.`);
          }, "danger")}
        </div>
      </section>

      <section className="mh-card" id="craft-kpi" aria-label="Niche KPI templates">
        <h2>Niche KPI templates</h2>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {act("Load templates", "kpi-load", tenantReason, async () => {
            const data = reportResult(await listKpiTemplates(tenant),
              (d) => `${d.length} niche template(s) loaded.`);
            if (data) setTemplates(data);
          }, "primary")}
          {act("Load applied templates", "kpi-applied", tenantReason, async () => {
            const data = reportResult(await listAppliedKpiTemplates(tenant),
              (d) => `${d.length} applied template binding(s) loaded.`);
            if (data) setApplied(data);
          })}
        </div>
        {select("niche", "Niche",
          templates.map((t) => ({ value: t.niche, label: t.niche })))}
        {act("Load template", "kpi-get", need(["niche"]), async () => {
          const data = reportResult(await getKpiTemplate(tenant, val("niche")),
            (d) => `${d.niche} template: ${d.slots.length} slot(s).`);
          if (data) setTemplates((s) =>
            [...s.filter((t) => t.niche !== data.niche), data]);
        })}
        {templates.filter((t) => t.niche === val("niche")).map((t) => (
          <div key={t.niche}>
            <ul>{t.slots.map((slot) => (
              <li key={slot.slot} style={{ marginBottom: 10 }}>
                <strong>{slot.slot}</strong> — source: {slot.requiredSource}
                {slot.lagged ? " (lagged: cohort label required)" : ""}
                {slot.derived ? " (derived: attribution window required)" : ""}
                {select(`kpi-src-${slot.slot}`, `Source kind for ${slot.slot}`,
                  slot.allowedSourceKinds.map((k) => ({ value: k, label: k })))}
                {text(`kpi-label-${slot.slot}`, `Source label for ${slot.slot}`)}
                {slot.lagged ? text(`kpi-cohort-${slot.slot}`, `Cohort label for ${slot.slot}`) : null}
                {slot.derived ? text(`kpi-attr-${slot.slot}`, `Attribution window for ${slot.slot}`) : null}
              </li>))}</ul>
            {act(`Apply ${t.niche} template`, "kpi-apply", tenantReason, async () => {
              const entries = t.slots.map((slot) => ({
                slot: slot.slot,
                sourceKind: val(`kpi-src-${slot.slot}`) || slot.allowedSourceKinds[0],
                sourceLabel: val(`kpi-label-${slot.slot}`),
                ...(slot.lagged ? { cohortLabel: val(`kpi-cohort-${slot.slot}`) } : {}),
                ...(slot.derived ? { attributionWindow: val(`kpi-attr-${slot.slot}`) } : {}),
              }));
              reportResult(await applyKpiTemplate(tenant, { niche: t.niche, entries }),
                (d) => `${d.niche} template applied by the server.`);
            })}
          </div>
        ))}
        <ul>{applied.map((a, i) => (
          <li key={a.id ?? i}><strong>{a.label}</strong>
            {a.fields.appliedById ? <> — applied by {a.fields.appliedById}</> : null}</li>
        ))}</ul>
      </section>

      <section className="mh-card" id="wiring-money" aria-label="Wiring money jobs">
        <h2>Wiring — money jobs (Super Admin only)</h2>
        <p>Plans never send or create anything. A run with no provider
          connected reports NOT_CONNECTED and sends nothing.</p>
        {text("reconFrom", "Reconciliation window from", undefined, "date")}
        {text("reconTo", "Reconciliation window to", undefined, "date")}
        {act("Run reconciliation", "recon-run",
          need(["reconFrom", "reconTo"], setupReason), async () => {
            const data = reportResult(
              await runReconciliation(val("reconFrom"), val("reconTo")),
              (d) => d.notConnected
                ? `reconciliation NOT_CONNECTED — no provider truth source, nothing settled.`
                : `reconciliation report: ${d.headline}.`);
            if (data) setReport(data);
          })}
        {text("retainerId", "Retainer id (from money block / exact link)")}
        {text("econFrom", "Economics period from", undefined, "date")}
        {text("econTo", "Economics period to", undefined, "date")}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {act("Catch-up plan", "catchup", need(["retainerId"], setupReason), async () => {
            const data = reportResult(await retainerCatchUpPlan(val("retainerId")),
              () => "catch-up plan loaded — plan only, no invoice created.");
            if (data) setReport(data);
          })}
          {act("Retainer economics", "econ",
            need(["retainerId", "econFrom", "econTo"], setupReason), async () => {
              const data = reportResult(
                await retainerEconomics(val("retainerId"), val("econFrom"), val("econTo")),
                () => "economics report loaded from the server.");
              if (data) setReport(data);
            })}
          {act("Dunning plan", "dunning-plan", setupReason, async () => {
            const data = reportResult(await dunningPlan(),
              (d) => d.notConnected
                ? "dunning plan loaded — sender NOT_CONNECTED, nothing sent."
                : "dunning plan loaded — plan only, nothing sent.");
            if (data) setReport(data);
          })}
          {act("Run dunning", "dunning-run", setupReason, async () => {
            const data = reportResult(await runDunning(),
              (d) => d.notConnected
                ? "dunning NOT_CONNECTED — no sender connected, reminders were NOT sent."
                : `dunning run report: ${d.headline}.`);
            if (data) setReport(data);
          }, "danger")}
        </div>
      </section>

      <section className="mh-card" id="wiring-taxonomy" aria-label="Notification taxonomy">
        <h2>Wiring — notification taxonomy</h2>
        <p>Decision only: nothing is delivered by checking. Email/WhatsApp
          stay SETUP_PENDING until a provider is connected.</p>
        {act("Load taxonomy", "tax-load", setupReason, async () => {
          const data = reportResult(await notificationTaxonomy(),
            () => "taxonomy loaded — outbound providers NOT_CONNECTED.");
          if (data) setReport(data);
        }, "primary")}
        {select("taxCategory", "Category *",
          NOTIFICATION_CATEGORIES.map((s) => ({ value: s, label: s })))}
        {text("taxSubject", "Subject id *")}
        {text("taxRecipient", "Recipient id *")}
        {select("taxChannel", "Channel *",
          NOTIFICATION_CHANNELS.map((s) => ({ value: s, label: s })))}
        {act("Check delivery decision", "tax-decide",
          need(["taxCategory", "taxSubject", "taxRecipient", "taxChannel"], setupReason),
          async () => {
            const data = reportResult(await taxonomyDecision({
              category: val("taxCategory"), subjectId: val("taxSubject"),
              recipientId: val("taxRecipient"), channels: [val("taxChannel")],
              ...(tenant ? { eventTenantId: tenant } : {}),
            }), () => "decision computed — nothing was delivered or recorded.");
            if (data) setReport(data);
          })}
      </section>

      <section className="mh-card" id="wiring-revenue-truth" aria-label="Revenue truth">
        <h2>Wiring — revenue truth</h2>
        <p>Adapters are NOT_CONNECTED until Super Admin connects a verified
          provider. Sync reports that honestly; it never claims synced.</p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {act("Load revenue-truth status", "rt-load", tenantReason, async () => {
            const data = reportResult(await revenueTruthStatus(tenant),
              () => "revenue-truth status loaded from the server.");
            if (data) setReport(data);
          }, "primary")}
        </div>
        {select("rtType", "Connection type",
          REVENUE_TRUTH_TYPES.map((s) => ({ value: s, label: s })))}
        {act("Request sync (Super Admin)", "rt-sync", need(["rtType"]), async () => {
          const data = reportResult(await revenueTruthSync(tenant, val("rtType")),
            (d) => d.notConnected
              ? `${val("rtType")} NOT_CONNECTED — no sync happened.`
              : `sync report: ${d.headline}.`);
          if (data) setReport(data);
        })}
        {select("rtKind", "Evaluate kind",
          ["STORE_VS_ADS", "CRM_ADMISSIONS_VS_ADS", "GBP_VS_CALLS", "OTHER"]
            .map((s) => ({ value: s, label: s })))}
        {select("rtLeft", "Left source",
          REVENUE_TRUTH_TYPES.map((s) => ({ value: s, label: s })))}
        {select("rtRight", "Right source",
          REVENUE_TRUTH_TYPES.map((s) => ({ value: s, label: s })))}
        {act("Evaluate", "rt-eval", need(["rtKind", "rtLeft", "rtRight"]), async () => {
          const data = reportResult(await revenueTruthEvaluate(tenant, {
            kind: val("rtKind"), leftType: val("rtLeft"), rightType: val("rtRight"),
          }), () => "evaluation loaded — numbers only from a real run row.");
          if (data) setReport(data);
        })}
      </section>

      {report ? (
        <section className="mh-card" aria-label="Wiring report">
          <h2>Wiring report — {report.headline}</h2>
          {report.notConnected
            ? <p><strong>NOT_CONNECTED / setup pending</strong> — quoted from the
              server; nothing was sent, synced or settled.</p> : null}
          <ul>{report.lines.map((line, i) => <li key={i}>{line}</li>)}</ul>
        </section>
      ) : null}
    </div>
  );
}
