// R27-C: craft persistence boundary. The generated Prisma client in this
// tree predates the R26-B models (no keywordSet/competitor/claim
// delegates — verified by grep of the generated client), so production
// delegates are accessed structurally and ABSENCE FAILS CLOSED with a
// named 503 (PRISMA_CLIENT_STALE), never an in-memory fallback. Kinds
// with no schema model at all (design/branding/KPI binding) fail closed
// SCHEMA_PENDING. Tests inject a fake repository; no test touches a DB.
// Every query carries tenantId; updates are version-OCC (updateMany).
// R37-B (R36-D F-D5): every mutation appends its audit entry in the
// SAME scoped tx (AuditService.logInTx -> appendAuditChain), so a
// craft/competitor/claim write — including claim approve/reject and
// hard deletes — commits with its audit row or not at all. Previously
// this whole surface had ZERO audit appends. Audit detail carries
// field NAMES + status only, never values (claim text / internal
// notes stay out of the log; before/after are stored as hashes only).
// No request context => logInTx throws => mutation rolls back
// (fail-closed: an unaudited mutation must not commit).
import type { Prisma } from "@agency-os/db";
import { AuditService } from "../audit/audit.service";
import { conflict, unavailable } from "../domain/errors";
import { withScopedTx } from "../tenancy/tenant.prisma";

export type CraftRow = Record<string, unknown> & {
  id: string; tenantId: string; version?: number;
};

/** Repository kinds: craft kinds plus competitor/claim/KPI collections. */
export const REPO_DELEGATES: Record<string, string | null> = {
  "keyword-sets": "keywordSet",
  "design-assets": null, // SCHEMA_PENDING: no DesignAsset model
  "calendar-items": "contentCalendarItem",
  "podcast-episodes": "podcastEpisode",
  "shoots": "shoot",
  "ad-campaigns": "adCampaign",
  "page-tasks": "websitePageTask",
  "brand-assets": null, // SCHEMA_PENDING: no BrandAsset model
  "whatsapp-template-slots": "whatsAppTemplateSlot",
  "competitors": "competitor",
  "competitor-observations": "competitorObservation",
  "claims": "claim",
  "kpi-template-bindings": null, // SCHEMA_PENDING: no applied-template model
};
/** Models without version/updatedAt columns (schema-verified). */
const NO_VERSION = new Set(["competitor-observations"]);

export interface CraftRepository {
  list(kind: string, tenantId: string, limit: number, offset: number): Promise<CraftRow[]>;
  get(kind: string, tenantId: string, id: string): Promise<CraftRow | null>;
  create(kind: string, row: CraftRow): Promise<CraftRow>;
  /** OCC update: succeeds only if stored version == expectedVersion. */
  update(kind: string, tenantId: string, id: string,
    patch: Record<string, unknown>, expectedVersion: number): Promise<CraftRow>;
  remove(kind: string, tenantId: string, id: string): Promise<void>;
}

interface Delegate {
  findMany(args: unknown): Promise<CraftRow[]>;
  findFirst(args: unknown): Promise<CraftRow | null>;
  create(args: unknown): Promise<CraftRow>;
  updateMany(args: unknown): Promise<{ count: number }>;
  deleteMany(args: unknown): Promise<{ count: number }>;
}

/** Claim lifecycle transitions get first-class audit actions (the
 *  client-facing approval is the sharp edge, R36-D F-D5); every other
 *  craft mutation is craft.<kind>.<op> with status in detail. */
function auditAction(kind: string, op: "create" | "update" | "delete",
  statusTo: unknown): string {
  if (kind === "claims" && op === "update") {
    if (statusTo === "APPROVED") return "claim.approve";
    if (statusTo === "REJECTED") return "claim.reject";
    if (statusTo === "PENDING_REVIEW") return "claim.submit";
  }
  return `craft.${kind}.${op}`;
}

export class PrismaCraftRepository implements CraftRepository {
  constructor(
    private readonly audit: Pick<AuditService, "logInTx"> = new AuditService(),
  ) {}

