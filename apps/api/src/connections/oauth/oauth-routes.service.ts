// R33-D OAuth start/callback route service (Super Admin only).
// Thin HTTP-facing layer over OAuthFlowService (R32-B): loads the slot
// from the DB (never trusts request tenant/type/account), refuses
// frozen clients, audit-logs start, and — only after flow.complete()
// returns a provider-verified outcome — persists encrypted token +
// CONNECTED + verification proof + audit in ONE tenant-pinned tx.
//
// Production wiring uses stub adapters, so callback always ends
// NOT_CONNECTED (state burned, nothing stored): CONNECTED stays
// unreachable until a real verified adapter is registered. Start is
// likewise disabled-with-reason until provider app config + redirect
// allowlist + token-encryption vault are configured (flow service
// throws the precise reason before any state row is created).
import {
  conflict, forbidden, notFoundOpaque, validation,
} from "../../domain/errors";
import type {
  ConnectionRow, ConnectionsRepository,
} from "../connections-repository";
import {
  toView, type ConnectionView, type ConnectionsActor,
} from "../connections.service";
import type { OAuthFlowService, OAuthSlotRef } from "./oauth.service";

// Mirror connections.service FROZEN_TENANT_STATUSES (offboarding sweep
// disconnects + deletes tokens; OAuth must not resurrect them).
const FROZEN_TENANT_STATUSES = new Set(["OFFBOARDING", "ARCHIVED", "CHURNED"]);

type Body = Record<string, unknown>;

function bodyObject(input: unknown): Body {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw validation("request body must be a JSON object", "DTO");
  return input as Body;
}

function rejectUnknown(body: Body, allowed: readonly string[]): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key))
      throw validation(`unknown field "${key}"`, "DTO");
  }
}

const slotRef = (row: ConnectionRow): OAuthSlotRef => ({
  id: row.id, tenantId: row.tenantId, type: row.type,
  externalAccountId: row.externalAccountId,
});

export class OAuthRoutesService {
  constructor(
    private readonly repo: ConnectionsRepository,
    private readonly flow: OAuthFlowService,
  ) {}

  private assertSa(actor: ConnectionsActor): void {
    if (!actor?.id?.trim()) throw forbidden("No actor identity.", "AUTHZ");
    if (actor.isActive === false) throw forbidden("Inactive/offboarded user.", "AUTHZ");
    if (actor.isPreview)
      throw forbidden("Connections are Super Admin-only and unavailable in preview.", "AUTHZ");
    if (actor.role !== "SUPER_ADMIN")
      throw forbidden("Connections are Super Admin-only.", "AUTHZ");
  }

  private async loadSlot(id: string): Promise<ConnectionRow> {
    if (typeof id !== "string" || !id.trim() || id.length > 128)
      throw notFoundOpaque();
    const row = await this.repo.run(async (tx) => {
      const found = await tx.findById(id);
      if (!found) return null;
      if (found.tenantId !== null) {
        const tenant = await tx.findTenant(found.tenantId);
        if (!tenant) throw notFoundOpaque();
        if (FROZEN_TENANT_STATUSES.has(tenant.status))
          throw conflict(
            "client is offboarding/archived/churned; connections are frozen for this client",
            "CONNECTION_TENANT_FROZEN",
          );
      }
      return found;
    });
    if (!row) throw notFoundOpaque();
    return row;
  }

  /** POST :id/oauth/start — returns authorization URL or the precise
   *  NOT_CONNECTED disabled reason; status is never CONNECTED here. */
  async start(actor: ConnectionsActor, id: string, input: unknown): Promise<{
    status: "NOT_CONNECTED"; authorizationUrl: string; expiresAt: string;
  }> {
    this.assertSa(actor);
    const body = bodyObject(input);
    rejectUnknown(body, ["redirectUri", "scopes", "reconnect"]);
    if (body.reconnect !== undefined && typeof body.reconnect !== "boolean")
      throw validation("reconnect must be a boolean", "DTO");
    if (body.scopes !== undefined
      && (!Array.isArray(body.scopes) || body.scopes.length > 50
        || body.scopes.some((s) => typeof s !== "string")))
      throw validation("scopes must be an array of at most 50 strings", "DTO");
    const row = await this.loadSlot(id);
    const out = await this.flow.start(actor, slotRef(row), {
      redirectUri: body.redirectUri,
      scopes: body.scopes as string[] | undefined,
      reconnect: body.reconnect as boolean | undefined,
    });
    await this.repo.run((tx) => tx.appendAudit(out.audit.action, {
      tenantId: row.tenantId, targetType: "Connection", targetId: row.id,
      detail: out.audit.detail,
    }));
    return {
      status: out.status,
      authorizationUrl: out.authorizationUrl,
      expiresAt: out.expiresAt,
    };
  }

  /** POST :id/oauth/callback — SA session required (controller guard +
   *  assertSa + flow binding to the starting SA). Code/state arrive in
   *  the POST body from the SA section, never in a logged URL. With
   *  stub adapters this always throws NOT_CONNECTED after burning the
   *  state; the persistence below is reachable only via a verified
   *  adapter outcome. */
  async callback(actor: ConnectionsActor, id: string, input: unknown): Promise<{
    status: "CONNECTED"; slot: ConnectionView;
  }> {
    this.assertSa(actor);
    const body = bodyObject(input);
    rejectUnknown(body, ["code", "state", "providerError"]);
    const row = await this.loadSlot(id);
    const out = await this.flow.complete(actor, slotRef(row), {
      code: body.code, state: body.state, providerError: body.providerError,
    });
    // Verified outcome only. Persist atomically, tenant-pinned, and
    // re-check the slot did not move under us during provider exchange.
    const slot = await this.repo.run(async (tx) => {
      await tx.lock(`connection:${row.id}`);
      const current = await tx.findById(row.id);
      if (!current || current.tenantId !== row.tenantId
        || current.type !== row.type
        || current.externalAccountId !== row.externalAccountId)
        throw conflict(
          "slot changed during OAuth verification; token was NOT stored",
          "OAUTH_SLOT_CHANGED",
        );
      if (current.tenantId !== null) {
        const tenant = await tx.findTenant(current.tenantId);
        if (!tenant || FROZEN_TENANT_STATUSES.has(tenant.status))
          throw conflict(
            "client is offboarding/archived/churned; token was NOT stored",
            "CONNECTION_TENANT_FROZEN",
          );
      }
      await tx.upsertToken(
        current.id, current.tenantId,
        out.encryptedToken.ciphertext, out.encryptedToken.nonce,
        out.tokenExpiresAt, 1,
      );
      const updated = await tx.updateSlot(current.id, current.tenantId, {
        state: "CONNECTED",
        connectedById: actor.id,
        providerVerifiedAt: new Date(),
        verifiedExternalAccountId: current.externalAccountId,
        grantedScopes: out.grantedScopes,
        tokenExpiresAt: out.tokenExpiresAt,
        lastError: null,
      });
      if (!updated) throw conflict("slot changed concurrently; retry", "VERSION_CONFLICT");
      await tx.appendAudit(out.audit.action, {
        tenantId: current.tenantId, targetType: "Connection",
        targetId: current.id, detail: out.audit.detail,
        before: { state: current.state, version: current.version },
        after: { state: updated.state, version: updated.version },
      });
      return toView({ ...updated, hasCredential: true });
    });
    return { status: "CONNECTED", slot };
  }
}
