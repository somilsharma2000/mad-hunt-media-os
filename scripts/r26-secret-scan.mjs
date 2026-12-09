// R26 secret scan — replaces the 4-pattern CI grep with a broader,
// redacted scan of tracked files (git ls-files; --include-untracked for
// local). Output is file:line + pattern name ONLY, never the value.
// This is a pattern gate, not gitleaks: when a GitHub remote exists,
// enable GitHub secret scanning + push protection as the real control
// (documented in TESTING.md). Allowlist entries need file+pattern+reason
// in scripts/r26-secret-allowlist.json; an allowlist entry that no
// longer matches anything FAILS (stale allowlists hide real leaks).
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PATTERNS = [
  ["aws-access-key", /AKIA[0-9A-Z]{16}/],
  ["github-token", /(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/],
  ["stripe-live", /sk_live_[A-Za-z0-9]{16,}/],
  ["razorpay-live", /rzp_live_[A-Za-z0-9]{8,}/],
  ["slack-token", /xox[baprs]-[A-Za-z0-9-]{10,}/],
  ["private-key-block", /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ["jwt", /eyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["bearer-literal", /Bearer\s+[A-Za-z0-9._-]{24,}/],
  // Generic assignment: long value, placeholder words excluded below.
  ["generic-secret-assignment", /(api[_-]?key|secret|password|passwd|auth[_-]?token|access[_-]?token)\s*[:=]\s*["'][^"'\s]{16,}["']/i],
  ["db-url-with-password", /(postgres(ql)?|mysql|mongodb(\+srv)?|redis):\/\/[^:\s/"']+:[^@\s/"']+@/],
  // R32-E: provider tokens this OS will actually hold (Meta/WhatsApp
  // EAA…, Google OAuth ya29.…) and the vault key itself — the generic
  // assignment pattern did not match TOKEN_ENCRYPTION_KEY= at all.
  ["meta-access-token", /\bEAA[A-Za-z0-9]{30,}/],
  ["google-oauth-token", /\bya29\.[A-Za-z0-9_-]{20,}/],
  ["encryption-key-assignment", /TOKEN_ENCRYPTION_KEY(_PREVIOUS)?\s*[:=]\s*["']?[A-Za-z0-9+/=]{40,}["']?/],
];
const PLACEHOLDER = /(example|placeholder|ci-only|changeme|your[-_]|xxxx|<[^>]+>|\$\{|process\.env|test|dummy|fake|sample)/i;
const SKIP = /(^|\/)(node_modules|\.next|dist|\.git)\//;
const BINARY = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|pdf|zip|gz|lock)$/;

const args = ["ls-files", "--cached"];
if (process.argv.includes("--include-untracked")) args.push("--others", "--exclude-standard");
const files = execFileSync("git", args, { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean)
  .filter((f) => !SKIP.test(f) && !BINARY.test(f) && f !== "scripts/r26-secret-scan.mjs" && f !== "pnpm-lock.yaml");

const allowPath = join(root, "scripts/r26-secret-allowlist.json");
const allow = existsSync(allowPath) ? JSON.parse(readFileSync(allowPath, "utf8")).allow || [] : [];
const allowUsed = new Set();
const hits = [];
for (const f of files) {
  let text;
  try { text = readFileSync(join(root, f), "utf8"); } catch { continue; }
  // Strip embedded base64 image payloads (screenshot SVGs): random base64
  // false-positives token patterns; surrounding markup still scanned.
  text = text.replace(/data:image\/[a-z+]+;base64,[A-Za-z0-9+/=]+/g, "data:image;base64,STRIPPED");
  text.split("\n").forEach((line, i) => {
    for (const [name, re] of PATTERNS) {
      if (!re.test(line)) continue;
      if ((name === "generic-secret-assignment" || name === "db-url-with-password" || name === "bearer-literal" || name === "encryption-key-assignment") && PLACEHOLDER.test(line)) continue;
      const idx = allow.findIndex((a) => a.file === f && a.pattern === name &&
        (!a.lineMustMatch || new RegExp(a.lineMustMatch).test(line)));
      if (idx >= 0) { allowUsed.add(idx); continue; }
      hits.push(`${f}:${i + 1} [${name}] (value redacted)`);
    }
  });
}
console.log(`secret-scan: ${files.length} tracked files, ${PATTERNS.length} patterns, allowlist ${allow.length}`);
if (hits.length) { console.error(`FAIL: possible secrets:\n${hits.map((h) => "  " + h).join("\n")}\nRotate first if real; allowlist only with a written reason.`); process.exit(1); }
const stale = allow.filter((_, i) => !allowUsed.has(i));
if (stale.length) { console.error(`FAIL: stale allowlist entries (match nothing — remove): ${JSON.stringify(stale)}`); process.exit(1); }
console.log("PASS: no secret patterns in tracked files (pattern gate only — enable GitHub secret scanning when remote exists).");
