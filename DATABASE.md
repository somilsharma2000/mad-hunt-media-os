# Agency OS — Database

- **Engine:** PostgreSQL 18 (pinned; 19.0 exists — do NOT chase it at build start, D-10). **ORM:** Prisma 7.10.1 stable (NOT 8 RC).
- **Schema:** `packages/db/prisma/schema.prisma` (68 models, counted 2026-12-09 via `grep -c '^model '` — recount before quoting; the count moves as models land). **Migrations:** 11 migration directories exist under `packages/db/prisma/migrations/` (first `20261208203000_foundation_core_rls`, latest `20261209050000_r26_craft_competitor_claims`, plus `migration_lock.toml`). Their existence in the repo is not proof they have been applied to, or proven against, a real PostgreSQL instance. **Status: `prisma validate` still NOT-RUN** — it was blocked in this sandbox (ECONNRESET on the engine download, 3 attempts — see FOUNDATION-GAPS.md G-1) and no later validate pass is recorded here, so do not claim the schema is Prisma-validated until that command actually runs and passes.
- **Money:** integer paise everywhere. Tax rounded to the nearest whole rupee per line (matches the research seed arithmetic — see `apps/api/src/finance/gst.ts`).

## 1. Tenant-isolation matrix (the rule that decides everything else)

| Table | tenant_id | Isolation rule |
|---|---|---|
| User | nullable (NULL = agency-wide role) | CLIENT/VENDOR always have tenantId; SUPER_ADMIN/ADMIN/AUDITOR NULL |
| Tenant | (is the tenant) | Super Admin only lists all; everyone else scoped |
| BusinessUnit | required | Per business unit: own niche/pipeline/KPI set |
| Lead | nullable (NULL until the lead becomes a client) | Pre-tenant leads visible to Super Admin/Admin only |
| Project, Task | required | Client sees milestone % only; Team sees assigned only |
| Invoice, DunningEvent, Contract | required | Client sees own invoices only; Billing contact invoices only |
| File, Approval | required | Vendor: explicit per-file opt-in only; approval binds to file version |
| Ticket | required | SLA per client timezone (F-143) |
| Connection | nullable (NULL = agency-level, e.g. Razorpay) | One mapping row per (platform, client) — the isolation argument |
| EncryptedToken | via Connection | Separate table, restricted access; ciphertext + nonce only |
| SyncRun | via Connection | Raw JSON stored, then normalised |
| Report, HealthSnapshot | required | Health score NEVER client-visible (D-03a) |
| AuditLog | nullable (NULL = agency-wide action) | Append-only; no role can edit/delete |
| BreakGlassGrant | via scopeId | Scope-limited to one integration OR one client |

**Rule (F-06):** every row that belongs to a client carries `tenant_id`. There is no query path that reads client-owned data without a tenant filter.

## 2. The three lines of defence (all three, not one)

1. **Guard (API):** `KeycloakGuard` installs the `TenantContext`; controllers call `requireTenant()` before any service call. A Client URL-guessing another client's ID gets 403.
2. **Service (API):** `withTenant()` wraps writes in a transaction and applies the tenant filter. Vendor/client projections are built server-side from allowlists.
3. **RLS (Postgres):** row-level security policies deny any row whose `tenant_id != current_setting('app.tenant_id')`. `withTenant()` sets it transaction-locally (`SET LOCAL`). Even a forgotten WHERE clause cannot leak across tenants at the DB layer.

## 3. RLS policies (created/extended by the migrations above; snippet below is the pattern, not proof of coverage on a live DB)

```sql
-- Run once per client-owned table (Project, Task, Invoice, File, Approval,
-- Ticket, Report, HealthSnapshot, DunningEvent, Contract, BusinessUnit,
-- Lead where tenant_id IS NOT NULL, Connection where tenant_id IS NOT NULL).
-- The app connects as the app role (never superuser). Super Admin access goes
-- through the SAME policies with app.tenant_id set to the requested tenant
-- (Super Admin still passes requireTenant, which permits all tenants) — there
-- is no policy bypass for any role. AuditLog is append-only: REVOKE UPDATE,
-- DELETE on audit_log from the app role.

ALTER TABLE "Project" ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON "Project"
  USING ("tenantId" = current_setting('app.tenant_id', true))
  WITH CHECK ("tenantId" = current_setting('app.tenant_id', true));
-- Repeat per table. Tables with nullable tenant_id (Lead, Connection) need a
-- second policy for the NULL (pre-tenant / agency-level) rows, visible only
-- when app.tenant_id is unset AND the caller is Super Admin — enforced in
-- the service layer, not by RLS alone (RLS cannot know the role).
```

**Honest limit:** RLS cannot know the caller's role — it only knows `app.tenant_id`. Role checks live in the guard + service. RLS is the safety net for a forgotten filter, not the authorisation model. A test must prove a query without the RLS setting returns zero client rows (BUILD-START-CHECKLIST §2).

## 4. Key models (decisions embedded in the schema)

