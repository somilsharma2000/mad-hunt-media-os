// R32-D premium fixture screen data.
// Source fixture: research_notes/agency-os/run31-d-tooling/
// premium-screen-fixture.json (r31-premium-fixture.1), copied verbatim
// into premium-fixture.json beside this file. Every name/amount/date is
// fabricated for screen-density proof — fictional brands on purpose, so
// no invented retainer ever attaches to a real roster client.
// Hard rules (run31-d spec): internal preview only, DEMO-labelled,
// forced off when a real API base URL is configured (same rule as the
// demo seed in data.ts), amounts never copied into real records.
// Verdict ceiling: "premium at fixture density" — never real-data
// premium until founder-confirmed real figures replace this fixture.
import fixture from "./premium-fixture.json";

export const PREMIUM_FIXTURE = fixture;
export const PREMIUM_FIXTURE_VERSION = fixture._meta.fixtureVersion;
export const PREMIUM_FIXTURE_ANCHOR = fixture._meta.anchorDate;

/** Fixture renders only while no real API is configured. */
export const premiumFixtureEnabled = (): boolean =>
  !process.env.NEXT_PUBLIC_API_BASE_URL?.trim();

const sumBy = (status: string): number =>
  fixture.invoices
    .filter((i) => i.status === status)
    .reduce((acc, i) => acc + i.total, 0);

/** KPI totals computed from fixture rows — never hardcoded in the UI. */
export const PREMIUM_TOTALS = {
  paid: sumBy("paid"),
  pending: sumBy("pending"),
  overdue: sumBy("overdue"),
  activeRetainerBase: fixture.clients
    .filter((c) => c.status === "active" && c.retainerBase !== null)
    .reduce((acc, c) => acc + (c.retainerBase ?? 0), 0),
  waitingApprovals: fixture.approvals.filter((a) => a.status === "waiting")
    .length,
  openTickets: fixture.tickets.filter((t) => t.status !== "resolved").length,
} as const;
