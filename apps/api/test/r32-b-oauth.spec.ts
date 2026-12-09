// R32-B OAuth adapter-slot tests. Fake pending store + fake adapter only;
// no live provider, no DB. Laws: NOT_CONNECTED fail-closed, SA-only,
// state hash-only/single-use/expiring/bound, PKCE S256, redirect exact
// allowlist, scope ceiling, tenant+account pinning, encryption gate,
// audit secret-free, CONNECTED only after provider verification.
import { randomBytes } from "node:crypto";
import type { ConnectionsActor } from "../src/connections/connections.service";
import {
  OAuthFlowService, type OAuthPendingStore, type OAuthSlotRef,
  type PendingAuthorization, type ProviderOAuthAdapter,
} from "../src/connections/oauth/oauth.service";
import { PROVIDERS } from "../src/connections/oauth/provider-registry";
import { pkceChallengeFor } from "../src/connections/oauth/oauth-state";
import { TokenEncryption, tokenAadContext } from "../src/security/token-encryption";

const SA: ConnectionsActor = { id: "sa-1", role: "SUPER_ADMIN", authMethods: ["hwk"], authTimeSec: Math.floor(Date.now() / 1000) };
const KEY = randomBytes(32).toString("base64");
const REDIRECT = "https://os.example.test/api/admin/connections/oauth/callback";
const SLOT: OAuthSlotRef = {
  id: "conn-1", tenantId: "tenant-1", type: "GA4", externalAccountId: "properties/123",
};
const ENV: Record<string, string | undefined> = {
  TOKEN_ENCRYPTION_KEY: KEY,
  GOOGLE_OAUTH_CLIENT_ID: "client-id-123",
  GOOGLE_OAUTH_CLIENT_SECRET: "client-secret-value-xyz",
  OAUTH_REDIRECT_URI_ALLOWLIST: REDIRECT,
};

class FakeStore implements OAuthPendingStore {
  records = new Map<string, PendingAuthorization>();
  async create(r: PendingAuthorization): Promise<void> {
    this.records.set(r.stateHash, r);
  }
  async consumeByStateHash(h: string): Promise<PendingAuthorization | null> {
    const r = this.records.get(h) ?? null;
    this.records.delete(h); // atomic single-use, as the real store must
    return r;
  }
}

const fakeAdapter = (accountId: string): ProviderOAuthAdapter => ({
  provider: "GA4",
  async exchangeCode() {
    return {
      accessToken: "access-token-value-abc",
      refreshToken: "refresh-token-value-def",
      grantedScopes: ["https://www.googleapis.com/auth/analytics.readonly"],
    };
  },
  async verifyAccount() { return { externalAccountId: accountId }; },
});

const svc = (
  store = new FakeStore(), env = ENV,
  adapters = new Map<string, ProviderOAuthAdapter>(),
  now?: () => number,
) => new OAuthFlowService(env, store, adapters, now);

const startGa4 = async (s: OAuthFlowService) => {
  const out = await s.start(SA, SLOT, { redirectUri: REDIRECT });
  const url = new URL(out.authorizationUrl);
  return { out, url, state: url.searchParams.get("state") as string };
};