- **User:** mirrors Keycloak users into the OS for RBAC + scope. Stores NO passwords, NO tokens. `keycloakId` unique.
- **Tenant + BusinessUnit:** one Company may hold two business units (PIPELINES-WORKFLOWS §3.1), each with its own niche/pipeline/KPI set. Reports are per business unit, never blended. One stated timezone per client for ALL date logic (F-143).
- **Task:** TWO-BRIEF rule (F-172) — `briefInternal` + `briefVendor`; Vendor renders ONLY `briefVendor`, required at assignment time.
- **Invoice:** `total = base + tax` asserted on every write (seed asserts it too). `razorpayPaymentId` set ONLY from a verified webhook. `webhookIdempotencyKey` unique — a replayed webhook is a no-op.
- **File:** `sharedWithVendor` default false; `vendorContentChecked` default false. `driveId` = per-client Shared Drive (D-07).
- **Approval:** binds to `fileVersion` at approval time, not the name (F-45).
- **Ticket:** SLA clock starts at creation, never resets on reassignment, pauses only while waiting on the client AND the client has been notified (D-06). No manual SLA reset — ever.
- **Connection:** one row per (platform, client, external account). Token expiry countdown; alerts at 14/7/3 days (D-03e).
- **EncryptedToken:** AES-256-GCM ciphertext + nonce. Key lives in the vault, NEVER in Git, NEVER in this table.
- **HealthSnapshot:** composite score ADVISORY-ONLY + EXPERIMENTAL (D-03a). `reportOpenRate` measures OPENS, not reading — label it as such. Ticket tone SUSPENDED (no measurement method exists).
- **AuditLog:** append-only. No update/delete method exists in the codebase on purpose.
- **BreakGlassGrant:** 24h auto-expiry per D-01 (canonical — see ADR-011 for the O-2 4h conflict). `expiresAt` is set from config (`BREAK_GLASS_MAX_HOURS`, default 24) and asserted in tests.
- **User.specialistType (D-12):** a specialist is a TEAM member with a type (SEO/DESIGNER/SHOOT/CONTENT/ADS/WEBSITE/BRANDING), not a new Role. One type per member.
- **PowerGrant (D-13):** one member × module × action × tenant (NULL tenant = all assigned clients, Super Admin only). `reason` required; `expiresAt` optional (enforced in code); revocation is a timestamp, never a delete. `@@unique` cannot stop NULL-tenant duplicates (Postgres NULL semantics) — the service refuses live duplicates in code.
- **PreviewSession (D-15):** Super Admin previewing as a member. `readOnly` always true; `expiresAt` 15-min default / 60-min max; `endedAt` on explicit end. Never targets SUPER_ADMIN/AUDITOR.
- **Handoff (D-16):** one owner, one deadline, one approval gate (`approvalId` unique). Stages DRAFT → IN_REVIEW → APPROVED → DELIVERED_TO_CLIENT (+ CHANGES_REQUESTED loop). `decidedById` must differ from owner and submitter.
- **Task.module + Task.priority (D-17/D-18):** `module` tags the owning specialist craft (NULL = no specialist dashboard); `priority` LOW/MEDIUM/HIGH/URGENT, default MEDIUM. Deadline is `dueDate`.
- **ClientAssignment + AssignmentEvent (D-18):** live member↔client rows (unassign sets `unassignedAt` + note, never deletes); events are the append-only assign/reassign/unassign history. REASSIGN/UNASSIGN without `handoverNote` cannot be created.
- **Thread + ThreadParticipant + ThreadMessage (D-19):** one thread per client/task/project, `tenantId` part of its identity. `externalMessageId` unique — a redelivered WhatsApp webhook is a no-op.
- **Notification + NotificationPreference (D-20):** 7 categories, per-recipient per-category per-channel preferences (`@@id` on all three). `dedupeKey` unique (category + subject + day) — a re-run never fires twice.
- **VaultDocument + VaultVersion + VaultAccess (D-21):** versions append-only (`@@unique` on document + version, currentVersion = N+1); access per member per document, revocation is a timestamp enforced on every read. No "signed" flag exists anywhere — e-sign state can only come from a provider callback.

## 5. Seed data (DEMO only)

`packages/db/prisma/seed-demo.ts` — runs ONLY when `DEMO_SEED_ENABLED=true`, never in production. Two DEMO tenants (Spice Route Kitchen, IronCore Fitness), DEMO- invoices with GST asserted (40,127 + 3,611 + 3,611 = 47,349; 100,637 + 18,115 = 118,752 — Verified by computation, PHASE-3B-FIXES §7.2). No users, no tokens, no credentials, no live connections. CI fails any real build with the flag on (`scripts/guard-demo.mjs`).

## 6. Backups

Daily `pg_dump` + WAL to S3 Mumbai, 30-day retention — the CURRENT design, which CANNOT meet RTO 4h / RPO 1h (D-05). Production backup (immutable off-site copy in a different region/account, separate DB host, timed restore on a second host) is a Phase 5 task, validated by the timed restore test before production.
