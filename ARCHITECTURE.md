# Agency OS — Architecture

- **Style:** modular monolith (one Next.js app, one NestJS API, one Postgres) on one VPS. No microservices at this scale — the failure record shows the risk is platform access and tenant isolation, not service boundaries. Services split only when a measured limit forces it (second host for restore, separate BI service).
- **Language:** TypeScript end-to-end. Runtime Node 22 LTS.
- **Repo:** pnpm workspaces + Turborepo. `apps/web`, `apps/api`, `packages/shared`, `packages/db`.

## 1. System diagram (logical)

```
                        ┌─────────────────────────────────┐
                        │  Cloudflare (DNS + CDN + WAF)   │
                        └──────────────┬──────────────────┘
                                       │
              ┌────────────────────────┴────────────────────────┐
              │  Coolify — 1 Mumbai VPS (Docker Compose)         │
              │                                                    │
              │  ┌──────────────┐   ┌──────────────────────────┐  │
              │  │ apps/web     │   │ apps/api (NestJS 11)     │  │
              │  │ Next.js 16   │──▶│ Fastify · global Keycloak│  │
              │  │ App Router   │   │ guard · tenant context   │  │
              │  │ (agency) +   │   │ modules: auth/audit/crm/ │  │
              │  │ (portal)     │   │ projects/finance/integ./ │  │
              │  └──────────────┘   │ jobs/health              │  │
              │         │           └──────┬───────────┬───────┘  │
              │         │                  │           │          │
              │  ┌──────┴───────┐  ┌───────┴────┐ ┌───┴────────┐  │
              │  │ Keycloak 26  │  │ Postgres 18│ │ Valkey 8   │  │
              │  │ (IdP, realm  │  │ + Prisma 7 │ │ (BullMQ 6) │  │
              │  │ agency-os)   │  │ RLS on     │ │ noeviction │  │
              │  └──────────────┘  │ tenant_id  │ └────────────┘  │
              │                    └──────┬─────┘                  │
              │  ┌──────────────┐        │                        │
              │  │ Superset     │◀───────┘ (embedded dashboards, │
              │  │ (spike-gated)│   server-signed client_id)     │
              │  └──────────────┘                                │
              │  ┌──────────────┐                                │
              │  │ S3 ap-south-1│ (presigned URLs; files never   │
              │  │ (dummy now)  │  pass through the app server)  │
              │  └──────────────┘                                │
              └────────────────────────────────────────────────────┘
                                       │
              ┌────────────────────────┴────────────────────────┐
              │  Platforms (all via the ONE Integrations section) │
              │  Meta · Google Ads · GA4 · YouTube · LinkedIn ·   │
              │  WhatsApp Cloud API · Razorpay · Gmail · Drive ·  │
              │  Calendar · CRM Forms                             │
              └───────────────────────────────────────────────────┘
```

## 2. Request path (the path every request takes)

1. **Next.js middleware** (`apps/web/src/middleware.ts`) — routing only. No cookie = redirect to login. A cookie is NOT proof of role.
2. **API global guard** (`KeycloakGuard`) — verifies the Keycloak JWT against JWKS, loads the OS user (role + tenant scope), checks revocation (G-3: not yet implemented), checks `@Roles()`, installs the `TenantContext` (AsyncLocalStorage) for the request. No token = no context = no data.
3. **Controller** — resolves the tenant from the URL, calls `requireTenant()` BEFORE any service call. A Client whose `tenantId != URL tenant` gets 403.
4. **Service** — business logic + audit logging. Uses `withTenant()` for writes (sets RLS `app.tenant_id` transaction-locally).
5. **Prisma + RLS** — second line of defence: a row whose `tenant_id != current setting` is invisible even if a WHERE clause was forgotten.
6. **Response** — vendor/client projections are built server-side from allowlists (F-172). The UI never filters secrets out; the API never sends them.

## 3. Module map (build order — PLAN.md Phase 5)

