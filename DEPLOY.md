# Deploy — Mad Hunt Media OS

# CURRENT AUDIT — 11 December 2026 (supersedes stale historical status below)

- Repository head audited: `main` at `9027d44b0efa821b1c84cfd6451bb02709dd9652`.
- GitHub Actions run #9 for this exact commit: overall success. Verified successful jobs: `guards`, `typecheck-build`, `test`, `proofs`. `smoke-load-health` and `real-build-guards` were skipped. Run: https://github.com/somilsharma2000/mad-hunt-media-os/actions/runs/48410861239.
- This proves the listed CI jobs only. It does **not** prove production deployment, real auth, hosted backend/database, live integrations, rendered browser/mobile acceptance, production load, monitoring, backup restore or rollback.
- Historical entries below contain superseded claims such as “CI has never run” and “no GitHub remote”. Treat them as historical observations only, not current status.
- No production deployment was performed by this audit. Current Vercel deployment ID, environment variables, domain/SSO state and live runtime were not independently re-verified in this pass.
- Launch decision: **BLOCKED** until real authentication and session revocation, hosted API + PostgreSQL + Valkey, real migration/restore proof, enabled integrations with real test accounts, strict real-build guards, end-to-end role/client workflows, monitoring and rollback are evidenced.
- Repository visibility is currently public. Review whether this is intentional before production secrets, private client configuration or sensitive operational material are introduced. Never commit credentials.

---

## R26-E deploy gates (2026-12-09 IST)

- Before any deploy: `node scripts/r26-gates.mjs` must ratchet-PASS;
  after web build: `node scripts/r26-prod-build-guard.mjs` (preview
  build will warn demo content — correct for SSO preview, forbidden
  for production; `AGENCY_OS_REAL_BUILD=true` hard-fails it).
- Production deploy remains BLOCKED: strict gates fail (147/155 routes
  unwired, duplicate truth 19, demo seed + role self-selection in
  build, no CI remote run, no observability/alerting, worker/JWKS
  health NOT-RUN). Preview ≠ production proof.
- Whoever deploys next appends deployment ID + URL + state + source
  commit below (E-12) and re-runs smoke/perf on the fresh build.

## Current status (Run25 docs refresh, 2026-12-09 IST) — supersedes stale facts below

- **Live = founder-preview behind Vercel SSO only.** Run23 code
  (HEAD `90d10e9`, build label run23) was Guardian-CLEAR for
  founder-preview SSO deploy only (`run23-integration/00-REPORT.md`);
  production / real-client / backend-connected / auth-isolation /
  premium remain **BLOCK**. Role/name is still self-selected behind SSO
  — there is no app login (Keycloak not live). **Add nobody to the
  Vercel team until Keycloak app auth is live** (standing rule).
- **Evidence gap, stated plainly:** the last deployment record with an ID
  in this file is Run16 (`dpl_ARrDqT86EgPWsjZoDb5o62X2aYqW`, anon 302→SSO
  verified, founder render NOT-RUN). No Run17–Run23 deployment ID is
  recorded here, so none is cited. Whoever deploys next must append the
  deployment ID + URL + state + source commit below (deploy log lagging
  reality is itself a registered defect, E-12).
- **Run24 is WIP, not deployed:** 12 modified `apps/web` files,
  uncommitted at full-audit snapshot; probe proof is local only
  (62 states, overflow 0, max demo chips 3). Freeze + re-proof before
  any deploy claim (F-375).
- **Nothing backend is hosted:** only `apps/web` deploys to Vercel
  (flat-file upload). `apps/api`, Postgres, Valkey, Keycloak, Superset
  have no host. Live env was verified empty at Run16
  (`NEXT_PUBLIC_API_BASE_URL` unset → demo seed on, zero fetches); not
  re-verified since — do not claim the API is connected.
- **CI has never run:** `.github/workflows/ci.yml` exists but there is
  no git remote (`git remote -v` empty; GitHub repo creation 403).
  Deploys are local flat-file uploads via
  `scripts/vercel-flat-deploy.py`, not git/CI deploys. Rollback IDs are
  recorded per deployment below up to Run16; rollback has never been
  rehearsed.
- Everything below this section is the dated historical record
  (foundation → Run16). The 7 Dec "foundation landing page / UI not
  ported / Vercel not connected / SSO disabled" statements are
  superseded and must not be cited as current.

