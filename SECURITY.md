# Agency OS — Security

- **Principle:** deny by default, defence in depth, audit everything. The #1 killer class is cross-client data leaks (F-06/F-130/F-131/F-172/F-185) — every control below exists to make that class structurally impossible, not just unlikely.
- **Labels:** Verified / Partial / Unverified as in README.md. DPDP/GST dates are NOT legal advice — Legal/CA re-verify before build and before any client data is onboarded.

## 1. Secrets (the first rule)

- **No secrets in the repo, ever.** `.gitignore` lists env files, keys, tokens first. If a secret is committed: rotate it, purge it from git history, record the incident in the audit log.
- Environment variables via Coolify secrets in production; `.env.example` holds PLACEHOLDERS only, each pointing at the vault.
- OAuth tokens stored ENCRYPTED (AES-256-GCM, per-client, per-platform); key in a Coolify secret, never in Git, never in the token table. Tokens are never logged. Refresh proactively, never on the request path.
- CI greps for live-key patterns (`AKIA...`, `ghp_...`, `sk_live_...`, `rzp_live_...`) on every push — a match fails the build.
- **No real credentials exist in this foundation.** The S3 adapter refuses without vault credentials; Razorpay has no keys; Keycloak dev passwords in `docker-compose.yml` are dev-only values, never reused in production.

## 2. Auth + sessions (D-09, F-121/F-122)

- Keycloak primary (spike-gated). JWKS verification in the API; no shared secret. Short-lived tokens + revocation list per F-122 — **revocation is NOT yet implemented (G-3)**; the guard call site exists and the spike must fill it before any real user logs in.
- Hardware MFA for Super Admin break-glass (D-01) and for Super Admin login (F-121: step-up auth for sensitive actions — role changes, integration disconnects, billing changes — is a Phase 5 item, not yet built).
- Session lifetimes set in the spike, recorded as a DECISIONS.md amendment.
- Better Auth is the pinned fallback, NOT installed. No second auth system runs alongside Keycloak.

## 3. Authorisation + tenant isolation (F-06/F-07)

- Four layers (ROLES-DEEP §0): role → client-scope → contact-type → row-level (RLS). A permission is the AND of all four.
- Guard (role + scope) → controller (`requireTenant`) → service (tenant filter + server-side projections) → RLS (`app.tenant_id`).
- Client role can NEVER query without `client_id = own id`. Super Admin is the ONLY role that can change roles / see cross-client data. Every role change is audit-logged.
- Vendor: server-side projection from an allowlist only (F-172). Client name/PII/pricing are absent from the response schema, not filtered in the UI.
- Lifecycle page: hidden entirely from Client/Team/Vendor at the API layer (403 per row), not just by hiding the nav entry (F-185).
- The demo role switcher NEVER ships (F-125/F-173). CI enforces it behaviourally (`scripts/guard-switcher.mjs`).

## 4. Audit (ROLES-DEEP §1.3)

- Append-only `audit_log`. NO role, including Super Admin, can edit or delete an entry in the application. There is no update/delete method in the codebase — if one is ever added, Guardian review must approve it in writing first.
- Logged: every Super Admin action, every role change, every break-glass grant + action (with grant ID), every Lifecycle page view, every integration connect/disconnect, every niche change, every hard-block decision, every demo role switch (prototype only).

## 5. Webhooks + money (F-57/F-141)

- Razorpay: HMAC-SHA256 over the RAW body (raw-body parser on the webhook route, never pre-parsed JSON). Forged/unsigned → rejected; invoice stays UNPAID. Idempotency key = payment id; replayed webhooks are no-ops. Money truth is the webhook, never the browser callback.
- UPI AutoPay: mandates >₹15,000 need re-auth (F-141); pre-debit notice ≥24h logged.
- One webhook receiver route per platform, each with its own dead-letter queue (F-147).

## 6. Data protection (DPDP — Legal confirms, not this file)

- DPDP breach-notification clock has a named owner (F-137 — owner to be named at Phase 5 entry; the clock itself is a Phase 5 build item).
- Per-client Shared Drive + per-client calendar (D-07) are the isolation units for files/events. Permission changes on a client Shared Drive alert Super Admin + assigned Admin (F-119). Weekly permission audit lists every external grantee per client drive.
- Offboarding revocation per token type (F-181 — open) + retention schedule per data class. Archive is not deletion: retention schedule governs it.
- India data residency where possible (S3 ap-south-1 Mumbai; VPS Mumbai).

## 7. Break-glass (D-01 — canonical; see ADR-011)

- ONE named holder (the Deputy Admin), designated in writing in advance. If no deputy is named, break-glass DOES NOT EXIST.
- Hardware MFA + second approver (different named person; self-approval impossible in code) + scope one named thing + 24h auto-expiry + immutable audit + instant alert + 72h post-use review. Two uses in 90 days trigger a mandatory roles review.
- Can NEVER: change roles, create a user, change billing/retainer/GST, hard-delete, edit a sent invoice, publish unapproved, send an unlabelled report.
- **Conflict:** the earlier O-2 record says 4h max + 48h review. D-01 (24h + 72h) governs. The 4h value needs a written reconciliation — see ADR-011. Code reads `BREAK_GLASS_MAX_HOURS` from config (default 24) and the test suite asserts it equals 24.

## 8. What this file does NOT cover (open security items)

- E-signature provider (M-32 — not decided).
- DPO requirement / SDF status (DECISIONS.md §12 — Legal confirms before build).
- Exact session lifetimes, on-call minutes-to-respond (spike decisions, recorded as amendments).
- Penetration test — a Phase 7 item, before real-client onboarding.
