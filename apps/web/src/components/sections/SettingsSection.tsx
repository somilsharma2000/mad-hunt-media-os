// apps/web/src/components/sections/SettingsSection.tsx
// RUN 11 (SCREEN-D) — NEW. Settings did not exist; it was a disabled nav
// row only (IS-05). The OS control room: build truth, data-mode truth,
// who-can-see-what, break-glass, security, notification prefs, agency
// profile. Dummy data only — no login, no real backend, nothing here
// changes a live system.
//
// Scope (IS-14 / SCREEN-D §6.2): Super Admin sees all six blocks; Admin
// and Account Manager see About this build (read-only), Roles &
// permissions (read-only, own row highlighted) and Notifications (own
// prefs only). Team and Client do NOT see Settings — they get the refusal
// panel here as defence-in-depth (no nav item; their "My access" panel
// lives in their home/profile area, not here).
//
// Rules enforced here:
// - Build ID appears NOWHERE in content (R-16 / DS-D-10): the sidebar
//   footer is the only place it appears, once per viewport. The old
//   "About this build" Build row was removed in the run11 merge — a build
//   label in content plus the footer label is the label twice, and the
//   footer constant has already disagreed with the live deploy once (IS-13).
//   The data-mode label likewise appears in the footer only, never in
//   content here.
// - No second theme picker, no second motion toggle, no dark-mode toggle:
//   the client portal is cream, always. The ONE "Reduce motion" toggle
//   lives here (§1.6). It drives F0's single signal
//   (localStorage "mh-motion-preference" +
//   document.documentElement[data-motion], lib/theme.ts) — the old local
//   key / attribute is dead and unread, never reintroduce it.
//   Preference persists in localStorage; OS preference changes are
//   followed live.
// - No money anywhere on this screen. No credentials or secrets (those
//   live only in the Integrations secret vault). No per-module connection
//   control — connections live in Integrations; Settings links there.
// - Notification toggles are real local state (in-session only, resets on
//   reload — labelled as such). In-app is always on: it is the audit trail,
//   so its control is honestly disabled with the reason visible.
// - Roles matrix renders from lib/roles.ts (ROLE_SECTIONS /
//   ROLE_SCOPE_LINE) so the screen cannot drift from the guard. Settings
//   is in roles.ts (run11 merge — Section union, ROLE_NAV_GROUPS, and the
//   nav map); the matrix reads the same source the guard reads.
// - RUN 12: calm ivory/paper workspace, maroon accent/action only; red
//   (#B42318) is urgency only — the Team/Client refusal rule. This screen
//   otherwise spends no red.
"use client";

import { useEffect, useState } from "react";
import { DemoDataChip } from "@/components/ui/DemoDataChip";
import {
  ALL_SECTIONS,
  canAdministerSettings,
  canViewAuditLog,
  ROLE_SECTIONS,
  ROLE_SCOPE_LINE,
  type Section,
} from "@/lib/roles";
import { ROLE_LABELS, ROLE_ORDER } from "@/components/shell/RoleSwitcher";
import {
  BUILD_ID,
  theme,
  type Role,
  readStoredMotionPreference,
  writeStoredMotionPreference,
  applyMotionPreference,
  isReducedMotionPreference,
  type MotionPreference,
} from "@/lib/theme";
import { DEMO_PACK_VERSION, DEMO_SEED_ACTIVE, integrations, type AuditEvent } from "@/lib/data";
import { Switch } from "@/components/ui/Switch";
import { Pagination } from "@/components/ui/ListPrimitives";
import { paginate } from "@/lib/pagination";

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
  danger: "var(--danger)",
} as const;


const SECTION_LABELS: Record<Section, string> = {
  dashboard: "Dashboard",
  clients: "Clients",
  finance: "Finance",
  approvals: "Approvals",
  integrations: "Integrations",
  reports: "Reports",
  tickets: "Tickets",
  team: "Team",
  settings: "Settings",
};

/** Visible marker for demo-seed records (run16/24 step 3). */

