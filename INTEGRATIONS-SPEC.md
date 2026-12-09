# Agency OS — Integrations Spec (ONE Section, Super Admin Only)

- **Rule:** all 11 connection types live in ONE Integrations section, controlled ONLY by Super Admin. No module owns its own connection. The section is a VIEW over per-platform services, not a single service — per-platform failure domains (FIX-4).
- **Status:** adapters are STUBS in this foundation. Every `sync()` throws NOT_CONNECTED. No live credentials, no real API calls. The mapping table, webhook registry, and health model below are the build contract.
- **Source:** INTEGRATIONS-ONE-SECTION.md + INTEGRATIONS-SECTION.md + REALTIME-DESIGN.md in the research folder; the 17-connection list is PHASE-3B-FIXES FIX-8.
- **Labels:** Verified / Partial / Unverified as in README.md. Quotas vary by tier/app/property — the OS honours 429/Retry-After and discovers ceilings at runtime; it NEVER hard-codes a limit (D-10).

## 1. The 11 connection types + the 17-connection shape

| # | Type | Scope | State (demo seed) | Note |
|---|---|---|---|---|
| 1–2 | Meta (FB/IG) | per client (SRK, IronCore) | Connected / Expiring soon | Instagram token, 9 days — the seeded honest problem |
| 3–4 | Google Ads | per client | Connected / Connected | |
| 5–6 | GA4 | per client | Connected / Stale | Last sync 26h ago; processing gap <48h is normal, labelled, no alert |
| 7 | YouTube | SRK | Connected | |
| 8 | LinkedIn | SRK | Pending approval | Daily sync until webhook approval; slowest of the five |
| 9–10 | WhatsApp Cloud API | per client | Connected / Connected | |
| 11 | Razorpay | agency-level | Connected | Money truth is webhook-only |
| 12 | Email (Gmail inbound + Resend outbound) | agency mailbox | Connected | Gmail `watch` |
| 13–14 | Drive / Files | per client Shared Drive (D-07) | Connected / Degraded | Push disconnected, fallback poll active — labelled as fallback |
| 15–16 | Calendar | per client calendar (D-07) | Connected / Connected | |
| 17 | CRM Forms (Typeform) | SRK | Connected | |

States: Connected, Expiring soon, Stale, Pending approval, Degraded, Disconnected, Not connected. Disconnected / Not connected are NEVER seeded on a live connection (a seeded Disconnected row for a live client is a false alarm); both states are demonstrated via the Simulate control only. All badges read "Demo — no live sync" until a real connection exists.

## 2. Per-platform spec (webhook vs poll, quota, token expiry)

| Platform | Mode | Freshness threshold | Token expiry | Quota / rate note | Sync cadence |
|---|---|---|---|---|---|
| Meta (Graph API v27.0 — re-pin on build-start day) | Webhook + poll fallback | 60 min | Long-lived ~60 days; refresh only if unexpired (≥24h old) | Honour 429/Retry-After | 15 min insights where quota allows; hourly ads |
| Google Ads (v26 — re-pin) | Poll (REST/gRPC fallback built + tested) | 60 min | OAuth, Cloud-project owned (no developer-token flow — sunset Sep 2026) | Explorer 2,880 ops/day; Basic 15,000/day (tier-dependent) | Hourly |
| GA4 Data API | Poll | 60 min | OAuth | 200,000 tokens/day (standard property); batched + backoff, never per-page-load | Hourly |
| YouTube Data/Analytics | Poll | 60 min | OAuth | 10,000 units/day; quota forecast before onboarding each new client | Hourly |
| LinkedIn REST | Poll | 24 h | 60-day member tokens, NO partner refresh; re-auth = calendar task at day 45 | Strictest of the five on scopes/rate limits; app review slowest | Daily until webhook approval |
| WhatsApp Cloud API | Webhook | 15 min | System-user token ("never expires" label) or Page token | 80 msg/sec + 24h window + template rule. **INR migration deadline 31 Dec 2026 (F-120, Verified)** — WhatsApp only, ads have no such deadline | Real-time inbound; template sends via jobs |
| Razorpay | Webhook | 15 min | Webhook secret (HMAC) | Webhook retries 24h then disabled; replay up to 7 days, max 5 replays/24h | Real-time + daily reconciliation |
| Email (Gmail) | Webhook (`watch`) + 15-min fallback poll | 15 min | OAuth; one renewal job per surface (F-INT-09) | — | Push + poll |
| Drive | `changes.watch` + 60-min fallback poll | 60 min | Service account — no user expiry (agency-owned Shared Drive, D-07) | Per-client Shared Drive = isolation unit (own membership, own change feed) | Push + poll |
| Calendar | `events.watch` + sync token; 410 → self-healing full sync | 4 h | Service account — no user expiry | Availability NEVER read from the cached copy — `freebusy.query` live at booking time; concurrent writes use `If-Match: etag`, 412 → refetch + reapply | Push + 4h fallback poll |
| CRM Forms | Webhook (Typeform) / Pub/Sub watches (Google Forms) | 24 h | Per-route | Daily reconciliation | Push + daily |