describe("R32-B provider registry", () => {
  it("covers the 8 founder providers, all NOT_CONNECTED even fully configured", () => {
    expect(PROVIDERS.map((p) => p.connectionType)).toEqual(expect.arrayContaining(
      ["WHATSAPP", "META", "GOOGLE_ADS", "INSTAGRAM", "GA4", "DRIVE", "CALENDAR", "RAZORPAY"],
    ));
    const full = {
      ...ENV,
      META_OAUTH_CLIENT_ID: "x", META_OAUTH_CLIENT_SECRET: "y",
      META_OAUTH_AUTHORIZATION_ENDPOINT: "https://example.test/dialog/oauth",
      INSTAGRAM_OAUTH_CLIENT_ID: "x", INSTAGRAM_OAUTH_CLIENT_SECRET: "y",
      INSTAGRAM_OAUTH_AUTHORIZATION_ENDPOINT: "https://example.test/oauth",
      WHATSAPP_OAUTH_CLIENT_ID: "x", WHATSAPP_OAUTH_CLIENT_SECRET: "y",
      RAZORPAY_KEY_ID: "x", RAZORPAY_KEY_SECRET: "y",
    };
    for (const slot of svc(new FakeStore(), full).slots(SA)) {
      expect(slot.status).toBe("NOT_CONNECTED");
      expect(slot.adapterVerified).toBe(false);
    }
  });

  it("missing config lists env NAMES only, never values; non-SA/preview refused", () => {
    const slots = svc(new FakeStore(), { TOKEN_ENCRYPTION_KEY: KEY }).slots(SA);
    const ga4 = slots.find((s) => s.provider === "GA4");
    expect(ga4?.missingConfig).toContain("GOOGLE_OAUTH_CLIENT_SECRET");
    expect(JSON.stringify(slots)).not.toContain(KEY);
    for (const actor of [
      { id: "a", role: "ADMIN" }, { id: "t", role: "TEAM" },
      { id: "c", role: "CLIENT" }, { ...SA, isPreview: true },
      { ...SA, isActive: false },
    ]) {
      try { svc().slots(actor); throw new Error("should have thrown"); }
      catch (e) { expect((e as { httpStatus: number }).httpStatus).toBe(403); }
    }
  });
});

describe("R32-B start", () => {
  it("builds S256 PKCE URL; state stored hash-only, verifier encrypted", async () => {
    const store = new FakeStore();
    const { out, url, state } = await startGa4(svc(store));
    expect(out.status).toBe("NOT_CONNECTED");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
    const [record] = [...store.records.values()];
    expect(record.stateHash).not.toBe(state);
    expect(JSON.stringify(record, (k, v) => (Buffer.isBuffer(v) ? v.toString("base64") : v)))
      .not.toContain(state);
    const verifier = TokenEncryption.fromEnv(ENV).decrypt(
      { ciphertext: record.verifierCiphertext as Buffer, nonce: record.verifierNonce as Buffer },
      "oauth-pending:conn-1:tenant-1",
    );
    expect(pkceChallengeFor(verifier)).toBe(url.searchParams.get("code_challenge"));
    expect(JSON.stringify(out.audit)).not.toContain(state);
    expect(JSON.stringify(out.audit)).not.toContain(verifier);
    expect(JSON.stringify(out.audit)).not.toContain(ENV.GOOGLE_OAUTH_CLIENT_SECRET);
  });

  it("redirect must exact-match allowlist; https, no fragment/userinfo", async () => {
    const s = svc();
    for (const bad of [
      "https://os.example.test/api/admin/connections/oauth/callback/extra",
      "https://os.example.test.evil.test/api/admin/connections/oauth/callback",
      `${REDIRECT}#frag`, "https://user:pass@os.example.test/cb",
      "http://os.example.test/cb",
    ]) await expect(s.start(SA, SLOT, { redirectUri: bad }))
      .rejects.toMatchObject({ httpStatus: 400 });
  });

  it("scope ceiling, unpinned account, unsupported type, missing config, vault gate", async () => {
    await expect(svc().start(SA, SLOT, {
      redirectUri: REDIRECT, scopes: ["https://www.googleapis.com/auth/analytics.edit"],
    })).rejects.toMatchObject({ httpStatus: 400 });
    await expect(svc().start(SA, { ...SLOT, externalAccountId: null }, { redirectUri: REDIRECT }))
      .rejects.toMatchObject({ httpStatus: 409 });
    await expect(svc().start(SA, { ...SLOT, type: "LINKEDIN" }, { redirectUri: REDIRECT }))
      .rejects.toMatchObject({ httpStatus: 400 });
    await expect(svc(new FakeStore(), { TOKEN_ENCRYPTION_KEY: KEY })
      .start(SA, SLOT, { redirectUri: REDIRECT }))
      .rejects.toMatchObject({ httpStatus: 503 });
    const store = new FakeStore();
    await expect(svc(store, { ...ENV, TOKEN_ENCRYPTION_KEY: undefined })
      .start(SA, SLOT, { redirectUri: REDIRECT }))
      .rejects.toMatchObject({ httpStatus: 503 });
    expect(store.records.size).toBe(0); // gate fires before any state exists
  });

  it("WhatsApp/Razorpay have no redirect flow (embedded signup / api key)", async () => {
    for (const type of ["WHATSAPP", "RAZORPAY"]) {
      await expect(svc().start(SA, { ...SLOT, type }, { redirectUri: REDIRECT }))
        .rejects.toMatchObject({ httpStatus: 503 });
    }
  });

  it("default pending store refuses: production wiring cannot start OAuth yet", async () => {
    const s = new OAuthFlowService(ENV); // FailClosedPendingStore default
    await expect(s.start(SA, SLOT, { redirectUri: REDIRECT }))
      .rejects.toMatchObject({ httpStatus: 503 });
  });
});

