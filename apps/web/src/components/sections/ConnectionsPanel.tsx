"use client";
// R32-A — Super Admin connections panel: the ONE section where the
// founder connects platforms post-launch (R31-A API, 7 routes).
// Laws: SA-only (parent section refuses other roles; this panel
// re-refuses defence-in-depth, server enforces SUPER_ADMIN);
// tenant/client pinning visible on every slot; honest states only
// (PENDING_APPROVAL / NOT_CONNECTED — "connected" needs server
// providerVerified); unconfigured API = every action disabled with
// reason, zero fetches; secrets are write-only (password input,
// cleared on submit, never rendered back).
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { isApiConfigured } from "@/lib/api/client";
import type { ApiResult } from "@/lib/api/contracts";
import {
  connectionPinLabel,
  connectionStatusLabel,
  createConnection,
  getConnection,
  listConnections,
  manualClosureDeepLink,
  recordManualRevokeClosure,
  revokeConnection,
  storeConnectionCredential,
  testConnection,
  updateConnection,
  type ConnectionSlot,
  type ConnectionsList,
} from "@/lib/api/connections";
import type { Role } from "@/lib/theme";

const newKey = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `conn-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export function ConnectionsPanel({ role }: { role: Role }) {
  const configured = isApiConfigured();
  const [list, setList] = useState<ConnectionsList | null>(null);
  const [filter, setFilter] = useState<"all" | "agency" | "client">("all");
  const [filterTenant, setFilterTenant] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Create-slot form: scope is an explicit choice, never defaulted
  // silently to a client.
  const [scope, setScope] = useState<"agency" | "client">("agency");
  const [tenantId, setTenantId] = useState("");
  const [type, setType] = useState("");
  const [label, setLabel] = useState("");
  const [externalAccountId, setExternalAccountId] = useState("");
  const createKeyRef = useRef(newKey());
  // Per-slot transient state, keyed by slot id.
  const [credential, setCredential] = useState<Record<string, string>>({});
  const [editLabel, setEditLabel] = useState<Record<string, string>>({});
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);
  // R37-A manual-closure block: evidence (fresh slot read) must be
  // loaded for the exact connection id before recording unlocks.
  // R37-A exact deep link: ?manualClosureConnection= only prefills
  // the selector (read once at mount; this panel mounts client-side
  // behind the role gate). Nothing is trusted from the URL.
  const [closureId, setClosureId] = useState(() =>
    typeof window === "undefined"
      ? ""
      : (new URLSearchParams(window.location.search).get(
          "manualClosureConnection",
        ) ?? ""),
  );
  // Clock as state (not render-time Date.now) for the future check.
  const [closureNowMs, setClosureNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setClosureNowMs(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const [closureEvidence, setClosureEvidence] =
    useState<ConnectionSlot | null>(null);
  const [closureNote, setClosureNote] = useState("");
  const [closurePerformedBy, setClosurePerformedBy] = useState("");
  const [closurePerformedAt, setClosurePerformedAt] = useState("");
  const [closureDedupeKey, setClosureDedupeKey] = useState("");
  // Stable idempotency key per exact payload: retrying the same
  // assertion replays server-side; editing the payload mints a new
  // key instead of tripping the same-key/different-payload 409.
  const closureKeyRef = useRef<{ fingerprint: string; key: string }>({
    fingerprint: "",
    key: newKey(),
  });

  if (role !== "super_admin") {
    return (
      <section className="mh-card" aria-label="Connections">
        <h2 style={{ marginTop: 0 }}>Connections</h2>
        <p role="alert">
          Connections are managed by the Super Admin only — this section
          is not part of your view.
        </p>
      </section>
    );
  }

  const setupReason = configured
    ? undefined
    : "Not sent — setup pending: no API is configured for this deployment.";
  const encryptionBlocked =
    list !== null && list.encryption.state !== "CONFIGURED";

  const show = <T,>(res: ApiResult<T>, ok: (d: T) => string): T | null => {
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
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };
  const upsert = (slot: ConnectionSlot) =>
    setList((prev) =>
      prev
        ? {
            ...prev,
            slots: prev.slots.some((s) => s.id === slot.id)
              ? prev.slots.map((s) => (s.id === slot.id ? slot : s))
              : [...prev.slots, slot],
          }
        : prev,
    );

  const load = () =>
    run("load", async () => {
      const f =
        filter === "all" ? undefined : filter === "agency" ? null : filterTenant.trim();
      if (filter === "client" && !filterTenant.trim()) {
        setNotice("Enter the client tenant id first — slots load for that client only.");
        return;
      }
      const data = show(await listConnections(f), (d) =>
        `Loaded ${d.counts.total} connection slot${d.counts.total === 1 ? "" : "s"} from the server ` +
        `(${d.counts.setup_pending} setup pending, ${d.counts.connected} provider-verified connected, ` +
        `${d.counts.revoked} revoked, ${d.counts.error} error).`,
      );
      if (data) {
        setList(data);
        if (!type && data.types.length > 0) setType(data.types[0]);
      }
    });

  const create = () =>
    run("create", async () => {
      const data = show(
        await createConnection({
          tenantId: scope === "agency" ? null : tenantId.trim(),
          type,
          label: label.trim() || null,
          externalAccountId: externalAccountId.trim() || null,
          idempotencyKey: createKeyRef.current,
        }),
        (d) =>
          `Slot ${d.replayed ? "already existed (replay)" : "created"}: ${d.slot.type} — ` +
          `${connectionPinLabel(d.slot)}. Status: ${connectionStatusLabel(d.slot)}.`,
      );
      if (data) {
        upsert(data.slot);
        createKeyRef.current = newKey();
      }
    });

  const createReason =
    setupReason ??
    (list === null
      ? "Load connection slots first — the platform list comes from the server."
      : !type
        ? "Choose a platform type first."
        : scope === "client" && !tenantId.trim()
          ? "Enter the client tenant id — this slot will be pinned to that client only."
          : undefined);

  // --- R37-A manual-revoke closure (evidence before decision) ---
  const closureIdTrimmed = closureId.trim();
  const closureNoteTrimmed = closureNote.trim();
  const closurePerformedAtMs = closurePerformedAt
    ? new Date(closurePerformedAt).getTime()
    : null;
  const closureEvidenceReason =
    setupReason ??
    (!closureIdTrimmed
      ? "Enter the connection id first — evidence loads for that exact slot only."
      : undefined);
  const closureReason =
    setupReason ??
    (!closureIdTrimmed
      ? "Enter the connection id first."
      : closureEvidence === null || closureEvidence.id !== closureIdTrimmed
        ? "Load closure evidence first — recording stays disabled until the server slot for this exact connection id is shown above."
        : closureNoteTrimmed.length < 8 || closureNoteTrimmed.length > 500
          ? "Evidence note is required (8–500 characters describing the external revocation; never paste a secret)."
          : closurePerformedBy.trim().length > 120
            ? "Performed-by must be at most 120 characters."
            : closureDedupeKey.trim().length > 256
              ? "Manual-action dedupe key must be at most 256 characters."
              : closurePerformedAtMs !== null &&
                  (Number.isNaN(closurePerformedAtMs) ||
                    closurePerformedAtMs > closureNowMs + 5 * 60_000)
                ? "Performed-at cannot be in the future."
                : undefined);

  const loadClosureEvidence = () =>
    run("closure-evidence", async () => {
      const data = show(await getConnection(closureIdTrimmed), (d) =>
        `Closure evidence loaded: ${d.type} — ${connectionStatusLabel(d)} ` +
        `(${connectionPinLabel(d)}).`,
      );
      // Cross-check: evidence for any other slot never unlocks this one.
      setClosureEvidence(data && data.id === closureIdTrimmed ? data : null);
      if (data && data.id !== closureIdTrimmed)
        setNotice("Failed: server returned a different connection slot — evidence refused, nothing recorded.");
    });

  const recordClosure = () =>
    run("closure-record", async () => {
      const input = {
        evidenceNote: closureNoteTrimmed,
        ...(closurePerformedBy.trim()
          ? { performedBy: closurePerformedBy.trim() }
          : {}),
        ...(closurePerformedAtMs !== null
          ? { performedAt: new Date(closurePerformedAtMs).toISOString() }
          : {}),
        ...(closureDedupeKey.trim()
          ? { manualActionDedupeKey: closureDedupeKey.trim() }
          : {}),
      };
      const fingerprint = JSON.stringify([closureIdTrimmed, input]);
      if (closureKeyRef.current.fingerprint !== fingerprint)
        closureKeyRef.current = { fingerprint, key: newKey() };
      const data = show(
        await recordManualRevokeClosure(closureIdTrimmed, {
          ...input,
          idempotencyKey: closureKeyRef.current.key,
        }),
        (d) =>
          `Manual-action record ${d.replayed ? "already closed (replay)" : "closed"} ` +
          `by Super Admin assertion (${d.manualActionStatus}` +
          `${d.manualActionDedupeKey ? `, key ${d.manualActionDedupeKey}` : ""}): ` +
          `performed by ${d.closure.performedBy} at ${d.closure.performedAt}, ` +
          `recorded ${d.closure.recordedAt}. providerRevoked: false — ` +
          `${d.instruction}`,
      );
      if (data) {
        upsert(data.slot);
        closureKeyRef.current = { fingerprint: "", key: newKey() };
        // Evidence is spent: a second closure needs a fresh read.
        setClosureEvidence(null);
        setClosureNote("");
        setClosureDedupeKey("");
      }
    });

  const slotActions = (slot: ConnectionSlot) => {
    const cred = credential[slot.id] ?? "";
    const credReason =
      setupReason ??
      (encryptionBlocked
        ? `Credential storage is off: ${list?.encryption.reason} Nothing will be stored without encryption.`
        : cred.trim().length < 8
          ? "Paste the provider credential first (8+ characters). It is sent once, encrypted server-side, never shown back."
          : undefined);
    return (
      <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button
            disabledReason={setupReason}
            pending={busy === `get-${slot.id}`}
            pendingLabel="Refreshing…"
            onClick={() =>
              void run(`get-${slot.id}`, async () => {
                const data = show(await getConnection(slot.id), (d) =>
                  `Refreshed ${d.type}: ${connectionStatusLabel(d)} (${connectionPinLabel(d)}).`,
                );
                if (data) upsert(data);
              })
            }
          >
            Refresh status
          </Button>
          <Button
            disabledReason={setupReason}
            pending={busy === `test-${slot.id}`}
            pendingLabel="Testing…"
            onClick={() =>
              void run(`test-${slot.id}`, async () => {
                const data = show(await testConnection(slot.id), (d) =>
                  `Test result: ${d.result}. ${d.reason}`,
                );
                if (data) upsert(data.slot);
              })
            }
          >
            Test connection
          </Button>
          <Button
            onClick={() => {
              setClosureId(slot.id);
              setClosureEvidence(null);
              document
                .getElementById("connection-manual-closure")
                ?.scrollIntoView({ block: "start" });
            }}
          >
            Manual closure…
          </Button>
          {confirmRevoke === slot.id ? (
            <Button
              variant="danger"
              disabledReason={setupReason}
              pending={busy === `revoke-${slot.id}`}
              pendingLabel="Revoking…"
              onClick={() =>
                void run(`revoke-${slot.id}`, async () => {
                  const data = show(
                    await revokeConnection(slot.id, { idempotencyKey: newKey() }),
                    (d) =>
                      `Revoked ${d.slot.type} (${connectionPinLabel(d.slot)}). ${d.providerRevocation}`,
                  );
                  if (data) upsert(data.slot);
                  setConfirmRevoke(null);
                })
              }
            >
              Confirm revoke — delete stored credential
            </Button>
          ) : (
            <Button
              variant="danger"
              disabledReason={
                setupReason ??
                (!slot.credentialStored && slot.status === "revoked"
                  ? "Already revoked — no credential is stored for this slot."
                  : undefined)
              }
              onClick={() => setConfirmRevoke(slot.id)}
            >
              Revoke…
            </Button>
          )}
        </div>
        <div className="mh-field" style={{ margin: 0 }}>
          <label className="mh-field-label" htmlFor={`cred-${slot.id}`}>
            Provider credential for {slot.type} ({connectionPinLabel(slot)})
          </label>
          <input
            id={`cred-${slot.id}`}
            className="mh-input"
            type="password"
            autoComplete="off"
            value={cred}
            onChange={(e) =>
              setCredential((p) => ({ ...p, [slot.id]: e.target.value }))
            }
            placeholder="Write-only — never displayed after sending"
          />
          <Button
            disabledReason={credReason}
            pending={busy === `cred-${slot.id}`}
            pendingLabel="Storing encrypted…"
            onClick={() =>
              void run(`cred-${slot.id}`, async () => {
                // Clear the secret from UI state before awaiting.
                setCredential((p) => ({ ...p, [slot.id]: "" }));
                const data = show(
                  await storeConnectionCredential(slot.id, {
                    credential: cred,
                    idempotencyKey: newKey(),
                  }),
                  (d) =>
                    `Credential stored encrypted for ${d.slot.type}. Status: ` +
                    `${connectionStatusLabel(d.slot)} — provider verification is still pending, this is not connected yet.`,
                );
                if (data) upsert(data.slot);
              })
            }
          >
            Store credential (lands pending approval)
          </Button>
        </div>
        <div className="mh-field" style={{ margin: 0 }}>
          <label className="mh-field-label" htmlFor={`label-${slot.id}`}>
            Slot label
          </label>
          <input
            id={`label-${slot.id}`}
            className="mh-input"
            value={editLabel[slot.id] ?? slot.label ?? ""}
            onChange={(e) =>
              setEditLabel((p) => ({ ...p, [slot.id]: e.target.value }))
            }
          />
          <Button
            disabledReason={setupReason}
            pending={busy === `patch-${slot.id}`}
            pendingLabel="Saving…"
            onClick={() =>
              void run(`patch-${slot.id}`, async () => {
                const data = show(
                  await updateConnection(slot.id, {
                    label: (editLabel[slot.id] ?? slot.label ?? "").trim() || null,
                    expectedVersion: slot.version,
                  }),
                  (d) => `Label saved for ${d.type} (version ${d.version}).`,
                );
                if (data) upsert(data);
              })
            }
          >
            Save label
          </Button>
          <p className="mh-field-hint">
            Client pinning and platform type never change after creation.
            {slot.credentialStored
              ? " External account cannot be re-pointed while a credential is stored — revoke first, so one client's credential can never read another client's data."
              : ""}
          </p>
        </div>
      </div>
    );
  };

  return (
    <section className="mh-card" aria-label="Connections (Super Admin)">
      <h2 style={{ marginTop: 0 }}>Connections — Super Admin only</h2>
      <p style={{ fontSize: 14, lineHeight: 1.55 }}>
        The one place platforms get connected. Every slot is pinned to
        exactly one client or to the agency — data never mixes between
        clients. Storing a credential lands{" "}
        <strong>pending approval, not connected</strong>; only provider
        verification can mark a slot connected.
      </p>
      {!configured ? (
        <p role="status">
          <strong>Setup pending.</strong> No API is configured for this
          deployment, so nothing here is sent or saved and no platform
          is connected.
        </p>
      ) : null}
      {list && encryptionBlocked ? (
        <p role="status">
          <strong>Credential vault not configured.</strong>{" "}
          {list.encryption.reason} Slots can be created, but credentials
          cannot be stored until the vault key is set — no plaintext
          fallback.
        </p>
      ) : null}
      {notice ? (
        <p role="status">
          <strong>{notice}</strong>
        </p>
      ) : null}

      <div style={{ display: "grid", gap: 14 }}>
        <div className="mh-field" style={{ margin: 0 }}>
          <label className="mh-field-label" htmlFor="conn-filter">
            Show slots for
          </label>
          <select
            id="conn-filter"
            className="mh-input"
            value={filter}
            onChange={(e) => setFilter(e.target.value as typeof filter)}
          >
            <option value="all">All slots (agency + every client)</option>
            <option value="agency">Agency-level only</option>
            <option value="client">One client tenant only</option>
          </select>
          {filter === "client" ? (
            <input
              className="mh-input"
              aria-label="Client tenant id to load"
              value={filterTenant}
              onChange={(e) => setFilterTenant(e.target.value)}
              placeholder="Client tenant id"
            />
          ) : null}
          <Button
            disabledReason={setupReason}
            pending={busy === "load"}
            pendingLabel="Loading slots…"
            onClick={() => void load()}
          >
            Load connection slots
          </Button>
        </div>

        <fieldset style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 14 }}>
          <legend style={{ fontSize: 14, fontWeight: 650 }}>New connection slot</legend>
          <div style={{ display: "grid", gap: 12 }}>
            <div className="mh-field" style={{ margin: 0 }}>
              <label className="mh-field-label" htmlFor="conn-scope">
                This slot belongs to
              </label>
              <select
                id="conn-scope"
                className="mh-input"
                value={scope}
                onChange={(e) => setScope(e.target.value as typeof scope)}
              >
                <option value="agency">Agency-level (no client)</option>
                <option value="client">One client (pinned to that tenant)</option>
              </select>
              {scope === "client" ? (
                <input
                  className="mh-input"
                  aria-label="Client tenant id for new slot"
                  value={tenantId}
                  onChange={(e) => setTenantId(e.target.value)}
                  placeholder="Client tenant id — data stays with this client only"
                />
              ) : null}
            </div>
            <div className="mh-field" style={{ margin: 0 }}>
              <label className="mh-field-label" htmlFor="conn-type">
                Platform
              </label>
              <select
                id="conn-type"
                className="mh-input"
                value={type}
                onChange={(e) => setType(e.target.value)}
                disabled={list === null}
              >
                {list === null ? (
                  <option value="">Load slots first — list comes from server</option>
                ) : (
                  list.types.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))
                )}
              </select>
            </div>
            <div className="mh-field" style={{ margin: 0 }}>
              <label className="mh-field-label" htmlFor="conn-label">
                Label (optional)
              </label>
              <input
                id="conn-label"
                className="mh-input"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </div>
            <div className="mh-field" style={{ margin: 0 }}>
              <label className="mh-field-label" htmlFor="conn-ext">
                External account id (optional)
              </label>
              <input
                id="conn-ext"
                className="mh-input"
                value={externalAccountId}
                onChange={(e) => setExternalAccountId(e.target.value)}
                placeholder="Provider-side account id this slot maps to"
              />
            </div>
            <Button
              disabledReason={createReason}
              pending={busy === "create"}
              pendingLabel="Creating slot…"
              onClick={() => void create()}
            >
              Create slot (not connected)
            </Button>
          </div>
        </fieldset>

        {list === null ? (
          <p style={{ fontSize: 13, lineHeight: 1.55 }}>
            No slots loaded yet — nothing is claimed connected.
          </p>
        ) : list.slots.length === 0 ? (
          <p style={{ fontSize: 13, lineHeight: 1.55 }}>
            Server returned zero slots for this view. Nothing is connected.
          </p>
        ) : (
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 14 }}>
            {list.slots.map((slot) => (
              <li
                key={slot.id}
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: 10,
                  padding: 14,
                }}
              >
                <p style={{ margin: 0, fontSize: 14, lineHeight: 1.55 }}>
                  <strong>{slot.type}</strong>
                  {slot.label ? ` — ${slot.label}` : ""} ·{" "}
                  <strong>{connectionStatusLabel(slot)}</strong>
                </p>
                <p style={{ margin: "4px 0 0", fontSize: 13, lineHeight: 1.55 }}>
                  {connectionPinLabel(slot)} · External account:{" "}
                  {slot.externalAccountId ?? "not linked"} · Credential:{" "}
                  {slot.credentialStored
                    ? "stored encrypted (never shown)"
                    : "none stored"}{" "}
                  · Provider-verified: {slot.providerVerified ? "yes" : "no"}
                  {slot.lastError ? ` · Last error: ${slot.lastError}` : ""}
                </p>
                {slotActions(slot)}
              </li>
            ))}
          </ul>
        )}

        <fieldset
          id="connection-manual-closure"
          style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 14 }}
        >
          <legend style={{ fontSize: 14, fontWeight: 650 }}>
            Manual provider-revoke closure — Super Admin assertion only
          </legend>
          <div style={{ display: "grid", gap: 12 }}>
            <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55 }}>
              Evidence before decision: load the server slot for the exact
              connection first, then record that the provider-side
              revocation was done externally (provider console). This is a
              Super Admin assertion, never provider proof — the system did
              not revoke at the provider and{" "}
              <strong>providerRevoked stays false</strong>. The server
              enforces Super Admin + fresh hardware-MFA step-up and refuses
              (409) when no pending manual-action record exists for the
              slot; pending records are not listable from here, so leave
              the dedupe key blank to close the oldest pending record, or
              paste the exact key to close that one.
            </p>
            {closureIdTrimmed ? (
              <p style={{ margin: 0 }}>
                <a
                  href={manualClosureDeepLink(closureIdTrimmed)}
                  style={{ display: "inline-flex", minHeight: 44, alignItems: "center" }}
                >
                  Exact link to this manual-closure block
                </a>
              </p>
            ) : (
              <p className="mh-field-hint" style={{ margin: 0 }}>
                Enter a connection id (or use “Manual closure…” on a loaded
                slot) to get the exact link to this block.
              </p>
            )}
            <div className="mh-field" style={{ margin: 0 }}>
              <label className="mh-field-label" htmlFor="closure-connection-id">
                Connection id
              </label>
              <input
                id="closure-connection-id"
                className="mh-input"
                value={closureId}
                onChange={(e) => setClosureId(e.target.value)}
                placeholder="Exact connection slot id"
              />
            </div>
            <Button
              variant="primary"
              disabledReason={closureEvidenceReason}
              pending={busy === "closure-evidence"}
              pendingLabel="Loading closure evidence…"
              onClick={() => void loadClosureEvidence()}
            >
              Load closure evidence
            </Button>
            {closureEvidence && closureEvidence.id === closureIdTrimmed ? (
              <div>
                <h3 style={{ margin: "0 0 6px", fontSize: 14 }}>
                  Evidence from server
                </h3>
                <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55 }}>
                  {closureEvidence.type}
                  {closureEvidence.label ? ` — ${closureEvidence.label}` : ""} ·{" "}
                  {connectionStatusLabel(closureEvidence)} (state{" "}
                  {closureEvidence.state}) ·{" "}
                  {connectionPinLabel(closureEvidence)} · External account:{" "}
                  {closureEvidence.externalAccountId ?? "not linked"} ·
                  Credential:{" "}
                  {closureEvidence.credentialStored
                    ? "stored encrypted (never shown)"
                    : "none stored"}{" "}
                  · Provider-verified:{" "}
                  {closureEvidence.providerVerified ? "yes" : "no"} · Version{" "}
                  {closureEvidence.version}, updated {closureEvidence.updatedAt}.
                </p>
                <p className="mh-field-hint">
                  Slot evidence only — whether a pending manual-action record
                  exists is checked by the server at recording time.
                </p>
              </div>
            ) : (
              <p className="mh-field-hint" style={{ margin: 0 }}>
                No evidence loaded for the selected connection yet — the
                decision below stays disabled.
              </p>
            )}
            <div className="mh-field" style={{ margin: 0 }}>
              <label className="mh-field-label" htmlFor="closure-evidence-note">
                Evidence note (required, 8–500 characters)
              </label>
              <textarea
                id="closure-evidence-note"
                className="mh-input"
                value={closureNote}
                onChange={(e) => setClosureNote(e.target.value)}
                placeholder="What was revoked, where (provider console), and how you confirmed it — never paste a secret"
                rows={3}
              />
              <p className="mh-field-hint">
                {closureNoteTrimmed.length}/500 characters. Stored in the
                audit trail after server-side secret scrubbing.
              </p>
            </div>
            <div className="mh-field" style={{ margin: 0 }}>
              <label className="mh-field-label" htmlFor="closure-performed-by">
                Performed by (optional, defaults to you)
              </label>
              <input
                id="closure-performed-by"
                className="mh-input"
                value={closurePerformedBy}
                onChange={(e) => setClosurePerformedBy(e.target.value)}
              />
            </div>
            <div className="mh-field" style={{ margin: 0 }}>
              <label className="mh-field-label" htmlFor="closure-performed-at">
                Performed at (optional, defaults to recording time)
              </label>
              <input
                id="closure-performed-at"
                className="mh-input"
                type="datetime-local"
                value={closurePerformedAt}
                onChange={(e) => setClosurePerformedAt(e.target.value)}
              />
            </div>
            <div className="mh-field" style={{ margin: 0 }}>
              <label className="mh-field-label" htmlFor="closure-dedupe-key">
                Manual-action dedupe key (optional)
              </label>
              <input
                id="closure-dedupe-key"
                className="mh-input"
                value={closureDedupeKey}
                onChange={(e) => setClosureDedupeKey(e.target.value)}
                placeholder="Blank = oldest pending record for this slot"
              />
            </div>
            <Button
              variant="danger"
              disabledReason={closureReason}
              pending={busy === "closure-record"}
              pendingLabel="Recording closure assertion…"
              onClick={() => void recordClosure()}
            >
              Record manual closure (assertion, not provider proof)
            </Button>
          </div>
        </fieldset>
      </div>
    </section>
  );
}