| # | Module | Depends on | Status in foundation |
|---|---|---|---|
| 0 | Auth + RBAC + tenant isolation | — | Guard, roles decorator, tenant context, break-glass service, audit service |
| 1 | CRM / Leads | 0 | Service skeleton (list leads, niche change) |
| 2 | Projects / Tasks | 0, 1 | Service skeleton + vendor projection (F-172) |
| 3 | Finance (GST, Razorpay, dunning) | 0, 1 | GST math + webhook handler (HMAC + idempotency) |
| 4 | Ads/Analytics sync | 0, 1 | Adapter interface + 11 stubs; BullMQ queues |
| 5 | Approvals + Tickets | 0, 2 | Schema only (Approval, Ticket models) |
| 6 | Client Portal | 0–5 | Route group exists; no pages yet |
| 7 | Integrations section (ONE, Super Admin only) | 0, 4 | Connection model + adapter stubs |
| 8 | BI (Superset) | 0, 4 | Spike-gated; not installed |
| 9 | Specialist portals (D-12–D-17) | 0 | 8 dashboards (7 specialist + AM), per-person powers, preview-as-member, handoff state machine. Pure rules tested (22 tests); DB paths stub-blocked (G-1) |
| 10 | Assignment (D-18) | 0, 2 | Client/task assign/reassign/unassign + mandatory handover notes + AssignmentEvent history; task priority + deadline |
| 11 | Comms threads + WhatsApp (D-19) | 0, 2 | Tenant-scoped threads (client/task/project); WhatsApp adapter STUB (NOT_CONNECTED until F-120 migration) |
| 12 | Notifications / automation (D-20) | 0, 2, 3, 4 | 7 categories, per-recipient preferences, cron 15-min + daily 08:00 IST; EMAIL/WHATSAPP outbound unsent until channels connect (G-15) |
| 13 | Docs vault + e-sign (D-21) | 0 | Versioned docs, per-member access, revocation stops reads; e-sign STUB (ESIGN_NOT_CONFIGURED, provider not chosen) |
| 14 | AM dashboard | 0, 9 | Route exists; handoff list SPEC only until the AM assignment model lands (G-2 remainder) |

## 4. Data flow (sync — the honest real-time design)

- BullMQ jobs (15–60 min per client, batched) call platform APIs → raw JSON stored in `sync_runs`/`sync_raw` → normalised tables → dashboards read normalised tables ONLY. **Never call a platform API from a page render.**
- Webhooks where available (WhatsApp, Razorpay, Gmail/Drive/Calendar push) + scheduled sync where not. Fallback polls are LABELLED as fallback.
- Every number shown to a user carries source + last-sync time + timezone/currency. Data older than its freshness threshold renders "unknown/stale — do not trust", never as current.

## 5. Auth design (D-09)

- **Primary: Keycloak** (realm `agency-os`, skeleton in `apps/api/keycloak/realm.json`). Roles: SUPER_ADMIN, ADMIN, ACCOUNT_MANAGER, TEAM, CLIENT, VENDOR, AUDITOR. The API verifies JWTs via JWKS (`jose`); no shared secret in the API. The web app uses the standard flow; the API is a bearer-only client.
- **Fallback: Better Auth, pinned** — NOT installed. Switch trigger (automatic): if Keycloak cannot run stably in the Phase 5 first-two-weeks spike (login + MFA + role + client-scope for all roles, revocation per token type, RBAC matrix passing), the build switches to Better Auth pinned and records the switch + reason in DECISIONS.md. "Cannot be run stably" means a concrete failure, not "it felt heavy".
- **Session lifetimes:** set in the spike, recorded as an amendment (D-09). Short-lived tokens + revocation list per F-122.

## 6. BI design (D-08)

- **Primary: Apache Superset** (Apache-2.0). Spike-gated: embedded dashboard per client with locked `client_id` filter, white-label PDF path, RBAC mirror. If the spike fails: in-app Recharts only for clients — no embedded BI ships half-working.
- **Metabase:** NOT used for any client-visible surface unless Legal signs off IN WRITING covering (i) exact deployment, (ii) white-label treatment, (iii) source-offer obligation. Legal clearance is necessary, not sufficient — Metabase also needs a passing technical spike.
- Clients NEVER get direct BI logins. Embed tokens are server-signed with `client_id` set server-side from the authenticated session, never from the URL.

## 7. File storage

- AWS S3 ap-south-1, presigned URLs (files never pass through the app server). Per-client quotas + file-type/size limits at upload; lifecycle to Infrequent Access after 90 days. Fallback: Garage (S3-compatible) — NOT MinIO (archived 2026-04-24, unmaintained).
- Approval binds to file version/ID, not name (F-45). Vendor files: explicit per-file opt-in, default NOT shared; names rewritten task-scoped; metadata stripped; Admin ticks "content checked" per file (F-172).

## 8. Backups + recovery (D-05)

- Production: immutable off-site copy in a different region/account, separate DB host from the app server, external load balancer, timed restore on a second host before production. RTO 4h / RPO 1h are CHOSEN DEFAULTS — no claim until the restore runs and the measured time is recorded. Quarterly restore drills thereafter, logged. The current design (daily `pg_dump` + WAL to S3 Mumbai only, no object-lock, restore never timed) CANNOT meet these numbers and is not claimed to.

## 9. Deployment

- Coolify v4.7.x on 1 Mumbai VPS (≥4 vCPU / 8 GB RAM / 100 GB SSD), Cloudflare in front, GitHub Actions CI (test → build → push image → Coolify deploy webhook). Compose files live in Git so a rebuild is possible without Coolify. Single-server is a cost choice, not high availability — stated, not hidden. Docker Swarm support is deprecated (removed in Coolify v5); scale by vertical upgrade + splitting services, not Swarm.
- Secrets: Coolify secrets + encrypted OAuth tokens in Postgres (AES-256-GCM, key in Coolify secret, never in Git). No secrets in the repo, ever.