Status checked 2026-12-07 21:16 IST (historical). This file is the deploy runbook for the
real-build foundation in this repo. It is NOT the Space prototype
(`agency-os-prototype`, build run7) — that UI is not ported here yet.

## What a Vercel live link will show

- ONLY `apps/web`: a static foundation landing page ("Agency OS — Foundation",
  scaffold status, no dashboard). It says so on the page itself.
- It will NOT show the Space dashboard (6 role views, 8 modules, Finance,
  Integrations, client portal). Porting that UI into `apps/web` is separate
  work, after this deploy. Do not present the live link as the OS dashboard.

## Build check (verified 2026-12-07 21:16 IST)

- `next build` in `apps/web`: PASS. Compiled in ~16s, TypeScript clean,
  1 static route (`/`).
- One non-blocking warning: `middleware` file convention is deprecated in
  Next.js 16.4.6 — migrate to `proxy` with
  `npx @next/codemod@canary middleware-to-proxy .` before it becomes an error.
- No environment variables needed for `apps/web` today (no env refs in code).
- `pnpm` is NOT on PATH in this VM; the build was run with the vendored
  `./node_modules/.bin/next`. Vercel installs pnpm itself — no action needed.

## Vercel project settings (set these when creating the project)

- Import from: the private GitHub repo `mad-hunt-media-os` (after the GitHub
  App installation finishes — repo selection is still pending, see below).
- Framework preset: Next.js.
- Root Directory: `apps/web` (Vercel detects the pnpm workspace at repo root
  and installs workspace deps, including `@agency-os/shared`).
- Build command: `next build` (default). Output: default `.next`.
- Node version: 22.x (repo `engines` says `22.x`; Vercel default may differ —
  pin it in project settings).
- No env vars required for the landing page.

## What does NOT deploy on Vercel

- `apps/api` (NestJS 11) — needs a Node host (Railway / Render / VPS).
- Postgres 18, Valkey, Keycloak 26, Superset — need managed services or a VPS.
  `docker-compose.yml` at repo root is for local/VPS use, not Vercel.
- Until the API + DB exist somewhere, the live link is a static page only:
  no login, no roles, no data, no sync. Do not demo it as a working OS.

## Blockers (need the founder, 2026-12-07 21:16 IST)

1. GitHub App installation incomplete — repo creation returned 403
   ("Resource not accessible by integration"). The install link must be
   opened and repository access allowed before `mad-hunt-media-os` can be
   created/pushed. Local commit `c614b55` is ready to push.
2. Vercel not connected — status checked 2026-12-07 21:16 IST:
   `not_connected`, no Vercel config found. Connect, then import the repo.

## Deploy sequence (once both blockers clear)

1. Create private repo `mad-hunt-media-os`, push local commit `c614b55`.
2. Vercel → Add New Project → import the repo → Root Directory `apps/web` →
   Node 22.x → Deploy.
3. Check the returned URL before telling the founder it is live.
4. Next step after that: port the Space dashboard UI into `apps/web`
   (separate decision — it changes what the live link shows).

## Live deployment (7 Dec 2026, 21:36 IST) — VERIFIED LIVE
- URL: https://mad-hunt-media-os.vercel.app (alias; deployment URL mad-hunt-media-h4z84l233-somil6.vercel.app)
- Vercel project: mad-hunt-media-os (prj_k15MljOx3Grp60Q1vMrr9ndDXAi4), team SOMIL (somil6), deployment dpl_GxXZMwJJ4KPuptpwaZ5x2kg8LFJR, state READY, target production
- What it shows: foundation landing page ONLY (not the Space dashboard UI — porting that UI is separate work)
- How it was deployed (no GitHub — App install still 403): files uploaded to Vercel directly, FLATTENED standalone copy of apps/web (16 files, /tmp/mhm-flat) with @agency-os/shared as file:./shared, npm install, next build, Node 22.x. SSO protection DISABLED so the link opens publicly.
- Two earlier deployments FAILED first: (1) monorepo upload + rootDirectory apps/web — pnpm install ran inside apps/web, workspace dep unresolvable; (2) installCommand `cd .. && pnpm install` — NEXT_NO_VERSION, framework detection reads package.json in rootDirectory. Lesson: Vercel file-deployments + pnpm monorepo rootDirectory do not mix; flatten or deploy from git.
- GitHub push still BLOCKED (App installation incomplete, create_repository 403). When install completes: git remote add origin + push commits c614b55, 3c79997 (+ this one).

## Flat redeploy script (2026-12-07)

