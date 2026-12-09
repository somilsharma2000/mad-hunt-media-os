// R27-C: craft CRUD + competitor + claims-gate + niche-KPI service.
// Authz/validation/gates live HERE (not only in the controller) so every
// caller gets the same law. Persistence is the CraftRepository boundary:
// production = scoped Prisma (fails closed while the client is stale /
// schema pending), tests = fake DB. Nothing here invents data.
import { randomUUID } from "node:crypto";
import { conflict, forbidden, notFoundOpaque, validation } from "../domain/errors";
import {
  assertCanWriteBudget, assertCraftRead, assertCraftScope, assertCraftWrite,
  assertStaffRead, assertStaffWrite, canSeeBudget, type CraftActor,
} from "./craft-authz";
import {
  CLIENT_VISIBLE_CRAFT_STATUSES, CRAFT_STATUSES, CRAFT_TRANSITIONS,
  findCraftKind, type CraftKindSpec,
} from "./craft-kinds";
import type { CraftRepository, CraftRow } from "./craft-repository";
import { CLAIM_TYPES, claimGateProblems, effectiveClaimStatus, type ClaimType } from "./claims";
import {
  COMPETITOR_SOURCES, competitorObservationProblems, projectCompetitorForClient,
} from "./competitor";
import { identifiableDataProblems } from "./identifiable-data";
import {
  NICHE_KPI_TEMPLATES, kpiReportSetProblems, type KpiEntry, type KpiNiche,
} from "./niche-kpi";

export type { CraftActor };
type Body = Record<string, unknown>;

const now = () => new Date();
function serialize(row: CraftRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row))
    out[k] = v instanceof Date ? v.toISOString() : v;
  return out;
}
function assertCleanPayload(body: Body): void {
  const problems = identifiableDataProblems(body);
  if (problems.length) throw validation(problems.join("; "), "IDENTIFIABLE_DATA");
}
function pageParams(limit?: number, offset?: number): { limit: number; offset: number } {
  const l = Number.isFinite(limit) ? Math.trunc(limit as number) : 50;
  const o = Number.isFinite(offset) ? Math.trunc(offset as number) : 0;
  if (l < 1 || o < 0) throw validation("limit must be >= 1 and offset >= 0", "DTO");
  return { limit: Math.min(l, 100), offset: o };
}

/** R34-E UI-caller pagination contract: fetch limit+1, report honest
 *  hasMore/nextOffset so a web caller never guesses from page size.
 *  CLIENT visibility filtering still runs after the fetch, so a client
 *  page can under-fill; nextOffset advances by RAW rows consumed, so
 *  paging still terminates and never re-reads or skips a raw row. */
function pageWindow<T>(rows: T[], limit: number, offset: number) {
  const hasMore = rows.length > limit;
  return {
    page: hasMore ? rows.slice(0, limit) : rows,
    hasMore, nextOffset: hasMore ? offset + limit : null,
  };
}

