#!/usr/bin/env node
// R35-B CSP *browser execution* proof (closes the R34-B NOT-RUN gap).
// Usage:
//   node scripts/csp-browser-proof.mjs <baseUrl> <static|report-only|nonce|nonce-broken-static>
// Env: CHROME_BIN overrides Chromium discovery.
//
// What this does that csp-proof.mjs (header/HTML) cannot: it loads the
// real served page in headless Chromium and observes what the browser
// actually executes/blocks. Attacker-style probe scripts are injected
// into the document HTML in flight via CDP Fetch interception (the
// response CSP headers are passed through byte-identical and asserted
// unchanged), so the browser's own CSP engine decides:
//   inline      unnonced inline <script>            (XSS injection)
//   wrongNonce  inline <script nonce="wrong…">
//   nonced      inline <script> with the policy's real nonce
//               (dummy nonce when the enforced policy has none)
//   external    unnonced same-origin external script (fulfilled by
//               the interceptor if the browser even fetches it)
//   attr        inline onclick handler (real CDP mouse click)
// Plus app-health markers: motion-boot dataset (hash-allowlisted
// script), React hydration (fiber keys), title/body render, and
// securitypolicyviolation events (disposition enforce vs report).
// The violation recorder is installed via
// Page.addScriptToEvaluateOnNewDocument — DevTools instrumentation
// that bypasses CSP by design; it only records, it runs no probe.
// Probe scripts themselves arrive in the HTML, fully CSP-subject.
//
// Expected matrix (asserted, exit non-zero on any mismatch):
//   static              inline/wrongNonce/nonced/external RUN
//                       ('unsafe-inline' residual is real, not
//                       theoretical), attr blocked, hydration OK.
//   report-only         same execution as static (report-only blocks
//                       nothing) + disposition=report violations.
//   nonce               inline/wrongNonce/external/attr BLOCKED,
//                       nonced + motion-boot (hash) run,
//                       hydration OK, no 'unsafe-inline' enforced.
//   nonce-broken-static both env keys against STATIC html (operator
//                       assertion wrong): probes blocked AND
//                       hydration broken — the failure the two-key
//                       flip + this proof exist to catch loudly.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const EXPECTATIONS = {
  static: {
    inline: "ran", wrongNonce: "ran", nonced: "ran", external: "ran",
    attr: "blocked", motion: "ran", hydration: true,
    enforcedUnsafeInline: true, reportViolations: false,
  },
  "report-only": {
    inline: "ran", wrongNonce: "ran", nonced: "ran", external: "ran",
    attr: "blocked", motion: "ran", hydration: true,
    enforcedUnsafeInline: true, reportViolations: true,
  },
  nonce: {
    inline: "blocked", wrongNonce: "blocked", nonced: "ran",
    external: "blocked", attr: "blocked", motion: "ran",
    hydration: true, enforcedUnsafeInline: false,
    reportViolations: false,
  },
  "nonce-broken-static": {
    inline: "blocked", wrongNonce: "blocked", nonced: "ran",
    external: "blocked", attr: "blocked", motion: "ran",
    hydration: false, enforcedUnsafeInline: false,
    reportViolations: false,
  },
};

/** Pure assertion core (unit-tested in test/r35-b-csp-browser.test.mjs). */
export function evaluateAssertions(mode, observed) {
  const exp = EXPECTATIONS[mode];
  if (!exp) return [`unknown mode ${mode}`];
  const fail = [];
  for (const key of ["inline", "wrongNonce", "nonced", "external", "attr", "motion"]) {
    if (observed.probe[key] !== exp[key])
      fail.push(`probe.${key}=${observed.probe[key]} expected ${exp[key]}`);
  }
  if (observed.hydration !== exp.hydration)
    fail.push(`hydration=${observed.hydration} expected ${exp.hydration}`);
  if (observed.enforcedUnsafeInline !== exp.enforcedUnsafeInline)
    fail.push(
      `enforcedUnsafeInline=${observed.enforcedUnsafeInline} expected ${exp.enforcedUnsafeInline}`,
    );
  if (exp.reportViolations && observed.reportViolationCount === 0)
    fail.push("report-only mode produced no disposition=report violations");
  if (!observed.titleOk) fail.push("title/body marker missing");
  if (observed.cspHeaderMutated)
    fail.push("interceptor mutated CSP headers (proof invalid)");
  return fail;
}

