"use client";
// R28-A operations panel: leads, reports, agreements, files, people,
// settings, audit, home summary, client money — each its own block,
// wired to the canonical /api/domain/* routes via lib/api/operations.
// Persisted truth only: every row and success message comes from a
// validated API response. Unconfigured API => "Not sent — setup
// pending", every write disabled with a visible reason, zero fetches.
// Surfaces the API fails closed (member creation, grant writes, file
// upload) are shown disabled-with-reason, never as dead buttons.
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ArtefactPreviewSlot } from "@/components/ui/ArtefactPreviewSlot";
import { isApiConfigured } from "@/lib/api/client";
import type { ApiResult } from "@/lib/api/contracts";
import {
  listSliceClients, listSliceProjects, listSliceTasks,
  type SliceClient, type SliceProject, type SliceTask,
} from "@/lib/api/vertical-slice";
import {
  approveOpsReport, assignOpsUserToClient, createOpsAgreement,
  createOpsLead, createOpsReport, getOpsClientMoney, getOpsHomeSummary,
  getOpsReport, getOpsTask, getOpsWorkload, listOpsAgreements,
  listOpsAudit, listOpsFiles, listOpsGrants, listOpsLeads,
  listOpsReports, listOpsSettings, listOpsUsers, publishOpsReport,
  submitOpsReport, transitionOpsAgreement, transitionOpsLead,
  transitionOpsProject, updateOpsReport, updateOpsSetting,
  type OpsAgreement, type OpsAuditEvent, type OpsFile, type OpsGrant,
  type OpsHomeSummary, type OpsLead, type OpsReport, type OpsSetting,
  type OpsUser,
} from "@/lib/api/operations";

const newKey = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
type Notice = { kind: "ok" | "pending" | "error"; text: string } | null;

