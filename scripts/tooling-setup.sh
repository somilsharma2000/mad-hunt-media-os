#!/usr/bin/env bash
# R28-C tooling setup — founder machine / CI. R34-A added the agent-VM
# lint path below (pnpm/corepack absent there; Playwright Chromium CDN
# download timed out — see research_notes/agency-os/run28-c-tooling/).
# Pins verified installable 2026-12-09: @playwright/test 1.64.1,
# @axe-core/playwright 4.14.1 (axe-core 4.14.1). Re-pin on the day this
# is first run; do not float.
set -euo pipefail
cd "$(dirname "$0")/.."

# 1. Lint (deps already in root package.json + pnpm-lock.yaml; ESLint 10
#    flat config per package; suppressions files are empty {} — fix
#    findings or baseline them deliberately, never grow suppressions
#    silently). R34-A measured: web 0/0, db 0/0, shared 0/0, root
#    scripts 0/0, api 1 error (no-this-alias, r33-d spec) — so
#    `pnpm lint` exits 1 on that one finding, not on env failure.
if command -v corepack >/dev/null 2>&1; then
  corepack enable
  corepack prepare pnpm@10.0.0 --activate
  pnpm install --frozen-lockfile
else
  AGENT_VM=1
  # Agent VM: no corepack/pnpm, and a full `pnpm install` hits the
  # workspace-FS chown EPERM (Run18 Worker E). Install ONLY the pinned
  # pnpm (MIT) into gitignored node_modules/.pnpm-tool via npm, and
  # restore the root eslint .bin shim if the eslint package is present
  # but its shim was pruned (R33 "eslint bin absent"). If the eslint
  # package itself is missing, this cannot fix it — restore the exact
  # lockfile versions into node_modules first (R31-D method) or run
  # the corepack path on a chown-capable FS.
  npm install --prefix node_modules/.pnpm-tool --no-save \
    --ignore-scripts pnpm@10.0.0
  export PATH="$PWD/node_modules/.pnpm-tool/node_modules/.bin:$PATH"
  if [ -e node_modules/eslint/bin/eslint.js ] && \
     [ ! -e node_modules/.bin/eslint ]; then
    ln -s ../eslint/bin/eslint.js node_modules/.bin/eslint
  fi
  # Later shells: export PATH="$PWD/node_modules/.pnpm-tool/node_modules/.bin:$PATH"
fi
pnpm lint
if [ "${AGENT_VM:-0}" = "1" ]; then
  echo "Agent VM: lint done; section 2 is founder/CI only."
  exit 0
fi

# 2. Rendered proof (screenshots / overflow / console / axe). Adds deps,
#    so this changes package.json + lockfile: commit that change with
#    the first green run, and add a CI job running the same commands
#    (ubuntu-24.04, node 22, `playwright install --with-deps chromium`).
#    Do NOT add eslint-plugin-jsx-a11y: latest 6.10.2 (2024-10) does
#    not support ESLint 10. Rendered axe is the a11y gate instead.
#    Founder/CI only — do not run this section in the agent VM.
pnpm add -D -w @playwright/test@1.64.1 @axe-core/playwright@4.14.1
pnpm exec playwright install chromium
pnpm --filter @agency-os/web build
# Serve the build, then in another shell:
#   pnpm --filter @agency-os/web start
#   BASE=http://127.0.0.1:3000 pnpm exec playwright test scripts/r26-playwright-smoke.spec.mjs
# First real run must be eyeballed; selector drift failures get spec
# fixes, never weakened assertions.
