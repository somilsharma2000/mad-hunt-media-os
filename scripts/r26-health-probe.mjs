// R26 observability health probe — queue / worker / JWKS / API readiness.
// Each dependency is PASS / FAIL / NOT-RUN (env absent). NOT-RUN is never
// folded into pass. Exit: 0 all configured checks pass, 1 any FAIL,
// 2 nothing configured / required check NOT-RUN (--require-all).
// Env: API_BASE, VALKEY_HOST/VALKEY_PORT (or VALKEY_URL), JWKS_URL or
// KEYCLOAK_URL+KEYCLOAK_REALM, WORKER_HEARTBEAT_URL (does not exist in
// the API yet — see observability design doc; absence = NOT-RUN, and
// --require-all makes that a launch blocker, correctly).
import { connect } from "node:net";

const requireAll = process.argv.includes("--require-all");
const results = [];
const record = (name, state, detail) => { results.push({ name, state }); console.log(`${state} ${name} — ${detail}`); };

async function httpCheck(name, url, validate) {
  try {
    const started = performance.now();
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    const ms = Math.round(performance.now() - started);
    const body = await res.text();
    const verdict = validate(res.status, body);
    record(name, verdict.ok ? "PASS" : "FAIL", `${verdict.detail} (${ms}ms)`);
  } catch (err) { record(name, "FAIL", `unreachable: ${err?.cause?.code || err.message}`); }
}

const apiBase = (process.env.API_BASE || "").replace(/\/$/, "");
if (apiBase) {
  await httpCheck("api liveness /health", `${apiBase}/health`,
    (s, b) => ({ ok: s === 200 && /"ok"/.test(b), detail: `status ${s}` }));
  await httpCheck("api readiness /api/health/ready (db+queue+auth)", `${apiBase}/api/health/ready`,
    (s, b) => ({ ok: s === 200, detail: `status ${s} body-checks=${(b.match(/"(database|queue|auth)":"\w+"/g) || []).join(",") || "none"}` }));
} else record("api health/readiness", "NOT-RUN", "API_BASE not set");

const jwksUrl = process.env.JWKS_URL ||
  (process.env.KEYCLOAK_URL && process.env.KEYCLOAK_REALM
    ? `${process.env.KEYCLOAK_URL.replace(/\/$/, "")}/realms/${process.env.KEYCLOAK_REALM}/protocol/openid-connect/certs` : "");
if (jwksUrl) {
  await httpCheck("keycloak JWKS", jwksUrl, (s, b) => {
    let keys = 0;
    try { keys = JSON.parse(b).keys?.length || 0; } catch { /* counted below */ }
    return { ok: s === 200 && keys > 0, detail: `status ${s}, ${keys} signing keys (kid rotation visible here)` };
  });
} else record("keycloak JWKS", "NOT-RUN", "JWKS_URL / KEYCLOAK_URL+REALM not set — auth dependency unproven");

const valkeyHost = process.env.VALKEY_HOST ||
  (process.env.VALKEY_URL ? new URL(process.env.VALKEY_URL).hostname : "");
const valkeyPort = Number(process.env.VALKEY_PORT ||
  (process.env.VALKEY_URL ? new URL(process.env.VALKEY_URL).port || 6379 : 6379));
if (valkeyHost) {
  await new Promise((resolve) => {
    const socket = connect({ host: valkeyHost, port: valkeyPort });
    const done = (state, detail) => { socket.destroy(); record("valkey queue TCP", state, detail); resolve(); };
    socket.setTimeout(2000);
    socket.once("connect", () => done("PASS", `${valkeyHost}:${valkeyPort} accepts TCP (depth/lag need metrics endpoint — design doc)`));
    socket.once("timeout", () => done("FAIL", "TCP timeout"));
    socket.once("error", (e) => done("FAIL", e.code || e.message));
  });
} else record("valkey queue TCP", "NOT-RUN", "VALKEY_HOST/URL not set");

if (process.env.WORKER_HEARTBEAT_URL) {
  await httpCheck("worker heartbeat", process.env.WORKER_HEARTBEAT_URL,
    (s) => ({ ok: s === 200, detail: `status ${s}` }));
} else record("worker heartbeat", "NOT-RUN", "no worker heartbeat endpoint exists in API yet (design doc §3) — queue consumers unproven");

const fails = results.filter((r) => r.state === "FAIL").length;
const notRun = results.filter((r) => r.state === "NOT-RUN").length;
console.log(`summary: PASS ${results.length - fails - notRun} FAIL ${fails} NOT-RUN ${notRun}`);
if (fails) process.exit(1);
if (notRun && (requireAll || notRun === results.length)) process.exit(2);