- Script: `scripts/vercel-flat-deploy.py` — one command redeploys whatever is
  in `apps/web` today (foundation now, dashboard port once it lands):
  `python3 scripts/vercel-flat-deploy.py`
- What it does: checks the Vercel wrapper is connected → rebuilds
  `packages/shared/dist` from source (tsc) → rebuilds the flat staging dir
  (`/tmp/mhm-flat`) from `apps/web` + `packages/shared` (excludes
  `node_modules/.next/.turbo/.env/*.tsbuildinfo`, rewrites
  `@agency-os/shared` to `file:./shared`, copies repo `.nvmrc`) → uploads
  ONLY SHA1-changed files via `upload_file` (manifest at
  `.vercel-flat-manifest.json`, gitignored) → creates a production
  deployment on `prj_k15MljOx3Grp60Q1vMrr9ndDXAi4` with projectSettings
  `{framework: nextjs, nodeVersion: 22.x, buildCommand: "next build"}` →
  polls `get_deployment` until READY/ERROR (max ~5 min) and prints the
  deployment id + URL + state.
- Dry run (no upload/deploy): `python3 scripts/vercel-flat-deploy.py --dry-run`
- Gotchas baked in: wrapper output is outer JSON whose `content[0].text` is
  itself JSON — success is INNER `result.uploaded == true` (NOT a top-level
  "ok" field); each `upload_file` call retries once on timeout/failure;
  never pass a whole deployment JSON as one CLI argument (~128KB
  MAX_ARG_STRLEN limit) — files upload one by one, only the small file-ref
  list goes to `create_deployment`.