describe("R32-B complete", () => {
  it("default adapter is NOT_CONNECTED; state is burned even on failure", async () => {
    const store = new FakeStore();
    const s = svc(store);
    const { state } = await startGa4(s);
    await expect(s.complete(SA, SLOT, { code: "auth-code-123", state }))
      .rejects.toMatchObject({ httpStatus: 503 });
    await expect(s.complete(SA, SLOT, { code: "auth-code-123", state }))
      .rejects.toMatchObject({ httpStatus: 400 }); // replay: already consumed
  });

  it("expired state and tenant/actor mismatch never connect", async () => {
    let now = 1_000_000;
    const store = new FakeStore();
    const s = svc(store, ENV, new Map([["GA4", fakeAdapter("properties/123")]]), () => now);
    const first = await startGa4(s);
    now += 11 * 60 * 1000;
    await expect(s.complete(SA, SLOT, { code: "auth-code-123", state: first.state }))
      .rejects.toMatchObject({ httpStatus: 400 });
    now = 1_000_000;
    const second = await startGa4(s);
    await expect(s.complete(SA, { ...SLOT, tenantId: "tenant-2" },
      { code: "auth-code-123", state: second.state }))
      .rejects.toMatchObject({ httpStatus: 403 });
    const third = await startGa4(s);
    await expect(s.complete({ id: "sa-2", role: "SUPER_ADMIN", authMethods: ["hwk"], authTimeSec: Math.floor(Date.now() / 1000) }, SLOT,
      { code: "auth-code-123", state: third.state }))
      .rejects.toMatchObject({ httpStatus: 403 });
  });

  it("wrong provider account: token NOT stored, stays NOT_CONNECTED", async () => {
    const store = new FakeStore();
    const s = svc(store, ENV, new Map([["GA4", fakeAdapter("properties/999")]]));
    const { state } = await startGa4(s);
    await expect(s.complete(SA, SLOT, { code: "auth-code-123", state }))
      .rejects.toMatchObject({ httpStatus: 409 });
  });

  it("verified account yields CONNECTED candidate with encrypted, AAD-bound bundle; audit secret-free", async () => {
    const store = new FakeStore();
    const s = svc(store, ENV, new Map([["GA4", fakeAdapter("properties/123")]]));
    const { state } = await startGa4(s);
    const out = await s.complete(SA, SLOT, { code: "auth-code-123", state });
    expect(out.status).toBe("CONNECTED");
    expect(out.providerVerified).toBe(true);
    const plain = TokenEncryption.fromEnv(ENV)
      .decrypt(out.encryptedToken, tokenAadContext("conn-1", "tenant-1"));
    expect(JSON.parse(plain).accessToken).toBe("access-token-value-abc");
    expect(() => TokenEncryption.fromEnv(ENV)
      .decrypt(out.encryptedToken, tokenAadContext("conn-1", "tenant-2"))).toThrow();
    const audit = JSON.stringify(out.audit);
    for (const secret of [state, "auth-code-123", "access-token-value-abc",
      "refresh-token-value-def", ENV.GOOGLE_OAUTH_CLIENT_SECRET as string,
      "properties/123"])
      expect(audit).not.toContain(secret);
  });
});
