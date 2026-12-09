// R27-E notification delivery slots: email / WhatsApp / push provider
// interfaces with NOT_CONNECTED adapters. Production BLOCK: no provider is
// connected, so every slot returns NOT_CONNECTED (setup-pending) and NEVER
// a fake SENT. A SENT result is only constructible by a real adapter that
// holds a provider reference — the type makes "sent without providerRef"
// unrepresentable. Env credentials being present does NOT flip a slot to
// connected: no real adapter is implemented/verified yet, and claiming
// otherwise would be the exact fake-sent failure this file exists to stop.
//
// PUSH note: shared NOTIFICATION_CHANNELS is IN_APP/EMAIL/WHATSAPP only —
// there is no PUSH channel in shared/schema yet. The push slot exists here
// so the interface is ready; wiring it needs a schema-owner enum addition.
import type { NotificationCategory } from "@agency-os/shared";

export type DeliveryChannel = "EMAIL" | "WHATSAPP" | "PUSH";

export interface DeliveryRequest {
  /** Idempotency/dedupe key — a real adapter must pass it to the provider
   *  (or dedupe on it) so at-least-once retries cannot double-send. */
  dedupeKey: string;
  tenantId: string | null;
  recipientId: string;
  /** Resolved destination (email address / phone / device token). Resolving
   *  it is the caller's job; slots never guess a destination. */
  destination: string | null;
  category: NotificationCategory;
  title: string;
  body: string;
  /** WhatsApp template name + params when the provider requires a template
   *  outside the 24h window; ignored by email/push. */
  template?: { name: string; params: readonly string[] };
}

export type DeliveryResult =
  | { state: "SENT"; channel: DeliveryChannel; providerRef: string }
  | { state: "NOT_CONNECTED"; channel: DeliveryChannel; reason: string; missingConfig: readonly string[] }
  | { state: "FAILED"; channel: DeliveryChannel; error: string; retryable: boolean };

export interface DeliveryProviderSlot {
  readonly channel: DeliveryChannel;
  /** Honest connection state. `connected: true` only for a verified real
   *  adapter; config presence alone never sets it. */
  status(): { connected: boolean; state: "CONNECTED" | "NOT_CONNECTED"; reason: string; missingConfig: readonly string[] };
  deliver(request: DeliveryRequest): Promise<DeliveryResult>;
}

export type EmailProviderSlot = DeliveryProviderSlot & { readonly channel: "EMAIL" };
export type WhatsAppProviderSlot = DeliveryProviderSlot & { readonly channel: "WHATSAPP" };
export type PushProviderSlot = DeliveryProviderSlot & { readonly channel: "PUSH" };

/** Env var NAMES each real adapter will need (names only — values are
 *  founder-supplied via the secure flow, never read into logs/reports). */
export const DELIVERY_PROVIDER_ENV: Record<DeliveryChannel, readonly string[]> = {
  EMAIL: ["EMAIL_PROVIDER_API_KEY", "EMAIL_FROM_ADDRESS"],
  WHATSAPP: ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_WABA_ID"],
  PUSH: ["PUSH_PROVIDER_CREDENTIALS"],
};

class NotConnectedSlot implements DeliveryProviderSlot {
  constructor(
    readonly channel: DeliveryChannel,
    private readonly env: Record<string, string | undefined>,
  ) {}
  private missing(): string[] {
    return DELIVERY_PROVIDER_ENV[this.channel].filter((name) => !this.env[name]?.trim());
  }
  status() {
    const missingConfig = this.missing();
    return {
      connected: false,
      state: "NOT_CONNECTED" as const,
      missingConfig,
      reason: missingConfig.length
        ? `${this.channel} provider not connected: missing ${missingConfig.join(", ")} (founder setup). Nothing is sent.`
        : `${this.channel} credentials present but no verified provider adapter is implemented yet; refusing to claim delivery. Nothing is sent.`,
    };
  }
  async deliver(_request: DeliveryRequest): Promise<DeliveryResult> {
    const s = this.status();
    return { state: "NOT_CONNECTED", channel: this.channel, reason: s.reason, missingConfig: s.missingConfig };
  }
}

export interface DeliveryProviderRegistry {
  email: EmailProviderSlot;
  whatsapp: WhatsAppProviderSlot;
  push: PushProviderSlot;
  slotFor(channel: DeliveryChannel): DeliveryProviderSlot;
  /** Ops/UI honesty list: every channel, its state, what setup is missing. */
  statusList(): { channel: DeliveryChannel; connected: boolean; state: string; reason: string; missingConfig: readonly string[] }[];
}

/** Default registry: all three slots NOT_CONNECTED. A future real adapter
 *  replaces one slot here after provider verification — callers unchanged. */
export function createDeliveryProviderRegistry(
  env: Record<string, string | undefined> = process.env,
  overrides: Partial<Record<DeliveryChannel, DeliveryProviderSlot>> = {},
): DeliveryProviderRegistry {
  const email = (overrides.EMAIL ?? new NotConnectedSlot("EMAIL", env)) as EmailProviderSlot;
  const whatsapp = (overrides.WHATSAPP ?? new NotConnectedSlot("WHATSAPP", env)) as WhatsAppProviderSlot;
  const push = (overrides.PUSH ?? new NotConnectedSlot("PUSH", env)) as PushProviderSlot;
  const byChannel: Record<DeliveryChannel, DeliveryProviderSlot> = { EMAIL: email, WHATSAPP: whatsapp, PUSH: push };
  return {
    email, whatsapp, push,
    slotFor: (channel) => byChannel[channel],
    statusList: () => (Object.keys(byChannel) as DeliveryChannel[]).map((channel) => ({ channel, ...byChannel[channel].status() })),
  };
}
