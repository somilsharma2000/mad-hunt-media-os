// R33-C — azp pinning (R32-E S1). A token from another client in the
// same realm must not pass just because it carries the API audience.
// Local test issuer only, same pattern as run16-auth.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import {
  oidcConfigFromEnv, verifyAccessToken, type OidcConfig,
} from "../src/auth/oidc";

const ISSUER = "http://localhost:8080/realms/agency-os";
const PINNED: OidcConfig = {
  issuer: ISSUER, audience: "agency-os-api", authorizedParty: "agency-os-web",
  algorithms: ["RS256"], maxTokenLifetimeSec: 3600, clockToleranceSec: 5,
};
const UNPINNED: OidcConfig = { ...PINNED, authorizedParty: undefined };

let privateKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
let jwks: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  const publicJwk = { ...(await exportJWK(pair.publicKey)), kid: "r33-key", alg: "RS256", use: "sig" };
  jwks = createLocalJWKSet({ keys: [publicJwk as never] });
});

const nowSec = () => Math.floor(Date.now() / 1000);

async function sign(
  claims: Record<string, unknown>,
  audience: string | string[] = "agency-os-api",
): Promise<string> {
  return new SignJWT({ typ: "Bearer", sid: "sid-1", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "r33-key" })
    .setIssuer(ISSUER).setAudience(audience).setSubject("kc-team-1")
    .setIssuedAt(nowSec()).setExpirationTime(nowSec() + 300)
    .sign(privateKey);
}

const prodEnv = (over: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  NODE_ENV: "production",
  KEYCLOAK_URL: "https://auth.example.com",
  KEYCLOAK_REALM: "agency-os",
  KEYCLOAK_AUDIENCE: "agency-os-api",
  KEYCLOAK_CLIENT_ID: "agency-os-web",
  ...over,
} as NodeJS.ProcessEnv);

describe("R33-C azp pinning: token verify", () => {
  it("accepts azp = configured client", async () => {
    const id = await verifyAccessToken(await sign({ azp: "agency-os-web" }), PINNED, jwks);
    expect(id.authorizedParty).toBe("agency-os-web");
  });
  it("rejects another realm client carrying the API audience (R32-E S1)", async () => {
    await expect(verifyAccessToken(await sign({ azp: "some-other-client" }), PINNED, jwks))
      .rejects.toThrow(/authorized party/);
    await expect(verifyAccessToken(await sign({ azp: "agency-os-api" }), PINNED, jwks))
      .rejects.toThrow(/authorized party/);
  });
  it("rejects missing / non-string azp when pinned (fail closed)", async () => {
    await expect(verifyAccessToken(await sign({}), PINNED, jwks))
      .rejects.toThrow(/authorized party/);
    await expect(verifyAccessToken(await sign({ azp: 42 }), PINNED, jwks))
      .rejects.toThrow(/authorized party/);
    await expect(verifyAccessToken(await sign({ azp: ["agency-os-web"] }), PINNED, jwks))
      .rejects.toThrow(/authorized party/);
    await expect(verifyAccessToken(await sign({ azp: "" }), PINNED, jwks))
      .rejects.toThrow(/authorized party/);
  });
  it("unpinned legacy config: single-aud token without azp still passes", async () => {
    await expect(verifyAccessToken(await sign({}), UNPINNED, jwks)).resolves.toMatchObject({ subject: "kc-team-1" });
  });
  it("multi-audience token without azp is rejected even unpinned (OIDC azp rule)", async () => {
    await expect(
      verifyAccessToken(await sign({}, ["agency-os-api", "account"]), UNPINNED, jwks),
    ).rejects.toThrow(/authorized party/);
    await expect(
      verifyAccessToken(
        await sign({ azp: "agency-os-web" }, ["agency-os-api", "account"]), PINNED, jwks),
    ).resolves.toMatchObject({ subject: "kc-team-1" });
  });
});

describe("R33-C azp pinning: config validation", () => {
  it("production config pins authorizedParty = KEYCLOAK_CLIENT_ID", () => {
    const cfg = oidcConfigFromEnv(prodEnv());
    expect(cfg.authorizedParty).toBe("agency-os-web");
    expect(cfg.audience).toBe("agency-os-api");
    expect(cfg.logoutAudience).toBe("agency-os-web");
  });
  it("production without KEYCLOAK_CLIENT_ID fails closed even with logout audience", () => {
    const env = prodEnv({ KEYCLOAK_LOGOUT_AUDIENCE: "agency-os-web" });
    delete env.KEYCLOAK_CLIENT_ID;
    expect(() => oidcConfigFromEnv(env)).toThrow(/KEYCLOAK_CLIENT_ID/);
  });
  it("production KEYCLOAK_CLIENT_ID == KEYCLOAK_AUDIENCE is a config error (azp is the web client)", () => {
    expect(() => oidcConfigFromEnv(prodEnv({ KEYCLOAK_CLIENT_ID: "agency-os-api" })))
      .toThrow(/KEYCLOAK_CLIENT_ID/);
  });
  it("configured client id pins azp outside production too", () => {
    const cfg = oidcConfigFromEnv({
      KEYCLOAK_URL: "http://localhost:8080", KEYCLOAK_REALM: "agency-os",
      KEYCLOAK_AUDIENCE: "agency-os-api", KEYCLOAK_CLIENT_ID: "agency-os-web",
    } as NodeJS.ProcessEnv);
    expect(cfg.authorizedParty).toBe("agency-os-web");
  });
  it("malformed KEYCLOAK_CLIENT_ID is a config error, never a silent unpin", () => {
    expect(() => oidcConfigFromEnv(prodEnv({ KEYCLOAK_CLIENT_ID: "agency os web" })))
      .toThrow(/KEYCLOAK_CLIENT_ID/);
  });
  it(".env.example names the web client for azp and the API audience separately", () => {
    const example = readFileSync(join(__dirname, "..", "..", "..", ".env.example"), "utf8");
    expect(example).toMatch(/^KEYCLOAK_CLIENT_ID=agency-os-web$/m);
    expect(example).toMatch(/^KEYCLOAK_AUDIENCE=agency-os-api$/m);
  });
});
