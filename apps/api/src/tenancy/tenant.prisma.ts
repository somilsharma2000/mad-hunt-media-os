// apps/api/src/tenancy/tenant.prisma.ts
// Tenant-scoped Prisma client: the second line of defence (DATABASE.md §3).
// RLS (transaction-local GUCs set here) is the third line; the guard +
// policy.ts + this module are the first lines. A developer who bypasses this
// module must justify it in review — the isolation suite will catch it first.
//
// RLS contract (migration SQL): policies read app.tenant_id / app.user_id /
// app.role / app.agency_wide. Unset/invalid GUCs deny by default. The app
// must connect as the non-owner, NOBYPASSRLS agency_app role; a superuser /
// BYPASSRLS service role bypasses RLS entirely (documented caveat).
import { PrismaClient } from "@agency-os/db";
import type { Prisma } from "@agency-os/db";
import { PrismaPg } from "@prisma/adapter-pg";
// @ts-expect-error pg ships no types and @types/pg is not a direct dependency (structural typing below)
import pg from "pg";
import { assertTenantAccess, getTenantContext, hasTenantContext } from "./tenant-context";

// Prisma 7 requires a driver adapter (Run16 B2; @prisma/adapter-pg 7.10.1
// Apache-2.0 + pg MIT, matching @prisma/client 7.10.1). Construction is
// LAZY: importing this module (Nest boot, unit tests) must not require a
// database — readiness reports not_configured and the first real query
// fails closed with a named error instead of crashing at import time.
// Role law: DATABASE_URL must be a dedicated LOGIN role that is a member
// of agency_app ONLY (agency_app itself is NOLOGIN NOBYPASSRLS); the pool
// additionally pins `role=agency_app` per session so the effective role
// is agency_app even if the login role were over-granted, and a
// superuser/owner login name is refused outright. DIRECT_URL (migrations,
// owner) is never read here.
let client: PrismaClient | null = null;

// R43-B: the pg pool is created explicitly (instead of letting the
// Prisma adapter build an unreachable one from a config object) so the
// DbPoolSaturation alert source can read pool.waitingCount from the
// SAME pool Prisma queries through. `pg` is a direct dependency but
// ships no types and @types/pg is not a direct dependency, so the
// constructor is typed structurally here — only the two fields this
// module sets/reads are declared.
interface PgPoolLike { readonly waitingCount: number }
const Pool = (pg as { Pool: new (config: { connectionString: string; options: string }) => PgPoolLike }).Pool;
let pool: PgPoolLike | null = null;

/** Clients waiting for a DB connection on the Prisma pool, or null
 *  when no pool exists yet in this process (DATABASE_URL unset or no
 *  query has run): null = NOT_CONNECTED for DbPoolSaturation, never a
 *  fabricated unsaturated 0. Reading this never creates a pool. */
export function dbPoolWaitingCount(): number | null {
  return pool ? pool.waitingCount : null;
}

function createClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error(
      "DATABASE_NOT_CONFIGURED — DATABASE_URL is unset; refusing to query. " +
      "Set it to the agency_app-member login role (never the owner/superuser).",
    );
  }
  let username = "";
  try { username = decodeURIComponent(new URL(connectionString).username); } catch { /* pg parses below */ }
  if (username === "postgres" || username === "agency_app") {
    throw new Error(
      `DATABASE_ROLE_FORBIDDEN — DATABASE_URL login "${username}" is not allowed: ` +
      "use a dedicated login role that is a member of agency_app only " +
      "(agency_app is NOLOGIN; postgres/owner bypasses RLS).",
    );
  }
  const createdPool = new Pool({ connectionString, options: "-c role=agency_app" });
  const created = new PrismaClient({
    adapter: new PrismaPg(createdPool as never),
  });
  pool = createdPool;
  return created;
}

export function getPrismaClient(): PrismaClient {
  client ??= createClient();
  return client;
}

/** Raw client handle — INTERNAL to this module's scoped wrappers (and
 *  the table-free health SELECT 1). Services must NEVER query through it
 *  directly: raw calls run with no RLS GUCs and fail closed (deny/dead)
 *  under agency_app. Use withTenant / withAgencyScope / withActorScope /
 *  withScopedTx / withSystemScope so every query carries its scope.
 *  Typed as the generated
 *  PrismaClient (Run16 Loop2 W4: the transitional untyped Prisma.TransactionClient/prisma
 *  boundary is gone; scoped callbacks receive Prisma.TransactionClient).
 *  Every property access resolves the lazy singleton, so `prisma.user...`
 *  behaves as before once DATABASE_URL is set, and throws the named
 *  error above if not. */