/** Validate + coerce declared fields; unknown fields are a 400. */
function coerceFields(spec: CraftKindSpec, body: Body, partial: boolean): Body {
  const allowed = new Set([...Object.keys(spec.fields), "status", "ownerId", "expectedVersion"]);
  for (const k of Object.keys(body))
    if (!allowed.has(k)) throw validation(`unknown field: ${k}`, "DTO");
  const out: Body = {};
  for (const [name, f] of Object.entries(spec.fields)) {
    const v = body[name];
    if (v === undefined) {
      if (f.required && !partial) throw validation(`${name} is required`, "DTO");
      continue;
    }
    if (v === null) {
      if (f.required) throw validation(`${name} is required`, "DTO");
      out[name] = null; continue;
    }
    switch (f.type) {
      case "string":
        if (typeof v !== "string" || (f.required && !v.trim()))
          throw validation(`${name} must be a non-empty string`, "DTO");
        if (v.length > (f.max ?? 500)) throw validation(`${name} is too long`, "DTO");
        if (f.enum && !f.enum.includes(v))
          throw validation(`${name} must be one of ${f.enum.join(", ")}`, "DTO");
        out[name] = v; break;
      case "int":
        if (!Number.isSafeInteger(v) || (v as number) < 0)
          throw validation(`${name} must be a non-negative integer`, "DTO");
        out[name] = v; break;
      case "bool":
        if (typeof v !== "boolean") throw validation(`${name} must be a boolean`, "DTO");
        out[name] = v; break;
      case "date": {
        const dt = typeof v === "string" ? new Date(v) : v;
        if (!(dt instanceof Date) || Number.isNaN(dt.getTime()))
          throw validation(`${name} must be an ISO date-time`, "DTO");
        out[name] = dt; break;
      }
      case "stringArray":
        if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || x.length > 200) || v.length > 200)
          throw validation(`${name} must be an array of short strings`, "DTO");
        out[name] = v; break;
    }
  }
  return out;
}

export class CraftService {
  constructor(private readonly repo: CraftRepository) {}

  private spec(craftSlug: string, kind: string): CraftKindSpec {
    const spec = findCraftKind(craftSlug, kind);
    if (!spec) throw notFoundOpaque();
    return spec;
  }
  private presentCraft(actor: CraftActor, tenantId: string, spec: CraftKindSpec, row: CraftRow) {
    const out = serialize(row);
    const moneyFields = Object.entries(spec.fields).filter(([, f]) => f.money).map(([n]) => n);
    if (!canSeeBudget(actor, tenantId)) for (const m of moneyFields) delete out[m];
    if (actor.role === "CLIENT") { delete out.ownerId; delete out.claimId; delete out.approvalId; }
    return out;
  }
  private async mustGet(kind: string, tenantId: string, id: string): Promise<CraftRow> {
    const row = await this.repo.get(kind, tenantId, id);
    if (!row) throw notFoundOpaque();
    return row;
  }
  private checkVersion(row: CraftRow, body: Body): number {
    const expected = body.expectedVersion;
    if (expected !== undefined && (!Number.isSafeInteger(expected) || (expected as number) < 1))
      throw validation("expectedVersion must be a positive integer", "DTO");
    const current = typeof row.version === "number" ? row.version : 1;
    if (expected !== undefined && expected !== current)
      throw conflict("Record changed since it was read (stale version) — reload and retry", "VERSION");
    return current;
  }
  private checkMoneyWrite(actor: CraftActor, tenantId: string, spec: CraftKindSpec, fields: Body): void {
    for (const [name, f] of Object.entries(spec.fields))
      if (f.money && fields[name] !== undefined) assertCanWriteBudget(actor, tenantId);
  }
  /** Publish/activation gates enforced in the service (route-proof). */
  private async activationGate(spec: CraftKindSpec, tenantId: string, merged: Body): Promise<void> {
    // R36-D: a calendar item may only ever reference a claim of the
    // SAME tenant, in every status — the composite FK is absent at
    // the DB layer, so a DRAFT could otherwise store a cross-tenant
    // claimId (data-mix at rest) that only the ACTIVE gate caught.
    if (spec.kind === "calendar-items" && merged.claimId && merged.status !== "ACTIVE") {
      await this.mustGet("claims", tenantId, merged.claimId as string);
      return;
    }
    if (merged.status !== "ACTIVE") return;
    if (spec.kind === "shoots" && merged.consentConfirmed !== true)
      throw conflict("Shoot cannot go ACTIVE without recorded consent of people on camera", "CONSENT");
    if (spec.kind === "whatsapp-template-slots" && merged.providerStatus !== "APPROVED")
      throw conflict("WhatsApp template slot cannot go ACTIVE until provider approval is recorded", "PROVIDER");
    if (spec.kind === "calendar-items" && merged.claimId) {
      const claim = await this.mustGet("claims", tenantId, merged.claimId as string);
      const status = effectiveClaimStatus(claim as never, now());
      if (status !== "APPROVED")
        throw conflict(`Linked claim is ${status} — content with a claim cannot go ACTIVE until the claim is APPROVED and unexpired`, "CLAIM_GATE");
      const problems = claimGateProblems(claim as never, now());
      if (problems.length)
        throw conflict(`Claims gate blocks activation: ${problems.join("; ")}`, "CLAIM_GATE");
    }
  }

