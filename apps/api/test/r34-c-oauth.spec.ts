// R34-C OAuth scope trim + prompt=consent reconnect + provider revoke
// slots + Meta docs env-pin. Fake store/adapter only; no live provider.
// Laws: defaults least-privilege, write scopes explicit opt-in only,
// Google reconnect prompt=consent + refresh token required, Meta-family
// config_id/token endpoint env-pinned required (unverified official),
// provider revoke implemented:false everywhere, no fake CONNECTED.
import { randomBytes } from "node:crypto";
import type { ConnectionsActor } from "../src/connections/connections.service";
import {
  OAuthFlowService, type OAuthPendingStore, type OAuthSlotRef,
  type PendingAuthorization, type ProviderOAuthAdapter,
} from "../src/connections/oauth/oauth.service";
import {
  PROVIDERS, providerForType,
} from "../src/connections/oauth/provider-registry";

const SA: ConnectionsActor = {
  id: "sa-1", role: "SUPER_ADMIN", authMethods: ["hwk"],
  authTimeSec: Math.floor(Date.now() / 1000),
};
const KEY = randomBytes(32).toString("base64");
const REDIRECT = "https://os.example.test/api/admin/connections/oauth/callback";
const ENV: Record<string, string | undefined> = {
  TOKEN_ENCRYPTION_KEY: KEY,
  GOOGLE_OAUTH_CLIENT_ID: "client-id-123",
  GOOGLE_OAUTH_CLIENT_SECRET: "client-secret-value-xyz",
  META_OAUTH_CLIENT_ID: "meta-app-123",
  META_OAUTH_CLIENT_SECRET: "meta-secret-value-xyz",
  META_OAUTH_AUTHORIZATION_ENDPOINT: "https://example.test/dialog/oauth",
  META_OAUTH_CONFIG_ID: "meta-config-123",
  META_OAUTH_TOKEN_ENDPOINT: "https://example.test/oauth/access_token",
  OAUTH_REDIRECT_URI_ALLOWLIST: REDIRECT,
};
const slot = (type: string, externalAccountId = "acct-1"): OAuthSlotRef => ({
  id: `conn-${type}`, tenantId: "tenant-1", type, externalAccountId,
});

class FakeStore implements OAuthPendingStore {
  records = new Map<string, PendingAuthorization>();
  async create(r: PendingAuthorization): Promise<void> {
    this.records.set(r.stateHash, r);
  }
  async consumeByStateHash(h: string): Promise<PendingAuthorization | null> {
    const r = this.records.get(h) ?? null;
    this.records.delete(h);
    return r;
  }
}
const svc = (
  env = ENV, adapters = new Map<string, ProviderOAuthAdapter>(),
) => new OAuthFlowService(env, new FakeStore(), adapters);

describe("R34-C registry scope trim", () => {
  it("allowed = default + opt-in, disjoint, for every provider", () => {
    for (const p of PROVIDERS) {
      expect([...p.defaultScopes, ...p.optInScopes].sort())
        .toEqual([...p.allowedScopes].sort());
      expect(p.defaultScopes.filter((s) => p.optInScopes.includes(s))).toEqual([]);
    }
  });

  it("write/send scopes are opt-in only, never defaults", () => {
    const drive = providerForType("DRIVE");
    expect(drive?.defaultScopes)
      .toEqual(["https://www.googleapis.com/auth/drive.readonly"]);
    expect(drive?.optInScopes)
      .toEqual(["https://www.googleapis.com/auth/drive.file"]);
    const cal = providerForType("CALENDAR");
    expect(cal?.defaultScopes)
      .toEqual(["https://www.googleapis.com/auth/calendar.readonly"]);
    expect(cal?.optInScopes)
      .toEqual(["https://www.googleapis.com/auth/calendar.events"]);
    const wa = providerForType("WHATSAPP");
    expect(wa?.defaultScopes).toEqual(["whatsapp_business_management"]);
    expect(wa?.optInScopes).toEqual(["whatsapp_business_messaging"]);
    expect(providerForType("META")?.defaultScopes).toEqual(["ads_read"]);
    // Read-only pairs stay default; adwords has no read-only variant.
    expect(providerForType("INSTAGRAM")?.optInScopes).toEqual([]);
    expect(providerForType("GOOGLE_ADS")?.defaultScopes)
      .toEqual(["https://www.googleapis.com/auth/adwords"]);
  });

  it("start defaults to trimmed scopes; opt-in only when explicitly passed", async () => {
    const def = await svc().start(SA, slot("DRIVE"), { redirectUri: REDIRECT });
    expect(new URL(def.authorizationUrl).searchParams.get("scope"))
      .toBe("https://www.googleapis.com/auth/drive.readonly");
    const opt = await svc().start(SA, slot("DRIVE"), {
      redirectUri: REDIRECT,
      scopes: ["https://www.googleapis.com/auth/drive.file"],
    });
    expect(new URL(opt.authorizationUrl).searchParams.get("scope"))
      .toBe("https://www.googleapis.com/auth/drive.file");
  });
});