function Field({
  id, label, hint, children,
}: {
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

export function OperationsPanel() {
  const configured = isApiConfigured();
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const keysRef = useRef<Record<string, string>>({});
  const keyFor = (form: string): string => (keysRef.current[form] ??= newKey());
  const rotateKey = (form: string) => { keysRef.current[form] = newKey(); };

  const [summary, setSummary] = useState<OpsHomeSummary | null>(null);
  const [clients, setClients] = useState<SliceClient[]>([]);
  const [projects, setProjects] = useState<SliceProject[]>([]);
  const [tasks, setTasks] = useState<SliceTask[]>([]);
  const [leads, setLeads] = useState<OpsLead[]>([]);
  const [reports, setReports] = useState<OpsReport[]>([]);
  const [agreements, setAgreements] = useState<OpsAgreement[]>([]);
  const [files, setFiles] = useState<OpsFile[]>([]);
  const [users, setUsers] = useState<OpsUser[]>([]);
  const [grants, setGrants] = useState<OpsGrant[]>([]);
  const [settings, setSettings] = useState<OpsSetting[]>([]);
  const [audit, setAudit] = useState<OpsAuditEvent[]>([]);
  const [loaded, setLoaded] = useState(false);

  // form state
  const [leadName, setLeadName] = useState("");
  const [leadSource, setLeadSource] = useState("");
  const [leadNiche, setLeadNiche] = useState("");
  const [reportClientId, setReportClientId] = useState("");
  const [reportTitle, setReportTitle] = useState("");
  const [reportStart, setReportStart] = useState("");
  const [reportEnd, setReportEnd] = useState("");
  const [reportSource, setReportSource] = useState("");
  const [reportSyncAt, setReportSyncAt] = useState("");
  const [verdicts, setVerdicts] = useState<Record<string, string>>({});
  const [badNews, setBadNews] = useState<Record<string, string>>({});
  const [summaryText, setSummaryText] = useState<Record<string, string>>({});
  const [agreementClientId, setAgreementClientId] = useState("");
  const [agreementTitle, setAgreementTitle] = useState("");
  const [agreementStart, setAgreementStart] = useState("");
  const [agreementEnd, setAgreementEnd] = useState("");
  const [assignUserId, setAssignUserId] = useState("");
  const [assignClientId, setAssignClientId] = useState("");
  const [assignKind, setAssignKind] = useState<"AM" | "TEAM">("TEAM");
  const [moneyClientId, setMoneyClientId] = useState("");
  const [settingKey, setSettingKey] = useState("");
  const [settingValue, setSettingValue] = useState("");
  const [detail, setDetail] = useState<string | null>(null);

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

  // Fetch (no state writes) is split from apply (state writes) so the
  // mount effect subscribes to the external API and applies the result
  // in the promise callback, with cancellation on unmount.
  const fetchSnapshot = useCallback(async () => {
    if (!configured) return null;
    const [sum, c, p, t, l, r, ag, f, u, g, st, au] = await Promise.all([
      getOpsHomeSummary(), listSliceClients(), listSliceProjects(),
      listSliceTasks(), listOpsLeads(), listOpsReports(),
      listOpsAgreements(), listOpsFiles(), listOpsUsers(),
      listOpsGrants(), listOpsSettings(), listOpsAudit(),
    ]);
    return { sum, c, p, t, l, r, ag, f, u, g, st, au };
  }, [configured]);

  const applySnapshot = useCallback((
    snapshot: NonNullable<Awaited<ReturnType<typeof fetchSnapshot>>>,
  ) => {
    const { sum, c, p, t, l, r, ag, f, u, g, st, au } = snapshot;
    const failed: string[] = [];
    const take = <T,>(res: ApiResult<T>, name: string, set: (d: T) => void) => {
      if (res.status === "ok") set(res.data); else failed.push(name);
    };
    take(sum, "summary", setSummary);
    take(c, "clients", setClients);
    take(p, "projects", setProjects);
    take(t, "tasks", setTasks);
    take(l, "leads", setLeads);
    take(r, "reports", setReports);
    take(ag, "agreements", setAgreements);
    take(f, "files", setFiles);
    take(u, "people", setUsers);
    take(g, "grants", setGrants);
    take(st, "settings", setSettings);
    take(au, "audit", setAudit);
    setLoaded(true);
    if (failed.length)
      setNotice({
        kind: "error",
        text: `Could not load: ${failed.join(", ")}. Your role may not read those, or the server is not ready — shown lists may be incomplete, nothing was invented.`,
      });
  }, []);

  const reload = useCallback(async () => {
    const snapshot = await fetchSnapshot();
    if (snapshot) applySnapshot(snapshot);
  }, [fetchSnapshot, applySnapshot]);

  useEffect(() => {
    let cancelled = false;
    void fetchSnapshot().then((snapshot) => {
      if (!cancelled && snapshot) applySnapshot(snapshot);
    });
    return () => { cancelled = true; };
  }, [fetchSnapshot, applySnapshot]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try { await fn(); } finally { setBusy(null); }
  };
  // R38-C: unconfigured reason stated once in the banner
  // (#ops-setup-notice); buttons/fields disabled, not repeated text.
  const clientName = (id: string) =>
    clients.find((c) => c.id === id)?.name ?? id;
  const emptyNote = (rows: unknown[], what: string) =>
    configured && loaded && rows.length === 0
      ? <p>No {what} returned by the server for your scope.</p> : null;

  return (
    <div style={{ display: "grid", gap: 20 }}>
      <header>
        {/* h1 lives in RouteShell topbar (R31-B). */}
        <p>Leads, reports, agreements, files, people, settings and audit —
          server-persisted truth only; nothing here is demo data.</p>
        {!configured ? (
          <p role="status" id="ops-setup-notice"><strong>Not sent — setup pending.</strong> No API is
            configured for this deployment, so nothing entered here is saved or sent. Fields and actions below stay disabled until setup is complete.</p>
        ) : null}
        {notice ? (
          <p role="status"><strong>
            {notice.kind === "ok" ? "Server confirmed: " : notice.kind === "pending" ? "" : "Failed: "}
          </strong>{notice.text}</p>
        ) : null}
        {detail ? <p role="status">{detail}</p> : null}
        <Button onClick={() => void reload()} disabled={!configured} aria-describedby={!configured ? "ops-setup-notice" : undefined}
          pending={busy === "reload"}>Reload from server</Button>
      </header>

      <section className="mh-card" aria-label="Roster summary">
        <h2>Roster summary</h2>
        {summary ? (
          <p>
            {summary.rosterTotal} clients in your scope — {summary.setupPending} setup
            pending, {summary.onboarding} onboarding, {summary.active} active,{" "}
            {summary.paused} paused, {summary.offboarding} offboarding,{" "}
            {summary.archived} archived, {summary.churned} churned.
            Source: {summary.source}.{" "}
            {summary.retainerTotal === null
              ? "Retainer total: not added yet / not visible to your role — never shown as zero."
              : `Retainer total ${summary.currency ?? ""} ${summary.retainerTotal}.`}
          </p>
        ) : <p>Summary loads from the server when the API is configured.</p>}
        <Field id="ops-money-client" label="Client money (Super Admin / assigned AM only)">
          <select disabled={!configured} id="ops-money-client" className="mh-input" value={moneyClientId}
            onChange={(e) => setMoneyClientId(e.target.value)}>
            <option value="">Select client…</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Button disabled={!configured} aria-describedby={!configured ? "ops-setup-notice" : undefined} pending={busy === "money"}
          onClick={() => void run("money", async () => {
            const data = report(await getOpsClientMoney(moneyClientId), (d) =>
              d.retainerAmount === null
                ? `retainer for ${clientName(d.clientId)}: not added yet.`
                : `retainer for ${clientName(d.clientId)}: ${d.currency} ${d.retainerAmount}.`);
            void data;
          })}>Read client money</Button>
      </section>

      <section className="mh-card" aria-label="Leads">
        <h2>Leads</h2>
        <Field id="ops-lead-name" label="Lead name">
          <input disabled={!configured} id="ops-lead-name" className="mh-input" value={leadName}
            onChange={(e) => { setLeadName(e.target.value); rotateKey("lead"); }} />
        </Field>
        <Field id="ops-lead-source" label="Source">
          <input disabled={!configured} id="ops-lead-source" className="mh-input" value={leadSource}
            onChange={(e) => { setLeadSource(e.target.value); rotateKey("lead"); }} />
        </Field>
        <Field id="ops-lead-niche" label="Niche">
          <input disabled={!configured} id="ops-lead-niche" className="mh-input" value={leadNiche}
            onChange={(e) => { setLeadNiche(e.target.value); rotateKey("lead"); }} />
        </Field>
        <Button variant="primary" disabled={!configured} aria-describedby={!configured ? "ops-setup-notice" : undefined}
          pending={busy === "lead"} pendingLabel="Creating lead…"
          onClick={() => void run("lead", async () => {
            const data = report(await createOpsLead({
              name: leadName.trim(), source: leadSource.trim(),
              niche: leadNiche.trim(), idempotencyKey: keyFor("lead"),
            }), (d) => `lead "${d.name}" created (${d.status}).`);
            if (data) { setLeadName(""); rotateKey("lead"); await reload(); }
          })}>Create lead</Button>
        <p className="mh-field-hint">
          Won needs an accepted proposal on the server — it is not offered
          as a one-click stage here.
        </p>
        <ul>
          {leads.map((l) => (
            <li key={l.id} style={{ marginBottom: 10 }}>
              {l.name} — {l.status}
              {l.estimatedValue !== undefined ? ` · value ${l.estimatedValue}` : ""}{" "}
              {(["CONTACTED", "PROPOSAL", "LOST"] as const)
                .filter((to) => to !== l.status)
                .map((to) => (
                  <Button key={to} disabled={!configured} aria-describedby={!configured ? "ops-setup-notice" : undefined}
                    pending={busy === `lead-${l.id}-${to}`}
                    onClick={() => void run(`lead-${l.id}-${to}`, async () => {
                      if (report(await transitionOpsLead(l.id, to),
                        (d) => `lead "${d.name}" is ${d.status}.`)) await reload();
                    })}>Move to {to}</Button>
                ))}
            </li>
          ))}
        </ul>
        {emptyNote(leads, "leads")}
      </section>

      <section className="mh-card" aria-label="Reports">
        <h2>Reports</h2>
        <Field id="ops-report-client" label="Client">
          <select disabled={!configured} id="ops-report-client" className="mh-input" value={reportClientId}
            onChange={(e) => { setReportClientId(e.target.value); rotateKey("report"); }}>
            <option value="">Select client…</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field id="ops-report-title" label="Report title">
          <input disabled={!configured} id="ops-report-title" className="mh-input" value={reportTitle}
            onChange={(e) => { setReportTitle(e.target.value); rotateKey("report"); }} />
        </Field>
        <Field id="ops-report-start" label="Period start">
          <input disabled={!configured} id="ops-report-start" className="mh-input" type="date" value={reportStart}
            onChange={(e) => { setReportStart(e.target.value); rotateKey("report"); }} />
        </Field>
        <Field id="ops-report-end" label="Period end">
          <input disabled={!configured} id="ops-report-end" className="mh-input" type="date" value={reportEnd}
            onChange={(e) => { setReportEnd(e.target.value); rotateKey("report"); }} />
        </Field>
        <Field id="ops-report-source" label="Data source">
          <input disabled={!configured} id="ops-report-source" className="mh-input" value={reportSource}
            onChange={(e) => { setReportSource(e.target.value); rotateKey("report"); }} />
        </Field>
        <Field id="ops-report-sync" label="Last sync time from that source"
          hint="Enter the source's real last-sync time. It is never defaulted to now — that would fake freshness.">
          <input disabled={!configured} id="ops-report-sync" className="mh-input" type="datetime-local"
            value={reportSyncAt}
            onChange={(e) => { setReportSyncAt(e.target.value); rotateKey("report"); }} />
        </Field>
        <Button variant="primary" disabled={!configured} aria-describedby={!configured ? "ops-setup-notice" : undefined}
          pending={busy === "report"} pendingLabel="Creating report…"
          onClick={() => void run("report", async () => {
            const data = report(await createOpsReport({
              clientId: reportClientId, title: reportTitle.trim(),
              periodStart: reportStart, periodEnd: reportEnd,
              source: reportSource.trim(),
              lastSyncAt: reportSyncAt ? new Date(reportSyncAt).toISOString() : "",
              idempotencyKey: keyFor("report"),
            }), (d) => `report "${d.title}" created (${d.status}, v${d.version}).`);
            if (data) { setReportTitle(""); rotateKey("report"); await reload(); }
          })}>Create report</Button>
        <ul>
          {reports.map((r) => (
            <li key={r.id} style={{ display: "grid", gap: 10, marginBottom: 20 }}>
              <span>
                <strong>{r.title}</strong> — {clientName(r.clientId)}, {r.status},
                exact version v{r.version}, revision {r.revision}
                {r.publishedAt ? `, published ${r.publishedAt}` : ""}
                {r.verdict ? ` · verdict: ${r.verdict}` : ""}
                {r.badNews ? ` · bad news: ${r.badNews}` : ""}
              </span>
              <Field id={`ops-report-summary-${r.id}`} label="Summary section">
                <textarea disabled={!configured} id={`ops-report-summary-${r.id}`} className="mh-input mh-textarea"
                  value={summaryText[r.id] ?? r.sections.summary ?? ""}
                  onChange={(e) => setSummaryText((s) => ({ ...s, [r.id]: e.target.value }))} />
              </Field>
              <Field id={`ops-report-verdict-${r.id}`} label="Verdict">
                <input disabled={!configured} id={`ops-report-verdict-${r.id}`} className="mh-input"
                  value={verdicts[r.id] ?? r.verdict ?? ""}
                  onChange={(e) => setVerdicts((s) => ({ ...s, [r.id]: e.target.value }))} />
              </Field>
              <Field id={`ops-report-badnews-${r.id}`} label="Bad news (set together with verdict)">
                <input disabled={!configured} id={`ops-report-badnews-${r.id}`} className="mh-input"
                  value={badNews[r.id] ?? r.badNews ?? ""}
                  onChange={(e) => setBadNews((s) => ({ ...s, [r.id]: e.target.value }))} />
              </Field>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                <Button disabled={!configured} aria-describedby={!configured ? "ops-setup-notice" : undefined} pending={busy === `report-save-${r.id}`}
                  onClick={() => void run(`report-save-${r.id}`, async () => {
                    const verdict = (verdicts[r.id] ?? r.verdict ?? "").trim();
                    const bad = (badNews[r.id] ?? r.badNews ?? "").trim();
                    const data = report(await updateOpsReport(r.id, {
                      sections: { summary: summaryText[r.id] ?? r.sections.summary ?? "" },
                      ...(verdict || bad ? { verdict, badNews: bad } : {}),
                      expectedRevision: r.revision,
                      idempotencyKey: keyFor(`report-save-${r.id}-${r.revision}`),
                    }), (d) => `report "${d.title}" saved at revision ${d.revision}.`);
                    if (data) await reload();
                  })}>Save report</Button>
                <Button disabled={!configured} aria-describedby={!configured ? "ops-setup-notice" : undefined} pending={busy === `report-open-${r.id}`}
                  onClick={() => void run(`report-open-${r.id}`, async () => {
                    const data = report(await getOpsReport(r.id),
                      (d) => `report "${d.title}" v${d.version} (${d.status}) re-read from server.`);
                    if (data) setDetail(
                      `Report ${data.title}: sections ${Object.keys(data.sections).join(", ") || "none yet"}.`);
                  })}>Re-read</Button>
                {r.status === "DRAFT" ? (
                  <Button disabled={!configured} aria-describedby={!configured ? "ops-setup-notice" : undefined} pending={busy === `report-submit-${r.id}`}
                    onClick={() => void run(`report-submit-${r.id}`, async () => {
                      if (report(await submitOpsReport(r.id, keyFor(`report-submit-${r.id}`)),
                        (d) => `report "${d.title}" submitted (${d.status}).`)) await reload();
                    })}>Submit for review</Button>
                ) : null}
                {r.status === "IN_REVIEW" ? (
                  <Button variant="primary" disabled={!configured} aria-describedby={!configured ? "ops-setup-notice" : undefined}
                    pending={busy === `report-approve-${r.id}`}
                    onClick={() => void run(`report-approve-${r.id}`, async () => {
                      if (report(await approveOpsReport(
                        r.id, r.version, keyFor(`report-approve-${r.id}-${r.version}`)),
                        (d) => `report "${d.title}" v${d.version} is ${d.status}.`)) await reload();
                    })}>Approve v{r.version}</Button>
                ) : null}
                {r.status === "APPROVED" ? (
                  <Button variant="primary" disabled={!configured} aria-describedby={!configured ? "ops-setup-notice" : undefined}
                    pending={busy === `report-publish-${r.id}`}
                    onClick={() => void run(`report-publish-${r.id}`, async () => {
                      if (report(await publishOpsReport(r.id, keyFor(`report-publish-${r.id}`)),
                        (d) => `report "${d.title}" is ${d.status}.`)) await reload();
                    })}>Publish</Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
        {emptyNote(reports, "reports")}
      </section>

      <section className="mh-card" aria-label="Agreements">
        <h2>Agreements</h2>
        <Field id="ops-agreement-client" label="Client">
          <select disabled={!configured} id="ops-agreement-client" className="mh-input" value={agreementClientId}
            onChange={(e) => { setAgreementClientId(e.target.value); rotateKey("agreement"); }}>
            <option value="">Select client…</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field id="ops-agreement-title" label="Title"
          hint="Required by the API but not stored yet — the contract has no title column. Dates below are the stored truth.">
          <input disabled={!configured} id="ops-agreement-title" className="mh-input" value={agreementTitle}
            onChange={(e) => { setAgreementTitle(e.target.value); rotateKey("agreement"); }} />
        </Field>
        <Field id="ops-agreement-start" label="Start date">
          <input disabled={!configured} id="ops-agreement-start" className="mh-input" type="date" value={agreementStart}
            onChange={(e) => { setAgreementStart(e.target.value); rotateKey("agreement"); }} />
        </Field>
        <Field id="ops-agreement-end" label="End date">
          <input disabled={!configured} id="ops-agreement-end" className="mh-input" type="date" value={agreementEnd}
            onChange={(e) => { setAgreementEnd(e.target.value); rotateKey("agreement"); }} />
        </Field>
        <Button variant="primary" disabled={!configured} aria-describedby={!configured ? "ops-setup-notice" : undefined}
          pending={busy === "agreement"} pendingLabel="Creating agreement…"
          onClick={() => void run("agreement", async () => {
            const data = report(await createOpsAgreement({
              clientId: agreementClientId, title: agreementTitle.trim(),
              startDate: agreementStart, endDate: agreementEnd,
              idempotencyKey: keyFor("agreement"),
            }), (d) => `agreement for ${clientName(d.clientId)} created (${d.status}).`);
            if (data) { rotateKey("agreement"); await reload(); }
          })}>Create agreement</Button>
        <ul>
          {agreements.map((a) => (
            <li key={a.id} style={{ marginBottom: 10 }}>
              {clientName(a.clientId)} — {a.status}{" "}
              {(["SENT", "EXPIRED", "VOID"] as const)
                .filter((to) => to !== a.status)
                .map((to) => (
                  <Button key={to} disabled={!configured} aria-describedby={!configured ? "ops-setup-notice" : undefined}
                    pending={busy === `agreement-${a.id}-${to}`}
                    onClick={() => void run(`agreement-${a.id}-${to}`, async () => {
                      if (report(await transitionOpsAgreement(a.id, to),
                        (d) => `agreement is ${d.status}.`)) await reload();
                    })}>Move to {to}</Button>
                ))}{" "}
              <Button disabledReason="Marking SIGNED needs signature-provider proof — a staff click is not a signature. Setup pending.">
                Mark signed
              </Button>
            </li>
          ))}
        </ul>
        {emptyNote(agreements, "agreements")}
      </section>

      <section className="mh-card" aria-label="Files">
        <h2>Files</h2>
        <ArtefactPreviewSlot versionLabel="the selected file version" />
        <p>
          <Button disabledReason="Upload is NOT_CONNECTED — no object storage is connected, so no file bytes can be stored yet.">
            Upload file
          </Button>
        </p>
        <ul>
          {files.map((f) => (
            <li key={f.id} style={{ marginBottom: 10 }}>
              {f.name} — {clientName(f.clientId)}
              {f.mime ? ` · ${f.mime}` : ""}
              {f.sizeBytes !== undefined ? ` · ${f.sizeBytes} bytes` : ""}
              {` · visibility ${f.visibility}`}{" "}
              <Button disabledReason="Preview is NOT_CONNECTED — signed preview URLs are setup pending; no bytes are shown.">
                Preview
              </Button>
            </li>
          ))}
        </ul>
        {emptyNote(files, "files")}
      </section>

      <section className="mh-card" aria-label="People">
        <h2>People</h2>
        <p>
          <Button disabledReason="Member creation needs the Keycloak identity/invite flow — setup pending. No pending user is fabricated here.">
            Add member
          </Button>{" "}
          <Button disabledReason="Grant writes live on the admin power-grants surface, not this legacy path — setup pending here.">
            Grant permission
          </Button>
        </p>
        <ul>
          {users.map((u) => (
            <li key={u.id} style={{ marginBottom: 10 }}>
              {u.name} — {u.role}{u.specialist ? ` · ${u.specialist}` : ""}
              {u.active ? "" : " · inactive"}
              {u.capacityHoursPerWeek === null
                ? " · capacity not added yet"
                : ` · capacity ${u.capacityHoursPerWeek}h/week`}{" "}
              <Button disabled={!configured} aria-describedby={!configured ? "ops-setup-notice" : undefined} pending={busy === `workload-${u.id}`}
                onClick={() => void run(`workload-${u.id}`, async () => {
                  const data = report(await getOpsWorkload(u.id), (d) =>
                    `workload for ${u.name}: ${d.openTaskCount} open tasks, ${d.allocatedOpenHours}h allocated` +
                    (d.remainingHours === null
                      ? ", capacity not added yet."
                      : `, ${d.remainingHours}h remaining.`));
                  void data;
                })}>Workload</Button>
            </li>
          ))}
        </ul>
        {emptyNote(users, "people")}
        <h3>Your power grants</h3>
        <ul>
          {grants.map((g) => (
            <li key={g.id}>
              {g.permission}
              {g.clientId ? ` · client ${clientName(g.clientId)}` : " · agency-wide"}
              {g.expiresAt ? ` · expires ${g.expiresAt}` : " · no expiry"}
              {g.revokedAt ? ` · revoked ${g.revokedAt}` : ""}
            </li>
          ))}
        </ul>
        {emptyNote(grants, "grants")}
        <h3>Assign person to client</h3>
        <Field id="ops-assign-user" label="Person">
          <select disabled={!configured} id="ops-assign-user" className="mh-input" value={assignUserId}
            onChange={(e) => { setAssignUserId(e.target.value); rotateKey("assign"); }}>
            <option value="">Select person…</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.role})</option>)}
          </select>
        </Field>
        <Field id="ops-assign-client" label="Client">
          <select disabled={!configured} id="ops-assign-client" className="mh-input" value={assignClientId}
            onChange={(e) => { setAssignClientId(e.target.value); rotateKey("assign"); }}>
            <option value="">Select client…</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field id="ops-assign-kind" label="Assignment kind">
          <select disabled={!configured} id="ops-assign-kind" className="mh-input" value={assignKind}
            onChange={(e) => { setAssignKind(e.target.value as "AM" | "TEAM"); rotateKey("assign"); }}>
            <option value="AM">Account manager</option>
            <option value="TEAM">Team</option>
          </select>
        </Field>
        <Button variant="primary" disabled={!configured} aria-describedby={!configured ? "ops-setup-notice" : undefined}
          pending={busy === "assign"} pendingLabel="Assigning…"
          onClick={() => void run("assign", async () => {
            const data = report(await assignOpsUserToClient({
              userId: assignUserId, clientId: assignClientId, kind: assignKind,
              idempotencyKey: keyFor("assign"),
            }), (d) => `assignment saved (${d.kind}, active: ${d.active}).`);
            if (data) rotateKey("assign");
          })}>Assign</Button>
      </section>

      <section className="mh-card" aria-label="Projects and tasks">
        <h2>Projects and tasks</h2>
        <ul>
          {projects.map((p) => (
            <li key={p.id} style={{ marginBottom: 10 }}>
              {p.title} — {clientName(p.clientId)}, {p.status}{" "}
              {(["ACTIVE", "ON_HOLD", "DONE", "CANCELLED"] as const)
                .filter((to) => to !== p.status)
                .map((to) => (
                  <Button key={to} disabled={!configured} aria-describedby={!configured ? "ops-setup-notice" : undefined}
                    pending={busy === `project-${p.id}-${to}`}
                    onClick={() => void run(`project-${p.id}-${to}`, async () => {
                      if (report(await transitionOpsProject(p.id, to),
                        (d) => `project "${d.title}" is ${d.status}.`)) await reload();
                    })}>Move to {to}</Button>
                ))}
            </li>
          ))}
        </ul>
        {emptyNote(projects, "projects")}
        <ul>
          {tasks.map((t) => (
            <li key={t.id} style={{ marginBottom: 10 }}>
              {t.title} — {t.status}{" "}
              <Button disabled={!configured} aria-describedby={!configured ? "ops-setup-notice" : undefined} pending={busy === `task-${t.id}`}
                onClick={() => void run(`task-${t.id}`, async () => {
                  const data = report(await getOpsTask(t.id),
                    (d) => `task "${d.title}" re-read from server (${d.status}).`);
                  if (data) setDetail(
                    `Task ${data.title}: ${data.status}` +
                    (data.brief ? ` · brief: ${data.brief}` : "") +
                    (data.blockedReason ? ` · blocked: ${data.blockedReason}` : ""));
                })}>Open task</Button>
            </li>
          ))}
        </ul>
        {emptyNote(tasks, "tasks")}
      </section>

      <section className="mh-card" aria-label="Settings">
        <h2>Settings</h2>
        <ul>
          {settings.map((s) => (
            <li key={s.key} style={{ overflowWrap: "anywhere" }}>
              {s.key} = {JSON.stringify(s.value)} · updated {s.updatedAt}
            </li>
          ))}
        </ul>
        {emptyNote(settings, "settings")}
        <Field id="ops-setting-key" label="Setting key">
          <input disabled={!configured} id="ops-setting-key" className="mh-input" value={settingKey}
            onChange={(e) => { setSettingKey(e.target.value); rotateKey("setting"); }} />
        </Field>
        <Field id="ops-setting-value" label="Value (JSON)"
          hint='Example: true, 14, or "text". Invalid JSON is refused here — nothing is sent.'>
          <textarea disabled={!configured} id="ops-setting-value" className="mh-input mh-textarea" value={settingValue}
            onChange={(e) => { setSettingValue(e.target.value); rotateKey("setting"); }} />
        </Field>
        <Button variant="primary" disabled={!configured} aria-describedby={!configured ? "ops-setup-notice" : undefined}
          pending={busy === "setting"} pendingLabel="Saving setting…"
          onClick={() => void run("setting", async () => {
            let value: unknown;
            try {
              value = JSON.parse(settingValue);
            } catch {
              setNotice({ kind: "error", text: "Value is not valid JSON — nothing was sent." });
              return;
            }
            const data = report(await updateOpsSetting({
              key: settingKey.trim(), value, idempotencyKey: keyFor("setting"),
            }), (d) => `setting "${d.key}" saved.`);
            if (data) { rotateKey("setting"); await reload(); }
          })}>Save setting</Button>
      </section>

      <section className="mh-card" aria-label="Audit">
        <h2>Audit</h2>
        <ul>
          {audit.slice(0, 50).map((e) => (
            <li key={e.id}>
              #{e.seq} {e.at} — {e.action}
              {e.entityType ? ` · ${e.entityType}` : ""} · actor {e.actorId}
            </li>
          ))}
        </ul>
        {audit.length > 50 ? <p>Showing first 50 of {audit.length} events returned.</p> : null}
        {emptyNote(audit, "audit events")}
      </section>
    </div>
  );
}