  // --- Craft CRUD -------------------------------------------------------
  async listCraft(actor: CraftActor, tenantId: string, craftSlug: string, kind: string,
    limit?: number, offset?: number) {
    const spec = this.spec(craftSlug, kind);
    assertCraftRead(actor, tenantId, spec.craft);
    const p = pageParams(limit, offset);
    const w = pageWindow(
      await this.repo.list(spec.kind, tenantId, p.limit + 1, p.offset), p.limit, p.offset);
    const visible = actor.role === "CLIENT"
      ? w.page.filter((r) => CLIENT_VISIBLE_CRAFT_STATUSES.has(String(r.status)))
      : w.page;
    return {
      items: visible.map((r) => this.presentCraft(actor, tenantId, spec, r)),
      limit: p.limit, offset: p.offset, hasMore: w.hasMore, nextOffset: w.nextOffset,
    };
  }
  async getCraft(actor: CraftActor, tenantId: string, craftSlug: string, kind: string, id: string) {
    const spec = this.spec(craftSlug, kind);
    assertCraftRead(actor, tenantId, spec.craft);
    const row = await this.mustGet(spec.kind, tenantId, id);
    if (actor.role === "CLIENT" && !CLIENT_VISIBLE_CRAFT_STATUSES.has(String(row.status)))
      throw notFoundOpaque();
    return this.presentCraft(actor, tenantId, spec, row);
  }
  async createCraft(actor: CraftActor, tenantId: string, craftSlug: string, kind: string, body: Body) {
    const spec = this.spec(craftSlug, kind);
    assertCraftWrite(actor, tenantId, spec.craft);
    assertCleanPayload(body);
    const fields = coerceFields(spec, body, false);
    this.checkMoneyWrite(actor, tenantId, spec, fields);
    const status = body.status === undefined ? spec.defaultStatus : String(body.status);
    if (!(CRAFT_STATUSES as readonly string[]).includes(status))
      throw validation(`status must be one of ${CRAFT_STATUSES.join(", ")}`, "DTO");
    if (status !== spec.defaultStatus &&
        !(CRAFT_TRANSITIONS[spec.defaultStatus] ?? []).includes(status))
      throw conflict(`Cannot create directly in ${status} from ${spec.defaultStatus}`, "TRANSITION");
    if (body.ownerId !== undefined && body.ownerId !== actor.id &&
        !["SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER"].includes(actor.role))
      throw forbidden("Only Super Admin / Admin / AM may assign another owner", "AUTHZ");
    if (spec.kind === "whatsapp-template-slots" && fields.providerStatus !== undefined &&
        fields.providerStatus !== "NOT_SUBMITTED" && actor.role !== "SUPER_ADMIN")
      throw forbidden("Provider approval state is reported by Super Admin only", "AUTHZ");
    const row: CraftRow = {
      id: randomUUID(), tenantId, ...fields, status,
      ownerId: (body.ownerId as string | undefined) ?? actor.id,
      version: 1, createdAt: now(), updatedAt: now(),
    };
    await this.activationGate(spec, tenantId, row);
    const created = await this.repo.create(spec.kind, row);
    return this.presentCraft(actor, tenantId, spec, created);
  }
  async updateCraft(actor: CraftActor, tenantId: string, craftSlug: string, kind: string,
    id: string, body: Body) {
    const spec = this.spec(craftSlug, kind);
    assertCraftWrite(actor, tenantId, spec.craft);
    assertCleanPayload(body);
    const fields = coerceFields(spec, body, true);
    this.checkMoneyWrite(actor, tenantId, spec, fields);
    const row = await this.mustGet(spec.kind, tenantId, id);
    const version = this.checkVersion(row, body);
    const patch: Body = { ...fields };
    if (body.ownerId !== undefined) {
      if (body.ownerId !== row.ownerId &&
          !["SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER"].includes(actor.role))
        throw forbidden("Only Super Admin / Admin / AM may reassign the owner", "AUTHZ");
      patch.ownerId = body.ownerId;
    }
    if (spec.kind === "whatsapp-template-slots" && fields.providerStatus !== undefined &&
        fields.providerStatus !== row.providerStatus && actor.role !== "SUPER_ADMIN")
      throw forbidden("Provider approval state is reported by Super Admin only", "AUTHZ");
    if (body.status !== undefined) {
      const to = String(body.status);
      if (!(CRAFT_STATUSES as readonly string[]).includes(to))
        throw validation(`status must be one of ${CRAFT_STATUSES.join(", ")}`, "DTO");
      if (to !== row.status && !(CRAFT_TRANSITIONS[String(row.status)] ?? []).includes(to))
        throw conflict(`Status ${String(row.status)} -> ${to} is not an allowed transition`, "TRANSITION");
      patch.status = to;
    }
    await this.activationGate(spec, tenantId, { ...row, ...patch });
    const updated = await this.repo.update(spec.kind, tenantId, id, patch, version);
    return this.presentCraft(actor, tenantId, spec, updated);
  }
  /** Delete = soft-archive (craft rows are work history, never hard-deleted). */
  async archiveCraft(actor: CraftActor, tenantId: string, craftSlug: string, kind: string, id: string) {
    const spec = this.spec(craftSlug, kind);
    assertCraftWrite(actor, tenantId, spec.craft);
    const row = await this.mustGet(spec.kind, tenantId, id);
    if (row.status === "ARCHIVED") return this.presentCraft(actor, tenantId, spec, row);
    const updated = await this.repo.update(spec.kind, tenantId, id,
      { status: "ARCHIVED" }, typeof row.version === "number" ? row.version : 1);
    return this.presentCraft(actor, tenantId, spec, updated);
  }

