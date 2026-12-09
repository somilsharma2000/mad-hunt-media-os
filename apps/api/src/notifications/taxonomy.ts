// R26-D notification taxonomy (suggestion 3, cluster 9, Rank 8): three
// tiers decided BEFORE channels, one delivery-decision function, events !=
// deliveries. Permission is rechecked at send time (a deferred delivery
// may fire after access was revoked — sending then is a leak, not noise).
// No provider is connected: EMAIL/WHATSAPP decisions are SETUP_PENDING,
// never SENT. IN_APP is the record and always lands.
import type { NotificationCategory, NotificationChannel } from "@agency-os/shared";
import { nextDeliveryWindowStart, withinDeliveryWindow, type Audience } from "./routing";

export type NotificationTier = "CRITICAL" | "ACTIONABLE" | "DIGEST";
/** Category -> tier. CRITICAL interrupts (bypasses quiet hours, cannot be
 *  preference-disabled outbound); ACTIONABLE needs a human decision soon;
 *  DIGEST batches to the next delivery window, never interrupts. */
export const CATEGORY_TIER: Record<NotificationCategory, NotificationTier> = {
  SECURITY_ALERT: "CRITICAL",
  TOKEN_EXPIRY: "CRITICAL",
  OVERDUE: "ACTIONABLE",
  APPROVAL_WAITING: "ACTIONABLE",
  CLIENT_WAITING: "ACTIONABLE",
  INVOICE_DUE: "ACTIONABLE",
  DUE_SOON: "DIGEST",
  RENEWAL_DUE: "DIGEST",
};
export const tierOf = (c: NotificationCategory): NotificationTier => CATEGORY_TIER[c];

export interface DeliveryDecisionInput {
  category: NotificationCategory;
  subjectId: string;
  recipientId: string;
  recipientTenantId: string | null;
  eventTenantId: string | null;
  audience: Audience;
  channels: readonly NotificationChannel[];
  now: Date;
  clientTimeZone?: string;
  /** Send-time permission recheck, evaluated NOW (not at enqueue). Return
   *  false if recipient lost access / was deactivated / unassigned. */
  permissionRecheck: () => boolean;
  preferenceEnabled?: (channel: NotificationChannel) => boolean;
  existingDedupeKeys?: ReadonlySet<string>;
  /** Which outbound providers are actually connected. Default: none. */
  connectedProviders?: Partial<Record<NotificationChannel, boolean>>;
}
export interface ChannelDecisionR26 {
  channel: NotificationChannel;
  tier: NotificationTier;
  action: "RECORD_IN_APP" | "SEND_NOW" | "DEFER_QUIET_HOURS" | "BATCH_DIGEST"
    | "SUPPRESS_PERMISSION" | "SUPPRESS_PREFERENCE" | "SUPPRESS_DUPLICATE" | "SETUP_PENDING";
  deliverAt: Date | null;
  dedupeKey: string;
  reason: string;
}
const istDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d);
export const taxonomyDedupeKey = (i: Pick<DeliveryDecisionInput, "category" | "subjectId" | "recipientId" | "now">,
  channel: NotificationChannel): string =>
  `${i.category}:${i.subjectId}:${i.recipientId}:${channel}:${istDay(i.now)}`;

export function decideDelivery(input: DeliveryDecisionInput): ChannelDecisionR26[] {
  const tier = tierOf(input.category);
  // Permission first, before preference/quiet-hours (order matters).
  const crossTenant = input.eventTenantId !== null && input.audience === "CLIENT" &&
    input.recipientTenantId !== input.eventTenantId;
  let permitted = false;
  try { permitted = !crossTenant && input.permissionRecheck(); } catch { permitted = false; } // fail closed
  return [...new Set(input.channels)].map((channel) => {
    const dedupeKey = taxonomyDedupeKey(input, channel);
    const base = { channel, tier, dedupeKey };
    if (!permitted) return { ...base, action: "SUPPRESS_PERMISSION" as const, deliverAt: null,
      reason: crossTenant ? "Cross-tenant recipient at send time." : "Permission recheck failed at send time (revoked/inactive/unassigned)." };
    if (input.existingDedupeKeys?.has(dedupeKey)) return { ...base, action: "SUPPRESS_DUPLICATE" as const,
      deliverAt: null, reason: "Same category+subject+recipient+channel already decided today (IST)." };
    if (channel === "IN_APP") return { ...base, action: "RECORD_IN_APP" as const, deliverAt: input.now,
      reason: "In-app record always lands (audit trail); it is not an outbound send." };
    if (tier !== "CRITICAL" && input.preferenceEnabled && !input.preferenceEnabled(channel))
      return { ...base, action: "SUPPRESS_PREFERENCE" as const, deliverAt: null, reason: "Recipient disabled this category/channel." };
    if (!input.connectedProviders?.[channel])
      return { ...base, action: "SETUP_PENDING" as const, deliverAt: null,
        reason: `${channel} provider not connected; decision recorded, nothing sent, never marked SENT.` };
    if (tier === "CRITICAL") return { ...base, action: "SEND_NOW" as const, deliverAt: input.now,
      reason: "Critical tier bypasses quiet hours." };
    const inWindow = withinDeliveryWindow(input.audience, input.now, input.clientTimeZone);
    if (tier === "DIGEST") return { ...base, action: "BATCH_DIGEST" as const,
      deliverAt: inWindow ? input.now : nextDeliveryWindowStart(input.audience, input.now, input.clientTimeZone),
      reason: "Digest tier batches; never interrupts." };
    return inWindow
      ? { ...base, action: "SEND_NOW" as const, deliverAt: input.now, reason: "Actionable, inside delivery window." }
      : { ...base, action: "DEFER_QUIET_HOURS" as const,
          deliverAt: nextDeliveryWindowStart(input.audience, input.now, input.clientTimeZone),
          reason: "Actionable but quiet hours; deferred to next window." };
  });
}