## 3. Token-expiry + quota monitoring (built in, not added later)

- Token countdowns shown per connection AND in the global header ("oldest silent channel"). Alerts at 14/7/3 days as a P1 alert with escalation (D-03e), not just a badge. "Never expires" for system-user tokens; "Manual re-auth required" for LinkedIn.
- Quota warning at 80% of a platform's daily budget (D-03f) + a 30-day forecast: if the tier ceiling is hit within 30 days, alert Super Admin + Data lead with the named action (e.g. "Apply for Google Ads Standard access — audit takes ~10 business days"). Additional trigger: usage crosses 80% of the day's budget before noon → same alert the same day. The quota forecast runs before onboarding each new client.
- **Fabricated countdowns are forbidden (F-186).** Until a renewal job exists, the card shows "No renewal job — manual check" + "Demo — no live sync" with a named manual-check cadence + owner. A fabricated countdown that looks live is worse than no countdown.

## 4. Renewal jobs (F-INT-09)

One renewal job per surface (Gmail / Drive / Calendar / Forms), NOT one shared job. Each channel's expiry countdown is shown on its own card AND in the global header. Alert on the FIRST renewal failure, not after expiry. Fallback polls keep data arriving, labelled as fallback (Gmail 15 min, Drive 60 min, Calendar 4 h, Forms daily reconciliation).

## 5. Webhook endpoint registry (F-147)

One receiver route per platform, each with its own dead-letter queue. One platform's malformed payload cannot block the others. Receivers verify signatures and never trust an unverified payload. The registry (routes + DLQ depths + last delivery) is visible in the Integrations section.

## 6. Mapping table (the isolation argument)

One mapping row per (platform, client, external account). A wrong mapping is a cross-client leak — so the mapping table is a first-class object in the section, with its own audit log, and only Super Admin can change a mapping. Disconnecting the wrong integration mid-campaign is prevented by a live-campaign check on the disconnect action (the action lists live campaigns with dates; disconnect during a live campaign needs an explicit note).

## 7. Failure domains + fallback (FIX-4)

- Health checks run per platform with independent failure domains; the section is a view, not a single service.
- **Static fallback health page (no JS) is a launch gate:** read-only, each platform's last-known state WITH its timestamp; any state older than its freshness threshold renders as "unknown/stale — do not trust", never as current. It must exist and pass its test before the first real connection.
- Deploy behind a flag with instant rollback; rollback is DRILLED (not just documented) before the first real connection.
- Until a real connection exists, the section carries a persistent header: "Demo — not connected to any platform."

## 8. Google OAuth publishing status (F-49)

Google Cloud publishing status (Production vs Testing) is checked as an automated pre-flight before any Google connection goes live. An app left in "Testing" dies weekly (7-day token expiry) — the pre-flight blocks the connection, it does not warn about it.