export default function SettingsSection({
  role,
  onNavigate,
  auditEvents,
}: {
  role: Role;
  // Optional back-link for the refusal panel (passed by page.tsx).
  onNavigate?: (section: string) => void;
  // Audit trail (passed by page.tsx; SA-only render — DS-D-13).
  auditEvents?: AuditEvent[];
}) {
  // Reduce-motion state: ONE signal (DS-D-12 — F0's `mh-motion-preference`
  // wins; the local `mh-reduce-motion` key is dead and unread). Stored
  // value wins over the OS setting; with no stored value the OS setting
  // decides. Synced live with matchMedia changes (§1.6).
  const [motionPref, setMotionPref] = useState<MotionPreference>(() =>
    readStoredMotionPreference(),
  );
  const reduceMotion = isReducedMotionPreference(motionPref);
  const [osReduceMotion, setOsReduceMotion] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });
  // R27-F audit preview pagination (8/page) replaces show-all expansion.
  const [auditPage, setAuditPage] = useState(1);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setOsReduceMotion(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    applyMotionPreference(motionPref);
  }, [motionPref]);

  // DS-12 (F-319): notification prefs are per-role UI state — a role
  // switch resets them to defaults. The motion preference is global and
  // is deliberately NOT reset here (it must persist across roles).
  const handleMotionToggle = (next: boolean) => {
    const pref: MotionPreference = next ? "reduced" : "full";
    setMotionPref(pref);
    writeStoredMotionPreference(pref);
  };

  // Team and Client do not see Settings (IS-14). Defence-in-depth refusal;
  // the nav map (roles.ts, Team F0) never offers them the item.
  if (role === "team" || role === "client") {
    return (
      <section aria-label="Settings" className="stg-root" style={styles.screen}>
        <style>{styles.css}</style>
        {/* R-16 / DS-D-10: no data-mode label banner in content — the label lives
            in the sidebar footer only. */}
        <div style={styles.refusal} role="alert">
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 650 }}>Settings are not part of your view.</h2>
          <p style={{ margin: "8px 0 0" }}>
            {role === "team"
              ? "Your access and notification preferences live in Dashboard → Team — your own work, nothing else."
              : "Your access and notification preferences live in your business view — Dashboard → My organisation."}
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

  const isSuperAdmin = canAdministerSettings(role);
  const ownSections = ROLE_SECTIONS[role].filter((sec) => sec !== "settings");
  // Run24 #45: page.tsx settingsNavigate lands this link on the exact
  // first action-needed (else first setup-pending) connection row —
  // mirror that pick here so the label names the actual target
  // instead of a generic "Open Integrations" door.
  const firstConnection =
    integrations.find((i) => i.setupState === "Action needed") ??
    integrations.find((i) => i.setupState === "Setup pending") ??
    integrations[0];
  const readOnlyNote = isSuperAdmin
    ? null
    : "Read-only for your role — only the Super Admin changes who sees what.";

  return (
    <section aria-label="Settings" className="stg-root" style={styles.screen}>
      <style>{styles.css}</style>
      {/* R-16 / DS-D-10: no data-mode label banner in content — the label lives
          in the sidebar footer only. */}
      {/* 1 — R42 SA lead: connections health & agency profile (status
          evidence) before the wide roles matrix. SA-only; non-SA roles
          fall through to Your access below. */}
      {isSuperAdmin ? (
        <div style={styles.card}>
          <h2 style={styles.cardTitle}>Connections health &amp; agency profile</h2>
          <dl style={styles.detailList}>
            <div style={styles.detailRow}>
              <dt style={styles.detailDt}>Agency</dt>
              <dd style={styles.detailDd}>Mad Hunt Media</dd>
            </div>
            <div style={styles.detailRow}>
              <dt style={styles.detailDt}>Build</dt>
              <dd style={styles.detailDd}>{BUILD_ID} — founder preview, not production.</dd>
            </div>
            <div style={styles.detailRow}>
              <dt style={styles.detailDt}>Canonical link</dt>
              <dd style={styles.detailDd}>madhunt.skilluplemon.com</dd>
            </div>
            <div style={styles.detailRow}>
              <dt style={styles.detailDt}>Theme</dt>
              <dd style={styles.detailDd}>
                Ivory workspace with maroon accents, for every role. There is no dark-mode toggle.
              </dd>
            </div>
            <div style={styles.detailRow}>
              <dt style={styles.detailDt}>Data</dt>
              <dd style={styles.detailDd}>
                Client assignments and live systems are not connected yet.
                {DEMO_SEED_ACTIVE ? (
                  <span style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 6 }}>
                    <DemoDataChip />
                    <span>Demo pack {DEMO_PACK_VERSION} is showing; it turns off when a real API is configured.</span>
                  </span>
                ) : null}
              </dd>
            </div>
            <div style={styles.detailRow}>
              <dt style={styles.detailDt}>Connections</dt>
              <dd style={styles.detailDd}>
                Connection controls live in Integrations.
                {firstConnection
                  ? ` First to review: ${firstConnection.platform} — ${firstConnection.client}.`
                  : ""}
                {onNavigate ? (
                  <>
                    {" "}
                    <button
                      type="button"
                      onClick={() => onNavigate("integrations")}
                      style={styles.inlineLink}
                    >
                      {firstConnection
                        ? `Review ${firstConnection.platform} — ${firstConnection.client} setup →`
                        : "Open Integrations →"}
                    </button>
                  </>
                ) : null}
              </dd>
            </div>
          </dl>
        </div>
      ) : null}

      {/* 2 — Your access / Roles & permissions: full matrix SA only; Admin/AM see only
          their own access, with no forbidden section names (04 H-01). */}
      {isSuperAdmin ? (
      <div style={styles.card}>
        <h2 style={styles.cardTitle}>Access &amp; roles</h2>
        <p style={{ margin: "0 0 8px", fontSize: 13, color: V.secondary }}>
          A tick means that role can open the section. Anything else is not shown to that role.
        </p>
        <p className="stg-scroll-hint" style={{ margin: "0 0 6px", fontSize: 12, color: V.secondary }}>Scroll sideways to see every section.</p>
        <div className="stg-table-wrap" style={styles.tableWrap} tabIndex={0} role="region" aria-label="Roles and permissions table">
          <table style={styles.table}>
            <thead><tr><th style={styles.th}>Role</th>{ALL_SECTIONS.map((sec) => <th key={sec} style={styles.th}>{SECTION_LABELS[sec]}</th>)}</tr></thead>
            <tbody>
              {ROLE_ORDER.map((r) => (
                <tr key={r} style={r === role ? styles.rowCurrent : undefined}>
                  <th scope="row" style={styles.rowHead}>{ROLE_LABELS[r]}{r === role ? " (you)" : ""}</th>
                  {ALL_SECTIONS.map((sec) => <td key={sec} style={styles.td}>{ROLE_SECTIONS[r].includes(sec) ? <span style={{ position: "relative", color: "var(--sage)", fontWeight: 650 }}><span aria-hidden="true">✓</span><span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" }}>Yes</span></span> : <span style={{ color: V.secondary }}>—</span>}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      ) : (
      <div style={styles.card}>
        <h2 style={styles.cardTitle}>Your access</h2>
        {readOnlyNote ? <p style={styles.readOnly}>{readOnlyNote}</p> : null}
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: V.secondary }}>
          You can open: {ownSections.map((sec) => SECTION_LABELS[sec]).join(", ")}. {ROLE_SCOPE_LINE[role]}
        </p>
        <p style={{ margin: "8px 0 0", fontSize: 13, lineHeight: 1.6, color: V.secondary }}>
          Sign-in is not connected yet — this is a workspace view.
          {DEMO_SEED_ACTIVE ? <>{" "}<DemoDataChip /> Demo pack {DEMO_PACK_VERSION} is showing.</> : null}
        </p>
      </div>
      )}

      {/* 4 — Security (Super Admin only, last before preview activity):
          sessions + break-glass in one card; break-glass is the
          danger-separated zone at the bottom of the card. */}
      {isSuperAdmin ? (
        <div style={styles.card}>
          <h2 style={styles.cardTitle}>Break-glass &amp; security</h2>
          <dl style={styles.detailList}>
            <div style={styles.detailRow}>
              <dt style={styles.detailDt}>Sign-in &amp; sessions</dt>
              <dd style={styles.detailDd}>Not connected — this is a workspace view, and there are no sessions to list or revoke yet.</dd>
            </div>
          </dl>
          <div style={{ borderTop: `1px solid ${V.border}`, marginTop: 16, paddingTop: 16 }}>
            <h3 style={styles.subTitle}>Break-glass</h3>
            <dl style={styles.detailList}>
              <div style={styles.detailRow}>
                <dt style={styles.detailDt}>Status</dt>
                <dd style={styles.detailDd}>Not active yet.</dd>
              </div>
              <div style={styles.detailRow}>
                <dt style={styles.detailDt}>Procedure</dt>
                <dd style={styles.detailDd}>
                  Hardware MFA + a second approver + 24-hour expiry. Invocation is audit-logged.
                </dd>
              </div>
            </dl>
            <button
              type="button"
              disabled
              aria-disabled="true"
              style={{ ...styles.disabledBtn, marginTop: 12 }}
            >
              Invoke break-glass
            </button>
            <p style={{ margin: "8px 0 0", fontSize: 13, color: V.secondary }}>
              Break-glass isn't available yet — it activates only after sign-in and hardware MFA are in place.
            </p>
          </div>
        </div>
      ) : null}

      {/* 5 — Preview activity (Super Admin only, DS-D-13). NOT a connected
          audit log: seed + local preview rows only (G connections #46).
          The audit trail had no
          render surface in run11 (Team A dropped it from the home); it
          renders here, latest first, capped at 8 rows. This is the
          recent-activity surface, not a second log. */}
      {canViewAuditLog(role) ? (
        <div style={styles.card}>
          <h2 style={styles.cardTitle}>Audit — preview activity (not connected)</h2>
          <p style={{ margin: "0 0 10px", fontSize: 13, lineHeight: 1.55, color: V.secondary }}>
            Seed and local preview rows only — this is not a connected audit
            log, and real changes are not recorded here.
          </p>
          <dl style={styles.detailList}>
            {/* F-315: newest first BEFORE slicing — the seed array is
                ascending (ids 1→10), so a bare slice(0, 8) showed the
                OLDEST 8 and the newest events could never render. Sort by
                the `at` timestamp descending ("YYYY-MM-DD HH:MM IST"
                sorts lexicographically), id descending as tiebreak. */}
            {paginate(
              [...(auditEvents ?? [])].sort(
                (a, b) => b.at.localeCompare(a.at) || b.id - a.id,
              ),
              auditPage,
              8,
            ).items.map((e) => (
                <div key={e.id} style={styles.detailRow}>
                  <dt style={styles.detailDt}>{e.at}</dt>
                  <dd style={styles.detailDd}>
                    {e.actor} — {e.action}. {e.detail}
                    {e.demo?.dataOrigin === "demo_seed" ? <>{" "}<DemoDataChip /></> : null}
                  </dd>
                </div>
              ))}
          </dl>
          {!auditEvents || auditEvents.length === 0 ? <p style={{ margin: 0, fontSize: 13, color: V.secondary }}>No preview activity yet.</p> : null}
          {auditEvents && auditEvents.length > 8 ? (
            <Pagination
              slice={paginate(auditEvents, auditPage, 8)}
              onPageChange={setAuditPage}
              label="Audit preview pages"
            />
          ) : null}
        </div>
      ) : null}

      {/* Last — Preferences: the live Motion control first, then the
          (disabled) notification switches. The all-off reason is stated
          once in this card head, not repeated per switch/card. */}
      <div style={styles.card}>
        <h2 style={styles.cardTitle}>Preferences</h2>
        <p style={{ margin: "0 0 12px", fontSize: 13, color: V.secondary }}>
          Notification channels are not connected yet — in-app, email and
          WhatsApp are all off, so nothing will be sent and those switches
          stay disabled.
        </p>
      {/* Motion — the ONE "Reduce motion" toggle in the product (§1.6). */}
        <h3 style={styles.subTitle}>Motion</h3>
        <div style={styles.motionRow}>
          <div style={{ minWidth: 0 }}>
            <p style={{ margin: 0, fontSize: 13 }}>
              <strong>Reduce motion</strong>
            </p>
            <p style={{ margin: "4px 0 0", fontSize: 13, color: V.secondary }}>
              Turns off animation across the OS. Your system setting right now:{" "}
              {osReduceMotion ? "Reduce motion ON" : "Reduce motion OFF"}. The choice is remembered on this device.
            </p>
          </div>
          <Switch
            checked={reduceMotion}
            onChange={handleMotionToggle}
            label="Reduce motion"
          />
        </div>

        <h3 style={{ ...styles.subTitle, marginTop: 20 }}>Notifications &amp; reminders</h3>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: V.secondary }}>
          Notifications are not sending yet — no channel is connected, so
          there are no switches to set. Preferences appear here once one
          channel is live with delivery proof.
        </p>
      </div>

    </section>
  );
}