- Verified 2026-12-07 21:46 IST: `tsc --noEmit` clean + `next build` PASS in
  `apps/web` (2.8s compile, 1 static route `/`); script dry-run rebuilds
  staging (17 files, incl. untracked `src/lib/theme.ts` that appeared in
  `apps/web` during this session — not this agent's file, left uncommitted)
  and reports the upload diff correctly. The deploy itself was NOT run — the
  coordinator runs it after the dashboard port lands.

## Live deployment — dashboard port (7 Dec 2026, 22:16 IST) — VERIFIED LIVE
- URL: https://mad-hunt-media-os.vercel.app (alias; deployment URL mad-hunt-media-fdozt9cwc-somil6.vercel.app)
- Vercel project: mad-hunt-media-os (prj_k15MljOx3Grp60Q1vMrr9ndDXAi4), team SOMIL (somil6), deployment dpl_EaAway74LRWUghthut9p9qtA2RaP, state READY, target production
- What changed: the Space dashboard UI is now LIVE — Super Admin home replaces the foundation scaffold landing page. Live fetch (22:16 IST) shows "Agency OS" heading, Active clients 2, December billed ₹1,66,101, December collected ₹0, Pending approvals 4, Clients table (Spice Route Kitchen ₹47,349, IronCore Fitness ₹1,18,752), December money, Team workload, Integration health, Audit log. NOT the old scaffold page.
- Source: local commit 6c52ac9 (Guardian-cleared port + F-265–F-269 fix, build run8-2026-12-07). GitHub push still blocked (403) — deployed from local files only.
- Method: `python3 scripts/vercel-flat-deploy.py` (flat redeploy script, unchanged). 27 files uploaded, 0 unchanged (manifest SHA1 diff) — full dashboard port (page.tsx, Shell, RoleSwitcher, 7 sections, data.ts, theme.ts, shared dist). Poll reached READY in ~69s total script run.
- Caveat: the crawled text fetch shows the Super Admin home content but does not surface the role-switcher tabs or sidebar in text form (client-rendered UI) — a live-browser click-through of all role views is still owed by the coordinator/Guardian.
- Do NOT commit from this step — the coordinator handles commits.

## FREEZE — run9 round 2 (7 Dec 2026, ~23:59 IST) — NOT DEPLOYED
- Run9 is FROZEN at the commit below, pending Guardian re-check. NOTHING has
  been deployed from this tree: the live app still serves run8
  (https://mad-hunt-media-os.vercel.app, deployment dpl_EaAway74LRWUghthut9p9qtA2RaP).
  This is a freeze note only — NOT a deployment record.
- Freeze commit: "Run 9 round 2: F-292/F-299/F-300 + freeze (Guardian BLOCK F-298 addressed)".
  It contains everything uncommitted at freeze time: Track 7 (98d15db) + Track 2
  sidebar (new Sidebar.tsx) + Track 4 cross-linking + Track 5 fixes + the round-2
  fixes (F-289 status-derived suffix, F-290 DEMO_MONTH_PREFIX single source of
  truth, F-291 aggregate integration health + all expiring rows, F-292 AM-home
  red cap, F-296 SRK Dec due 2026-12-08 + status pending, F-299 guard-switcher
  rule (b2), F-300 topbar DUMMY DATA pill removed — footer pill kept).
- Gates on the frozen tree: `npx tsc --noEmit` PASS, `npm run build` PASS,
  `guard-switcher` PASS (incl. 3 negative tests), `guard-demo` PASS. Money
  re-verified by execution: December billed ₹1,66,101 / collected ₹0 /
  outstanding ₹1,66,101; every invoice base + tax = total.
- FREEZE RULE (F-298 fix is process, not code): NO further code edits to
  apps/web until Guardian re-checks this commit and returns a verdict. If
  Guardian finds anything, the fix lands as a NEW commit after the verdict —
  never as an edit to this frozen tree.

## Live deployment — run10 (7 Dec 2026, ~23:51 IST) — VERIFIED LIVE
- URL: https://mad-hunt-media-os.vercel.app (alias; deployment URL mad-hunt-media-mkdg3jhqy-somil6.vercel.app)
- Vercel project: mad-hunt-media-os (prj_k15MljOx3Grp60Q1vMrr9ndDXAi4), team SOMIL (somil6), deployment dpl_8p6dhiXBJhyQJC9vSqmr3rQx87NF, state READY, target production. Supersedes run8 (dpl_EaAway74LRWUghthut9p9qtA2RaP).
- Source: frozen commit 10525fa "Run 10 Guardian-BLOCK fixes: F-312 hide money in Clients for Admin, F-313 scrub other-client name from SRK report" (Guardian re-check GUARDIAN-RUN10-RECHECK.md: CLEAR). Tree verified frozen before packaging (HEAD 10525fa, `git status --porcelain` only `?? .port-markers/`); packaged from a clean `git worktree` of 10525fa (never the working tree), tsc PASS + `next build` PASS (3/3 static pages) on that clean copy, guards PASS inside the deploy script. Worktree removed after deploy; manifest synced back to repo root.
- Method: `python3 scripts/vercel-flat-deploy.py` (flat redeploy script, unchanged). 13 files uploaded, 15 unchanged (manifest SHA1 diff).
- Live fetch (fresh crawl 23:51 IST of the deployment URL): role gate renders first — "DUMMY DATA — SIMULATED", "Mad Hunt Media OS", "Demo preview — there is no login in this demo, so pick a role to preview." (F-271 gate, run9). Build ID `run10-2026-12-07` is in code (Sidebar.tsx:72, footer) but the gate-screen text fetch does not surface the footer — not confirmed from the fetch itself. The alias fetch returned a 5-min-old cached crawl of the run8 Super Admin home — do not mistake that cached copy for the live state.
- NOT verified live (text fetch cannot do it): the two Guardian fixes need click-through — Admin Clients list/detail showing zero ₹ (F-312), SRK report rendering without IronCore/TCK-102 (F-313), and every role view. Needs a live-browser pass or the founder clicking through.
- GitHub push still BLOCKED (403) — deployed from local files only; DEPLOY.md record committed locally, not pushed.

## Live deployment — run11 full redesign (8 Dec 2026, ~00:46 IST) — VERIFIED LIVE
- URL: https://mad-hunt-media-os.vercel.app (alias; deployment URL mad-hunt-media-1nf3m2qy0-somil6.vercel.app)
- Vercel project: mad-hunt-media-os (prj_k15MljOx3Grp60Q1vMrr9ndDXAi4), team SOMIL (somil6), deployment dpl_ExCwut8WuwSgWshrCYRUwvR8ioiZ, state READY, target production. Supersedes run10 (dpl_8p6dhiXBJhyQJC9vSqmr3rQx87NF).
- Source: frozen commit 62403ea "Run 11 full redesign: shared design system + every screen rebuilt (Guardian CLEAR, GUARDIAN-RUN11-RECHECK-2.md)". Tree verified frozen before packaging (HEAD 62403ea, `git status --porcelain` only `?? .port-markers/`); packaged from a clean `git worktree` of 62403ea (never the working tree), tsc PASS + `next build` PASS (3/3 static pages, 14 woff2 bundled) on that clean copy, guards PASS inside the deploy script. Worktree note: /tmp is a 512M tmpfs and root node_modules is 997M, so the first worktree build failed on Turbopack resolution (symlinked node_modules outside the workspace root); the worktree was moved to ~/workspace/run11-wt on home disk with node_modules rsynced (relative symlinks preserved) and the gates re-run clean there. Worktree removed after deploy; manifest synced back to repo root.
- Method: `python3 scripts/vercel-flat-deploy.py` (flat redeploy script, unchanged). 24 files uploaded, 12 unchanged (manifest SHA1 diff).
- What run11 changes (design specs in research_notes/agency-os/DESIGN-SYSTEM-RUN11.md + 9 screen specs): shared design system first (tokens, 248px/64px sidebar, one top bar + role chip, 3 card sizes, one table system, one empty/loading/error pattern, motion tokens, R-01–R-16); every screen rebuilt — Home (5 blocks max), Clients, Finance, Approvals, Tickets, Integrations, Settings (new), Reports, Team, client portal; fonts load via next/font/google; role-switch blanking; URL state (?role=&section=&report=); breadcrumbs; client gains Approvals (DS-D-11); DUMMY DATA footer-only (DS-D-10); one reduced-motion signal (DS-D-12); audit log in Settings (DS-D-13).
- Guardian story: first check BLOCK (F-314–F-331, 4 High + 13 Medium + 1 Low) → round-1 fixes → re-check BLOCK (5 incomplete + new F-332) → round-2 fixes → re-check #2 CLEAR (GUARDIAN-RUN11-RECHECK-2.md). New failure in re-check #2: F-333 (Low, GA4 frozen "Last sync 26 h ago") — owed next pass. Registry now 349 IDs = 339 distinct.
- Live fetch (fresh crawl 00:46 IST of the alias): role gate renders first — "Mad Hunt Media OS", "DUMMY DATA — SIMULATED", "Demo preview — there is no login in this demo, so pick a role to preview. Your choice is remembered for this session and written to the audit log." The "remembered for this session" line is run11 copy (F-271 governs, DS-D-07) — confirms the deployed code is run11, not a cached run10. The gate-screen text fetch does not render the role rows or the shell (client-rendered).
- NOT verified live (text fetch cannot do it): every redesigned screen and role view needs click-through — the redesigned home (5 blocks), client cream surfaces (F-314), report deep-link ?report= (F-317), Settings audit log order (F-315), drawer on a real phone, rapid role switching. Needs a live-browser pass or the founder clicking through.
- GitHub push still BLOCKED (403) — deployed from local files only; DEPLOY.md record committed locally, not pushed.
- Still open: F-293, F-294, F-295, F-120 (WhatsApp INR deadline 31 Dec 2026), F-333, no login / no real backend / no live integrations.

## Live deployment — run12 visual polish (8 Dec 2026, ~19:44 IST) — VERIFIED LIVE (rendered)
- URL: https://mad-hunt-media-os.vercel.app (alias; deployment URL mad-hunt-media-rdtg38jmu-somil6.vercel.app)
- Vercel project: mad-hunt-media-os (prj_k15MljOx3Grp60Q1vMrr9ndDXAi4), team SOMIL (somil6), deployment dpl_3A7fC2gvGqnuz7UiBq5r4RedFMiQ, state READY, target production. Supersedes run11 (dpl_ExCwut8WuwSgWshrCYRUwvR8ioiZ, rollback source commit 62403ea).
- Source: frozen commit aa5688e "Run 12 visual polish: calm ivory workspace, maroon/red as accent only (Guardian CLEAR-WITH-NONBLOCKING-FIXES, GUARDIAN-RUN12-FINAL.md)" — 20 files, +2,600/−1,877. Packaged from clean git worktree of aa5688e on home disk, node_modules rsynced, tsc PASS + next build PASS + guard-switcher/guard-demo PASS on frozen copy, dry-run 20 upload/16 unchanged exactly matching the freeze, then deployed. Worktree removed; manifest synced back. `.port-markers/` left untracked, never staged.
- What run12 changes: founder override of all-red/maroon canvas (2026-12-08). Warm ivory #F7F2E9 workspace, paper cards #FFFDF9, charcoal-plum sidebar, maroon #6B2737 accent/action only, bright red #B42318 urgency only; every screen/role polished (shell, Home, Clients, Finance, Approvals, Tickets, Integrations, Reports, Team, Settings, client portal, role gate); duplicate headings/meta copy removed; motion enter/role-switch fixes. Research: research_notes/agency-os/RUN12-VISUAL-RESEARCH.md; direction comparison run12-proof/directions/.
- Guardian: precheck BLOCK (G12-01–G12-12) → specialist fixes → final CLEAR-WITH-NONBLOCKING-FIXES for deploy, BLOCK on top-2%/premium/no-AI-look claim (GUARDIAN-RUN12-FINAL.md). Motion PARTIAL: exits still instant.
- Rendered proof local: SA/Admin 25/25 PASS, Team/Client/AM 60 states PASS (run12-proof/artifacts/run12-final-*). Live re-probe on alias: SA/Admin 25/25 PASS, 23/23 nav clicks, 0 console errors (run12-proof/artifacts/run12-live/); live SA Approvals 1440 screenshot inspected — calm ivory, one heading, red only on longest-wait 31h, sidebar footer Build run12-2026-12-08. Money unchanged ₹1,66,101 billed / ₹0 collected (Guardian-verified).
- NOT verified / still open: premium/top-2% claim BLOCKED (beige/generic risk, founder laptop eyeball owed); verb buttons that only navigate (F-346), two clocks (F-347), collapsed-region/targets (F-348) — Guardian nonblocking, owed next pass; motion exits instant; no login/backend/live integrations, dummy data only; F-293/F-294/F-295/F-333/F-120 (31 Dec 2026) open.
- GitHub push still BLOCKED (403) — local commit only, not pushed.

## Live deployment — run13 order/cleanup/buttons (8 Dec 2026, ~21:10 IST) — VERIFIED LIVE (rendered)
- URL: https://mad-hunt-media-os.vercel.app (alias; deployment URL mad-hunt-media-hct654rff-somil6.vercel.app)
- Vercel project: mad-hunt-media-os (prj_k15MljOx3Grp60Q1vMrr9ndDXAi4), team SOMIL (somil6), deployment dpl_65Rm6yNWFKJLscL5zzBNFJLTTpsf, state READY, target production. Supersedes run12 (dpl_3A7fC2gvGqnuz7UiBq5r4RedFMiQ).
- Source: frozen commit a78aa23 "Run 13 order/cleanup/buttons + backend controls (seed data, no login/backend/live integrations; Guardian CLEAR-WITH-NONBLOCKING-FIXES frontend only)" — 48 files. Web tsc + next build PASS, api tsc + Jest 154/154 + nest build PASS, guards PASS, dry-run 23 upload/11 unchanged, then deployed. `.port-markers/` untracked, never staged.
- What run13 changes: visible dummy/simulated/demo/preview scaffolding copy removed everywhere rendered (neutral workspace-access/setup-pending language, no fake-live claims); navigation/order cleanup; buttons/actions placed per placement system (truth labels, approver-only decision pair, Publish separated SA/AM, client agency-review, tickets/team/finance/reports/integrations/settings action homes, disabled with visible reasons); data/visibility helpers (Admin zero-money, AM assigned fail-closed, client published-reports-only); backend controls hardening locally (guard GUC, leak fixes, webhook route, revocation/break-glass alert, placeholder tests replaced).
- Guardian: first BLOCK (proof incomplete, run12 build label, dual approver) → fixes → recheck CLEAR-WITH-NONBLOCKING-FIXES frontend cleanup only. Devil PASS 16 / FAIL 7 / NOT-RUN 5; production/backend-connected/premium BLOCK.
- Rendered proof: local SA/Admin PASS, Team/Client/AM partial→focused recheck PASS, live 54 states/15 flows PASS in scope, 0 dummy-copy hits, 0 console errors/overflow, money Dec billed ₹1,66,101 / collected ₹0, Build run13-2026-12-08.
- NOT verified / still open: seed data reads as real operations with no access control on link (never share as live proof); no login/backend connection/live integrations/real money; Prisma not validated, RLS never applied, no DB/Keycloak/Razorpay live run; two clocks partial; AM partial-assignment/draft fixtures rendered-unproven; F-120/F-293/F-294/F-295/F-333 open.
- GitHub push still BLOCKED (403) — local commits only, not pushed.

## Live deployment — run14 website client roster (8 Dec 2026, ~23:00 IST) — VERIFIED LIVE (rendered)
- URL: https://mad-hunt-media-os.vercel.app (alias; deployment URL mad-hunt-media-jvsejqikh-somil6.vercel.app)
- Vercel project: mad-hunt-media-os (prj_k15MljOx3Grp60Q1vMrr9ndDXAi4), team SOMIL (somil6), deployment dpl_Hnu3KrH7mC8HRyWGZtz37reLD6CK, state READY, target production. Supersedes run13 (dpl_65Rm6yNWFKJLscL5zzBNFJLTTpsf).
- Source: commits 55acd13 (roster) + 7013b4a (HomeSection helpers split under flat-deploy upload limit). Web tsc + next build PASS, guards PASS, 18 uploaded / 17 unchanged. `.port-markers/` untracked, never staged.
- What run14 changes: visible roster replaced with evidenced Mad Hunt names — 6 website /brands/ logo brands (CloudSetu, Sina, Gudha Gems, Ananta Diagnostics, PROPIL, Roop by Manisha; placement-to-confirm labels except Roop confirmed), SkillUpLemon house/case-study, TR Health Club + Vaanijyam social-evidence only. Spice Route Kitchen/IronCore Fitness and all invented invoices/tasks/approvals/tickets/money removed; finance/operations setup-pending empty; SkillUpLemon SEO figures labelled website case-study claims only; AM/team assignments empty; client preview SkillUpLemon only.
- Guardian: Devil/Guardian first BLOCK (Sina/logo certainty, "9 evidenced clients" audit overclaim) → label/audit fixes → recheck CLEAR-WITH-NONBLOCKING-FIXES roster deploy only; production/real-client/live/isolation/money BLOCK stands (F-349 public link, no login/backend).
- Rendered proof: local rerun pass 50 / fail 0 / not-run 4, 58 states desktop+mobile; live re-probe same 50/0/4 on alias, Build run14-2026-12-08, zero rupee amounts, client other-name scan clean.
- NOT verified / still open: logo section placement (clients vs associations) not rendered-verified from website; Sina entity unverified; TR/Vaanijyam website-logo presence not verified; ecosystem/association names unknown; team names unverified; no login/backend/live integrations/real money; never share public link as client-ready.
- GitHub push still BLOCKED (403) — local commits only, not pushed.

## Live deployment — run15 stop-bleeding frontend (8 Dec 2026, ~23:30 IST) — HEADERS VERIFIED, RENDERED PROOF PARTIAL
- URL: https://mad-hunt-media-os.vercel.app (alias; deployment URL mad-hunt-media-8xkenhn8g-somil6.vercel.app)
- Vercel project: mad-hunt-media-os (prj_k15MljOx3Grp60Q1vMrr9ndDXAi4), team SOMIL (somil6), deployment dpl_FVH6kqk1e54Sa3wq8C65mGY4g3Cx, state READY, target production. Supersedes run14 (dpl_Hnu3KrH7mC8HRyWGZtz37reLD6CK).
- Source: commit 2dbee6a "Run 15 stop-bleeding + make-it-real foundation (local only; production/backend-connected BLOCK)". Web/api tsc PASS, Jest 154 pass/1 skip, guards PASS, next build PASS, RLS proof 89/89 on PGlite (not docker PG18.6), 17 uploaded / 25 unchanged. `.port-markers/` untracked, never staged.
- What run15 changes live: noindex/nofollow metadata + X-Robots-Tag, security headers (frame DENY, CSP frame-ancestors none, nosniff, referrer/permissions/HSTS), Home queue truncation visible + setup blockers surfaced, one-clock (Home/Clients/Finance + computed IST month), inert typed API client (zero fetches unconfigured). Roster unchanged 9 setup-pending, zero rupee amounts, evidence labels unchanged, build label still run14-2026-12-08 (not bumped).
- Local-only (not live): canonical schema 34→54 models (Prisma unvalidated, new models no migration/RLS), RLS hardening migration + proof, auth/grant/break-glass hardening, CI branch fix (no remote, CI never runs), backup/restore scripts + verified same-machine archive.
- Guardian CLEAR-WITH-NONBLOCKING-FIXES commit + frontend deploy only; Devil PASS 11 / FAIL 9 / NOT-RUN 6. Production/real-client/backend-connected/auth-isolation-proven/premium BLOCK. F-349 OPEN: noindex is not access control, role still self-selected, never share link as client proof.
- Live check: headers verified by curl (X-Robots-Tag noindex,nofollow; X-Frame-Options DENY; CSP; HSTS). Rendered proof PARTIAL: 30 states captured clean (money=0, dummy=0, err=0, overflow=false, client 1/9 names), 28 screenshot-timeout errors, flow checks incomplete — full rendered pass NOT claimed.
- GitHub push still BLOCKED (403, no remote) — local commits only, not pushed.

## Live deployment — run16 founder-preview behind SSO (9 Dec 2026) — ANON 302 VERIFIED, FOUNDER RENDER NOT-RUN
- URL: https://mad-hunt-media-os.vercel.app (alias; deployment URL mad-hunt-media-powwlu2az-somil6.vercel.app)
- Vercel project: mad-hunt-media-os (prj_k15MljOx3Grp60Q1vMrr9ndDXAi4), deployment dpl_ARrDqT86EgPWsjZoDb5o62X2aYqW, state READY, target production. Supersedes run15 dpl_FVH6kqk1e54Sa3wq8C65mGY4g3Cx (rollback target).
- Source: 7 split commits c6fad36 (db), c281904 (auth), 20349ee (operable), 6102605 (api wiring), b9595aa (web), e6e6eac (demo), ee61b9d (loop4) — 97 files, .port-markers excluded. Flat method scripts/vercel-flat-deploy.py, 31 uploaded / 15 unchanged.
- Exact-tree gates (Release Worker): web/api/shared tsc PASS; shared/api(nest)/web(next) builds PASS (BUILD_ID vVkEl6EeX6s64rwyBQIPrsrc, label run16-2026-12-09); Jest 203 pass/2 skipped; RLS 177/177 PGlite; API e2e 23/0/1 NOT-RUN (A6); demo checker 35/35 (billed 132160/collected 123900 demo); guards preview PASS w/ WARNINGs (strict FAIL by design); secret grep no values/paths.
- Targeted rendered probe final local build (release-probe, 9 states): SA/Admin/Client desktop+mobile, bell DEMO (SA/Admin), invoice deep-link demo-inv-propil-01 shows November 2026, Settings pack demo-2026-12-09.3, no overflow. NOT a ≥174 exact-tree matrix (276 was pre-x1/pre-loop4, partials) — Devil 29 deploy FAIL noted; Guardian 30 CLEAR-WITH-CONDITIONS followed.
- Access: ssoProtection {enabled:true, deploymentType:"all"} before+after; team exactly 1 OWNER before+after; get_project env empty/none (NEXT_PUBLIC_API_BASE_URL unset, no NEXT_PUBLIC token; filter_project_envs approval timed out, not retried). Post-deploy anonymous alias AND deployment URL both 302→Vercel SSO.
- NOT-RUN: founder-authenticated render behind SSO (cannot be done by agent) — founder must load alias, confirm SA home demo chips + bell DEMO. Known defects: role self-selection behind SSO, silent substitution, client invoices empty, repetition partials, fixture story chip-labelled.
- BLOCK unchanged: production/real-client/backend-connected/auth/premium/benchmark. No login/backend/live integrations/real money. GitHub push still BLOCKED (no remote) — local commits only. Backup agency-os-20261208-202043-master-2c599a6.tar.gz sha256 fa21de811bfc2bdf3d4cb4e569fd25ce9d178d9dd00a912c75252382fae0e8e4 restore+fsck PASS, same-machine only.

## Run17–Run23 + Run24 WIP (Run25 docs refresh, 2026-12-09 IST) — NO DEPLOYMENT IDs ON RECORD

- Source HEAD: `90d10e9` "Run23 integration … build label run23 (local
  only; production/premium BLOCK)". Run23 gates: web tsc clean,
  `next build` pass, demo checker 36/36, Jest api domain 21/21; rendered
  matrix 32 = 24 pass / 8 partial / 0 fail, overflow 0, console errors 0,
  role leaks 0 in probe (`run23-integration/00-REPORT.md`). Guardian:
  CLEAR for founder-preview SSO deploy only; production BLOCK.
- This file's last ID-bearing record remains Run16 above. If Run17–Run23
  were flat-deployed behind SSO, their deployment IDs/URLs/states were
  not appended here — record them from Vercel before citing any of them
  as live proof. Do not backfill IDs from memory.
- Run24: WIP only (12 modified `apps/web` files + untracked
  `.port-markers/` at audit snapshot), uncommitted, not deployed.
  Local probe: 62 states, overflow 0, max demo chips 3.
- CI: never run (no git remote; GitHub creation 403). Env: last verified
  empty at Run16. API/DB/Keycloak/Valkey/Superset: no host.
- Standing rules unchanged: add nobody to the Vercel team until Keycloak
  app auth is live; demo/seed figures always labelled; Sina HOLD;
  never share the preview as client-ready/production proof.
