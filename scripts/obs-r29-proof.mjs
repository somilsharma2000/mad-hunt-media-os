#!/usr/bin/env node
// R29-E observability proof — LOCAL only, no external sends, no paging.
// Requires a built API first:  pnpm --filter @agency-os/api build
// (or, where pnpm is not on PATH: cd apps/api && ./node_modules/.bin/nest build)
//
// Proves, against the real built API spawned with DB/Valkey/Keycloak
// env scrubbed (readiness MUST stay honest 503):
//  1. Alert registry parity: dist ALERT_RULES == obs-r28-alert-rules.json
//     on name/metric/severity for all 15 rules.
//  2. Correlation id: supplied x-request-id echoed on BOTH
//     x-request-id and x-correlation-id; generated UUID when absent;
//     unsafe supplied value replaced, never echoed.
//  3. Structured JSON logs: every captured line parses as JSON, request
//     lines carry route/status/durationMs/correlationId, the sent id
//     appears in logs, 404 + guarded 401 + readiness 503 are logged.
//  4. Alert hook: readiness 503 emits alert.evaluation
//     ApiReadinessNotReady FIRING with delivery=LOCAL_LOG_ONLY and
//     paging=NOT_CONNECTED (a log line, not a page).
//  5. Validator honesty: obs-r28-validate-alerts.mjs reports the 14
//     app-side metrics as LOCAL_HOOK (not EMITTED — there is still no
//     /metrics endpoint or scraper), 1 EXTERNAL_PROBE, 0 NOT_EMITTED.
// Exit 1 on any failed assertion; gaps that remain (no scraper, no
// paging, hook-only rules without live signals) are listed, not hidden.
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const failures = [];
const checks = {};
const check = (name, ok, detail) => {
  checks[name] = { verdict: ok ? "PASS" : "FAIL", detail };
  if (!ok) failures.push(`${name}: ${detail}`);
};

// 1. Registry parity (built dist vs operator definitions).
const distEntry = join(
  repoRoot,
  "apps/api/dist/common/observability/alert-rules.js",
);
if (!existsSync(distEntry)) {
  console.log(
    JSON.stringify(
      {
        proof: "obs-r29",
        verdict: "FAIL_NOT_BUILT",
        detail: "apps/api/dist missing observability build; run: pnpm --filter @agency-os/api build",
      },
      null,
      2,
    ),
  );
  process.exit(1);
}
const { ALERT_RULES } = require(distEntry);
const defs = JSON.parse(
  readFileSync(join(repoRoot, "scripts/obs-r28-alert-rules.json"), "utf8"),
);
const parityErrors = [];
if (ALERT_RULES.length !== defs.rules.length) {
  parityErrors.push(`count ${ALERT_RULES.length} != ${defs.rules.length}`);
}
for (const def of defs.rules) {
  const rule = ALERT_RULES.find((r) => r.name === def.name);
  if (!rule) parityErrors.push(`${def.name} missing from registry`);
  else if (rule.metric !== def.metric || rule.severity !== def.severity) {
    parityErrors.push(
      `${def.name}: registry ${rule.metric}/${rule.severity} != defs ${def.metric}/${def.severity}`,
    );
  }
}
check("alertRegistryParity", parityErrors.length === 0, parityErrors.join("; ") || `${ALERT_RULES.length} rules match`);

// 5. Validator classification (run before spawn; pure grep, no server).
const validator = JSON.parse(
  execFileSync("node", [join(repoRoot, "scripts/obs-r28-validate-alerts.mjs")], {
    cwd: repoRoot,
    encoding: "utf8",
  }),
);
check(
  "validatorHonesty",
  validator.rules === 15 &&
    validator.localHook === 14 &&
    validator.externalProbe === 1 &&
    validator.notEmitted === 0 &&
    validator.emitted === 0 &&
    validator.paging === "NOT_CONNECTED",
  `rules=${validator.rules} localHook=${validator.localHook} external=${validator.externalProbe} notEmitted=${validator.notEmitted} emitted=${validator.emitted} paging=${validator.paging}`,
);

// 2–4. Spawn the real API, scrubbed env.
const freePort = () =>
  new Promise((res, rej) => {
    const s = createServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
  });

