# Run25-E frontend primitives — wiring guide

Date: 2026-12-09 IST. Scope: new files + `layout.tsx`/`globals.css`/
`package.json` only. Run24 WIP files (page, ClientDetail, 7 sections,
homeHelpers, navigation, theme) were NOT edited; items below marked
READY-TO-WIRE need a follow-up edit in those files once Run24 lands.
Audit refs: C-03/C-04/C-07/C-08/C-31, synthesis Ranks 6/13/14.
Production/premium claims remain BLOCK — nothing here changes that.

## Wired now

- **Boundaries** `src/app/error.tsx`, `global-error.tsx`, `loading.tsx`,
  `not-found.tsx` — active automatically. Error copy shows the digest;
  it does not claim anyone was notified (no error pipeline exists yet).
- **Offline/stale banner** `components/ui/ConnectivityBanner.tsx`,
  mounted in `layout.tsx`. Shows on browser offline + transient honest
  "back online, screen not updated" on reconnect. Stale warning needs a
  `dataAsOf` timestamp prop from a screen that knows one.
- **Viewport** `layout.tsx`: `viewport-fit=cover` + ivory `themeColor`
  (C-31).

## Ready-to-wire (needs Run24-owned files)

- **Forms (C-03)** `components/ui/Form.tsx` — `Form`, `TextInput`,
  `TextArea`, `Select`. Real `<form>`, 16px inputs ≤768px (no iOS
  zoom), ≥44px, label/hint/error via `aria-describedby`, error summary
  + focus-to-first-error. Caller supplies `errors` map + submit logic;
  always pass `type`/`inputMode`/`autoComplete` for email/tel/search.
  First targets: ticket composer, setup sheet, search, assign.
- **Lists (C-04)** `components/ui/ListPrimitives.tsx` +
  `lib/pagination.ts` — `StickyToolbar`, `Pagination` (result count
  always visible, clamped pages). First targets: Integrations
  (3554px @390), Finance register, Reports, Team. Server pagination
  still required at real scale; this is the UI contract for it.
- **Blind approval (C-08)** `components/ui/ApprovalEvidence.tsx` +
  `lib/approvalEvidence.ts` — decision blocked with visible reason
  unless exact-version preview is present and matching; confirm step
  names version + maker. Wire into ApprovalsSection expanded block and
  the client portal approval. Success UI only after server ack
  (existing Button contract).

## Tests (E-5: web had zero)

`pnpm --filter @agency-os/web test` — `node:test`, no new dependency,
12 logic tests over pagination/connectivity/approval-gate.
Limits, stated plainly:

- Pure-logic only. No DOM/component tests: that needs vitest +
  Testing Library added as devDependencies (network install + lockfile
  change) — deliberate follow-up, not done silently here.
- Relies on Node type-stripping for `.ts` imports: default-on in
  Node ≥22.18 / 24 (verified on 24.22.1). On older Node 22 the test
  command fails loudly rather than passing empty.
- Proves nothing about API/DB/auth/RLS. Gated DB suites remain the
  real proof and remain skipped-by-default (Rank 13).

## Perf / observability local proof

`BASE=http://127.0.0.1:3000 node scripts/perf-observability-local.mjs`
(+ `API_BASE=...` for API `/health`, otherwise reported SKIPPED).
Checks home timing/size, noindex, 404 boundary, static JS weight
against explicit budgets; non-zero exit on breach. Local guardrail
only — not production latency, load, alerting, or uptime proof.

## Not done here (owned elsewhere / blocked)

- C-02 Integrations 16px targets, C-05 table affordances, C-06 bottom
  nav, C-09…C-30: section/shell files (Run24 or later runs).
- Real preview artefacts, server pagination, draft autosave (C-19),
  toast system (C-18): need backend contracts (Ranks 1/6) first.
