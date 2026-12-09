# Agency OS — API Spec

- **Style:** REST + OpenAPI (Swagger via `@nestjs/swagger`). No GraphQL at launch.
- **Base:** `/api`. **Auth:** Bearer JWT (Keycloak) on every route except `GET /health` and the webhook receivers (which verify HMAC signatures instead). **Global guard:** `KeycloakGuard` on every route — a route with no `@Roles()` is deny-by-default.
- **Tenant scoping:** every client-owned route takes `:tenantId` in the path. The guard + `requireTenant()` prove access BEFORE any service call. A Client requesting another tenant's ID gets 403. There is no query-param / body-based tenant selection.
- **Errors:** 401 unknown/inactive/revoked token; 403 outside scope or wrong role; 404 never used to leak existence across tenants (cross-tenant IDs return 403, not 404 — a 404 would confirm the ID does not exist, a 403 confirms nothing).
- **Pagination:** cursor-based on list endpoints (exact shape set in Phase 5; never un-bounded lists).
- **Idempotency:** every mutating webhook + every money-affecting call carries an idempotency key. A replayed key is a no-op, never a double effect.

## 1. Routes (foundation — implemented as skeletons or schema)

| Method + path | Roles | Behaviour |
|---|---|---|
| `GET /health` | public | Liveness only. Never returns client data, connection states, or token info. |
| `POST /api/auth/break-glass` | SUPER_ADMIN | Create a break-glass grant (D-01). Enforces all 6 controls; self-approval impossible; scope = one integration OR one client; auto-expiry 24h. |
| `GET /api/tenants/:tenantId/leads` | SUPER_ADMIN, ADMIN, ACCOUNT_MANAGER | List leads for the tenant. Pre-tenant leads (tenantId NULL): Super Admin/Admin only. |
| `POST /api/tenants/:tenantId/business-units/:unitId/niche` | SUPER_ADMIN | Change niche (D-02). Requires a logged reason; historical rows KEEP the old niche label; KPI re-lock with logged reason; audit entry. |
| `GET /api/tenants/:tenantId/projects` | CLIENT (own only) | Milestone % only — never the internal task list. |
| `GET /api/tenants/:tenantId/tasks` | SUPER_ADMIN, ADMIN, ACCOUNT_MANAGER, TEAM (assigned) | Task list for the tenant. |
| `GET /api/tasks/:taskId/vendor-view` | VENDOR | Vendor-safe projection ONLY (F-172): allowlisted fields, no client name/PII/pricing/internal comments; approval outcome as "Approved / Changes requested" only; watermarked. Refused if no vendor-safe brief or access expired (due date + 7 days). |
| `GET /api/tenants/:tenantId/invoices` | SUPER_ADMIN, ADMIN, ACCOUNT_MANAGER, CLIENT (own; Billing contact only) | Invoices. Demo invoices carry DEMO- prefix. |
| `POST /api/webhooks/razorpay` | signature-verified (no JWT) | HMAC-SHA256 over the RAW body (raw-body parser, never pre-parsed JSON). Forged/unsigned → rejected, invoice stays UNPAID. Idempotency key = Razorpay payment id. |
| `GET /api/tenants/:tenantId/lifecycle` | SUPER_ADMIN, ADMIN (supervised), ACCOUNT_MANAGER (assigned) | Lifecycle page rows (M-01/02/03/05/07/10). Client/Team/Vendor: 403 on page AND every row (F-185). Every view audit-logged. |
| `GET /api/integrations` | SUPER_ADMIN | ONE Integrations section: 11 connection types, health, mapping table, webhook registry, audit log. |
| `POST /api/integrations/:id/connect` | SUPER_ADMIN | Connect a platform (vault credentials only). All integrations Super Admin only. |

Routes for Finance (dunning, reconciliation), Approvals, Tickets, Reports, and the Client Portal follow the same shape (tenant in path, roles declared, projections server-side) and are specified in Phase 5 as each module lands. No route is added without its roles + its isolation test.

## 2. Webhook receivers (one route per platform — F-147)

One receiver route per platform, each with its own dead-letter queue. One platform's malformed payload cannot block the others. Receivers verify signatures (Razorpay HMAC over raw body; Meta `X-Hub-Signature-256`; Google/LinkedIn per their docs) and never trust a payload that fails verification. A failed verification is logged + alerted, never silently dropped.

## 3. Realtime (chat/tickets, approvals)

WebSocket gateway in NestJS (`@nestjs/websockets`) + Postgres as source of truth; Novu inbox for notifications. No separate realtime service at launch. "Real-time" to the user means: webhooks where available + scheduled sync 15–60 min where not, with last-sync time shown on every number.

## 4. Versioning + deprecation

API versions are explicit in the path when a breaking change lands (`/api/v2/...`). Platform API versions are pinned per D-10 (PIN-TABLE.md) and re-pinned per release cycle, never quarterly. A pin that cannot cite its source + date is treated as unpinned and fails the Phase 5 entry check.