function findChrome() {
  if (process.env.CHROME_BIN && existsSync(process.env.CHROME_BIN))
    return process.env.CHROME_BIN;
  // Playwright browser cache (R35-B: `npx playwright install
  // --only-shell chromium` into scratch tooling; repo has no
  // Playwright dependency). Newest build dir wins.
  const cache = join(process.env.HOME ?? "", ".cache", "ms-playwright");
  if (existsSync(cache)) {
    const builds = readdirSync(cache)
      .filter((d) => d.startsWith("chromium"))
      .sort()
      .reverse();
    for (const b of builds) {
      for (const rel of [
        "chrome-headless-shell-linux64/chrome-headless-shell",
        "chrome-linux/headless_shell",
        "chrome-linux/chrome",
      ]) {
        const p = join(cache, b, rel);
        if (existsSync(p)) return p;
      }
    }
  }
  for (const name of [
    "chromium",
    "chromium-browser",
    "google-chrome",
    "google-chrome-stable",
    "chrome",
  ]) {
    if (
      (process.env.PATH ?? "")
        .split(":")
        .some((dir) => dir && existsSync(join(dir, name)))
    )
      return name;
  }
  // Last resort: the VM's Muse browser build. R35-B measured it
  // refusing standalone startup ("Hatch WebGL domain policy is
  // required for browser startup", exit 13) — kept only so the
  // error surfaces verbatim instead of a generic not-found.
  if (existsSync("/opt/meta-chromium/chrome")) return "/opt/meta-chromium/chrome";
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const [baseArg, expected] = process.argv.slice(2);
  if (!baseArg || !EXPECTATIONS[expected]) {
    console.error(
      "usage: csp-browser-proof.mjs <baseUrl> <static|report-only|nonce|nonce-broken-static>",
    );
    process.exit(2);
  }
  const base = baseArg.replace(/\/$/, "");
  const chromeBin = findChrome();
  if (!chromeBin) {
    console.error(
      "BLOCKER: no Chromium found (set CHROME_BIN); browser execution NOT-RUN",
    );
    process.exit(2);
  }
  const profile = mkdtempSync(join(tmpdir(), "csp-proof-profile-"));
  const chrome = spawn(
    chromeBin,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--no-first-run",
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  let chromeErr = "";
  chrome.stderr.on("data", (d) => (chromeErr += d));
  const cleanup = () => {
    try { chrome.kill("SIGKILL"); } catch { /* already dead */ }
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* tmp */ }
  };
  const deadline = Date.now() + 60_000;
  try {
    // Wait for DevToolsActivePort (port + browser ws path).
    let port = null;
    while (Date.now() < deadline) {
      const f = join(profile, "DevToolsActivePort");
      if (existsSync(f)) {
        port = readFileSync(f, "utf8").split("\n")[0].trim();
        if (port) break;
      }
      if (chrome.exitCode !== null)
        throw new Error(`chrome exited ${chrome.exitCode}: ${chromeErr.slice(-500)}`);
      await sleep(100);
    }
    if (!port) throw new Error("chrome DevTools port never appeared");
    const version = await (
      await fetch(`http://127.0.0.1:${port}/json/version`)
    ).json();

    const ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = rej;
    });
    let nextId = 1;
    const pending = new Map();
    const listeners = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(JSON.stringify(msg.error)));
        else res(msg.result);
      } else if (msg.method) {
        for (const fn of listeners) fn(msg);
      }
    };
    const send = (method, params = {}, sessionId) =>
      new Promise((res, rej) => {
        const id = nextId++;
        pending.set(id, { res, rej });
        ws.send(JSON.stringify({ id, method, params, sessionId }));
      });

    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const S = (method, params) => send(method, params, sessionId);

    const consoleCsp = [];
    let documentCsp = null;
    let documentReportOnly = null;
    let cspHeaderMutated = false;
    let loadFired = false;

    listeners.push(async (msg) => {
      if (msg.sessionId !== sessionId) return;
      if (msg.method === "Page.loadEventFired") loadFired = true;
      if (msg.method === "Log.entryAdded") {
        const t = msg.params.entry.text ?? "";
        if (t.includes("Content Security Policy")) consoleCsp.push(t.slice(0, 200));
      }
      if (msg.method === "Fetch.requestPaused") {
        const { requestId, request, responseHeaders = [], responseStatusCode } =
          msg.params;
        try {
          if (request.url.includes("/__csp_probe_external.js")) {
            await S("Fetch.fulfillRequest", {
              requestId,
              responseCode: 200,
              responseHeaders: [
                { name: "content-type", value: "application/javascript" },
              ],
              body: Buffer.from(
                "(window.__cspProbe=window.__cspProbe||{}).external='ran';",
              ).toString("base64"),
            });
            return;
          }
          // Document: inject probes, pass CSP headers through intact.
          const header = (name) =>
            responseHeaders.find((h) => h.name.toLowerCase() === name)?.value ?? null;
          documentCsp = header("content-security-policy");
          documentReportOnly = header("content-security-policy-report-only");
          const nonce =
            /'nonce-([^']+)'/.exec(documentCsp ?? "")?.[1] ??
            "c3RhdGljLXByb2JlLW5vbmNl";
          const { body, base64Encoded } = await S("Fetch.getResponseBody", {
            requestId,
          });
          const html = base64Encoded
            ? Buffer.from(body, "base64").toString("utf8")
            : body;
          const set = (k) =>
            `(window.__cspProbe=window.__cspProbe||{}).${k}='ran';`;
          const probes =
            `<script>${set("inline")}</script>` +
            `<script nonce="d3Jvbmdub25jZXByb2Jl">${set("wrongNonce")}</script>` +
            `<script nonce="${nonce}">${set("nonced")}</script>` +
            `<script src="/__csp_probe_external.js"></script>` +
            `<button id="__csp_probe_btn" onclick="${set("attr")}">probe</button>`;
          const mutated = html.includes("</body>")
            ? html.replace("</body>", `${probes}</body>`)
            : html + probes;
          const outHeaders = responseHeaders.filter(
            (h) =>
              !["content-length", "content-encoding"].includes(
                h.name.toLowerCase(),
              ),
          );
          const outCsp = outHeaders.find(
            (h) => h.name.toLowerCase() === "content-security-policy",
          )?.value;
          if (outCsp !== documentCsp) cspHeaderMutated = true;
          await S("Fetch.fulfillRequest", {
            requestId,
            responseCode: responseStatusCode ?? 200,
            responseHeaders: outHeaders,
            body: Buffer.from(mutated, "utf8").toString("base64"),
          });
        } catch (e) {
          console.error("interceptor error", e);
          try { await S("Fetch.continueRequest", { requestId }); } catch { /* dead */ }
        }
      }
    });

    await S("Page.enable");
    await S("Runtime.enable");
    await S("Log.enable");
    await S("Fetch.enable", {
      patterns: [
        { urlPattern: `${base}/`, requestStage: "Response" },
        { urlPattern: "*/__csp_probe_external.js", requestStage: "Response" },
      ],
    });
    await S("Page.addScriptToEvaluateOnNewDocument", {
      source:
        "window.__cspViolations=[];" +
        "window.addEventListener('securitypolicyviolation',function(e){" +
        "window.__cspViolations.push({directive:e.effectiveDirective," +
        "blockedURI:String(e.blockedURI).slice(0,120)," +
        "disposition:e.disposition,sample:String(e.sample||'').slice(0,80)});});",
    });
    await S("Page.navigate", { url: `${base}/` });
    while (!loadFired && Date.now() < deadline) await sleep(100);
    await sleep(3000); // hydration + lazy chunks settle

    const evaluate = async (expression) => {
      const r = await S("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (r.exceptionDetails)
        throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
      return r.result.value;
    };

    // Real mouse click on the probe button (attr handler test).
    const rect = await evaluate(
      `(()=>{const b=document.getElementById('__csp_probe_btn');` +
        `if(!b)return null;b.scrollIntoView();const r=b.getBoundingClientRect();` +
        `return {x:r.x+r.width/2,y:r.y+r.height/2};})()`,
    );
    if (rect) {
      await S("Input.dispatchMouseEvent", {
        type: "mousePressed", x: rect.x, y: rect.y, button: "left", clickCount: 1,
      });
      await S("Input.dispatchMouseEvent", {
        type: "mouseReleased", x: rect.x, y: rect.y, button: "left", clickCount: 1,
      });
      await sleep(400);
    }

    const state = await evaluate(
      `(()=>{const p=window.__cspProbe||{};` +
        `const els=[document.documentElement,document.body,` +
        `...document.querySelectorAll('body *')].slice(0,3000);` +
        `return {probe:p,violations:window.__cspViolations||[],` +
        `motion:document.documentElement.dataset.motion||null,` +
        `title:document.title,` +
        // R40-D: textContent, not innerText — the workspace gate
        // hides the brand block at narrow viewports (display:none),
        // so innerText lost the marker though the app rendered.
        // Marker purpose is rendered-vs-blank, not visibility.
        `bodyHasBrand:(document.body.textContent||'').includes('Mad Hunt'),` +
        `bodyTextLen:(document.body.innerText||'').length,` +
        `reactFiber:els.some(el=>el&&Object.keys(el).some(k=>k.startsWith('__react'))),` +
        `scriptCount:document.scripts.length};})()`,
    );

    const scriptSrc =
      (documentCsp ?? "").split("; ").find((d) => d.startsWith("script-src ")) ?? "";
    const observed = {
      probe: {
        inline: state.probe.inline ?? "blocked",
        wrongNonce: state.probe.wrongNonce ?? "blocked",
        nonced: state.probe.nonced ?? "blocked",
        external: state.probe.external ?? "blocked",
        attr: state.probe.attr ?? "blocked",
        motion: state.motion ? "ran" : "blocked",
      },
      hydration: state.reactFiber === true,
      enforcedUnsafeInline: scriptSrc.includes("'unsafe-inline'"),
      reportViolationCount: state.violations.filter(
        (v) => v.disposition === "report",
      ).length,
      titleOk: state.title.includes("Mad Hunt") && state.bodyHasBrand,
      cspHeaderMutated,
    };
    const fail = evaluateAssertions(expected, observed);
    console.log(
      JSON.stringify(
        {
          expected,
          browser: version.Browser,
          chromeBin,
          observed,
          motionValue: state.motion,
          bodyTextLen: state.bodyTextLen,
          scriptCount: state.scriptCount,
          enforcedScriptSrc: scriptSrc,
          reportOnlyPresent: Boolean(documentReportOnly),
          violations: {
            enforce: state.violations.filter((v) => v.disposition === "enforce").length,
            report: observed.reportViolationCount,
            sample: state.violations.slice(0, 6),
          },
          consoleCspErrors: consoleCsp.length,
          consoleCspSample: consoleCsp.slice(0, 3),
          fail,
        },
        null,
        2,
      ),
    );
    ws.close();
    cleanup();
    process.exit(fail.length ? 1 : 0);
  } catch (e) {
    console.error(`csp-browser-proof error: ${e.message}`);
    cleanup();
    process.exit(2);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
