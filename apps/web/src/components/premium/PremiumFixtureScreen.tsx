// R32-D premium fixture screen — realistic-density proof surface.
// Renders ONLY the run31-d fictional fixture, labelled fixture/demo on
// the banner and every section. No live claims, no real roster names,
// no invented metrics for real clients. Forced off when a real API is
// configured (premiumFixtureEnabled). Calm ivory canvas, maroon accent
// only; fixture overdue/breached states are amber, not red — true red
// is reserved for real data (R31-B fake-urgency rule), which this is
// not. Premium verdict stays BLOCK until a real-data human-eye pass.
import {
  PREMIUM_FIXTURE,
  PREMIUM_FIXTURE_ANCHOR,
  PREMIUM_FIXTURE_VERSION,
  PREMIUM_TOTALS,
  premiumFixtureEnabled,
} from "@/lib/premium-fixture";

const inr = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
const inrPaise = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
// Whole rupees stay clean; paise always show both digits (₹8,662.50,
// never ₹8,662.5) so money columns read consistently (R35-E Devil).
const fmtExact = (n: number) =>
  Number.isInteger(n) ? inr.format(n) : inrPaise.format(n);
const STATUS_LABEL: Record<string, string> = {
  open: "Open",
  in_progress: "In progress",
  in_review: "In review",
  todo: "To do",
  resolved: "Resolved",
  done: "Done",
};
const statusLabel = (status: string) =>
  STATUS_LABEL[status] ?? status.replaceAll("_", " ");
const dateFmt = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Asia/Kolkata",
});
const fmtDate = (iso: string) => dateFmt.format(new Date(`${iso}T00:00:00+05:30`));

