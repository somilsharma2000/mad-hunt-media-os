// R37-D supply-chain gate + SBOM (register D-03).
//
// Gate (default): every `uses:` in .github/workflows/*.yml must be
// pinned to a full 40-hex commit SHA with a version comment (mutable
// tags can be repointed — tj-actions/changed-files class); every
// container image in CI/compose must carry an explicit non-latest
// tag. Image DIGEST pinning is not claimed: digests cannot be
// verified from this repo alone and are a documented residual.
//
// SBOM: --sbom [path] writes a CycloneDX 1.5 JSON SBOM generated
// locally from pnpm-lock.yaml `packages:` (name@version + sha512
// integrity from the lockfile — no network, no new dependency).
// --check-sbom verifies docs/SBOM.cdx.json component set exactly
// matches the lockfile (stale SBOM fails). Default gate runs the
// check when the SBOM file exists.
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sbomPath = join(root, "docs/SBOM.cdx.json");

export function parseLockfilePackages(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l === "packages:");
  const end = lines.findIndex((l, i) => i > start && l === "snapshots:");
  if (start < 0 || end < 0) throw new Error("pnpm-lock.yaml: packages/snapshots section not found");
  const pkgs = [];
  let current = null;
  for (const line of lines.slice(start + 1, end)) {
    const key = line.match(/^ {2}'?(.+?)'?:\s*$/);
    if (key && !line.startsWith("    ")) {
      const raw = key[1];
      const at = raw.lastIndexOf("@");
      if (at <= 0) { current = null; continue; }
      current = { name: raw.slice(0, at), version: raw.slice(at + 1), integrity: null };
      pkgs.push(current);
      continue;
    }
    const integ = line.match(/resolution:\s*\{integrity:\s*(sha512-[A-Za-z0-9+/=]+)\}/);
    if (integ && current) current.integrity = integ[1];
  }
  return pkgs;
}

export function buildSbom(pkgs) {
  const components = pkgs.map((p) => {
    const c = {
      type: "library",
      name: p.name,
      version: p.version,
      purl: `pkg:npm/${p.name.replace(/^@/, "%40")}@${p.version}`,
    };
    if (p.integrity) {
      c.hashes = [{
        alg: "SHA-512",
        content: Buffer.from(p.integrity.slice("sha512-".length), "base64").toString("hex"),
      }];
    }
    return c;
  }).sort((a, b) => a.purl.localeCompare(b.purl));
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    version: 1,
    metadata: {
      component: { type: "application", name: "agency-os", version: "0.1.0" },
      tools: [{ vendor: "agency-os", name: "scripts/r37-supply-chain.mjs", version: "r37-d" }],
      properties: [{ name: "source", value: "pnpm-lock.yaml packages section (local generation, no network)" }],
    },
    components,
  };
}

function lockfilePkgs() {
  return parseLockfilePackages(readFileSync(join(root, "pnpm-lock.yaml"), "utf8"));
}

if (process.argv.includes("--sbom")) {
  const idx = process.argv.indexOf("--sbom");
  const out = process.argv[idx + 1] ? join(root, process.argv[idx + 1]) : sbomPath;
  const pkgs = lockfilePkgs();
  writeFileSync(out, JSON.stringify(buildSbom(pkgs), null, 2) + "\n");
  console.log(`SBOM written: ${relative(root, out)} (${pkgs.length} components, ${pkgs.filter((p) => p.integrity).length} with sha512)`);
  process.exit(0);
}

const problems = [];
// 1. Action SHA pins.
const wfDir = join(root, ".github/workflows");
let usesCount = 0;
for (const entry of readdirSync(wfDir)) {
  if (!/\.ya?ml$/.test(entry)) continue;
  const text = readFileSync(join(wfDir, entry), "utf8");
  text.split("\n").forEach((line, i) => {
    const m = line.match(/^\s*-?\s*uses:\s*(\S+)(?:\s*#\s*(\S+))?/);
    if (!m) return;
    usesCount++;
    const ref = m[1];
    if (ref.startsWith("./")) return; // local action
    const at = ref.lastIndexOf("@");
    const sha = at >= 0 ? ref.slice(at + 1) : "";
    if (!/^[0-9a-f]{40}$/.test(sha))
      problems.push(`${entry}:${i + 1} uses ${ref} — not a full 40-hex SHA pin`);
    else if (!m[2])
      problems.push(`${entry}:${i + 1} uses ${ref} — SHA pin without version comment`);
  });
}
// 2. Container image tags (digest pin = documented residual).
let imageCount = 0;
for (const rel of [".github/workflows/ci.yml", "docker-compose.yml"]) {
  const p = join(root, rel);
  if (!existsSync(p)) continue;
  readFileSync(p, "utf8").split("\n").forEach((line, i) => {
    const m = line.match(/^\s*image:\s*(\S+)/);
    if (!m) return;
    imageCount++;
    const img = m[1];
    if (img.includes("@sha256:")) return;
    const tag = img.slice(img.lastIndexOf(":") + 1);
    if (!img.includes(":") || tag === "latest" || tag === img)
      problems.push(`${rel}:${i + 1} image ${img} — no explicit non-latest tag`);
  });
}
// 3. SBOM freshness.
const pkgs = lockfilePkgs();
let sbomState = "absent (run --sbom)";
if (existsSync(sbomPath)) {
  const sbom = JSON.parse(readFileSync(sbomPath, "utf8"));
  const want = new Set(buildSbom(pkgs).components.map((c) => c.purl));
  const got = new Set((sbom.components ?? []).map((c) => c.purl));
  const missing = [...want].filter((x) => !got.has(x));
  const extra = [...got].filter((x) => !want.has(x));
  if (sbom.bomFormat !== "CycloneDX" || missing.length || extra.length)
    problems.push(`docs/SBOM.cdx.json stale/invalid: missing ${missing.length}, extra ${extra.length} vs lockfile — regenerate with --sbom`);
  else sbomState = `${got.size} components, matches lockfile`;
}
console.log(`supply-chain: ${usesCount} action uses, ${imageCount} images, SBOM ${sbomState}`);
if (problems.length) {
  console.error(`FAIL (supply-chain):\n${problems.map((p) => "  " + p).join("\n")}`);
  process.exit(1);
}
console.log("PASS (supply-chain): all actions SHA-pinned with version comments; images explicitly tagged; SBOM fresh. Residual: image digests + CodeQL need remote/registry verification.");
