// apps/api/src/notifications/routing.ts
// Pure notification routing: type × audience × channel × urgency, dedupe,
// quiet hours, retry/dead-letter. No sender lives here — a routed draft is
// not a sent message, and EMAIL/WHATSAPP stay unsent until a channel is
// connected by Super Admin.
import type { NotificationChannel } from "@agency-os/shared";

export type NotificationType =
  | "REPORT_READY" | "TOKEN_EXPIRY" | "SYNC_FAILURE" | "INTEGRATION_FAILURE"
  | "INVOICE_DUE" | "PAYMENT_RECEIVED" | "APPROVAL_WAITING" | "TASK_OVERDUE"
  | "CLIENT_WAITING" | "PACING_ALERT" | "RENEWAL_DUE" | "DEAD_LETTER";

export type Audience = "SUPER_ADMIN" | "ADMIN" | "ACCOUNT_MANAGER" | "TEAM" | "CLIENT";
export type Urgency = "P1" | "P2" | "P3" | "P4";

/** Internal system failures. These NEVER reach a client (or team/AM/Admin):
 *  integrations are Super Admin-only, so their failures are too. */
export const INTERNAL_ONLY_TYPES: readonly NotificationType[] = [
  "TOKEN_EXPIRY", "SYNC_FAILURE", "INTEGRATION_FAILURE", "DEAD_LETTER",
];

export function audienceAllowed(type: NotificationType, audience: Audience): boolean {
  if (INTERNAL_ONLY_TYPES.includes(type)) return audience === "SUPER_ADMIN";
  if (type === "PACING_ALERT") return audience === "SUPER_ADMIN" || audience === "ADMIN" || audience === "ACCOUNT_MANAGER";
  return true;
}

/** Dedupe key. REPORT_READY is once per report per recipient, ever (no day
 *  component — a re-run tomorrow must not re-notify). Others are per-day. */
export function notificationDedupeKey(input: {
  type: NotificationType;
  subjectId: string;
  recipientId: string;
  channel: NotificationChannel;
  now: Date;
}): string {
  if (input.type === "REPORT_READY") {
    return `REPORT_READY:${input.subjectId}:${input.recipientId}:${input.channel}`;
  }
  return `${input.type}:${input.subjectId}:${input.recipientId}:${input.channel}:${input.now.toISOString().slice(0, 10)}`;
}

// --- Quiet hours ------------------------------------------------------------
// Staff: 09:00–19:00 IST, Mon–Sat. Client: 09:00–20:00 in the client's own
// timezone. P1 bypasses. IN_APP is the record and is never deferred; quiet
// hours govern outbound EMAIL/WHATSAPP only.

interface ZonedParts { weekday: string; hour: number; minute: number }

function zonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { weekday: get("weekday"), hour: Number(get("hour")) % 24, minute: Number(get("minute")) };
}

export function withinDeliveryWindow(audience: Audience, now: Date, clientTimeZone = "Asia/Kolkata"): boolean {
  if (audience === "CLIENT") {
    const p = zonedParts(now, clientTimeZone);
    return p.hour >= 9 && p.hour < 20;
  }
  const p = zonedParts(now, "Asia/Kolkata");
  return p.weekday !== "Sun" && p.hour >= 9 && p.hour < 19;
}

/** Next instant the window opens (minute precision), searching up to 4 days
 *  (covers staff Saturday-evening -> Monday 09:00 IST). */
export function nextDeliveryWindowStart(audience: Audience, now: Date, clientTimeZone = "Asia/Kolkata"): Date {
  if (withinDeliveryWindow(audience, now, clientTimeZone)) return now;
  const candidate = new Date(now.getTime());
  candidate.setUTCSeconds(0, 0);
  for (let i = 0; i < 4 * 24 * 60; i++) {
    candidate.setTime(candidate.getTime() + 60_000);
    const p = zonedParts(candidate, audience === "CLIENT" ? clientTimeZone : "Asia/Kolkata");
    if (p.minute === 0 && withinDeliveryWindow(audience, candidate, clientTimeZone)) return candidate;
  }
  return candidate; // unreachable for the windows above; never loop forever
}

export interface ChannelDecision {
  channel: NotificationChannel;
  action: "DELIVER_NOW" | "DEFER" | "SUPPRESS";
  deliverAt: Date;
  dedupeKey: string;
  reason: string;
}

export interface RouteInput {
  type: NotificationType;
  subjectId: string;
  recipientId: string;
  audience: Audience;
  urgency: Urgency;
  channels: readonly NotificationChannel[];
  now: Date;
  clientTimeZone?: string;
  /** Keys already drafted/sent; a hit suppresses that channel. */
  existingDedupeKeys?: ReadonlySet<string> | readonly string[];
}

export function routeNotification(input: RouteInput): { allowed: boolean; decisions: ChannelDecision[]; reason: string } {
  if (!audienceAllowed(input.type, input.audience)) {
    return {
      allowed: false, decisions: [],
      reason: INTERNAL_ONLY_TYPES.includes(input.type)
        ? `${input.type} is internal (Super Admin only); never notified to ${input.audience}.`
        : `${input.type} is not routed to ${input.audience}.`,
    };
  }
  // One report-ready notification: exactly one channel (first requested,
  // defaulting to IN_APP), deduped forever per report+recipient.
  const channels = input.type === "REPORT_READY"
    ? [input.channels[0] ?? "IN_APP"]
    : [...new Set(input.channels)];
  const existing = input.existingDedupeKeys;
  const seen = (k: string) => !!existing && ((existing as ReadonlySet<string>).has ? (existing as ReadonlySet<string>).has(k) : (existing as readonly string[]).includes(k));

  const decisions = channels.map((channel): ChannelDecision => {
    const dedupeKey = notificationDedupeKey({ ...input, channel });
    if (seen(dedupeKey)) {
      return { channel, action: "SUPPRESS", deliverAt: input.now, dedupeKey, reason: "Duplicate dedupe key; already notified." };
    }
    if (channel === "IN_APP" || input.urgency === "P1" || withinDeliveryWindow(input.audience, input.now, input.clientTimeZone)) {
      return {
        channel, action: "DELIVER_NOW", deliverAt: input.now, dedupeKey,
        reason: input.urgency === "P1" && channel !== "IN_APP" ? "P1 bypasses quiet hours." : "Inside delivery window.",
      };
    }
    const deliverAt = nextDeliveryWindowStart(input.audience, input.now, input.clientTimeZone);
    return { channel, action: "DEFER", deliverAt, dedupeKey, reason: "Quiet hours; deferred to next delivery window." };
  });
  return { allowed: true, decisions, reason: "Routed." };
}

// --- Retry / dead-letter ----------------------------------------------------
export const NOTIFICATION_MAX_ATTEMPTS = 5;
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000] as const;

export function recordDeliveryFailure(
  attemptsMade: number,
  now: Date,
): { status: "RETRY" | "DEAD_LETTER"; nextAttemptAt: Date | null } {
  if (!Number.isSafeInteger(attemptsMade) || attemptsMade < 1) {
    throw new Error(`attemptsMade must be a positive integer, got ${attemptsMade}.`);
  }
  if (attemptsMade >= NOTIFICATION_MAX_ATTEMPTS) return { status: "DEAD_LETTER", nextAttemptAt: null };
  const delay = RETRY_DELAYS_MS[Math.min(attemptsMade - 1, RETRY_DELAYS_MS.length - 1)];
  return { status: "RETRY", nextAttemptAt: new Date(now.getTime() + delay) };
}