// Test doubles (run13/run16-auth specs) install fake delegates by
// assigning onto `prisma`; overrides are honoured ONLY under
// NODE_ENV=test so production code can never swap the client out.
const testOverrides = new Map<string | symbol, unknown>();
const overridesAllowed = () => process.env.NODE_ENV === "test";

export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    if (prop === "then") return undefined;
    if (overridesAllowed() && testOverrides.has(prop)) return testOverrides.get(prop);
    // Fake-DB fixtures install partial delegates and rely on omitted
    // delegates being undefined (old stub semantics); never fall through
    // to a real client once a fixture is installed.
    if (overridesAllowed() && testOverrides.size > 0) return undefined;
    const real = getPrismaClient() as unknown as Record<string | symbol, unknown>;
    const value = real[prop];
    return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(real) : value;
  },
  set(_target, prop, value) {
    if (!overridesAllowed()) throw new Error("DENIED — prisma client is not assignable outside tests.");
    testOverrides.set(prop, value);
    return true;
  },
  deleteProperty(_target, prop) {
    if (!overridesAllowed()) throw new Error("DENIED — prisma client is not assignable outside tests.");
    testOverrides.delete(prop);
    return true;
  },
  ownKeys() { return [...testOverrides.keys()]; },
  getOwnPropertyDescriptor(_target, prop) {
    return testOverrides.has(prop)
      ? { enumerable: true, configurable: true, value: testOverrides.get(prop) }
      : undefined;
  },
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function setGucs(tx: Prisma.TransactionClient, gucs: Record<string, string>): Promise<void> {
  for (const [key, value] of Object.entries(gucs)) {
    // Parameterized set_config — values are never interpolated into SQL.
    await tx.$executeRawUnsafe("SELECT set_config($1, $2, true)", key, value);
  }
}

/** Run a callback in a transaction scoped to ONE tenant. Even agency-wide
 *  roles get agency_wide=false here, so RLS still confines the query. */
export async function withTenant<T>(tenantId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  assertTenantAccess(tenantId);
  // Production tenant ids are UUIDs (app_tenant_id() returns NULL for
  // anything else, so a non-UUID scope would deny at the DB anyway).
  // Fake-DB unit fixtures use slug ids ("tenant-a") with a fake
  // $transaction, so the shape check is skipped only under NODE_ENV=test.
  if (!UUID_RE.test(tenantId) && process.env.NODE_ENV !== "test") {
    throw new Error("DENIED — tenant id is not a valid UUID. Refusing to set RLS context.");
  }
  const ctx = getTenantContext();
  return prisma.$transaction(async (tx) => {
    await setGucs(tx, {
      "app.tenant_id": tenantId,
      "app.user_id": ctx.userId,
      "app.role": ctx.role,
      "app.agency_wide": "false", "app.auth_keycloak_id": "", "app.webhook": "", "app.webhook_invoice_id": "",
    });
    return fn(tx);
  });
}

/** Agency-wide transaction: SUPER_ADMIN / ADMIN / AUDITOR only. RLS policies
 *  still apply role carve-outs (Admin zero money, Auditor read-only is an
 *  app-policy rule; finance tables deny ADMIN at the DB layer too). */
export async function withAgencyScope<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  const ctx = getTenantContext();
  return withAgencyScopeAs({ userId: ctx.userId, role: ctx.role }, fn);
}

/** Agency scope for an explicitly named actor, before a TenantContext is
 *  installed. Guard-only use: preview-session installation must load the
 *  session + target rows as the authenticated Super Admin. The role check
 *  is identical to withAgencyScope — this never widens who may use it. */
export async function withAgencyScopeAs<T>(
  actor: { userId: string; role: string },
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  if (!actor.userId?.trim()) throw new Error("DENIED — no actor identity.");
  if (actor.role !== "SUPER_ADMIN" && actor.role !== "ADMIN" && actor.role !== "AUDITOR") {
    throw new Error("DENIED — agency-wide scope is Super Admin / Admin / Auditor only.");
  }
  return prisma.$transaction(async (tx) => {
    await setGucs(tx, {
      "app.tenant_id": "",
      "app.user_id": actor.userId,
      "app.role": actor.role,
      "app.agency_wide": "true", "app.auth_keycloak_id": "", "app.webhook": "", "app.webhook_invoice_id": "",
    });
    return fn(tx);
  });
}

/** The one scope choice every request-path service should make:
 *   - SUPER_ADMIN / ADMIN / AUDITOR -> agency scope (RLS role carve-outs
 *     still apply: Admin zero money/vault, Auditor read-only at DB layer);
 *   - everyone else with a named tenant -> that tenant's scope (access
 *     asserted first; VENDOR never passes tenant scope);
 *   - everyone else without a tenant -> actor self scope (own rows only:
 *     preferences, own grants/assignments/notifications).
 *  Passing a tenantId the caller cannot access denies, never widens. */
