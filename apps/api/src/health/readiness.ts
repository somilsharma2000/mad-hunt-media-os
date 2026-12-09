// apps/api/src/health/readiness.ts
// Liveness != readiness. Liveness = process is up. Readiness = dependencies
// actually answered: DB query, authenticated queue PING, JWKS fetched with
// usable keys. A check that was not run or could not run reports its real
// state and readiness is false — there is no fake "ready". Env vars merely
// being present is never "ok" (R44-F: auth previously read ok on
// KEYCLOAK_URL/REALM presence and queue on a bare TCP dial, so a dead
// Keycloak or wrong Valkey credentials still reported ready).
import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { resolveValkeyConnection, type ValkeyConnection } from "../jobs/valkey-config";
import {
  probeJwksFetchFailures,
  type JwksFetch,
} from "../common/observability/remaining-alert-signals";

export type CheckState = "ok" | "down" | "not_configured" | "not_checked";

export interface ReadinessChecks {
  database: CheckState;
  queue: CheckState;
  auth: CheckState;
}

export function evaluateReadiness(checks: ReadinessChecks): {
  status: "ready" | "not_ready";
  checks: ReadinessChecks;
} {
  const ready = checks.database === "ok" && checks.queue === "ok" && checks.auth === "ok";
  return { status: ready ? "ready" : "not_ready", checks };
}

export async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Auth readiness = the bounded JWKS probe the AuthJwksFetchFailing
 *  signal uses: unconfigured => not_configured, malformed/partial
 *  config or fetch/status/key failure => down, keys present => ok. */
export async function checkAuthReadiness(
  env: Record<string, string | undefined> = process.env,
  timeoutMs = 1500,
  fetchFn?: JwksFetch,
): Promise<CheckState> {
  try {
    const failures = fetchFn
      ? await probeJwksFetchFailures(env, fetchFn, timeoutMs)
      : await probeJwksFetchFailures(env, undefined, timeoutMs);
    if (failures === null) return "not_configured";
    return failures === 0 ? "ok" : "down";
  } catch {
    // Configured-but-malformed (partial Keycloak env, credentialed or
    // non-https-in-production JWKS URL): down, never not_configured
    // and never ok. Error text (value-free by construction) is not
    // surfaced on the public health route.
    return "down";
  }
}

function respCommand(...args: string[]): string {
  return `*${args.length}\r\n${args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join("")}`;
}

/** Authenticated queue readiness: AUTH (when credentials configured),
 *  SELECT (when a DB index is configured), then PING must answer
 *  +PONG. A bare TCP accept, a -NOAUTH/-WRONGPASS reply, a malformed
 *  reply, or a timeout is "down". Credentials travel only inside the
 *  AUTH command on this socket — never logged, never returned.
 *  Unconfigured => not_configured; malformed config => down. */
export function checkQueueReadiness(
  env: Record<string, string | undefined> = process.env,
  timeoutMs = 1500,
): Promise<CheckState> {
  let connection: ValkeyConnection | null;
  try {
    connection = resolveValkeyConnection(env);
  } catch {
    return Promise.resolve("down");
  }
  if (!connection) return Promise.resolve("not_configured");
  const { host, port, username, password, db, tls } = connection;

  const commands: { wire: string; expect: string }[] = [];
  if (password) {
    commands.push({
      wire: username ? respCommand("AUTH", username, password) : respCommand("AUTH", password),
      expect: "+OK",
    });
  }
  if (db !== undefined && db !== 0) {
    commands.push({ wire: respCommand("SELECT", String(db)), expect: "+OK" });
  }
  commands.push({ wire: respCommand("PING"), expect: "+PONG" });

  return new Promise((resolve) => {
    let settled = false;
    let buffer = "";
    let step = 0;
    const socket: Socket = tls
      ? tlsConnect({ host, port, servername: host })
      : netConnect({ host, port });
    const done = (state: CheckState) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(state);
    };
    socket.setTimeout(timeoutMs);
    socket.once("timeout", () => done("down"));
    socket.once("error", () => done("down"));
    socket.once("close", () => done("down"));
    socket.once(tls ? "secureConnect" : "connect", () => {
      socket.write(commands[0].wire);
    });
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let idx: number;
      while ((idx = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (line !== commands[step].expect) return done("down");
        step += 1;
        if (step >= commands.length) return done("ok");
        socket.write(commands[step].wire);
      }
      // A reply that never terminates is bounded by the socket timeout;
      // cap the buffer so a chatty peer cannot grow it without limit.
      if (buffer.length > 4096) done("down");
    });
  });
}
