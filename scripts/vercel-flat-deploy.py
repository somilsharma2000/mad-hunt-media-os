#!/usr/bin/env python3
"""Flat-deploy the Mad Hunt Media OS foundation (apps/web) to Vercel.

Why flat: Vercel file-deployments + the pnpm monorepo do NOT mix.
Two monorepo attempts failed (see DEPLOY.md): rootDirectory apps/web made
pnpm install run inside apps/web (workspace dep unresolvable), and an
installCommand of `cd .. && pnpm install` broke framework detection
(NEXT_NO_VERSION). The method that works is a flattened standalone copy of
apps/web with @agency-os/shared as file:./shared.

What this script does, end to end:
  0. Runs the pre-deploy guards (scripts/guard-switcher.mjs +
     guard-demo.mjs) — OP-08 fix, run9: the guards ran only in CI, but
     this script bypasses CI, so a deploy could ship what the guards
     forbid. A failed guard refuses the deploy before anything uploads.
  1. Checks the Vercel wrapper is connected.
  2. Rebuilds packages/shared/dist from source (tsc) so the flat copy is
     never stale.
  3. Rebuilds the flat staging dir from apps/web + packages/shared
     (excludes node_modules/.next/.turbo/.env, rewrites
     @agency-os/shared to file:./shared, copies repo .nvmrc).
  4. Uploads ONLY files whose SHA1 changed since the last run, via the
     Vercel wrapper's upload_file (content-addressed by SHA1). The
     SHA1 manifest lives at .vercel-flat-manifest.json in the repo root
     (gitignored). Each upload parses the INNER JSON of the wrapper
     response and requires result.uploaded == true; one retry on
     timeout/failure.
  5. Creates a production deployment on project
     prj_k15MljOx3Grp60Q1vMrr9ndDXAi4 with the file refs and
     projectSettings {framework: nextjs, nodeVersion: 22.x,
     buildCommand: "next build"}.
  6. Polls get_deployment until READY or ERROR (max ~5 min) and prints
     the deployment id, URL and state.

Usage:
    python3 scripts/vercel-flat-deploy.py [--dry-run] [--staging-dir DIR]

    --dry-run      Rebuild the staging dir + manifest diff, print what
                   would be uploaded, but upload/deploy nothing.
    --staging-dir  Override the staging dir (default: /tmp/mhm-flat).

Notes:
  - Never pass a whole deployment JSON inline as one CLI argument:
    single CLI arguments over ~128KB fail (MAX_ARG_STRLEN). Files are
    uploaded one by one; only the small file-ref list goes to
    create_deployment. Any single file whose base64 upload argument
    would exceed ~100KB aborts with a clear error instead of failing
    mysteriously.
  - The wrapper's call-tool output is outer JSON whose content[0].text
    is itself a JSON string. Success is INNER result.uploaded == true,
    NOT a top-level "ok" field (a previous script failed twice by
    checking the wrong field).
  - This script deploys whatever is in apps/web TODAY. It does not
    build any dashboard UI and does not push to GitHub.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = REPO_ROOT / "apps" / "web"
SHARED_DIR = REPO_ROOT / "packages" / "shared"
DEFAULT_STAGING = Path("/tmp/mhm-flat")
MANIFEST_PATH = REPO_ROOT / ".vercel-flat-manifest.json"

VERCEL_BIN = "/opt/hatch/bin/vercel"
PROJECT_ID = "prj_k15MljOx3Grp60Q1vMrr9ndDXAi4"
TEAM_ID = "team_y93ZMNLYqZ6A7AtAMv2PWn0r"
PROJECT_NAME = "mad-hunt-media-os"
PROJECT_SETTINGS = {
    "framework": "nextjs",
    "nodeVersion": "22.x",
    "buildCommand": "next build",
}

# Single CLI arguments over ~128KB fail (MAX_ARG_STRLEN); stay well under.
MAX_UPLOAD_ARG_BYTES = 100_000
POLL_INTERVAL_S = 15
POLL_TIMEOUT_S = 300  # ~5 min
UPLOAD_TIMEOUT_S = 120


def die(msg: str) -> "SystemExit":
    print(f"ERROR: {msg}", file=sys.stderr)
    return SystemExit(1)


def run(cmd: list[str], timeout: int, cwd: Path | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, cwd=cwd)


def call_vercel_tool(name: str, arguments: dict, timeout: int = 120) -> dict:
    """Call one Vercel wrapper tool and return the INNER parsed JSON.

    The wrapper prints outer JSON {"content": [{"text": "<inner JSON>"}]}.
    """
    arg_json = json.dumps(arguments)
    if len(arg_json.encode()) > MAX_UPLOAD_ARG_BYTES and name == "upload_file":
        raise RuntimeError(
            f"upload_file arguments for this file are {len(arg_json)} bytes, "
            "over the ~100KB safe CLI-arg limit — file too large to upload "
            "this way; split it or upload via another method."
        )
    last_err: Exception | None = None
    for attempt in (1, 2):  # one retry on timeout/failure
        try:
            proc = run(
                [VERCEL_BIN, "call-tool", "--name", name, "--arguments-json", arg_json],
                timeout=timeout,
            )
        except subprocess.TimeoutExpired as exc:
            last_err = exc
            print(f"  [retry] {name} timed out (attempt {attempt}/2)")
            continue
        if proc.returncode != 0:
            last_err = RuntimeError(
                f"{name} exited {proc.returncode}: {(proc.stderr or proc.stdout).strip()[:500]}"
            )
            print(f"  [retry] {name} failed (attempt {attempt}/2): {last_err}")
            continue
        try:
            outer = json.loads(proc.stdout)
            inner_text = outer["content"][0]["text"]
            return json.loads(inner_text)
        except (KeyError, IndexError, ValueError) as exc:
            last_err = RuntimeError(f"could not parse {name} response: {exc}: {proc.stdout[:500]}")
            print(f"  [retry] {name} bad response (attempt {attempt}/2)")
            continue
    raise RuntimeError(f"{name} failed after 2 attempts: {last_err}")


def run_predeploy_guards() -> None:
    """OP-08 FIX (run9): run the CI guards as a PRE-DEPLOY gate.

    The guards (guard-switcher: demo switcher / Vendor must never ship;
    guard-demo: demo seed must never be enabled) ran ONLY in CI — but this
    script deploys straight to Vercel, bypassing CI entirely, so a deploy
    could ship exactly what the guards forbid. The deploy now refuses to
    proceed when either guard fails. This gate labels the no-login gap, it
    does NOT fix it: there is still no auth in this port (F-218/F-269),
    and no guard can substitute for a login — the gate only guarantees a
    deploy cannot ship while the demo-switcher / demo-seed protections are
    broken. This script never invokes the demo seed (see seed-demo.ts,
    which additionally refuses unless its target database is a demo /
    staging / test database by name).
    """
    node = shutil.which("node")
    if not node:
        raise die("node not found on PATH — cannot run the pre-deploy guards (guard-switcher.mjs, guard-demo.mjs)")
    for guard in ("guard-switcher.mjs", "guard-demo.mjs"):
        path = REPO_ROOT / "scripts" / guard
        print(f"Pre-deploy guard: {guard} ...")
        proc = run([node, str(path)], timeout=60, cwd=REPO_ROOT)
        out = (proc.stdout or "").strip()
        err = (proc.stderr or "").strip()
        if out:
            print(f"  {out}")
        if proc.returncode != 0:
            raise die(
                f"pre-deploy guard FAILED ({guard}, exit {proc.returncode}): "
                f"{err or out or 'no output'} — deploy refused. Fix the guard failure; do not deploy around it."
            )
        print(f"  {guard}: PASS")


def check_connected() -> None:
    proc = run([VERCEL_BIN, "status"], timeout=60)
    try:
        status = json.loads(proc.stdout)
    except ValueError:
        raise die(f"vercel status gave unparsable output: {proc.stdout[:300]}")
    if not status.get("ok") or status.get("status") != "connected":
        raise die(f"Vercel wrapper not connected: {proc.stdout[:300]}")
    print("Vercel wrapper: connected")


def build_shared_dist() -> None:
    """Rebuild packages/shared/dist from source so the flat copy is fresh."""
    tsc = SHARED_DIR / "node_modules" / ".bin" / "tsc"
    if not tsc.exists():
        tsc = REPO_ROOT / "node_modules" / ".bin" / "tsc"
    if not tsc.exists():
        raise die("no tsc found for packages/shared (checked shared + root node_modules/.bin)")
    print(f"Building @agency-os/shared dist with {tsc} ...")
    proc = run([str(tsc), "-p", "tsconfig.json"], timeout=180, cwd=SHARED_DIR)
    if proc.returncode != 0:
        raise die(f"shared tsc build failed:\n{proc.stdout}\n{proc.stderr}")
    print("  shared dist rebuilt")


def build_staging(staging: Path) -> list[Path]:
    """Rebuild the flat staging dir; return the list of staged files (relative)."""
    if staging.exists():
        shutil.rmtree(staging)
    staging.mkdir(parents=True)

    def ignore(_dir: str, names: list[str]) -> set[str]:
        skip = {"node_modules", ".next", ".turbo", ".git"}
        return {n for n in names if n in skip or n.startswith(".env") or n.endswith(".tsbuildinfo")}

    # apps/web -> staging root
    shutil.copytree(WEB_DIR, staging, ignore=ignore, dirs_exist_ok=True)
    # packages/shared -> staging/shared (dist included, freshly built above)
    shutil.copytree(SHARED_DIR, staging / "shared", ignore=ignore, dirs_exist_ok=True)
    # repo .nvmrc (Node 22) so Vercel picks the right runtime
    nvmrc = REPO_ROOT / ".nvmrc"
    if nvmrc.exists():
        shutil.copy2(nvmrc, staging / ".nvmrc")

    # Rewrite @agency-os/shared workspace:* -> file:./shared in the FLAT copy only.
    pkg_path = staging / "package.json"
    pkg = json.loads(pkg_path.read_text())
    deps = pkg.setdefault("dependencies", {})
    if deps.get("@agency-os/shared", "").startswith("workspace:"):
        deps["@agency-os/shared"] = "file:./shared"
    else:
        raise die(f"apps/web package.json has unexpected @agency-os/shared dep: {deps.get('@agency-os/shared')!r}")
    pkg_path.write_text(json.dumps(pkg, indent=2) + "\n")

    files = sorted(p for p in staging.rglob("*") if p.is_file())
    rels = [p.relative_to(staging) for p in files]
    print(f"Staging rebuilt at {staging}: {len(rels)} files")
    for rel in rels:
        print(f"  {rel.as_posix()}")
    return rels


def file_sha1_size(path: Path) -> tuple[str, int]:
    data = path.read_bytes()
    return hashlib.sha1(data).hexdigest(), len(data)


def load_manifest() -> dict:
    if MANIFEST_PATH.exists():
        try:
            data = json.loads(MANIFEST_PATH.read_text())
            return data.get("files", {})
        except ValueError:
            print("  WARNING: manifest unreadable, re-uploading everything")
    return {}


def save_manifest(entries: dict[str, dict]) -> None:
    MANIFEST_PATH.write_text(json.dumps({"version": 1, "files": entries}, indent=2, sort_keys=True) + "\n")


def upload_changed(staging: Path, rels: list[Path]) -> list[dict]:
    """Upload only files whose SHA1 changed; return file refs for create_deployment."""
    manifest = load_manifest()
    new_manifest: dict[str, dict] = {}
    refs: list[dict] = []
    uploaded = skipped = 0
    for rel in rels:
        posix = rel.as_posix()
        path = staging / rel
        sha1, size = file_sha1_size(path)
        new_manifest[posix] = {"sha1": sha1, "size": size}
        refs.append({"file": posix, "sha": sha1, "size": size})
        prev = manifest.get(posix)
        if prev and prev.get("sha1") == sha1 and prev.get("size") == size:
            skipped += 1
            continue
        data = path.read_bytes()
        args = {
            "requestBody": base64.b64encode(data).decode(),
            "contentLength": size,
            "xVercelDigest": sha1,
            "teamId": TEAM_ID,
        }
        print(f"  uploading {posix} ({size} bytes, sha1 {sha1[:8]}...)")
        inner = call_vercel_tool("upload_file", args, timeout=UPLOAD_TIMEOUT_S)
        if not inner.get("result", {}).get("uploaded"):
            raise die(f"upload_file for {posix} did not report uploaded==true: {json.dumps(inner)[:500]}")
        uploaded += 1
    save_manifest(new_manifest)
    print(f"Uploads: {uploaded} uploaded, {skipped} unchanged (skipped via manifest)")
    return refs


def create_production_deployment(refs: list[dict]) -> dict:
    args = {
        "requestBody": {
            "name": PROJECT_NAME,
            "project": PROJECT_ID,
            "target": "production",
            "files": refs,
            "projectSettings": PROJECT_SETTINGS,
        },
        "teamId": TEAM_ID,
    }
    print("Creating production deployment ...")
    inner = call_vercel_tool("create_deployment", args, timeout=120)
    dep = inner.get("result", {}).get("deployment") or inner.get("result") or {}
    dep_id = dep.get("id") or dep.get("uid")
    if not dep_id:
        raise die(f"create_deployment returned no deployment id: {json.dumps(inner)[:800]}")
    return {"id": dep_id, "url": dep.get("url"), "readyState": dep.get("readyState") or dep.get("state")}


def poll_deployment(dep_id: str) -> dict:
    deadline = time.time() + POLL_TIMEOUT_S
    last: dict = {}
    while time.time() < deadline:
        inner = call_vercel_tool(
            "get_deployment", {"idOrUrl": dep_id, "teamId": TEAM_ID}, timeout=60
        )
        dep = inner.get("result", {}).get("deployment") or {}
        state = dep.get("readyState") or dep.get("state") or "UNKNOWN"
        last = {"id": dep.get("id", dep_id), "url": dep.get("url"), "state": state,
                "alias": dep.get("alias")}
        print(f"  {state} (id {dep_id})")
        if state in ("READY", "ERROR", "CANCELED"):
            return last
        time.sleep(POLL_INTERVAL_S)
    last["state"] = "TIMEOUT"
    return last


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true",
                        help="Rebuild staging + show what would upload, deploy nothing.")
    parser.add_argument("--staging-dir", type=Path, default=DEFAULT_STAGING,
                        help=f"Flat staging dir (default {DEFAULT_STAGING}).")
    args = parser.parse_args()

    if not (WEB_DIR / "package.json").exists() or not (SHARED_DIR / "package.json").exists():
        raise die(f"repo layout unexpected under {REPO_ROOT} (apps/web or packages/shared missing)")

    # OP-08: guards run here, before anything is uploaded — a deploy that
    # fails a guard uploads nothing.
    run_predeploy_guards()
    check_connected()
    build_shared_dist()
    rels = build_staging(args.staging_dir)

    if args.dry_run:
        manifest = load_manifest()
        changed = []
        for rel in rels:
            sha1, size = file_sha1_size(args.staging_dir / rel)
            prev = manifest.get(rel.as_posix())
            if not prev or prev.get("sha1") != sha1:
                changed.append(rel.as_posix())
        print(f"DRY RUN: {len(changed)} file(s) would be uploaded, "
              f"{len(rels) - len(changed)} unchanged; no deployment created.")
        for c in changed:
            print(f"  would upload: {c}")
        return 0

    refs = upload_changed(args.staging_dir, rels)
    dep = create_production_deployment(refs)
    print(f"Deployment created: {dep['id']} (initial state: {dep.get('readyState')})")
    final = poll_deployment(dep["id"])
    url = final.get("url")
    aliases = final.get("alias") or []
    print()
    print(f"Deployment ID: {final['id']}")
    print(f"URL: https://{url}" if url else "URL: (none returned)")
    if aliases:
        print(f"Aliases: {', '.join(aliases)}")
    print(f"State: {final['state']}")
    if final["state"] == "READY":
        print("DEPLOY READY — verify the live URL before announcing it.")
        return 0
    print(f"DEPLOY NOT READY (state {final['state']}) — check build logs with list_deployment_events.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