const meta: React.CSSProperties = {
  fontSize: 12,
  color: "var(--text-secondary)",
  lineHeight: 1.5,
};
const h2: React.CSSProperties = {
  fontSize: 15,
  fontWeight: 600,
  margin: 0,
  color: "var(--text-primary)",
};
const trunc: React.CSSProperties = {
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

function invoicePill(status: string) {
  if (status === "paid") return <span className="pill pill-paid">Paid</span>;
  if (status === "overdue")
    return <span className="pill pill-warning">Overdue · fixture</span>;
  return <span className="pill pill-neutral">Pending</span>;
}

// Stacked CGST/SGST lines: one long nowrap string squeezed the
// description column into ragged wraps on laptop (R35-E Devil).
function gstLabel(gst: (typeof PREMIUM_FIXTURE.invoices)[number]["gst"]) {
  if (gst.igst > 0) return <>IGST {fmtExact(gst.igst)}</>;
  return (
    <span style={{ display: "block", textAlign: "right" }}>
      <span style={{ display: "block" }}>CGST {fmtExact(gst.cgst)}</span>
      <span style={{ display: "block" }}>+ SGST {fmtExact(gst.sgst)}</span>
    </span>
  );
}

export function PremiumFixtureScreen() {
  if (!premiumFixtureEnabled()) {
    return (
      <section className="mh-card" aria-label="Premium fixture disabled">
        <h2 style={h2}>Fixture screen is off</h2>
        <p style={{ fontSize: 14, lineHeight: 1.55 }}>
          A real API is configured, so the fabricated fixture never renders
          beside real data. Use the live workspace sections instead.
        </p>
      </section>
    );
  }

  const f = PREMIUM_FIXTURE;
  // Separate single-purpose blocks: money KPIs never mix with work
  // queues in one row (founder no-mix-veg rule, R35-E).
  const moneyKpis = [
    ["Collected", inr.format(PREMIUM_TOTALS.paid), "3 paid · fixture"],
    ["Awaiting payment", inr.format(PREMIUM_TOTALS.pending), "3 pending · fixture"],
    ["Overdue", inr.format(PREMIUM_TOTALS.overdue), "2 invoices · fixture"],
    ["Active retainer base", inr.format(PREMIUM_TOTALS.activeRetainerBase), "per month · ex-GST"],
  ] as const;
  const workKpis = [
    ["Approvals waiting", String(PREMIUM_TOTALS.waitingApprovals), "of 5 fixture approvals"],
    ["Open tickets", String(PREMIUM_TOTALS.openTickets), "1 breached P1 · fixture"],
  ] as const;
  const kpiCard = ([label, value, note]: readonly [string, string, string]) => (
    <div key={label} className="mh-card" style={{ padding: 16 }}>
      <p style={{ ...meta, margin: 0, fontWeight: 600 }}>{label}</p>
      <p
        style={{
          margin: "6px 0 2px",
          fontSize: 22,
          fontWeight: 600,
          fontVariantNumeric: "tabular-nums",
          color: "var(--text-primary)",
          ...trunc,
        }}
        title={value}
      >
        {value}
      </p>
      <p style={{ ...meta, margin: 0 }}>{note}</p>
    </div>
  );
  const eyebrow: React.CSSProperties = {
    ...meta,
    margin: "0 0 8px",
    fontWeight: 700,
    letterSpacing: "0.04em",
    textTransform: "uppercase",
  };

  return (
    <>
      <section
        className="mh-card"
        aria-label="Fixture notice"
        style={{ borderColor: "var(--border-strong)", borderLeft: "4px solid var(--maroon)", background: "var(--paper)" }}
      >
        <p style={{ margin: 0, fontSize: 13, fontWeight: 700, color: "var(--maroon)" }}>
          Fixture / demo data — not live, not real clients
        </p>
        <p style={{ margin: "6px 0 0", fontSize: 13, lineHeight: 1.55 }}>
          Fictional brands at realistic density ({PREMIUM_FIXTURE_VERSION},
          anchored {fmtDate(PREMIUM_FIXTURE_ANCHOR)}) to judge layout, money
          formatting and calmness. Nothing here is a client fact, a live
          metric, or a premium verdict — premium stays blocked until this
          screen is re-proven on founder-confirmed real data.
        </p>
      </section>

      <section aria-label="Fixture money totals">
        <p style={eyebrow}>Money · fixture</p>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(158px, 1fr))",
            gap: 12,
          }}
        >
          {moneyKpis.map(kpiCard)}
        </div>
      </section>

      <section aria-label="Fixture work totals">
        <p style={eyebrow}>Work waiting · fixture</p>
        <div
          style={{
            // R38-C: two cards stretch the full row (was capped at
            // 560px, leaving the right half dead on laptop).
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
            gap: 12,
          }}
        >
          {workKpis.map(kpiCard)}
        </div>
      </section>

      <section className="mh-card" aria-label="Fixture clients">
        <h2 style={h2}>Clients · fixture</h2>
        <p style={{ ...meta, margin: "4px 0 12px" }}>
          Six fictional clients — active, paused, and one honest
          not-yet-priced onboarding.
        </p>
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid" }}>
          {f.clients.map((c) => (
            <li
              key={c.id}
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "4px 16px",
                alignItems: "center",
                padding: "10px 0",
                borderTop: "1px solid var(--border)",
              }}
            >
              <span style={{ flex: "0 1 240px", minWidth: 0 }}>
                <strong style={{ fontSize: 14, display: "block" }}>{c.name}</strong>
                <span style={{ ...meta, display: "block" }}>{c.niche}</span>
              </span>
              <span style={{ ...meta, flex: "1 1 240px" }}>
                {c.services.join(" · ")}
              </span>
              <span
                style={{
                  fontSize: 14,
                  fontWeight: 600,
                  fontVariantNumeric: "tabular-nums",
                  textAlign: "right",
                  flex: "0 1 auto",
                  marginLeft: "auto",
                }}
              >
                {c.retainerTotal === null ? (
                  <span style={{ color: "var(--warning)" }}>
                    Retainer not set — contract pending
                  </span>
                ) : (
                  <>
                    {inr.format(c.retainerTotal)}
                    <span style={{ ...meta, fontWeight: 400 }}> /mo incl. GST</span>
                  </>
                )}
              </span>
              <span
                className={`pill ${c.status === "active" ? "pill-success" : "pill-neutral"}`}
                style={{ minWidth: 104, justifyContent: "center", flex: "0 0 auto" }}
              >
                {c.status === "setup_pending"
                  ? "Setup pending"
                  : c.status === "active"
                    ? "Active"
                    : "Paused"}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="mh-card" aria-label="Fixture invoices">
        <h2 style={h2}>Invoices · fixture</h2>
        <p style={{ ...meta, margin: "4px 0 12px" }}>
          Mixed CGST+SGST and IGST, paid / pending / overdue, dunning and
          reconciliation states — no two rows alike.
        </p>
        <table
          className="mh-card-table"
          style={{ width: "100%", minWidth: 640, borderCollapse: "collapse", fontSize: 13 }}
        >
          <thead>
            <tr style={{ textAlign: "left", color: "var(--text-secondary)" }}>
              <th scope="col" style={{ padding: "6px 8px" }}>Client</th>
              <th scope="col" style={{ padding: "6px 8px" }}>Description</th>
              <th scope="col" style={{ padding: "6px 8px", textAlign: "right" }}>GST</th>
              <th scope="col" style={{ padding: "6px 8px" }}>Due</th>
              <th scope="col" style={{ padding: "6px 8px", textAlign: "right" }}>Total</th>
              <th scope="col" style={{ padding: "6px 8px" }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {f.invoices.map((i) => (
              <tr key={i.id} style={{ borderTop: "1px solid var(--border)" }}>
                <td data-label="Client" style={{ padding: "8px", ...trunc }} title={i.clientName}>
                  {i.clientName}
                </td>
                <td data-label="Description" style={{ padding: "8px" }}>
                  {/* Single wrapper: bare text + block span become separate
                      flex items in the phone card-table and squeeze the
                      invoice id into fx-/inv-/1041 (human-eye R32-D). */}
                  <span style={{ display: "block", minWidth: 0, textAlign: "left" }}>
                    {i.description}
                    <span style={{ ...meta, display: "block" }}>
                      {i.id}
                      {i.dunningStage !== "none"
                        ? ` · Dunning ${i.dunningStage.replace("day", "day ")}`
                        : ""}
                      {i.reconciliation === "variance_flagged"
                        ? " · Reconciliation variance flagged"
                        : ""}
                    </span>
                  </span>
                </td>
                <td data-label="GST" style={{ padding: "8px", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", textAlign: "right" }}>
                  {gstLabel(i.gst)}
                </td>
                <td data-label="Due" style={{ padding: "8px", whiteSpace: "nowrap" }}>
                  {fmtDate(i.dueDate)}
                </td>
                <td
                  data-label="Total"
                  style={{
                    padding: "8px",
                    textAlign: "right",
                    fontWeight: 600,
                    fontVariantNumeric: "tabular-nums",
                    whiteSpace: "nowrap",
                  }}
                >
                  {inr.format(i.total)}
                </td>
                <td data-label="Status" style={{ padding: "8px" }}>
                  {invoicePill(i.status)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
          gap: 20,
          alignItems: "stretch",
        }}
      >
        <section className="mh-card" aria-label="Fixture approvals">
          <h2 style={h2}>Approvals · fixture</h2>
          <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, display: "grid" }}>
            {f.approvals.map((a) => (
              <li key={a.id} style={{ padding: "9px 0", borderTop: "1px solid var(--border)" }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>{a.title}</span>
                <span style={{ ...meta, display: "block" }}>
                  {a.clientName} · v{a.version} · maker {a.maker} → approver{" "}
                  {a.approver}
                  {a.waitingHours > 0 ? ` · waiting ${a.waitingHours}h` : ""}
                </span>
                <span
                  className={`pill ${a.status === "approved" ? "pill-success" : a.status === "waiting" ? "pill-neutral" : "pill-warning"}`}
                  style={{ marginTop: 6 }}
                >
                  {a.status === "changes_requested"
                    ? "Changes requested"
                    : a.status === "approved"
                      ? "Approved"
                      : "Waiting"}
                </span>
              </li>
            ))}
          </ul>
        </section>

        <section className="mh-card" aria-label="Fixture tickets">
          <h2 style={h2}>Tickets · fixture</h2>
          <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, display: "grid" }}>
            {f.tickets.map((t) => (
              <li key={t.id} style={{ padding: "9px 0", borderTop: "1px solid var(--border)" }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>{t.title}</span>
                <span style={{ ...meta, display: "block" }}>
                  {t.clientName} · {t.slaPriority} · {statusLabel(t.status)}
                </span>
                {t.slaBreached ? (
                  <span className="pill pill-warning" style={{ marginTop: 6 }}>
                    SLA breached · fixture
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          <p style={{ ...meta, margin: "10px 0 0" }}>
            Showing {f.tickets.length} fixture tickets.
          </p>
        </section>

        <section className="mh-card" aria-label="Fixture tasks">
          <h2 style={h2}>Tasks · fixture</h2>
          <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, display: "grid" }}>
            {f.tasks.slice(0, 5).map((t) => (
              <li key={t.id} style={{ padding: "9px 0", borderTop: "1px solid var(--border)" }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>{t.title}</span>
                <span style={{ ...meta, display: "block" }}>
                  {t.clientName} · {t.assignee} · due {fmtDate(t.dueDate)} ·{" "}
                  {statusLabel(t.status)}
                </span>
              </li>
            ))}
          </ul>
          <p style={{ ...meta, margin: "10px 0 0" }}>
            Showing 5 of {f.tasks.length} fixture tasks.
          </p>
        </section>
      </div>
    </>
  );
}