export async function withScopedTx<T>(
  tenantId: string | null | undefined,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const ctx = getTenantContext();
  if (ctx.role === "SUPER_ADMIN" || ctx.role === "ADMIN" || ctx.role === "AUDITOR") {
    return withAgencyScope(fn);
  }
  if (tenantId) return withTenant(tenantId, fn);
  return withActorScope({ userId: ctx.userId, role: ctx.role }, fn);
}

/** System scope: cron / verified-webhook-internal work with NO request
 *  actor (notification engine, WhatsApp mapping lookup after the channel
 *  adapter accepts). Sets agency-wide SUPER_ADMIN GUCs with an empty user
 *  id, because the engine must read across tenants (invoices, connections
 *  are SA-only at the DB layer) and there is no human actor to name.
 *  NEVER call this from a request handler: it refuses while a tenant
 *  context is installed, so a logged-in caller can never borrow it. */
export async function withSystemScope<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  if (hasTenantContext()) {
    throw new Error("DENIED — system scope is cron/webhook-internal only, never request-path.");
  }
  return prisma.$transaction(async (tx) => {
    await setGucs(tx, {
      "app.tenant_id": "", "app.user_id": "", "app.role": "SUPER_ADMIN",
      "app.agency_wide": "true", "app.auth_keycloak_id": "", "app.webhook": "", "app.webhook_invoice_id": "",
    });
    return fn(tx);
  });
}

/** Resolve the tenant from the URL, then prove the caller may access it —
 *  BEFORE any service call. */
export function requireTenant(tenantIdFromUrl: string): string {
  const ctx = getTenantContext();
  if (ctx.role === "CLIENT" && ctx.tenantId !== tenantIdFromUrl) {
    throw new Error("DENIED — clients may only access their own tenant.");
  }
  assertTenantAccess(tenantIdFromUrl);
  return tenantIdFromUrl;
}

/** Auth bootstrap scope: BEFORE a TenantContext exists, the guard must load
 *  exactly one User row by its Keycloak subject. Sets ONLY
 *  app.auth_keycloak_id (agency_wide=false, no tenant/user/role), matching
 *  the narrow "User_auth_bootstrap" RLS policy (SELECT where
 *  keycloakId = GUC). Never use this for anything except that lookup. */
export async function withAuthBootstrap<T>(keycloakId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  if (!keycloakId?.trim() || keycloakId.length > 512) throw new Error("DENIED — no auth subject.");
  return prisma.$transaction(async (tx) => {
    await setGucs(tx, {
      "app.tenant_id": "", "app.user_id": "", "app.role": "",
      "app.agency_wide": "false", "app.auth_keycloak_id": keycloakId, "app.webhook": "", "app.webhook_invoice_id": "",
    });
    return fn(tx);
  });
}

/** Actor self scope: after the user row is loaded but before scope is
 *  resolved, the guard reads ONLY that user's own revocation/assignment/
 *  grant rows. Sets app.user_id + app.role, agency_wide=false, no tenant —
 *  matching the self-SELECT RLS policies. This is what stops RLS denying
 *  auth itself without handing the guard agency-wide access. */
export async function withActorScope<T>(
  actor: { userId: string; role: string },
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  if (!actor.userId?.trim() || !actor.role?.trim()) throw new Error("DENIED — no actor identity.");
  // Role GUC must be a known role: RLS policies branch on it, so an
  // arbitrary string must never reach set_config.
  if (!["SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT", "VENDOR", "AUDITOR"].includes(actor.role)) {
    throw new Error("DENIED — unknown actor role.");
  }
  return prisma.$transaction(async (tx) => {
    await setGucs(tx, {
      "app.tenant_id": "", "app.user_id": actor.userId, "app.role": actor.role,
      "app.agency_wide": "false", "app.auth_keycloak_id": "", "app.webhook": "", "app.webhook_invoice_id": "",
    });
    return fn(tx);
  });
}

/** Webhook scope: ONLY after HMAC signature verification in the Razorpay
 *  receiver. Sets app.webhook='razorpay' (no tenant/user/agency-wide),
 *  matching narrow Invoice SELECT/UPDATE webhook policies. The handler must
 *  still match amount/currency/invoice/status in code before settling. */
export async function withWebhookScope<T>(invoiceId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await setGucs(tx, {
      "app.tenant_id": "", "app.user_id": "", "app.role": "",
      "app.agency_wide": "false", "app.auth_keycloak_id": "", "app.webhook": "razorpay",
      // Run15 RLS: webhook is bound to exactly one invoice; empty = matches none (fail closed).
      "app.webhook_invoice_id": invoiceId?.trim() ?? "",
    });
    return fn(tx);
  });
}
