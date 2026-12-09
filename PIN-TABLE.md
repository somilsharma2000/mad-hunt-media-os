# Agency OS — Pin Table (D-10)

- **Rule (D-10, canonical):** re-pin live on build-start day from the official
  sources, never from memory and never from this file. This table is the
  7 Dec 2026 record of what the pins were — it is NOT a build instruction.
  On build-start day, the build engineer opens each official source below,
  records the current version + date + URL in the build repo, and pins exactly
  that. Any pin in code that cannot cite its source + date is treated as
  unpinned and fails the Phase 5 entry check.
- **How this table was made:** the versions below were resolved by
  `pnpm install` (7 Dec 2026, this session) from the ranges in the
  `package.json` files, against registry.npmjs.org (Verified — install
  succeeded, 738 packages, lockfile committed). The "snapshot" column is what
  DECISIONS.md D-10 recorded on 7 Dec 2026; the "resolved" column is what
  actually installed today.

## Resolved pins (7 Dec 2026, this session — Verified by install)

| Package | Range in package.json | Resolved (lockfile) | D-10 snapshot (7 Dec 2026) |
|---|---|---|---|
| next | 16.4.6 | **16.4.6** | v16.4.6 (latest release 9 Nov 2026) |
| react / react-dom | ^19.0.0 | 19.x (lockfile) | React 19 (Next 16 peer) |
| tailwindcss | ^4.3.0 | 4.3.5 (Verified via npm view) | v4 |
| @nestjs/core | ^11.0.0 | **11.2.12** | 11.x |
| @nestjs/bullmq | ^12.0.2 | 12.0.2 | first-party module |
| bullmq | ^6.7.0 | **6.7.13** | 6.x |
| prisma | ^7.10.0 | 7.10.1 (lockfile) | 7.x stable, NOT 8 RC |
| @prisma/client | ^7.10.0 | 7.10.1 | 7.x stable |
| jose | ^6.0.0 | 6.3.0 | — (JWKS verification) |
| fastify | ^5.0.0 | 5.12.8 | NestJS 11 Fastify adapter |
| turbo | 2.5.4 | 2.5.4 | Turborepo |
| typescript | 5.9.3 | 5.9.3 | 5.x |
| keycloak-connect | — (not installed) | 26.1.1 (Verified via npm view, for reference only) | Keycloak primary (D-09) |
| jest | ^30.0.0 | 30.5.2 (lockfile) | — |

## Platform pins (D-10 snapshot — NOT build pins, re-pin on build-start day)

| Platform / item | Snapshot (7 Dec 2026) | Label |
|---|---|---|
| Meta Graph API — latest | v27.0, released 4 Nov 2026 | Partial — Meta changelog NOT opened directly (403 in Phase 3); corroborated by 3 secondary sources |
| Meta Graph API — removals | v21.0 removed 21 Jan 2027; v22.0 removed 20 May 2027; v25.0 Marketing API ends 23 Feb 2027 | Partial |
| Google Ads API — latest | v26 (14 Oct 2026); v26.2 (11 Nov 2026) | Partial — Google blog via search snippet |
| Google Ads API — next | v27 major Jan 2027; v26 sunsets Nov 2027; v23 sunsets Feb 2027 | Partial (Google estimates, subject to change) |
| `google-ads-api` (Opteo) | v26.1.0, Node ≥22.12, ESM only; licence NOT confirmed | Partial — licence must be verified before build |
| GA4 client | `googleapis` monorepo path — the old `nodejs-analytics-data` pointer is an ARCHIVED repo, do not use | Unverified until opened directly |
| PostgreSQL | 18.x pinned (supported until 14 Nov 2030). 19.0 exists (19 Nov 2026) — do NOT chase it at build start | Partial |
| Prisma | 7.x stable, NOT 8 RC | Verified (Phase 1) — re-confirm on build-start day |
| Meta INR migration | WhatsApp only: migrate to INR by 31 Dec 2026; non-INR Messaging accounts stop delivering 1 Jan 2027. Ads have NO such deadline | Verified (deadline + WhatsApp cut-off, Meta's own page) |

## Rules that come with this table

- **One canonical pin table lives in the build repo** (this file). It lists
  platform, pinned version, source URL, date checked, sunset/removal date,
  calendar owner (one named person per platform), and the migration trigger.
  The Platform Watch list (M-20) is the in-product version of this table.
  Calendar owners are NOT named yet — naming them is a Phase 5 entry item.
- **Per-release review, not quarterly.** The calendar owner checks each
  platform's changelog on every release cycle. Google Ads ships ~2×/month.
- **Direct REST is primary for Meta and Google Ads.** The Meta SDK
  (`facebook-nodejs-business-sdk`) is demoted to an optional wrapper — its
  licence is NOT MIT (NOASSERTION / Platform Licence) — and any use needs a
  CI method-existence test. For Google Ads, the raw REST/gRPC fallback is
  built and tested, not just listed.
- **Never hard-code a limit.** Every quota/rate number is
  tier/app/property-dependent. The OS honours 429/Retry-After and discovers
  ceilings at runtime.
