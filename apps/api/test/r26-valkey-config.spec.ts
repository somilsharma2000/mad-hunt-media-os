// R26 fix: VALKEY_URL (canonical in .env.example + CI) must be honoured
// by both BullMQ registration (app.module.ts) and the readiness probe
// (health.controller.ts) via the shared resolveValkeyConnection().
// Previously both read only VALKEY_HOST, so a VALKEY_URL-only deployment
// dialled localhost / reported queue not_configured.
import { createServer, type Server } from "node:net";
import { resolveValkeyConnection } from "../src/jobs/valkey-config";
import { probeReadiness } from "../src/health/health.controller";

describe("resolveValkeyConnection", () => {
  it("parses host/port from VALKEY_URL, defaulting the port", () => {
    expect(resolveValkeyConnection({ VALKEY_URL: "redis://localhost:6379" })).toEqual({
      host: "localhost",
      port: 6379,
    });
    expect(resolveValkeyConnection({ VALKEY_URL: "redis://valkey.internal" })).toEqual({
      host: "valkey.internal",
      port: 6379,
    });
    expect(resolveValkeyConnection({ VALKEY_URL: "valkey://10.0.0.5:6380/2" })).toEqual({
      host: "10.0.0.5",
      port: 6380,
      db: 2,
    });
  });

  it("VALKEY_URL wins over VALKEY_HOST/VALKEY_PORT; host/port are the fallback", () => {
    expect(
      resolveValkeyConnection({
        VALKEY_URL: "redis://from-url:6381",
        VALKEY_HOST: "from-host",
        VALKEY_PORT: "6399",
      }),
    ).toEqual({ host: "from-url", port: 6381 });
    expect(resolveValkeyConnection({ VALKEY_HOST: "fallback", VALKEY_PORT: "6382" })).toEqual({
      host: "fallback",
      port: 6382,
    });
    expect(resolveValkeyConnection({ VALKEY_HOST: "fallback" })).toEqual({
      host: "fallback",
      port: 6379,
    });
  });

  it("empty/unset config is null (not_configured), empty string counts as unset", () => {
    expect(resolveValkeyConnection({})).toBeNull();
    expect(resolveValkeyConnection({ VALKEY_URL: "", VALKEY_HOST: "  " })).toBeNull();
  });

  it("passes URL credentials to the connection object and marks rediss as TLS", () => {
    expect(
      resolveValkeyConnection({ VALKEY_URL: "rediss://user:p%40ss@valkey.internal:6380" }),
    ).toEqual({
      host: "valkey.internal",
      port: 6380,
      username: "user",
      password: "p@ss",
      tls: {},
    });
  });

  it("malformed config throws without leaking the credential-bearing value", () => {
    for (const bad of [
      "not a url with secret-pw",
      "http://user:secret-pw@valkey.internal:6379",
      "redis://user:secret-pw@valkey.internal:99999",
    ]) {
      let message = "";
      try {
        resolveValkeyConnection({ VALKEY_URL: bad });
      } catch (err) {
        message = err instanceof Error ? err.message : String(err);
      }
      expect(message).toMatch(/VALKEY_URL/);
      expect(message).not.toContain("secret-pw");
    }
    expect(() =>
      resolveValkeyConnection({ VALKEY_HOST: "h", VALKEY_PORT: "not-a-port" }),
    ).toThrow(/VALKEY_PORT/);
  });
});

describe("readiness probe honours VALKEY_URL", () => {
  const KEYS = [
    "DATABASE_URL",
    "VALKEY_URL",
    "VALKEY_HOST",
    "VALKEY_PORT",
    "REDIS_URL",
    "REDIS_HOST",
    "REDIS_PORT",
    "KEYCLOAK_URL",
    "KEYCLOAK_REALM",
  ] as const;
  const saved: Record<string, string | undefined> = {};
  let server: Server | undefined;

  beforeEach(() => {
    for (const k of KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });

  afterEach(async () => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    if (server) await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
  });

  it("queue check AUTH/PINGs the VALKEY_URL host/port (real TCP listener)", async () => {
    // R44-F: readiness requires a RESP +PONG, not a bare TCP accept.
    server = createServer((socket) => {
      socket.on("data", () => socket.write("+PONG\r\n"));
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no test listener address");
    process.env.VALKEY_URL = `redis://127.0.0.1:${address.port}`;
    const { body } = await probeReadiness();
    expect(body.checks.queue).toBe("ok");
    // No connection details or credentials in the public body.
    expect(JSON.stringify(body)).not.toContain("127.0.0.1");
  });

  it("malformed VALKEY_URL reports queue down, never crashes or leaks", async () => {
    process.env.VALKEY_URL = "redis://user:secret-pw@";
    const { statusCode, body } = await probeReadiness();
    expect(statusCode).toBe(503);
    expect(body.checks.queue).toBe("down");
    expect(JSON.stringify(body)).not.toContain("secret-pw");
  });
});