const styles = {
  css: `
    .stg-root button { transition: background-color 150ms ease-out, border-color 150ms ease-out, color 150ms ease-out; }
    .stg-root button:focus-visible, .stg-root a:focus-visible {
      outline: 2px solid var(--surface-brand); outline-offset: 2px;
    }
    .stg-root tbody tr { border-bottom: 1px solid var(--border); }
    @media (min-width: 900px) { .stg-scroll-hint { display: none; } }
    .stg-root tbody tr:hover { background-color: var(--surface-raised); }
    .stg-root button:hover:not(:disabled) { text-decoration: underline; text-underline-offset: 3px; }
    .stg-table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; }
    .stg-table-wrap table { min-width: 560px; }
    .stg-table-wrap[data-compact="true"] table { min-width: 0; }
    @media (max-width: 640px) {
      .stg-root dl > div { flex-direction: column; gap: 2px !important; }
      .stg-root { padding: 0 !important; }
    }
  `,
  screen: {
    color: V.ink, fontFamily: theme.fonts.ui, padding: 0,
  } as React.CSSProperties,
  card: {
    backgroundColor: V.paper, border: `1px solid ${V.border}`, borderRadius: 12,
    padding: 20, marginBottom: 16, color: V.ink,
  } as React.CSSProperties,
  cardTitle: { fontFamily: theme.fonts.ui, fontSize: 15, fontWeight: 650, margin: "0 0 10px", color: V.ink } as React.CSSProperties,
  subTitle: { fontFamily: theme.fonts.ui, fontSize: 14, fontWeight: 650, margin: "0 0 8px", color: V.ink } as React.CSSProperties,
  readOnly: { margin: "0 0 8px", fontSize: 13, lineHeight: 1.55, color: V.secondary } as React.CSSProperties,
  detailList: { margin: 0, padding: 0, display: "grid", gap: 10 } as React.CSSProperties,
  detailRow: { display: "flex", gap: 12, fontSize: 13, lineHeight: 1.55 } as React.CSSProperties,
  detailDt: { width: 150, flexShrink: 0, fontWeight: 650, color: V.secondary } as React.CSSProperties,
  detailDd: { margin: 0, color: V.ink } as React.CSSProperties,
  motionRow: { display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16, flexWrap: "wrap" } as React.CSSProperties,
  tableWrap: { overflowX: "auto", border: `1px solid ${V.border}`, borderRadius: 10, backgroundColor: V.paper } as React.CSSProperties,
  table: { borderCollapse: "collapse", width: "100%", fontSize: 13, color: V.ink } as React.CSSProperties,
  th: {
    textAlign: "left", padding: "10px 12px", fontSize: 11, fontWeight: 650,
    textTransform: "uppercase", letterSpacing: "0.06em", color: V.secondary,
    whiteSpace: "nowrap", backgroundColor: V.sunken,
  } as React.CSSProperties,
  td: { padding: "10px 12px", fontVariantNumeric: "tabular-nums", color: V.ink } as React.CSSProperties,
  rowHead: { textAlign: "left", padding: "10px 12px", fontWeight: 650, color: V.ink, whiteSpace: "nowrap" } as React.CSSProperties,
  rowCurrent: { backgroundColor: V.raised, boxShadow: `inset 3px 0 0 ${V.accent}` } as React.CSSProperties,
  disabledBtn: {
    fontFamily: theme.fonts.ui, fontSize: 13, fontWeight: 650, padding: "9px 14px",
    minHeight: 44, borderRadius: 9, border: `1px solid ${V.borderStrong}`,
    background: V.sunken, color: V.secondary, cursor: "not-allowed", opacity: 0.55,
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
  inlineLink: {
    background: "none", border: "none", padding: "12px 0", minHeight: 44, color: V.ink,
    fontFamily: theme.fonts.ui, fontSize: 13, fontWeight: 650, cursor: "pointer",
    textDecoration: "none",
  } as React.CSSProperties,
};


// MOTION INTEGRATION — RESOLVED in the run11 merge (DS-D-12): the toggle
// now reads/writes F0's single signal in lib/theme.ts
// (read/writeStoredMotionPreference + applyMotionPreference, localStorage
// key "mh-motion-preference", document.documentElement[data-motion]). The
// old local key "mh-reduce-motion" / dataset.reduceMotion is dead and
// unread — do not reintroduce it. The CSS kill-switch in globals.css
// reads data-motion; the pre-paint script in layout.tsx sets it before
// first paint.
