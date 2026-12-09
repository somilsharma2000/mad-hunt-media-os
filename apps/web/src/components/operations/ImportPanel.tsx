"use client";
// R31-B import UI — caller for the R30-B import routes (template,
// clients dry-run/commit, tenant dry-run/commit), which shipped
// disabled-with-reason for lack of a web UI. Flow is dry-run first:
// commit unlocks only for the exact payload the server just checked
// (bound by expectedContentHash), editing the payload re-locks it.
// Unconfigured deployment: every action disabled with the setup-
// pending reason, zero fetches, zero fake success. Server enforces
// SA/Admin (invoices Super Admin only); this panel only says so.
import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { isApiConfigured } from "@/lib/api/client";
import {
  IMPORT_ENTITIES,
  commitClientImport,
  commitTenantImport,
  dryRunClientImport,
  dryRunTenantImport,
  getImportTemplate,
  type ImportEntity,
  type ImportReport,
  type ImportTemplate,
} from "@/lib/api/import";
import type { ApiResult } from "@/lib/api/contracts";

const ENTITY_LABELS: Record<ImportEntity, string> = {
  clients: "Clients",
  contacts: "Contacts",
  tasks: "Tasks",
  invoices: "Invoices (Super Admin only)",
};

const newKey = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `import-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export function ImportPanel() {
  const configured = isApiConfigured();
  const [entity, setEntity] = useState<ImportEntity>("clients");
  const [tenantId, setTenantId] = useState("");
  const [format, setFormat] = useState<"csv" | "json">("csv");
  const [content, setContent] = useState("");
  const [template, setTemplate] = useState<ImportTemplate | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  // Payload fingerprint the last dry-run checked; commit is bound to
  // it, so any edit after dry-run disables commit until re-checked.
  const [checkedPayload, setCheckedPayload] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const commitKeyRef = useRef<string>(newKey());

  const tenantScoped = entity !== "clients";
  const payloadKey = `${entity}|${tenantId.trim()}|${format}|${content}`;
  const setupReason = configured
    ? undefined
    : "Not sent — setup pending: no API is configured for this deployment.";
  const dryRunReason =
    setupReason ??
    (!content.trim()
      ? "Paste or choose a file first — there is nothing to check yet."
      : tenantScoped && !tenantId.trim()
        ? "Enter the target client (tenant) id first — rows import into that client only."
        : undefined);
  const commitReason =
    setupReason ??
    (report === null || checkedPayload !== payloadKey
      ? "Run a dry-run on this exact file first — commit only sends what the server just checked."
      : report.counts.error > 0 || report.counts.conflict > 0
        ? "Fix the row errors/conflicts from the dry-run first — commit is all-or-nothing."
        : report.committed
          ? "Already committed — run a fresh dry-run to import again."
          : undefined);

  const invalidate = () => {
    setReport(null);
    setCheckedPayload(null);
    commitKeyRef.current = newKey();
  };

  const showResult = <T,>(
    res: ApiResult<T>,
    ok: (data: T) => string,
  ): T | null => {
    if (res.status === "ok") {
      setNotice(ok(res.data));
      return res.data;
    }
    setNotice(
      res.status === "setup_pending"
        ? `Not sent — setup pending. ${res.message}`
        : `Failed: ${res.message}`,
    );
    return null;
  };

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };

  const loadTemplate = () =>
    run("template", async () => {
      const data = showResult(await getImportTemplate(entity), (t) =>
        `Template loaded from the server for ${t.entity}.`,
      );
      if (data) setTemplate(data);
    });

  const dryRun = () =>
    run("dry-run", async () => {
      const payload = { format, content };
      const res = tenantScoped
        ? await dryRunTenantImport(
            tenantId.trim(),
            entity as Exclude<ImportEntity, "clients">,
            payload,
          )
        : await dryRunClientImport(payload);
      const data = showResult(res, (r) =>
        `Dry-run checked by the server: ${r.counts.create} to create, ` +
        `${r.counts.skip} already present, ${r.counts.conflict} conflict, ` +
        `${r.counts.error} error. Nothing was written.`,
      );
      if (data) {
        setReport(data);
        setCheckedPayload(payloadKey);
      }
    });

  const commit = () =>
    run("commit", async () => {
      if (!report) return;
      const payload = { format, content };
      const binding = {
        idempotencyKey: commitKeyRef.current,
        expectedContentHash: report.contentHash,
      };
      const res = tenantScoped
        ? await commitTenantImport(
            tenantId.trim(),
            entity as Exclude<ImportEntity, "clients">,
            payload,
            binding,
          )
        : await commitClientImport(payload, binding);
      const data = showResult(res, (r) =>
        r.committed
          ? `Server confirmed: import committed — ${r.counts.create} created, ` +
            `${r.counts.skip} skipped${r.replayed ? " (replay of the original batch)" : ""}.`
          : `Not committed — the server blocked this batch ` +
            `(${r.counts.conflict} conflict, ${r.counts.error} error). Nothing was written.`,
      );
      if (data) setReport(data);
    });

  const problemRows = report?.rows.filter(
    (r) => r.action === "error" || r.action === "conflict",
  );

  return (
    <section className="mh-card" aria-label="Data import">
      <h2 style={{ marginTop: 0 }}>Data import</h2>
      <p style={{ fontSize: 14, lineHeight: 1.55 }}>
        Import clients, contacts, tasks or invoices from CSV/JSON.
        Dry-run first — the server checks every row and writes nothing;
        commit then sends exactly what was checked. Super Admin / Admin
        only, invoices Super Admin only (enforced on the server).
      </p>
      {!configured ? (
        <p role="status" id="import-setup-notice">
          <strong>Not sent — setup pending.</strong> No API is configured
          for this deployment, so nothing entered here is saved or sent.
          Fields and actions below stay disabled until setup is complete.
        </p>
      ) : null}
      {notice ? (
        <p role="status">
          <strong>{notice}</strong>
        </p>
      ) : null}

      <div style={{ display: "grid", gap: 14 }}>
        <div className="mh-field">
          <label className="mh-field-label" htmlFor="import-entity">
            What to import
          </label>
          <select disabled={!configured}
            id="import-entity"
            className="mh-input"
            value={entity}
            onChange={(e) => {
              setEntity(e.target.value as ImportEntity);
              setTemplate(null);
              invalidate();
            }}
          >
            {IMPORT_ENTITIES.map((e) => (
              <option key={e} value={e}>
                {ENTITY_LABELS[e]}
              </option>
            ))}
          </select>
        </div>

        {tenantScoped ? (
          <div className="mh-field">
            <label className="mh-field-label" htmlFor="import-tenant">
              Target client (tenant) id
            </label>
            <input disabled={!configured}
              id="import-tenant"
              className="mh-input"
              value={tenantId}
              onChange={(e) => {
                setTenantId(e.target.value);
                invalidate();
              }}
              placeholder="Client id the rows belong to"
            />
          </div>
        ) : null}

        <div>
          <Button
            disabled={!configured} aria-describedby={!configured ? "import-setup-notice" : undefined} disabledReason={configured ? setupReason : undefined}
            pending={busy === "template"}
            pendingLabel="Loading template…"
            onClick={() => void loadTemplate()}
          >
            Load {ENTITY_LABELS[entity]} template from server
          </Button>
          {template && template.entity === entity ? (
            <div style={{ fontSize: 13, lineHeight: 1.55, marginTop: 10 }}>
              <p style={{ margin: "0 0 6px" }}>
                Required columns: {template.requiredColumns.join(", ")}.
                {template.optionalColumns.length > 0
                  ? ` Optional: ${template.optionalColumns.join(", ")}.`
                  : ""}{" "}
                Duplicate check: {template.naturalKey}.
              </p>
              <ul style={{ margin: "0 0 6px", paddingLeft: 18 }}>
                {template.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
              <pre
                aria-label="Example CSV from the server template"
                style={{
                  margin: 0,
                  padding: 12,
                  overflowX: "auto",
                  background: "var(--surface-raised)",
                  border: "1px solid var(--border)",
                  borderRadius: 10,
                  fontSize: 12,
                }}
              >
                {template.exampleCsv}
              </pre>
            </div>
          ) : null}
        </div>

        <div className="mh-field">
          <label className="mh-field-label" htmlFor="import-format">
            File format
          </label>
          <select disabled={!configured}
            id="import-format"
            className="mh-input"
            value={format}
            onChange={(e) => {
              setFormat(e.target.value as "csv" | "json");
              invalidate();
            }}
          >
            <option value="csv">CSV</option>
            <option value="json">JSON</option>
          </select>
        </div>

        <div className="mh-field">
          <label className="mh-field-label" htmlFor="import-file">
            Choose a file (fills the box below — nothing is sent yet)
          </label>
          <input disabled={!configured}
            id="import-file"
            className="mh-input"
            type="file"
            accept=".csv,.json,.txt"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              void file.text().then((text) => {
                setContent(text);
                setFormat(file.name.toLowerCase().endsWith(".json") ? "json" : "csv");
                invalidate();
              });
            }}
          />
        </div>

        <div className="mh-field">
          <label className="mh-field-label" htmlFor="import-content">
            File contents
          </label>
          <textarea disabled={!configured}
            id="import-content"
            className="mh-input mh-textarea"
            value={content}
            rows={8}
            onChange={(e) => {
              setContent(e.target.value);
              invalidate();
            }}
            placeholder="Paste CSV or JSON rows here, or choose a file above."
          />
        </div>

        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-start" }}>
          <Button
            variant="primary"
            disabled={!configured} aria-describedby={!configured ? "import-setup-notice" : undefined} disabledReason={configured ? dryRunReason : undefined}
            pending={busy === "dry-run"}
            pendingLabel="Checking on server…"
            onClick={() => void dryRun()}
          >
            Dry-run check
          </Button>
          <Button
            disabled={!configured} aria-describedby={!configured ? "import-setup-notice" : undefined} disabledReason={configured ? commitReason : undefined}
            pending={busy === "commit"}
            pendingLabel="Committing…"
            onClick={() => void commit()}
          >
            Commit import
          </Button>
        </div>

        {report ? (
          <div style={{ fontSize: 13, lineHeight: 1.55 }}>
            <p style={{ margin: "0 0 6px" }}>
              Server report ({report.mode}): {report.counts.total} rows —{" "}
              {report.counts.create} create, {report.counts.skip} skip,{" "}
              {report.counts.conflict} conflict, {report.counts.error} error.
              {report.committed ? " Committed." : " Nothing written."}
            </p>
            {problemRows && problemRows.length > 0 ? (
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {problemRows.slice(0, 20).map((r) => (
                  <li key={r.row}>
                    Row {r.row} ({r.action})
                    {r.errors.length > 0
                      ? `: ${r.errors.map((e) => `${e.field} — ${e.message}`).join("; ")}`
                      : r.note
                        ? `: ${r.note}`
                        : ""}
                  </li>
                ))}
                {problemRows.length > 20 ? (
                  <li>…and {problemRows.length - 20} more problem rows.</li>
                ) : null}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