describe("R34-C prompt=consent reconnect", () => {
  it("Google first connect: offline, no prompt; reconnect: prompt=consent", async () => {
    const first = new URL((await svc().start(
      SA, slot("GA4", "properties/123"), { redirectUri: REDIRECT },
    )).authorizationUrl);
    expect(first.searchParams.get("access_type")).toBe("offline");
    expect(first.searchParams.get("prompt")).toBeNull();
    const again = await svc().start(SA, slot("GA4", "properties/123"), {
      redirectUri: REDIRECT, reconnect: true,
    });
    const url = new URL(again.authorizationUrl);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(again.audit.detail).toMatchObject({
      reconnect: true, reconnectParamsApplied: true,
    });
  });

  it("Meta reconnect invents no param; pinned config_id is sent", async () => {
    const out = await svc().start(SA, slot("META", "act_123"), {
      redirectUri: REDIRECT, reconnect: true,
    });
    const url = new URL(out.authorizationUrl);
    expect(url.searchParams.get("prompt")).toBeNull();
    expect(url.searchParams.get("config_id")).toBe("meta-config-123");
    expect(url.searchParams.get("scope")).toBe("ads_read");
    expect(out.audit.detail).toMatchObject({
      reconnect: true, reconnectParamsApplied: false, configIdPinned: true,
    });
    expect(JSON.stringify(out.audit)).not.toContain("meta-config-123");
  });

  it("Google exchange without refresh token stays NOT_CONNECTED", async () => {
    const store = new FakeStore();
    const adapter: ProviderOAuthAdapter = {
      provider: "GA4",
      async exchangeCode() {
        return {
          accessToken: "access-token-value-abc",
          grantedScopes: ["https://www.googleapis.com/auth/analytics.readonly"],
        };
      },
      async verifyAccount() { return { externalAccountId: "properties/123" }; },
    };
    const s = new OAuthFlowService(ENV, store, new Map([["GA4", adapter]]));
    const started = await s.start(SA, slot("GA4", "properties/123"), {
      redirectUri: REDIRECT, reconnect: true,
    });
    const state = new URL(started.authorizationUrl).searchParams.get("state");
    await expect(s.complete(SA, slot("GA4", "properties/123"), {
      code: "auth-code-123", state,
    })).rejects.toMatchObject({
      httpStatus: 503, reason: "OAUTH_REFRESH_TOKEN_MISSING",
    });
  });
});

describe("R34-C Meta env-pin + revoke honesty", () => {
  it("Meta/IG/WhatsApp config_id + token endpoint are required config", () => {
    const slots = svc({ TOKEN_ENCRYPTION_KEY: KEY }).slots(SA);
    for (const [provider, names] of [
      ["META", ["META_OAUTH_CONFIG_ID", "META_OAUTH_TOKEN_ENDPOINT"]],
      ["INSTAGRAM", ["INSTAGRAM_OAUTH_CONFIG_ID", "INSTAGRAM_OAUTH_TOKEN_ENDPOINT"]],
      ["WHATSAPP", ["WHATSAPP_OAUTH_CONFIG_ID", "WHATSAPP_OAUTH_TOKEN_ENDPOINT"]],
    ] as const) {
      const s = slots.find((x) => x.provider === provider);
      for (const n of names) expect(s?.missingConfig).toContain(n);
      expect(s?.configured).toBe(false);
      expect(s?.status).toBe("NOT_CONNECTED");
    }
    expect(slots.find((x) => x.provider === "META")?.docsStatus)
      .toBe("unverified_env_pinned");
    expect(slots.find((x) => x.provider === "WHATSAPP")?.docsStatus)
      .toBe("unverified_env_pinned");
    expect(slots.find((x) => x.provider === "INSTAGRAM")?.docsStatus)
      .toBe("partially_verified");
  });

  it("Meta start fails closed until config_id pinned", async () => {
    const env = { ...ENV, META_OAUTH_CONFIG_ID: undefined };
    await expect(svc(env).start(SA, slot("META", "act_123"), {
      redirectUri: REDIRECT,
    })).rejects.toMatchObject({ httpStatus: 503 });
  });

  it("provider revoke implemented:false on every slot, never claims revoked", () => {
    for (const s of svc().slots(SA)) {
      expect(s.providerRevoke.implemented).toBe(false);
      expect(s.providerRevoke.note).toMatch(/local revoke|Local revoke/);
    }
    expect(svc().providerRevokeStatus(SA, slot("META", "act_123")))
      .toMatchObject({ provider: "META", implemented: false, mode: "not_implemented" });
    expect(svc().providerRevokeStatus(SA, slot("RAZORPAY")))
      .toMatchObject({ implemented: false, mode: "manual_console_only" });
    try {
      svc().providerRevokeStatus({ id: "a", role: "ADMIN" }, slot("META", "act_123"));
      throw new Error("should have thrown");
    } catch (e) {
      expect((e as { httpStatus: number }).httpStatus).toBe(403);
    }
  });
});