let child = null;
let logText = "";
try {
  const port = await freePort();
  const env = { ...process.env, API_PORT: String(port), NODE_ENV: "test" };
  for (const k of Object.keys(env)) {
    if (/^(DATABASE_URL|VALKEY_|KEYCLOAK_|JWKS_|TOKEN_ENCRYPTION_KEY|RAZORPAY_)/.test(k)) {
      delete env[k];
    }
  }
  child = spawn("node", [join(repoRoot, "scripts/run16-nest-launcher.cjs")], {
    cwd: repoRoot,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => { logText += d; });
  child.stderr.on("data", (d) => { logText += d; });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`api exited early code=${child.exitCode}`);
    try {
      if ((await fetch(`${base}/health`)).status === 200) break;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error("api did not answer /health within 30s");
    await new Promise((r) => setTimeout(r, 250));
  }

  const sentId = `r29-${randomUUID()}`;
  const health = await fetch(`${base}/health`, { headers: { "x-request-id": sentId } });
  check(
    "correlationEchoSupplied",
    health.headers.get("x-request-id") === sentId &&
      health.headers.get("x-correlation-id") === sentId,
    `x-request-id=${health.headers.get("x-request-id")} x-correlation-id=${health.headers.get("x-correlation-id")}`,
  );

  const generated = await fetch(`${base}/health`);
  const gid = generated.headers.get("x-request-id");
  check(
    "correlationGenerated",
    /^[0-9a-f-]{36}$/.test(gid ?? "") &&
      generated.headers.get("x-correlation-id") === gid,
    `generated=${gid}`,
  );

  const invalid = await fetch(`${base}/health`, {
    headers: { "x-request-id": "bad id with spaces" },
  });
  check(
    "correlationInvalidReplaced",
    invalid.headers.get("x-request-id") !== "bad id with spaces" &&
      /^[0-9a-f-]{36}$/.test(invalid.headers.get("x-request-id") ?? ""),
    `echoed=${invalid.headers.get("x-request-id")}`,
  );

  const ready1 = await fetch(`${base}/health/ready`, {
    headers: { "x-request-id": sentId },
  });
  const ready2 = await fetch(`${base}/api/health/ready`);
  const readyBody = await ready1.clone().json().catch(() => ({}));
  const readyChecks = readyBody.checks ?? readyBody.message?.checks ?? {};
  check(
    "readinessHonest503",
    ready1.status === 503 &&
      ready2.status === 503 &&
      Object.values(readyChecks).every((v) => v === "not_configured") &&
      ready1.headers.get("x-request-id") === sentId,
    `/health/ready=${ready1.status} /api/health/ready=${ready2.status} checks=${JSON.stringify(readyChecks)}`,
  );

  const notFound = await fetch(`${base}/definitely-not-a-route`, {
    headers: { "x-request-id": sentId },
  });
  const guarded = await fetch(`${base}/api/domain/clients`, {
    headers: { "x-request-id": sentId },
  });
  check(
    "errorPathsCarryCorrelation",
    notFound.headers.get("x-request-id") === sentId &&
      guarded.headers.get("x-request-id") === sentId,
    `404=${notFound.status} guarded=${guarded.status}`,
  );

  await new Promise((r) => setTimeout(r, 400));
  const lines = logText.split(/\r?\n/).filter((l) => l.trim());
  const parsed = lines.map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  });
  const jsonLines = parsed.filter(Boolean).length;
  check(
    "structuredJsonLogs",
    lines.length > 0 && jsonLines === lines.length,
    `${jsonLines}/${lines.length} JSON lines`,
  );
  const requestLogs = parsed.filter((p) => p?.event === "http.request");
  const sentLogs = requestLogs.filter((p) => p.correlationId === sentId);
  check(
    "requestLogsWithCorrelation",
    sentLogs.length >= 4 &&
      sentLogs.every(
        (p) => typeof p.route === "string" && typeof p.status === "number" &&
          typeof p.durationMs === "number" && p.service === "agency-os-api",
      ) &&
      sentLogs.some((p) => p.status === 404 && p.route === "unmatched") &&
      sentLogs.some((p) => p.status === 503),
    `${sentLogs.length} request lines for sent id; statuses=${sentLogs.map((p) => p.status).join(",")}`,
  );
  const alert = parsed.find(
    (p) => p?.event === "alert.evaluation" && p.rule === "ApiReadinessNotReady",
  );
  check(
    "readinessAlertLocalEmission",
    alert?.state === "FIRING" &&
      alert?.delivery === "LOCAL_LOG_ONLY" &&
      alert?.paging === "NOT_CONNECTED" &&
      alert?.metric === "agency_os_readiness",
    alert ? JSON.stringify(alert) : "no alert.evaluation line captured",
  );
  checks.logSample = {
    verdict: "INFO",
    detail: `${lines.length} lines, ${requestLogs.length} http.request, ${parsed.filter((p) => p?.event === "alert.evaluation").length} alert.evaluation`,
  };
} catch (err) {
  failures.push(`spawn/probe: ${err?.message || err}`);
} finally {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await Promise.race([
      new Promise((r) => child.once("exit", r)),
      new Promise((r) => setTimeout(r, 5000)).then(() => child.kill("SIGKILL")),
    ]);
  }
}

console.log(
  JSON.stringify(
    {
      proof: "obs-r29",
      at: new Date().toISOString(),
      checks,
      remainingGaps: [
        "no /metrics endpoint, scraper, or evaluator — LOCAL_HOOK is log emission only",
        "paging NOT_CONNECTED: no destination/on-call; no alert has reached a human",
        "10 hook-only rules have no live signal caller yet (DB/queue/worker/outbox/token/sync/backup/JWKS)",
        "log shipping/retention and tracing still absent",
      ],
      verdict: failures.length ? "FAIL" : "PASS_LOCAL_PROOF_ONLY",
      failures,
    },
    null,
    2,
  ),
);
process.exit(failures.length ? 1 : 0);
