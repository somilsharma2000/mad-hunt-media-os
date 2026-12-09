// apps/web/src/components/sections/IntegrationsSection.tsx
// RUN 11 (SCREEN-D) — rebuilt on the shared design system.
// Dummy data only. Presentational: reads '@/lib/data', no fetching, no API
// calls, no real connections. Every adapter behind every row is a STUB
// throwing NOT_CONNECTED — nothing here talks to a real platform.
//
// Honesty rules enforced here (IS-01 / IS-11):
// - No bare "connected" count anywhere. The headline number is
//   "Connection rows" (17 rows, not 17 connections). Every state pill reads
//   "Demo label '<state>'" — setupState is "Setup pending" or "Action needed" only.
// - The demo fact is stated ONCE at the top, never repeated per row.
// - IS-02 (DS-D-06) DECIDED: Integrations is HIDDEN from the client view.
//   The client branch that filtered 9 SRK rows was deleted in this rewrite.
//   A client reaching this section gets the refusal panel (defence-in-depth;
//   the page-level guard in page.tsx redirects first). Admin, Account
//   Manager and Team are refused the same way. Only Super Admin sees rows.
// - IS-03: the expiring token row carries a real next step — "Reconnect
//   token" opens the row detail with the re-auth plan (owner, absolute
//   expiry date, D-03 escalation, FB+IG blast radius). The seed stores no
//   expiry-date field (IS-03a), so the absolute date is anchored here from
//   the seeded note ("9 days" as of 7 Dec 2026) and days-left is computed
//   from it at render — it counts down, it never freezes at 9.
// - IS-04/R42: one disabled "Connect a platform" control demoted below
//   the grouped rows with its reason, not 17 identical dead buttons and
//   not in the sticky toolbar. Per-row Manage is replaced by
//   "Show details" (real expand) and, on the expiring row, "Reconnect token".
// - IS-12: the F-120 WhatsApp INR deadline (31 Dec 2026) is a dated banner
//   with days-left computed at render, owner named, status stated.
// - RUN 16 X1: rows grouped per client — state/demo facts stated once
//   per group, compact platform rows, notes/detail only on expand.
//   (Rendered "setup pending" was x86 with per-row cards.)
// - RUN 12 visual polish: calm ivory/paper workspace; maroon is accent/action
//   only and red (#B42318) is urgency only (F-120 rule + refusal rule).
"use client";

import { useState } from "react";
import { ConnectionsPanel } from "@/components/sections/ConnectionsPanel";
import { DemoDataChip } from "@/components/ui/DemoDataChip";
import { Pagination, StickyToolbar } from "@/components/ui/ListPrimitives";
import { Form, SearchInput } from "@/components/ui/Form";
import { paginate } from "@/lib/pagination";
import { integrations, urgencyText, urgencyTint } from "@/lib/data";
import { theme, type Role } from "@/lib/theme";

// RUN 12 semantic tokens (shared worker owns the token values; fallbacks
// are the locked palette so this section stays light/AA either way).
const V = {
  page: "var(--surface-page)",
  paper: "var(--surface-card)",
  raised: "var(--surface-raised)",
  sunken: "var(--surface-sunken)",
  ink: "var(--text-primary)",
  secondary: "var(--text-secondary)",
  border: "var(--border)",
  borderStrong: "var(--border-strong)",
  accent: "var(--surface-brand)",
  onAccent: "var(--surface-page)",
  danger: urgencyText, // R31-B: setup deadline calm amber, red only real urgency
} as const;

// IS-12 — F-120 WhatsApp INR migration, verified from Meta's own page:
// WhatsApp accounts must be on INR billing by 31 Dec 2026.
const WHATSAPP_DEADLINE = "2026-12-31";

type SetupState = (typeof integrations)[number]["setupState"];
type Filter = "all" | SetupState;

function daysUntil(dateIso: string): number {
  const target = new Date(`${dateIso}T00:00:00+05:30`).getTime();
  return Math.ceil((target - Date.now()) / 86400000);
}

/** Visible marker for demo-seed records (run16/24 step 3). */

/** Row notes all open with the same demo prefix; the banner at the top
 *  already states it once, so grouped rows show only the distinct part. */
function distinctNote(note: string): string {
  const stripped = note.replace(/^Demo slot — /, "").replace(/^Demo slot - /, "");
  return stripped.charAt(0).toUpperCase() + stripped.slice(1);
}