  // --- Competitors (manual dated source only) ---------------------------
  async listCompetitors(actor: CraftActor, tenantId: string, limit?: number, offset?: number) {
    assertCraftScope(actor, tenantId);
    if (actor.role === "VENDOR") throw forbidden("Vendors have no competitor access", "AUTHZ");
    const p = pageParams(limit, offset);
    const w = pageWindow(
      await this.repo.list("competitors", tenantId, p.limit + 1, p.offset), p.limit, p.offset);
    const rows = w.page;
    if (actor.role === "CLIENT") {
      const items = [];
      for (const c of rows) {
        const obs = await this.repo.list("competitor-observations", tenantId, 100, 0);
        const projected = projectCompetitorForClient(c as never,
          obs.filter((o) => o.competitorId === c.id) as never, now());
        if (projected) items.push(projected);
      }
      return { items, limit: p.limit, offset: p.offset, hasMore: w.hasMore, nextOffset: w.nextOffset };
    }
    return {
      items: rows.map(serialize), limit: p.limit, offset: p.offset,
      hasMore: w.hasMore, nextOffset: w.nextOffset,
    };
  }
  async getCompetitor(actor: CraftActor, tenantId: string, id: string) {
    assertCraftScope(actor, tenantId);
    if (actor.role === "VENDOR") throw forbidden("Vendors have no competitor access", "AUTHZ");
    const row = await this.mustGet("competitors", tenantId, id);
    if (actor.role === "CLIENT") {
      const obs = await this.repo.list("competitor-observations", tenantId, 100, 0);
      const projected = projectCompetitorForClient(row as never,
        obs.filter((o) => o.competitorId === id) as never, now());
      if (!projected) throw notFoundOpaque();
      return projected;
    }
    return serialize(row);
  }
  private competitorFields(body: Body, partial: boolean): Body {
    const allowed = ["name", "websiteUrl", "locationLabel", "internalNotes", "clientVisible", "expectedVersion"];
    for (const k of Object.keys(body)) if (!allowed.includes(k)) throw validation(`unknown field: ${k}`, "DTO");
    const out: Body = {};
    for (const name of ["name", "websiteUrl", "locationLabel", "internalNotes"]) {
      const v = body[name];
      if (v === undefined) {
        if (name === "name" && !partial) throw validation("name is required", "DTO");
        continue;
      }
      if (v !== null && (typeof v !== "string" || v.length > 2000 || (name === "name" && !v.trim())))
        throw validation(`${name} must be a non-empty string`, "DTO");
      out[name] = v;
    }
    if (body.clientVisible !== undefined) {
      if (typeof body.clientVisible !== "boolean") throw validation("clientVisible must be a boolean", "DTO");
      out.clientVisible = body.clientVisible;
    }
    return out;
  }
  async createCompetitor(actor: CraftActor, tenantId: string, body: Body) {
    assertStaffWrite(actor, tenantId);
    assertCleanPayload(body);
    const row: CraftRow = {
      id: randomUUID(), tenantId, clientVisible: false,
      ...this.competitorFields(body, false),
      version: 1, createdAt: now(), updatedAt: now(),
    };
    return serialize(await this.repo.create("competitors", row));
  }
  async updateCompetitor(actor: CraftActor, tenantId: string, id: string, body: Body) {
    assertStaffWrite(actor, tenantId);
    assertCleanPayload(body);
    const row = await this.mustGet("competitors", tenantId, id);
    const version = this.checkVersion(row, body);
    return serialize(await this.repo.update("competitors", tenantId, id,
      this.competitorFields(body, true), version));
  }
  /** Hard delete: Super Admin only (break-glass can never hard-delete;
   *  no archivedAt column exists yet — reported as schema gap). */
  async deleteCompetitor(actor: CraftActor, tenantId: string, id: string) {
    assertCraftScope(actor, tenantId);
    if (actor.isPreview || actor.role !== "SUPER_ADMIN")
      throw forbidden("Competitor hard delete is Super Admin only", "AUTHZ");
    await this.mustGet("competitors", tenantId, id);
    const obs = await this.repo.list("competitor-observations", tenantId, 100, 0);
    for (const o of obs.filter((x) => x.competitorId === id))
      await this.repo.remove("competitor-observations", tenantId, o.id);
    await this.repo.remove("competitors", tenantId, id);
    return { deleted: true, id };
  }
  async listObservations(actor: CraftActor, tenantId: string, competitorId: string) {
    assertStaffRead(actor, tenantId);
    await this.mustGet("competitors", tenantId, competitorId);
    const rows = await this.repo.list("competitor-observations", tenantId, 100, 0);
    return { items: rows.filter((r) => r.competitorId === competitorId).map(serialize) };
  }
  async addObservation(actor: CraftActor, tenantId: string, competitorId: string, body: Body) {
    assertStaffWrite(actor, tenantId);
    await this.mustGet("competitors", tenantId, competitorId);
    const allowed = ["source", "sourceLabel", "observedAt", "summary", "pricePaise",
      "offerText", "clientVisible", "expiresAt"];
    // Forbidden scraped/estimated metric keys get the domain rejection,
    // not a generic unknown-field error — check problems on the raw body.
    const observedAt = typeof body.observedAt === "string" ? new Date(body.observedAt) : body.observedAt;
    const problems = competitorObservationProblems({
      ...(body as Body), tenantId, competitorId, observedAt,
    } as never, now());
    if (problems.length) throw validation(problems.join("; "), "COMPETITOR_MANUAL_ONLY");
    for (const k of Object.keys(body)) if (!allowed.includes(k)) throw validation(`unknown field: ${k}`, "DTO");
    if (!(COMPETITOR_SOURCES as readonly string[]).includes(String(body.source)))
      throw validation("source must be a manual source", "COMPETITOR_MANUAL_ONLY");
    const row: CraftRow = {
      id: randomUUID(), tenantId, competitorId,
      source: body.source, sourceLabel: body.sourceLabel, observedAt,
      observedById: actor.id, summary: body.summary,
      pricePaise: body.pricePaise ?? null, offerText: body.offerText ?? null,
      clientVisible: body.clientVisible === true,
      expiresAt: body.expiresAt ? new Date(body.expiresAt as string) : null,
      createdAt: now(),
    };
    return serialize(await this.repo.create("competitor-observations", row));
  }