  private async delegate<T>(kind: string, tenantId: string,
    fn: (d: Delegate, tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    const name = REPO_DELEGATES[kind];
    if (name === undefined) throw unavailable(`Unknown craft collection ${kind}`, "SCHEMA_PENDING");
    if (name === null)
      throw unavailable(
        `${kind} has no database model yet (schema pending) — refusing to fake persistence`,
        "SCHEMA_PENDING",
      );
    return withScopedTx(tenantId, async (tx) => {
      const d = (tx as unknown as Record<string, Delegate | undefined>)[name];
      if (!d || typeof d.findMany !== "function")
        throw unavailable(
          "Prisma client is stale for R26 craft models (delegate absent) — regenerate the client; refusing to fake persistence",
          "PRISMA_CLIENT_STALE",
        );
      return fn(d, tx);
    });
  }

  list(kind: string, tenantId: string, limit: number, offset: number): Promise<CraftRow[]> {
    return this.delegate(kind, tenantId, (d) => d.findMany({
      where: { tenantId }, orderBy: { createdAt: "desc" }, take: limit, skip: offset,
    }));
  }
  get(kind: string, tenantId: string, id: string): Promise<CraftRow | null> {
    return this.delegate(kind, tenantId, (d) => d.findFirst({ where: { id, tenantId } }));
  }
  async create(kind: string, row: CraftRow): Promise<CraftRow> {
    const data = { ...row };
    if (NO_VERSION.has(kind)) { delete data.version; delete data.updatedAt; }
    try {
      return await this.delegate(kind, row.tenantId, async (d, tx) => {
        const created = await d.create({ data });
        await this.audit.logInTx(tx, auditAction(kind, "create", created.status), {
          tenantId: row.tenantId, targetType: kind, targetId: created.id,
          detail: { fields: Object.keys(data).sort(),
            status: typeof created.status === "string" ? created.status : null },
          after: created,
        });
        return created;
      });
    } catch (e) {
      if ((e as { code?: string })?.code === "P2002")
        throw conflict("A record with this unique key already exists for this client", "UNIQUE");
      throw e;
    }
  }
  async update(kind: string, tenantId: string, id: string,
    patch: Record<string, unknown>, expectedVersion: number): Promise<CraftRow> {
    return this.delegate(kind, tenantId, async (d, tx) => {
      const before = await d.findFirst({ where: { id, tenantId } });
      const data = NO_VERSION.has(kind)
        ? { ...patch }
        : { ...patch, version: expectedVersion + 1, updatedAt: new Date() };
      const where = NO_VERSION.has(kind)
        ? { id, tenantId }
        : { id, tenantId, version: expectedVersion };
      const res = await d.updateMany({ where, data });
      if (res.count === 0)
        throw conflict("Record changed since it was read (stale version) — reload and retry", "VERSION");
      const row = await d.findFirst({ where: { id, tenantId } });
      if (!row) throw conflict("Record changed since it was read — reload and retry", "VERSION");
      await this.audit.logInTx(tx, auditAction(kind, "update", patch.status), {
        tenantId, targetType: kind, targetId: id,
        detail: { fields: Object.keys(patch).sort(),
          statusFrom: typeof before?.status === "string" ? before.status : null,
          statusTo: typeof row.status === "string" ? row.status : null },
        before: before ?? undefined, after: row,
      });
      return row;
    });
  }
  async remove(kind: string, tenantId: string, id: string): Promise<void> {
    await this.delegate(kind, tenantId, async (d, tx) => {
      const before = await d.findFirst({ where: { id, tenantId } });
      const res = await d.deleteMany({ where: { id, tenantId } });
      // No row deleted = no mutation = nothing to audit. A deleted row
      // is audited with its pre-delete hash (hard deletes of claims /
      // competitors must leave evidence the row existed).
      if (res.count > 0) {
        await this.audit.logInTx(tx, auditAction(kind, "delete", undefined), {
          tenantId, targetType: kind, targetId: id,
          detail: { status: typeof before?.status === "string" ? before.status : null },
          before: before ?? undefined,
        });
      }
    });
  }
}