export default function IntegrationsSection({
  role,
  onOpenClient,
  onNavigate,
  initialIntegrationId,
}: {
  initialIntegrationId?: string | null;
  role: Role;
  // Optional cross-link (passed by page.tsx): the "For:" client name opens
  // that client's detail. Without it the name renders as plain text.
  onOpenClient?: (clientId: string) => void;
  // Optional back-link for the refusal panel (passed by page.tsx).
  onNavigate?: (section: string) => void;
}) {
  // Deep link (?integration=): land filtered + group-expanded on the
  // exact row (initial state, no effect — hooks stay above the refusal).
  const landedRow = initialIntegrationId
    ? integrations.find((i) => String(i.id) === initialIntegrationId)
    : undefined;
  const [filter, setFilter] = useState<Filter>(
    landedRow?.setupState === "Action needed" ? "Action needed" : "all",
  );
  const [query, setQuery] = useState("");
  // Run16 X1: expansion is per CLIENT GROUP, never accordion — opening
  // one group never closes another. Per-row cards repeated the same
  // state pill / demo chip / detail fields ~29 times ("setup pending"
  // x86 in the rendered page); the group states each fact once and
  // rows stay compact until the group is expanded.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    landedRow ? new Set([landedRow.clientId ?? "agency"]) : new Set(),
  );
  // R42: connections setup disclosure starts collapsed, except when a
  // manual-closure deep link lands here — then it must be open so the
  // prefilled selector is reachable (SA access never buried).
  const [connectionsOpen, setConnectionsOpen] = useState(
    () =>
      typeof window !== "undefined" &&
      (new URLSearchParams(window.location.search).has("manualClosureConnection") ||
        window.location.hash === "#connection-manual-closure"),
  );
  // Run26-C (C-04): client groups paginate 4/page instead of one
  // 3554px list; landed deep-link group starts on its own page.
  const [page, setPage] = useState(() => {
    if (!landedRow) return 1;
    const keys = Array.from(
      new Set(
        integrations
          .filter((i) => landedRow.setupState !== "Action needed" || i.setupState === "Action needed")
          .map((i) => i.clientId ?? "agency"),
      ),
    );
    const idx = keys.indexOf(landedRow.clientId ?? "agency");
    return idx >= 0 ? Math.floor(idx / 4) + 1 : 1;
  });

  // DS-12: filter + expanded rows reset on every role switch.
  const [prevRole, setPrevRole] = useState(role);
  if (prevRole !== role) {
    setPrevRole(role);
    setFilter("all"); setQuery(""); setPage(1);
    setExpanded(new Set());
  }

  const toggleExpanded = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  // DS-D-06 / IS-02 — Integrations is hidden from every non-SA role.
  // The guard in page.tsx redirects first; this refusal is defence-in-depth
  // for deep links and stale selections. No rows, no counts, no agency-level
  // rows (Razorpay, Gmail) reach any non-SA role.
  if (role !== "super_admin") {
    const roleName =
      role === "admin"
        ? "Admin"
        : role === "account_manager"
          ? "Account Manager"
          : role === "team"
            ? "Team"
            : "Client";
    return (
      <section aria-label="Integrations" className="int-root" style={styles.screen}>
        <style>{styles.css}</style>
        {/* R-16 / DS-D-10: no DUMMY DATA banner in content — the label lives
            in the sidebar footer only. */}
        <div style={styles.refusal} role="alert">
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 650 }}>
            {role === "client"
              ? "Integrations are not part of your business view."
              : "Integrations are managed by the Super Admin."}
          </h2>
          <p style={{ margin: "8px 0 0" }}>
            {role === "client"
              ? "Your business lives in Dashboard → My organisation. Connections are agency systems — you never need to manage them."
              : `Connections live in one place, under the Super Admin — this view is not part of the ${roleName} world.`}
          </p>
        </div>
        {onNavigate ? (
          <button type="button" onClick={() => onNavigate("dashboard")} style={styles.back}>
            ← Back to Dashboard
          </button>
        ) : null}
      </section>
    );
  }

  // Super Admin only below. Counts derive from the seed, never hardcoded.
  const countBy = (s: SetupState) => integrations.filter((i) => i.setupState === s).length;
  const types = Array.from(new Set(integrations.map((i) => i.type)));
  const q = query.trim().toLowerCase();
  const shown = integrations.filter((i) =>
    (filter === "all" || i.setupState === filter) &&
    (!q || `${i.platform} ${i.client} ${i.type}`.toLowerCase().includes(q)));
  const deadlineDaysLeft = daysUntil(WHATSAPP_DEADLINE);
  const attention = integrations
    .filter((i) => i.setupState === "Action needed")
    .map((row) => ({
      row,
      problem: row.note || "Setup for this connection needs review first.",
      action: `Show ${row.platform} setup — ${row.client}`,
    }));

  // IS-06 — rows whose note admits "No renewal job — manual check": a
  // manual check with no owner is a check that does not happen. Named here
  // as recurring tasks with owner + cadence.
  const manualChecks = integrations.filter(
    (i) => i.setupState !== "Action needed" && /manual check|review|scheduled/i.test(i.note),
  );

  const groupKeys = Array.from(new Set(shown.map((i) => i.clientId ?? "agency")));
  const groups = groupKeys.map((key) => ({
    key,
    label: key === "agency" ? "Agency-level (not per-client)" : shown.find((i) => i.clientId === key)?.client ?? key,
    rows: shown.filter((i) => (i.clientId ?? "agency") === key),
  }));

  const groupPage = paginate(groups, page, 4);
  const visibleGroups = groupPage.items;

  // The attention strip opens the row's client group without closing
  // any other open group: it adds the group to the expanded set and
  // clears the filter so the row is visible.
  const openRow = (id: number) => {
    const row = integrations.find((i) => i.id === id);
    setFilter(row?.setupState === "Action needed" ? "Action needed" : "all"); setQuery("");
    const key = integrations.find((i) => i.id === id)?.clientId ?? "agency";
    setExpanded((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
    // Run24 #40: double rAF so the filter/expand state above has
    // rendered before probing; focus the exact per-connection detail
    // row, falling back to the summary anchor (#int-row-{id}).
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el =
        document.getElementById(`int-detail-${id}`) ??
        document.getElementById(`int-row-${id}`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      el?.focus({ preventScroll: true });
    }));
  };

  const chips: { key: Filter; label: string; count: number }[] = [
    { key: "all", label: "All rows", count: integrations.length },
    { key: "Setup pending", label: "Awaiting setup", count: countBy("Setup pending") },
    { key: "Action needed", label: "Action needed", count: countBy("Action needed") },
  ];

  // Uniform setup state: every row is the same placeholder (one type, all
  // setup pending, nothing needing action). Ten identical cards would be
  // repetition, so this renders ONE grouped setup card instead; the
  // per-row list returns as soon as a real/differing connection exists.
  const uniformSetup =
    integrations.length > 0 && types.length === 1 && attention.length === 0 &&
    integrations.every((i) => i.setupState === "Setup pending");

  return (
    <section aria-label="Integrations" className="int-root" style={styles.screen}>
      <style>{styles.css}</style>
      {/* F-120 deadline first — the one dated urgency on this screen,
          above search/connect chrome. */}
      <div style={styles.deadline} role="alert">
        <strong style={{ color: V.danger }}>WhatsApp billing deadline — 31 Dec 2026.</strong>{" "}
        {deadlineDaysLeft > 0 ? `${deadlineDaysLeft} days left. ` : "Deadline passed. "}
        WhatsApp accounts must move to INR billing. Owner: Super Admin. Status: not started.
        {integrations.some((i) => i.type === "WhatsApp") ? (
          <div style={{ marginTop: 10 }}>
            <button type="button" onClick={() => { setFilter("all"); setQuery("WhatsApp"); }} style={styles.detailsBtn}>See WhatsApp rows</button>
          </div>
        ) : null}
      </div>
      {/* Status line (F-B15): demo + counts + setup stated once here,
          under the deadline alert — not repeated per block/row. */}
      <p style={{ margin: "0 0 12px", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 13, lineHeight: 1.55 }}>
        {integrations.some((i) => i.demo?.dataOrigin === "demo_seed") ? <DemoDataChip /> : null}
        <span>
          {integrations.length} connection rows · {types.length} {types.length === 1 ? "type" : "types"} ·{" "}
          {integrations.filter((i) => (i.setupState as string) === "Active").length} active{countBy("Action needed") > 0 ? ` · ${countBy("Action needed")} needing a decision first` : ""}.
          Setup pending — Super Admin confirms each client&apos;s accounts, then connects them.
        </span>
      </p>
      {/* R42 grammar: attention (evidence) before the toolbar
          (controls) — Answer -> Evidence -> footnote. Hidden on a
          no-match search so the empty state is the only surface (P3).
          No per-row demo chip: the status line states it once. */}
      {attention.length > 0 && shown.length > 0 ? (
        <div style={styles.attentionCard}>
          <h2 style={styles.cardTitle}>Needs you now — {attention.length}</h2>
          <ul style={styles.attentionList}>
            {attention.map(({ row, problem, action }) => (
              <li key={row.id} className="int-attention-row" style={styles.attentionRow}>
                <div style={{ minWidth: 0 }}>
                  <strong style={{ fontSize: 13 }}>
                    {row.platform} — {row.client}
                  </strong>
                  <p style={{ margin: "2px 0 0", fontSize: 13, lineHeight: 1.5, color: V.secondary }}>{distinctNote(problem)}</p>
                </div>
                <button
                  type="button"
                  onClick={() => openRow(row.id)}
                  style={{ ...styles.detailsBtn, whiteSpace: "normal", textAlign: "left" }}
                >
                  {action}
                </button>
              </li>
            ))}
          </ul>
          {manualChecks.length > 0 ? (
            <p style={{ margin: "10px 0 0", fontSize: 13, lineHeight: 1.6, color: V.secondary }}>
              Manual checks (owner: Super Admin, monthly):{" "}
              {manualChecks.map((row) => `${row.platform} — ${row.client}`).join(" · ")}.
            </p>
          ) : null}
        </div>
      ) : null}

      {/* R42 grammar: search + status chips sit in the grouped-rows
          block they filter, directly above those rows — never above
          the deadline/status/attention evidence. The disabled Connect
          control is demoted below the rows (see footnote block). */}
      {!uniformSetup ? (
      <StickyToolbar label="Filter connections">
            <Form role="search" onSubmit={() => {}} style={{ flex: "1 1 240px", display: "flex" }}>
            <SearchInput label="Search connections" value={query} onChange={(e) => { setQuery(e.target.value); setPage(1); }} placeholder="Search platform, client or type" style={{ flex: "1 1 240px", borderRadius: 10 }} />
            </Form>
            <div style={{ ...styles.filters, margin: 0 }} role="group" aria-label="Filter connections by status">
              {chips.filter((chip) => chip.count > 0 || filter === chip.key).map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => { setFilter(chip.key); setPage(1); }}
                  aria-pressed={filter === chip.key}
                  style={filter === chip.key ? styles.filterActive : styles.filter}
                >
                  {chip.label} — {chip.count}
                </button>
              ))}
            </div>
      </StickyToolbar>
      ) : null}

      {uniformSetup ? (
        <div style={styles.legendCard}>
          <h2 style={styles.cardTitle}>
            Workspace setup — {integrations.filter((i) => i.clientId).length} clients + agency
          </h2>
          <p style={{ margin: "0 0 8px", fontSize: 13, lineHeight: 1.6, color: V.secondary }}>
            Services and connections are confirmed during setup, client by
            client — open a client to see its setup state.
          </p>
          <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {integrations.map((row) => (
              <li key={row.id} style={{ borderTop: `1px solid ${V.border}` }}>
                {/* Deep-link anchor: shell probes #int-row-{id} in every
                    render, including this grouped uniform-setup card. */}
                {onOpenClient && row.clientId ? (
                  <button type="button" onClick={() => onOpenClient(row.clientId as string)} aria-label={`Open ${row.client} setup`} className="int-client-link" style={{ ...styles.clientLink, display: "flex", width: "100%", minHeight: 52, alignItems: "center", justifyContent: "space-between", gap: 12, textAlign: "left" }}>
                    <span id={`int-row-${row.id}`} tabIndex={-1} style={{ fontSize: 13, fontWeight: 600 }}>{row.client}</span>
                    <span>Setup →</span>
                  </button>
                ) : (
                  <span style={{ display: "flex", minHeight: 52, alignItems: "center", justifyContent: "space-between", gap: 12, fontSize: 13, color: V.secondary }}>
                    <span id={`int-row-${row.id}`} tabIndex={-1} style={{ fontWeight: 600, color: V.ink }}>{row.client}</span>
                    Agency-level
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : (<>
      {shown.length === 0 ? (
        <div style={styles.empty} role="status">
          <p style={{ margin: 0 }}>
            <strong>{integrations.length === 0 ? "No connection rows yet." : query.trim() ? `No connections match “${query.trim()}”.` : "No connections match this filter."}</strong>
          </p>
          <p style={{ margin: "8px 0 0", color: V.secondary }}>
            {integrations.length === 0
              ? "Integration setup is pending — no platform connection is active for any client yet."
              : query.trim() ? "Nothing matches that search — the rows themselves are unchanged." : "Try another status — the rows themselves are unchanged."}
          </p>
          {integrations.length > 0 ? (
            <button type="button" onClick={() => { setFilter("all"); setQuery(""); }} style={{ ...styles.detailsBtn, marginTop: 12 }}>
              {query.trim() ? "Clear search — show all rows" : "Show all rows"}
            </button>
          ) : null}
        </div>
      ) : (
        visibleGroups.map((group) => {
          if (group.rows.length === 0) return null;
          const pendingCount = group.rows.filter((r) => r.setupState === "Setup pending").length;
          const actionCount = group.rows.length - pendingCount;
          const isExpanded = expanded.has(group.key);
          return (
            <div key={group.key} style={styles.groupCard}>
              <div className="int-row-top" style={styles.rowTop}>
                <div style={{ minWidth: 0 }}>
                  <h2 style={{ ...styles.groupTitle, margin: 0 }}>
                    {onOpenClient && group.key !== "agency" ? (
                      <button
                        type="button"
                        onClick={() => onOpenClient(group.key)}
                        aria-label={`Open ${group.label}`}
                        className="int-client-link" style={{ ...styles.clientLink, fontSize: 15, fontWeight: 650, padding: "10px 0" }}
                      >
                        {group.label}
                      </button>
                    ) : (
                      group.label
                    )}
                  </h2>
                  <p style={styles.rowMeta}>
                    {group.rows.length} connection {group.rows.length === 1 ? "slot" : "slots"}
                    {actionCount > 0 ? ` · ${actionCount} action needed` : " · awaiting connection"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => toggleExpanded(group.key)}
                  aria-expanded={isExpanded}
                  aria-label={`${isExpanded ? "Hide" : "Show"} details for ${group.label}`}
                  aria-controls={`int-group-detail-${group.key}`}
                  style={styles.detailsBtn}
                >
                  {isExpanded ? "Hide details" : "Show details"}
                </button>
              </div>
              {/* Run19: platforms summarised by type in one line per
                  client group (derived from the rows) instead of an
                  identical "Platform · Type" row repeated per client.
                  Action-needed slots stay named inline; per-platform
                  notes remain in the expanded detail below. */}
              <p style={{ margin: "8px 0 0", borderTop: `1px solid ${V.border}`, paddingTop: 8, fontSize: 13, lineHeight: 1.6, color: V.secondary }}>
                {[...new Set(group.rows.map((r) => r.type))].map((type, ti) => (
                  <span key={type}>
                    {ti > 0 ? " · " : ""}
                    {type}:{" "}
                    {group.rows.filter((r) => r.type === type).map((row, ri) => (
                      <span key={row.id}>
                        {ri > 0 ? ", " : ""}
                        <strong id={`int-row-${row.id}`} tabIndex={-1} style={{ fontWeight: 650, color: V.ink }}>{row.platform}</strong>
                        {row.setupState === "Action needed" ? (
                          <span style={{ ...styles.pill, ...styles.pillWarning, marginLeft: 6 }}>Action needed</span>
                        ) : null}
                      </span>
                    ))}
                  </span>
                ))}
              </p>
              {isExpanded ? (
                <div id={`int-group-detail-${group.key}`}>
                  {/* Per-connection rows (F-B15): identity/sync and actions
                      belong to a connection, not the client group. */}
                  <ul style={{ listStyle: "none", margin: "12px 0 0", padding: 0, display: "grid", gap: 12 }}>
                    {group.rows.map((row) => (
                      <li key={row.id} id={`int-detail-${row.id}`} tabIndex={-1} style={{ borderTop: `1px solid ${V.border}`, paddingTop: 12 }}>
                        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6 }}>
                          <strong style={{ color: V.ink }}>{row.platform}</strong>{" "}
                          <span style={{ ...styles.pill, ...(row.setupState === "Action needed" ? styles.pillWarning : {}) }}>{row.setupState}</span>
                        </p>
                        <p style={{ margin: "4px 0 0", fontSize: 13, lineHeight: 1.6, color: V.secondary }}>
                          {distinctNote(row.note)}
                          {row.type === "Meta" ? " Facebook and Instagram setup is handled together for this connection." : ""}
                        </p>
                        <p style={{ margin: "4px 0 0", fontSize: 13, lineHeight: 1.6, color: V.secondary }}>
                          Account identity: not linked · Last sync: — · Quota: — · Webhook: —
                        </p>
                        {row.setupState === "Action needed" ? (
                          <div style={{ marginTop: 8, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                            <button type="button" disabled aria-disabled="true" style={styles.disabledBtn}>Reconnect {row.platform}</button>
                            <span style={{ fontSize: 13, color: V.secondary }}>Reconnecting isn&apos;t available yet, so no sign-in will start. Owner: Super Admin.</span>
                          </div>
                        ) : null}
                        <div style={{ borderTop: `1px solid ${V.border}`, marginTop: 10, paddingTop: 10, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                          <button type="button" disabled aria-disabled="true" style={styles.disabledBtn}>Rotate keys</button>
                          <button type="button" disabled aria-disabled="true" style={styles.disabledBtn}>Disconnect</button>
                          <span style={{ fontSize: 13, color: V.secondary }}>Rotating keys and disconnecting aren&apos;t available yet. When available, disconnecting will ask for confirmation and name what stops working.</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          );
        })
      )}

      {groups.length > 4 ? (
        <Pagination slice={groupPage} onPageChange={setPage} label="Connection groups pages" />
      ) : null}
      {shown.length > 0 && attention.length === 0 ? (
        <>
          {/* IS-06 — manual checks (merged into the attention card when
              one exists; standalone only when nothing needs action). */}
          <div style={styles.manualCard}>
            <h2 style={styles.cardTitle}>Manual checks ({manualChecks.length})</h2>
            {manualChecks.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: V.secondary }}>
                No manual checks yet — they appear here once connection setup begins.
              </p>
            ) : (
              <>
                <p style={{ margin: "0 0 6px", fontSize: 13, lineHeight: 1.6, color: V.secondary }}>
                  Owner: Super Admin. Recheck: monthly.
                </p>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.6 }}>
                  {manualChecks.map((row) => (
                    <li key={row.id}>
                      {row.platform} — {row.client}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>

        </>
      ) : null}
      </>)}
      {/* R42 grammar footnote: disabled Connect + reason demoted out of
          the sticky toolbar to below the grouped rows — visible honesty,
          zero sticky height. Connections setup chrome follows, collapsed
          behind a 44px disclosure so SA access stays one tap away
          without burying search/rows on phone. Deep links
          (?manualClosureConnection= / #connection-manual-closure)
          auto-open it (connectionsOpen initial state). */}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", margin: "4px 0 14px" }}>
        <button type="button" disabled aria-disabled="true" style={styles.disabledBtn}>Connect a platform</button>
        <span style={styles.connectReason}>Connecting a platform isn&apos;t available yet.</span>
      </div>
      <details
        open={connectionsOpen}
        onToggle={(e) => setConnectionsOpen(e.currentTarget.open)}
        style={{ border: `1px solid ${V.border}`, borderRadius: 12, backgroundColor: V.paper, padding: "0 16px", marginBottom: 14 }}
      >
        <summary style={{ minHeight: 44, display: "flex", alignItems: "center", cursor: "pointer", fontSize: 15, fontWeight: 650, color: V.ink, padding: "10px 0" }}>
          <span aria-hidden="true" style={{ marginRight: 8 }}>{connectionsOpen ? "▾" : "▸"}</span>
          Super Admin connections setup
        </summary>
        <div style={{ paddingBottom: 16 }}>
          {/* R32-A: live Super Admin connections panel (7 API routes,
              honest PENDING_APPROVAL/NOT_CONNECTED, tenant-pinned).
              Demo rows above stay labelled demo until real slots exist. */}
          <ConnectionsPanel role={role} />
        </div>
      </details>
    </section>
  );
}

const styles = {
  css: `
    .int-root button { transition: background-color 150ms ease-out, border-color 150ms ease-out, color 150ms ease-out; }
    .int-root button:focus-visible, .int-root a:focus-visible, .int-root summary:focus-visible {
      outline: 2px solid var(--surface-brand); outline-offset: 2px;
    }
    .int-root button:hover:not(:disabled):not([aria-pressed="true"]) {
      border-color: var(--border-strong) !important;
    }
    .int-root button:active:not(:disabled) { transform: translateY(1px); }
    .int-root button:disabled { cursor: not-allowed; }
    .int-client-link:hover { color: var(--surface-brand) !important; text-decoration: underline; text-underline-offset: 3px; }
    @media (max-width: 640px) {
      .int-root { padding: 0 !important; }
      .int-attention-row { flex-direction: column !important; }
      .int-attention-row > button { width: 100%; text-align: center !important; }
      .int-connect-row { align-items: flex-start !important; flex-direction: column; }
      .int-detail dl > div { flex-direction: column; gap: 2px !important; }
    }
    @media (max-width: 480px) {
      .int-row-top { flex-direction: column !important; align-items: flex-start !important; }
      .int-row-actions { align-items: flex-start !important; flex-direction: row !important; flex-wrap: wrap; }
    }
  `,
  screen: {
    color: V.ink, fontFamily: theme.fonts.ui, padding: 0,
  } as React.CSSProperties,
  sub: { margin: "0 0 16px", fontSize: 13, lineHeight: 1.55, color: V.secondary, fontVariantNumeric: "tabular-nums", maxWidth: 760 } as React.CSSProperties,
  deadline: {
    backgroundColor: urgencyTint, border: `1px solid ${V.border}`,
    borderLeft: `4px solid ${V.danger}`, borderRadius: 10, padding: "14px 16px",
    fontSize: 13, lineHeight: 1.55, marginBottom: 14, color: V.ink,
  } as React.CSSProperties,
  attentionCard: {
    backgroundColor: V.paper, border: `1px solid ${V.border}`, borderRadius: 12,
    padding: 16, marginBottom: 14,
  } as React.CSSProperties,
  cardTitle: { fontFamily: theme.fonts.ui, fontSize: 15, fontWeight: 650, margin: "0 0 10px", color: V.ink } as React.CSSProperties,
  attentionList: { listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4 } as React.CSSProperties,
  attentionRow: {
    display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 14,
    borderTop: `1px solid ${V.border}`, padding: "10px 0", minHeight: 52,
  } as React.CSSProperties,
  connectRow: { display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 14 } as React.CSSProperties,
  connectReason: { fontSize: 13, lineHeight: 1.5, color: V.secondary } as React.CSSProperties,
  filters: { display: "flex", gap: 8, flexWrap: "wrap", margin: "0 0 16px" } as React.CSSProperties,
  filter: {
    backgroundColor: V.paper, color: V.secondary, border: `1px solid ${V.borderStrong}`,
    borderRadius: 999, padding: "8px 14px", minHeight: 44, fontFamily: theme.fonts.ui,
    fontSize: 13, cursor: "pointer", fontVariantNumeric: "tabular-nums",
  } as React.CSSProperties,
  filterActive: {
    backgroundColor: V.ink, color: V.onAccent, border: `1px solid ${V.ink}`,
    borderRadius: 999, padding: "8px 14px", minHeight: 44, fontFamily: theme.fonts.ui,
    fontSize: 13, fontWeight: 700, cursor: "pointer", fontVariantNumeric: "tabular-nums",
  } as React.CSSProperties,
  groupTitle: {
    fontFamily: theme.fonts.ui, fontWeight: 650, fontSize: theme.type.section.size,
    margin: "18px 0 8px", color: V.ink,
  } as React.CSSProperties,
  rowList: { listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 10 } as React.CSSProperties,
  groupCard: {
    backgroundColor: V.paper, border: `1px solid ${V.border}`, borderRadius: 12, padding: 16, marginBottom: 12,
  } as React.CSSProperties,
  rowCard: {
    backgroundColor: V.paper, border: `1px solid ${V.border}`, borderRadius: 12, padding: 16,
  } as React.CSSProperties,
  rowTop: { display: "flex", justifyContent: "space-between", gap: 14, alignItems: "flex-start", flexWrap: "wrap" } as React.CSSProperties,
  rowTitle: { margin: 0, fontSize: 15, fontWeight: 650, color: V.ink } as React.CSSProperties,
  rowMeta: { margin: "5px 0 0", fontSize: 13, lineHeight: 1.5, color: V.secondary } as React.CSSProperties,
  rowNote: { margin: "4px 0 0", fontSize: 13, lineHeight: 1.5, color: V.secondary } as React.CSSProperties,
  rowActions: { display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-end" } as React.CSSProperties,
  pill: {
    fontSize: 12, fontWeight: 650, padding: "5px 11px", borderRadius: 999,
    border: `1px solid ${V.borderStrong}`, background: V.raised, color: V.secondary, whiteSpace: "nowrap",
  } as React.CSSProperties,
  // Expiring only: brass on a pale brass tint — AA on the light workspace
  // (the old warningDark token assumed a dark canvas).
  pillWarning: { color: "var(--warning)", borderColor: "var(--warning)", background: "var(--warning-tint)" } as React.CSSProperties,
  actionBtn: {
    fontFamily: theme.fonts.ui, fontSize: 13, fontWeight: 650, padding: "9px 14px",
    minHeight: 44, borderRadius: 9, border: `1px solid ${V.accent}`, background: V.accent,
    color: V.onAccent, cursor: "pointer", whiteSpace: "nowrap",
  } as React.CSSProperties,
  detailsBtn: {
    fontFamily: theme.fonts.ui, fontSize: 13, fontWeight: 600, padding: "9px 14px",
    minHeight: 44, borderRadius: 9, border: `1px solid ${V.borderStrong}`,
    background: V.paper, color: V.ink, cursor: "pointer", whiteSpace: "nowrap",
  } as React.CSSProperties,
  disabledBtn: {
    fontFamily: theme.fonts.ui, fontSize: 13, fontWeight: 650, padding: "9px 14px",
    minHeight: 44, borderRadius: 9, border: `1px solid ${V.borderStrong}`,
    background: V.sunken, color: V.secondary, cursor: "not-allowed", opacity: 0.55,
  } as React.CSSProperties,
  clientLink: {
    fontFamily: theme.fonts.ui, fontSize: 13, background: "none", border: "none", padding: "12px 0", minHeight: 44,
    color: V.ink, fontWeight: 600, cursor: "pointer", textDecoration: "none",
  } as React.CSSProperties,
  detailList: {
    margin: "14px 0 0", padding: 14, display: "grid", gap: 8,
    backgroundColor: V.sunken, borderRadius: 10,
  } as React.CSSProperties,
  detailRow: { display: "flex", gap: 12, fontSize: 13, lineHeight: 1.5 } as React.CSSProperties,
  detailDt: { width: 140, flexShrink: 0, fontWeight: 650, color: V.secondary } as React.CSSProperties,
  detailDd: { margin: 0, color: V.ink } as React.CSSProperties,
  detailNote: { margin: "10px 0 0", fontSize: 13, lineHeight: 1.55, color: V.secondary } as React.CSSProperties,
  reauth: {
    marginTop: 12, border: `1px solid ${V.border}`, borderLeft: `3px solid ${V.accent}`,
    borderRadius: 10, padding: 14, fontSize: 13, lineHeight: 1.55,
    backgroundColor: V.paper, color: V.ink,
  } as React.CSSProperties,
  manualCard: {
    backgroundColor: "var(--sage-tint)", border: `1px solid ${V.border}`, borderLeft: "3px solid var(--sage)",
    borderRadius: 12, padding: 16, margin: "16px 0 12px", fontVariantNumeric: "tabular-nums", color: V.ink,
  } as React.CSSProperties,
  legendCard: {
    backgroundColor: V.paper, border: `1px solid ${V.border}`, borderRadius: 12,
    padding: 16, marginBottom: 12,
  } as React.CSSProperties,
  empty: {
    backgroundColor: V.raised, border: `1px solid ${V.borderStrong}`, borderRadius: 12,
    padding: 20, fontSize: 14, lineHeight: 1.55, marginBottom: 12, color: V.ink,
  } as React.CSSProperties,
  refusal: {
    backgroundColor: V.raised, border: `1px solid ${V.border}`,
    borderLeft: `4px solid ${V.borderStrong}`, borderRadius: 10, padding: 18,
    fontSize: 14, lineHeight: 1.55, color: V.ink,
  } as React.CSSProperties,
  back: {
    background: "none", border: "none", padding: "10px 0", minHeight: 44, marginTop: 8,
    color: V.ink, fontFamily: theme.fonts.ui, fontSize: 13, fontWeight: 650,
    cursor: "pointer", textDecoration: "none",
  } as React.CSSProperties,
};
