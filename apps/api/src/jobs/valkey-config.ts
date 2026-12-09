// apps/api/src/jobs/valkey-config.ts
// Single Valkey/Redis connection resolver shared by BullMQ registration
// (app.module.ts) and the readiness probe (health.controller.ts), so the
// two can never disagree about where the queue lives again.
//
// Canonical config is VALKEY_URL (.env.example + CI both set it, e.g.
// redis://localhost:6379). VALKEY_HOST/VALKEY_PORT remain as fallback for
// deployments that set them; REDIS_* aliases match jobs/queues.ts
// queueAvailability(). Precedence: VALKEY_URL > REDIS_URL >
// VALKEY_HOST/VALKEY_PORT > REDIS_HOST/REDIS_PORT. Empty string = unset.
//
// Credentials in the URL are passed through to the BullMQ/ioredis
// connection object only — never logged, never put in an error message,
// never returned by any health route. A malformed configured value
// throws a credential-free error (fail closed) instead of silently
// falling back to a different host.
export interface ValkeyConnection {
  host: string;
  port: number;
  username?: string;
  password?: string;
  db?: number;
  tls?: Record<string, never>;
}

const DEFAULT_PORT = 6379;
const URL_PROTOCOLS = new Set(["redis:", "rediss:", "valkey:", "valkeys:"]);

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function parsePort(raw: string, source: string): number {
  const port = Number(raw);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${source} must be an integer port between 1 and 65535.`);
  }
  return port;
}

function parseUrl(raw: string, source: string): ValkeyConnection {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    // Deliberately no raw value: it may carry credentials.
    throw new Error(`${source} is not a valid URL (value withheld).`);
  }
  if (!URL_PROTOCOLS.has(url.protocol) || !url.hostname) {
    throw new Error(`${source} must be a redis://, rediss://, valkey:// or valkeys:// URL with a host (value withheld).`);
  }
  const connection: ValkeyConnection = {
    host: url.hostname,
    port: url.port ? parsePort(url.port, source) : DEFAULT_PORT,
  };
  try {
    if (url.username) connection.username = decodeURIComponent(url.username);
    if (url.password) connection.password = decodeURIComponent(url.password);
  } catch {
    throw new Error(`${source} has malformed percent-encoding (value withheld).`);
  }
  const dbPath = url.pathname.replace(/^\//, "");
  if (dbPath) {
    const db = Number(dbPath);
    if (!Number.isSafeInteger(db) || db < 0) {
      throw new Error(`${source} path must be a non-negative DB index (value withheld).`);
    }
    connection.db = db;
  }
  if (url.protocol === "rediss:" || url.protocol === "valkeys:") connection.tls = {};
  return connection;
}

/** Resolved connection, or null when nothing is configured. Throws a
 *  credential-free error when a configured value is malformed. */
export function resolveValkeyConnection(
  env: Record<string, string | undefined> = process.env,
): ValkeyConnection | null {
  const url = clean(env.VALKEY_URL);
  if (url) return parseUrl(url, "VALKEY_URL");
  const redisUrl = clean(env.REDIS_URL);
  if (redisUrl) return parseUrl(redisUrl, "REDIS_URL");

  const host = clean(env.VALKEY_HOST) ?? clean(env.REDIS_HOST);
  if (!host) return null;
  const portRaw = clean(env.VALKEY_PORT) ?? clean(env.REDIS_PORT);
  return { host, port: portRaw ? parsePort(portRaw, "VALKEY_PORT") : DEFAULT_PORT };
}