  // --- Claims / compliance gate -----------------------------------------
  private presentClaim(actor: CraftActor, row: CraftRow) {
    const out = serialize(row);
    out.status = effectiveClaimStatus(row as never, now());
    if (actor.role === "CLIENT")
      return { claimType: out.claimType, claimText: out.claimText,
        disclaimer: out.disclaimer ?? null, expiresAt: out.expiresAt, status: out.status };
    return out;
  }
  async listClaims(actor: CraftActor, tenantId: string, limit?: number, offset?: number) {
    assertCraftScope(actor, tenantId);
    if (actor.role === "VENDOR") throw forbidden("Vendors have no claims access", "AUTHZ");
    const p = pageParams(limit, offset);
    const w = pageWindow(
      await this.repo.list("claims", tenantId, p.limit + 1, p.offset), p.limit, p.offset);
    const visible = actor.role === "CLIENT"
      ? w.page.filter((r) => effectiveClaimStatus(r as never, now()) === "APPROVED")
      : w.page;
    return {
      items: visible.map((r) => this.presentClaim(actor, r)),
      limit: p.limit, offset: p.offset, hasMore: w.hasMore, nextOffset: w.nextOffset,
    };
  }
  async getClaim(actor: CraftActor, tenantId: string, id: string) {
    assertCraftScope(actor, tenantId);
    if (actor.role === "VENDOR") throw forbidden("Vendors have no claims access", "AUTHZ");
    const row = await this.mustGet("claims", tenantId, id);
    if (actor.role === "CLIENT" && effectiveClaimStatus(row as never, now()) !== "APPROVED")
      throw notFoundOpaque();
    return this.presentClaim(actor, row);
  }
  private claimFields(body: Body, partial: boolean): Body {
    const allowed = ["claimType", "claimText", "evidenceUrl", "evidenceNote", "disclaimer",
      "validFrom", "expiresAt", "ownerId", "expectedVersion"];
    for (const k of Object.keys(body)) if (!allowed.includes(k)) throw validation(`unknown field: ${k}`, "DTO");
    const out: Body = {};
    if (body.claimType !== undefined) {
      if (!(CLAIM_TYPES as readonly string[]).includes(String(body.claimType)))
        throw validation(`claimType must be one of ${CLAIM_TYPES.join(", ")}`, "DTO");
      out.claimType = body.claimType as ClaimType;
    } else if (!partial) throw validation("claimType is required", "DTO");
    for (const name of ["claimText", "evidenceUrl", "evidenceNote", "disclaimer", "ownerId"]) {
      const v = body[name];
      if (v === undefined) {
        if (name === "claimText" && !partial) throw validation("claimText is required", "DTO");
        continue;
      }
      if (v !== null && (typeof v !== "string" || v.length > 2000 || (name === "claimText" && !v.trim())))
        throw validation(`${name} must be a non-empty string`, "DTO");
      out[name] = v;
    }
    for (const name of ["validFrom", "expiresAt"]) {
      const v = body[name];
      if (v === undefined) {
        if (name === "expiresAt" && !partial)
          throw validation("expiresAt is required — a claim without expiry never publishes", "DTO");
        continue;
      }
      const dt = typeof v === "string" ? new Date(v) : v;
      if (!(dt instanceof Date) || Number.isNaN(dt.getTime()))
        throw validation(`${name} must be an ISO date-time`, "DTO");
      out[name] = dt;
    }
    return out;
  }
  async createClaim(actor: CraftActor, tenantId: string, body: Body) {
    assertCraftScope(actor, tenantId);
    if (actor.isPreview || !["SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM"].includes(actor.role))
      throw forbidden("Claims are made by staff only", "AUTHZ");
    assertCleanPayload(body);
    const row: CraftRow = {
      id: randomUUID(), tenantId, ...this.claimFields(body, false),
      status: "DRAFT", makerId: actor.id, secondReviewerId: null, reviewedAt: null,
      version: 1, createdAt: now(), updatedAt: now(),
    };
    return this.presentClaim(actor, await this.repo.create("claims", row));
  }
  async updateClaim(actor: CraftActor, tenantId: string, id: string, body: Body) {
    assertCraftScope(actor, tenantId);
    if (actor.isPreview) throw forbidden("Preview sessions are read-only", "AUTHZ");
    assertCleanPayload(body);
    const row = await this.mustGet("claims", tenantId, id);
    if (row.makerId !== actor.id && !["SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER"].includes(actor.role))
      throw forbidden("Only the maker or SA/Admin/AM may edit a claim draft", "AUTHZ");
    if (!["DRAFT", "REJECTED"].includes(String(row.status)))
      throw conflict(`A ${String(row.status)} claim is immutable — create a new claim instead`, "CLAIM_GATE");
    const version = this.checkVersion(row, body);
    const patch = { ...this.claimFields(body, true), status: "DRAFT", secondReviewerId: null, reviewedAt: null };
    return this.presentClaim(actor, await this.repo.update("claims", tenantId, id, patch, version));
  }
  async submitClaim(actor: CraftActor, tenantId: string, id: string) {
    assertCraftScope(actor, tenantId);
    if (actor.isPreview) throw forbidden("Preview sessions are read-only", "AUTHZ");
    const row = await this.mustGet("claims", tenantId, id);
    if (row.makerId !== actor.id && !["SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER"].includes(actor.role))
      throw forbidden("Only the maker or SA/Admin/AM may submit a claim", "AUTHZ");
    if (row.status !== "DRAFT") throw conflict(`Only a DRAFT claim can be submitted (now ${String(row.status)})`, "CLAIM_GATE");
    const version = typeof row.version === "number" ? row.version : 1;
    return this.presentClaim(actor, await this.repo.update("claims", tenantId, id,
      { status: "PENDING_REVIEW" }, version));
  }
  /** Gate enforcement: approver IS the second reviewer, must differ from
   *  maker and owner, and claimGateProblems must be empty. */
  async approveClaim(actor: CraftActor, tenantId: string, id: string) {
    assertStaffWrite(actor, tenantId);
    const row = await this.mustGet("claims", tenantId, id);
    if (row.status !== "PENDING_REVIEW")
      throw conflict(`Only a PENDING_REVIEW claim can be approved (now ${String(row.status)})`, "CLAIM_GATE");
    const candidate = { ...row, secondReviewerId: actor.id };
    const problems = claimGateProblems(candidate as never, now());
    if (problems.length)
      throw conflict(`Claims gate blocks approval: ${problems.join("; ")}`, "CLAIM_GATE");
    const version = typeof row.version === "number" ? row.version : 1;
    return this.presentClaim(actor, await this.repo.update("claims", tenantId, id,
      { status: "APPROVED", secondReviewerId: actor.id, reviewedAt: now() }, version));
  }
  async rejectClaim(actor: CraftActor, tenantId: string, id: string) {
    assertStaffWrite(actor, tenantId);
    const row = await this.mustGet("claims", tenantId, id);
    if (row.status !== "PENDING_REVIEW")
      throw conflict(`Only a PENDING_REVIEW claim can be rejected (now ${String(row.status)})`, "CLAIM_GATE");
    if (actor.id === row.makerId)
      throw conflict("Maker cannot review their own claim", "CLAIM_GATE");
    const version = typeof row.version === "number" ? row.version : 1;
    return this.presentClaim(actor, await this.repo.update("claims", tenantId, id,
      { status: "REJECTED", secondReviewerId: actor.id, reviewedAt: now() }, version));
  }
  async deleteClaim(actor: CraftActor, tenantId: string, id: string) {
    assertCraftScope(actor, tenantId);
    if (actor.isPreview || actor.role !== "SUPER_ADMIN")
      throw forbidden("Claim hard delete is Super Admin only", "AUTHZ");
    const row = await this.mustGet("claims", tenantId, id);
    if (!["DRAFT", "REJECTED"].includes(String(row.status)))
      throw conflict("An approved/pending claim is a compliance record and cannot be deleted", "CLAIM_GATE");
    await this.repo.remove("claims", tenantId, id);
    return { deleted: true, id };
  }

