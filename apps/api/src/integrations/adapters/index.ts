// apps/api/src/integrations/adapters/index.ts
// Integration adapters — ONE interface, ONE sync layer (BullMQ) in front of
// all platforms (TECH-STACK §6). Dashboards read normalised tables only;
// they NEVER call a platform API from a page render.
//
// STATUS: all adapters are STUBS in this foundation. No live credentials,
// no real API calls, no real tokens. Each adapter's `sync()` throws
// NOT_CONNECTED until its connection row is Connected AND its credentials
// exist in the vault. A stub that pretends to sync is worse than a stub
// that refuses — so they refuse, loudly, with the reason.
// Per-platform detail (webhook vs poll, quota, token expiry) lives in
// INTEGRATIONS-SPEC.md — read it before implementing any adapter.
import type { ConnectionType } from "@agency-os/shared";

export type SyncMode = "webhook" | "poll" | "webhook+poll-fallback";

export interface AdapterMeta {
  type: ConnectionType;
  /** How data arrives. Webhook where the platform offers it; scheduled poll
   *  where it does not. The fallback poll is LABELLED as fallback, never
   *  presented as live (INTEGRATIONS-SPEC.md §2). */
  mode: SyncMode;
  /** Freshness threshold: data older than this renders "unknown/stale —
   *  do not trust", never as current (FIX-4). */
  freshnessMinutes: number;
  /** How the adapter behaves when the platform answers 429. Never hard-code
   *  a limit (D-10): honour Retry-After and discover ceilings at runtime. */
  rateLimitNote: string;
}

export interface SyncResult {
  recordsSynced: number;
  status: "OK" | "PARTIAL" | "FAILED";
  error?: string;
  retryAfterSeconds?: number;
}

export interface PlatformAdapter {
  readonly meta: AdapterMeta;
  /** Sync one connection. Throws NOT_CONNECTED when the connection is not
   *  live. Every sync job must be idempotent (BullMQ at-least-once delivery). */
  sync(connectionId: string): Promise<SyncResult>;
}

function notConnected(type: ConnectionType): never {
  throw new Error(
    `NOT_CONNECTED — ${type} adapter is a foundation stub: no live credentials, no real API call. ` +
      `Connect it in the Super Admin-only Integrations section (Phase 6) with vault credentials first.`,
  );
}

function stubAdapter(meta: AdapterMeta): PlatformAdapter {
  return { meta, async sync(): Promise<SyncResult> { return notConnected(meta.type); } };
}

/** One adapter per connection type (D-07: Drive/Calendar are per-client). */
export const ADAPTERS: Record<ConnectionType, PlatformAdapter> = {
  META: stubAdapter({ type: "META", mode: "webhook+poll-fallback", freshnessMinutes: 60, rateLimitNote: "Honour 429/Retry-After; long-lived tokens ~60d, refresh only if unexpired." }),
  GOOGLE_ADS: stubAdapter({ type: "GOOGLE_ADS", mode: "poll", freshnessMinutes: 60, rateLimitNote: "Explorer tier 2,880 ops/day, Basic 15,000/day — tier-dependent, discovered at runtime, never hard-coded." }),
  GA4: stubAdapter({ type: "GA4", mode: "poll", freshnessMinutes: 60, rateLimitNote: "200,000 tokens/day (standard property) — batched + backoff, never per-page-load." }),
  YOUTUBE: stubAdapter({ type: "YOUTUBE", mode: "poll", freshnessMinutes: 60, rateLimitNote: "10,000 units/day — batched; quota forecast runs before onboarding each new client." }),
  LINKEDIN: stubAdapter({ type: "LINKEDIN", mode: "poll", freshnessMinutes: 1440, rateLimitNote: "Strictest of the five on scopes/rate limits; 60-day member tokens, no partner refresh — re-auth is a calendar task at day 45." }),
  WHATSAPP: stubAdapter({ type: "WHATSAPP", mode: "webhook", freshnessMinutes: 15, rateLimitNote: "80 msg/sec + 24-hour window + template rule. INR migration deadline 31 Dec 2026 (F-120, Verified)." }),
  RAZORPAY: stubAdapter({ type: "RAZORPAY", mode: "webhook", freshnessMinutes: 15, rateLimitNote: "Webhook retries 24h then disabled; replay up to 7 days. Money truth is the webhook, never the callback." }),
  EMAIL: stubAdapter({ type: "EMAIL", mode: "webhook+poll-fallback", freshnessMinutes: 15, rateLimitNote: "Gmail watch push + 15-min fallback poll; one renewal job per surface (F-INT-09)." }),
  DRIVE: stubAdapter({ type: "DRIVE", mode: "webhook+poll-fallback", freshnessMinutes: 60, rateLimitNote: "Per-client Shared Drive (D-07); changes.watch per drive + 60-min fallback poll." }),
  CALENDAR: stubAdapter({ type: "CALENDAR", mode: "webhook+poll-fallback", freshnessMinutes: 240, rateLimitNote: "Per-client calendar (D-07); events.watch + sync token; 410 triggers self-healing full sync. Availability is NEVER read from the cached copy — freebusy.query live at booking time." }),
  CRM_FORMS: stubAdapter({ type: "CRM_FORMS", mode: "webhook", freshnessMinutes: 1440, rateLimitNote: "Typeform webhook / Google Forms Pub/Sub watches; daily reconciliation." }),
  // R26-B revenue/lead-truth + local surfaces: stubs refuse NOT_CONNECTED
  // until Super Admin connects real accounts; no fake sync, ever.
  GOOGLE_BUSINESS_PROFILE: stubAdapter({ type: "GOOGLE_BUSINESS_PROFILE", mode: "poll", freshnessMinutes: 1440, rateLimitNote: "GBP API quota discovered at runtime; calls/directions are aggregate only, no patient/customer data." }),
  SEARCH_CONSOLE: stubAdapter({ type: "SEARCH_CONSOLE", mode: "poll", freshnessMinutes: 1440, rateLimitNote: "Search Analytics data lags days; label period, never present as live." }),
  INSTAGRAM: stubAdapter({ type: "INSTAGRAM", mode: "webhook+poll-fallback", freshnessMinutes: 60, rateLimitNote: "Meta Graph rate limits + app review; honour Retry-After." }),
  WEBSITE: stubAdapter({ type: "WEBSITE", mode: "poll", freshnessMinutes: 1440, rateLimitNote: "CMS/uptime source per client; no scraping of client sites without access." }),
  STORE_ORDERS: stubAdapter({ type: "STORE_ORDERS", mode: "webhook+poll-fallback", freshnessMinutes: 60, rateLimitNote: "Store is revenue truth vs ads self-report; reconcile, returns lag orders." }),
  CRM_ADMISSIONS: stubAdapter({ type: "CRM_ADMISSIONS", mode: "poll", freshnessMinutes: 1440, rateLimitNote: "Enquiry-to-admission truth; aggregate counts only, no student-identifiable data in OS." }),
};
