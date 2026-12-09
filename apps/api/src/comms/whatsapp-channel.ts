// apps/api/src/comms/whatsapp-channel.ts
// WhatsApp as an inbound/outbound channel adapter (founder elaboration) —
// STUB ONLY. No live credentials, no real API call, no real message sent
// or received. Follows the adapter pattern in integrations/adapters:
// every live method throws NOT_CONNECTED until the WHATSAPP connection row
// is Connected AND its credentials exist in the vault (F-120: the INR
// migration deadline is 31 Dec 2026, Verified from Meta's own page).
//
// What IS real here (pure, tested): the writeback mapping rule. A WhatsApp
// message may write into the OS ONLY when its external account maps to
// EXACTLY ONE tenant through the Connection mapping table. Unknown mapping
// or ambiguous mapping (one number → two clients) is REFUSED, never
// guessed — a guessed writeback is a cross-client leak (F-INT family).
// The mapping check runs BEFORE any ThreadMessage row is written.

export interface WhatsAppMapping {
  externalAccountId: string; // WhatsApp Business number / WABA id
  tenantId: string;
}

/** Resolve which tenant an inbound WhatsApp message belongs to.
 *  Throws unless exactly one mapping matches. */
export function resolveWhatsAppTenant(
  mappings: WhatsAppMapping[],
  externalAccountId: string,
): string {
  const hits = mappings.filter((m) => m.externalAccountId === externalAccountId);
  if (hits.length === 0) {
    throw new Error(
      `WhatsApp writeback refused: no client mapping for account ${externalAccountId}. ` +
        `A message from an unmapped number is never written into a client thread — map it in the Super Admin-only Integrations section first.`,
    );
  }
  if (hits.length > 1) {
    throw new Error(
      `WhatsApp writeback refused: account ${externalAccountId} maps to ${hits.length} clients. ` +
        `Ambiguous mapping is never guessed — fix the mapping table first.`,
    );
  }
  return hits[0].tenantId;
}

/** Idempotency for inbound webhooks: a redelivered WhatsApp webhook with
 *  an external message id already seen is a no-op, never a duplicate row
 *  (same rule as the Razorpay webhook, F-57). */
export function isDuplicateInbound(seenExternalIds: string[], externalMessageId: string): boolean {
  return seenExternalIds.includes(externalMessageId);
}

function notConnected(): never {
  throw new Error(
    "NOT_CONNECTED — WhatsApp channel adapter is a foundation stub: no live credentials, no real API call. " +
      "Connect WHATSAPP in the Super Admin-only Integrations section (F-120: INR migration deadline 31 Dec 2026) with vault credentials first. " +
      "No WhatsApp message has been sent or received by this call.",
  );
}

/** Outbound: send a WhatsApp template/message to a client number. STUB. */
export async function sendWhatsAppMessage(_opts: {
  to: string;
  templateName: string;
  tenantId: string;
  threadId: string;
}): Promise<never> {
  return notConnected();
}

/** Inbound: handle a WhatsApp webhook payload. STUB — the mapping +
 *  dedupe rules above are the real, tested part; the live webhook
 *  receiver wires them in Phase 6 after the F-120 migration. */
export async function handleWhatsAppInbound(_payload: unknown): Promise<never> {
  return notConnected();
}