  // --- Niche KPI templates ----------------------------------------------
  listKpiTemplates(actor: CraftActor, tenantId: string) {
    assertCraftScope(actor, tenantId);
    if (actor.role === "VENDOR") throw forbidden("Vendors have no KPI access", "AUTHZ");
    return { items: Object.entries(NICHE_KPI_TEMPLATES).map(([niche, slots]) => ({ niche, slots })) };
  }
  getKpiTemplate(actor: CraftActor, tenantId: string, niche: string) {
    assertCraftScope(actor, tenantId);
    if (actor.role === "VENDOR") throw forbidden("Vendors have no KPI access", "AUTHZ");
    const slots = NICHE_KPI_TEMPLATES[niche as KpiNiche];
    if (!slots) throw notFoundOpaque();
    return { niche, slots };
  }
  /** Apply = validate the entry set against the template law, then bind
   *  it to the tenant via the repository (SCHEMA_PENDING in production
   *  until an applied-template model exists — never faked). */
  async applyKpiTemplate(actor: CraftActor, tenantId: string, body: Body) {
    assertStaffWrite(actor, tenantId);
    assertCleanPayload(body);
    for (const k of Object.keys(body))
      if (!["niche", "entries"].includes(k)) throw validation(`unknown field: ${k}`, "DTO");
    const niche = String(body.niche ?? "") as KpiNiche;
    if (!NICHE_KPI_TEMPLATES[niche]) throw validation(`unknown niche "${niche}" — no KPI template`, "DTO");
    if (!Array.isArray(body.entries) || body.entries.length === 0 || body.entries.length > 50)
      throw validation("entries must be a non-empty array of KPI entries", "DTO");
    const entries = (body.entries as Body[]).map((e) => ({ ...e, niche })) as unknown as KpiEntry[];
    const problems = kpiReportSetProblems(entries);
    if (problems.length) throw validation(problems.join("; "), "KPI_TEMPLATE");
    const row: CraftRow = {
      id: randomUUID(), tenantId, niche,
      entriesJson: JSON.stringify(entries), appliedById: actor.id,
      version: 1, createdAt: now(), updatedAt: now(),
    };
    const created = await this.repo.create("kpi-template-bindings", row);
    return { ...serialize(created), niche, slots: NICHE_KPI_TEMPLATES[niche] };
  }
  async listAppliedKpiTemplates(actor: CraftActor, tenantId: string) {
    assertCraftScope(actor, tenantId);
    if (actor.role === "VENDOR") throw forbidden("Vendors have no KPI access", "AUTHZ");
    const rows = await this.repo.list("kpi-template-bindings", tenantId, 100, 0);
    return { items: rows.map(serialize) };
  }
}
