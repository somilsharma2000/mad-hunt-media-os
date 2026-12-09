// R36-B manual-revoke closure + member-offboarding sweep record.
// Fakes only, no DB, no provider calls. Closure is an SA assertion:
// providerRevoked/systemProviderRevoked stay false everywhere.
import { ConnectionsService } from "../src/connections/connections.service";
import type {
  ConnectionRow, ConnectionsRepository, ConnectionsTx,
  ProviderRevokeManualActionRow,
} from "../src/connections/connections-repository";
import {
  PROVIDER_REVOKE_OUTBOX_EVENT, type ProviderRevokeOutboxEvent,
} from "../src/connections/provider-revoke";
import {
  MEMBER_OFFBOARDING_SWEEP_EVENT, OffboardingService,
} from "../src/auth/offboarding.service";
import { prisma } from "../src/tenancy/tenant.prisma";
import { tenantContextStorage, type TenantContext } from "../src/tenancy/tenant-context";

const SA = {
  id: "sa-1", role: "SUPER_ADMIN", authMethods: ["hwk"],
  authTimeSec: Math.floor(Date.now() / 1000),
};
const row = (over: Partial<ConnectionRow> = {}): ConnectionRow => ({
  id: "conn-1", tenantId: "tenant-1", type: "META",
  externalAccountId: "act_secret_roster", state: "PENDING_APPROVAL",
  label: "Client Meta", scopes: ["ads_read"], connectedById: "team-1",
  lastSyncAt: null, tokenExpiresAt: null, tokenExpiryNote: null,
  lastError: null, quotaUsedPct: null, version: 3,
  createdAt: new Date(), updatedAt: new Date(), hasCredential: true, ...over,
});

interface ManualRow extends ProviderRevokeManualActionRow {
  aggregateId: string;
}
interface Harness {
  repo: ConnectionsRepository;
  audits: { action: string; eventId?: string; targetId?: string; detail?: unknown }[];
  manual: ManualRow[];
}
function harness(rows: ConnectionRow[]): Harness {
  const audits: Harness["audits"] = [];
  const manual: ManualRow[] = [];
  let seq = 0;
  const tx: ConnectionsTx = {
    lock: async () => undefined,
    findTenant: async () => ({ id: "tenant-1", status: "ACTIVE" }),
    list: async () => rows,
    findById: async (id) => rows.find((r) => r.id === id) ?? null,
    findSlot: async () => null,
    createSlot: async () => { throw new Error("unused"); },
    updateSlot: async (id, tenantId, data) => {
      const r = rows.find((x) => x.id === id && x.tenantId === tenantId);
      if (!r) return null;
      Object.assign(r, data, { version: r.version + 1 });
      return r;
    },
    upsertToken: async () => undefined,
    deleteToken: async (id) => {
      const r = rows.find((x) => x.id === id);
      if (r) r.hasCredential = false;
      return 1;
    },
    enqueueProviderRevokeOutbox: async (event: ProviderRevokeOutboxEvent) => {
      if (manual.some((e) => e.dedupeKey === event.dedupeKey))
        return { duplicate: true };
      manual.push({
        id: `outbox-${++seq}`, aggregateId: event.aggregateId,
        tenantId: event.tenantId, dedupeKey: event.dedupeKey,
        status: "PENDING", payload: event.payload,
        createdAt: new Date(), processedAt: null,
      });
      return { duplicate: false };
    },
    findProviderRevokeManualAction: async (connectionId, tenantId, dedupeKey) => {
      const found = manual
        .filter((e) => e.aggregateId === connectionId && e.tenantId === tenantId
          && (dedupeKey ? e.dedupeKey === dedupeKey : e.status === "PENDING"))
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))[0];
      return found ?? null;
    },
    closeProviderRevokeManualAction: async (id, tenantId, payload, processedAt) => {
      const e = manual.find((x) => x.id === id && x.tenantId === tenantId
        && x.status === "PENDING");
      if (!e) return 0;
      e.status = "DELIVERED"; e.payload = payload; e.processedAt = processedAt;
      return 1;
    },
    findAudit: async (eventId) => {
      const a = audits.find((x) => x.eventId === eventId);
      return a ? { eventId, targetId: a.targetId ?? null, detail: a.detail } : null;
    },
    appendAudit: async (action, o) => {
      audits.push({ action, eventId: o.eventId, targetId: o.targetId, detail: o.detail });
    },
  };
  return { repo: { run: (fn) => fn(tx) }, audits, manual };
}

const CLOSURE = {
  evidenceNote: "Revoked app access in Meta Business Settings, screenshot filed.",
  performedBy: "sa-1",
  performedAt: "2026-12-09T08:00:00.000Z",
  idempotencyKey: "closure-key-0001",
};

describe("R36-B manual-revoke closure", () => {
  it("closes pending manual record + audit same tx; providerRevoked stays false", async () => {
    const h = harness([row({
      providerVerifiedAt: new Date(), verifiedExternalAccountId: "act_secret_roster",
    })]);
    const svc = new ConnectionsService(h.repo, {});
    await svc.revoke(SA, "conn-1", { idempotencyKey: "revoke-key-0001" });
    expect(h.manual).toHaveLength(1);
    expect(h.manual[0].status).toBe("PENDING");

    const out = await svc.recordManualProviderRevokeClosure(SA, "conn-1", CLOSURE);
    expect(out.replayed).toBe(false);
    expect(out.providerRevoked).toBe(false);
    expect(out.manualActionStatus).toBe("CLOSED_BY_SA_ASSERTION");
    expect(out.manualActionDedupeKey).toBe("connection-provider-revoke:conn-1:v3");
    expect(out.closure).toMatchObject({
      closureKind: "manual_external_assertion", recordedById: "sa-1",
      performedBy: "sa-1", performedAt: CLOSURE.performedAt,
      evidenceNote: CLOSURE.evidenceNote,
      providerRevoked: false, systemProviderRevoked: false,
    });
    expect(h.manual[0].status).toBe("DELIVERED");
    expect(h.manual[0].processedAt).toBeInstanceOf(Date);
    const payload = h.manual[0].payload as Record<string, unknown>;
    expect(payload.manualActionRequired).toBe(false);
    expect(payload.providerRevoked).toBe(false);
    const closureAudits = h.audits.filter(
      (a) => a.action === "CONNECTION_PROVIDER_REVOKE_MANUAL_CLOSURE_RECORDED");
    expect(closureAudits).toHaveLength(1);
    const blob = JSON.stringify({ audits: h.audits, manual: h.manual });
    expect(blob).not.toContain("act_secret_roster");
    expect(blob).not.toContain('"providerRevoked":true');
    expect(blob).toContain('"systemProviderRevoked":false');
  });

  it("idempotent: same key+payload replays; same key+different evidence conflicts", async () => {
    const h = harness([row()]);
    const svc = new ConnectionsService(h.repo, {});
    await svc.revoke(SA, "conn-1", {});
    await svc.recordManualProviderRevokeClosure(SA, "conn-1", CLOSURE);
    const replay = await svc.recordManualProviderRevokeClosure(SA, "conn-1", CLOSURE);
    expect(replay.replayed).toBe(true);
    expect(replay.closure.evidenceNote).toBe(CLOSURE.evidenceNote);
    expect(h.audits.filter((a) => a.action.includes("MANUAL_CLOSURE"))).toHaveLength(1);
    await expect(svc.recordManualProviderRevokeClosure(SA, "conn-1", {
      ...CLOSURE, evidenceNote: "A different assertion entirely.",
    })).rejects.toMatchObject({ httpStatus: 409 });
  });

  it("already-closed record: identical re-assertion replays, different conflicts, never overwritten", async () => {
    const h = harness([row()]);
    const svc = new ConnectionsService(h.repo, {});
    await svc.revoke(SA, "conn-1", {});
    await svc.recordManualProviderRevokeClosure(SA, "conn-1", CLOSURE);
    const again = await svc.recordManualProviderRevokeClosure(SA, "conn-1", {
      ...CLOSURE, idempotencyKey: "closure-key-0002",
      manualActionDedupeKey: "connection-provider-revoke:conn-1:v3",
    });
    expect(again.replayed).toBe(true);
    await expect(svc.recordManualProviderRevokeClosure(SA, "conn-1", {
      ...CLOSURE, idempotencyKey: "closure-key-0003",
      evidenceNote: "Someone else claims a different closure.",
      manualActionDedupeKey: "connection-provider-revoke:conn-1:v3",
    })).rejects.toMatchObject({ httpStatus: 409 });
    const payload = h.manual[0].payload as { closure: { evidenceNote: string } };
    expect(payload.closure.evidenceNote).toBe(CLOSURE.evidenceNote);
  });

  it("no pending manual record = 409, closure cannot be manufactured", async () => {
    const h = harness([row({ state: "DISCONNECTED", hasCredential: false })]);
    const svc = new ConnectionsService(h.repo, {});
    await expect(svc.recordManualProviderRevokeClosure(SA, "conn-1", CLOSURE))
      .rejects.toMatchObject({ httpStatus: 409 });
    expect(h.audits).toHaveLength(0);
    expect(h.manual).toHaveLength(0);
  });

  it("SA + step-up gated; validation: evidence required, future performedAt, unknown fields", async () => {
    const h = harness([row()]);
    const svc = new ConnectionsService(h.repo, {});
    await svc.revoke(SA, "conn-1", {});
    await expect(svc.recordManualProviderRevokeClosure(
      { ...SA, role: "ADMIN" }, "conn-1", CLOSURE,
    )).rejects.toMatchObject({ httpStatus: 403 });
    await expect(svc.recordManualProviderRevokeClosure(
      { ...SA, authMethods: ["pwd"] }, "conn-1", CLOSURE,
    )).rejects.toMatchObject({ httpStatus: 403 });
    await expect(svc.recordManualProviderRevokeClosure(SA, "conn-1", {
      idempotencyKey: "closure-key-0009",
    })).rejects.toMatchObject({ httpStatus: 400 });
    await expect(svc.recordManualProviderRevokeClosure(SA, "conn-1", {
      ...CLOSURE, performedAt: new Date(Date.now() + 3600_000).toISOString(),
    })).rejects.toMatchObject({ httpStatus: 400 });
    await expect(svc.recordManualProviderRevokeClosure(SA, "conn-1", {
      ...CLOSURE, providerRevoked: true,
    })).rejects.toMatchObject({ httpStatus: 400 });
    expect(h.manual[0].status).toBe("PENDING");
  });

  it("secret-shaped evidence is scrubbed before persistence", async () => {
    const h = harness([row()]);
    const svc = new ConnectionsService(h.repo, {});
    await svc.revoke(SA, "conn-1", {});
    const out = await svc.recordManualProviderRevokeClosure(SA, "conn-1", {
      ...CLOSURE,
      evidenceNote: "Done in console. token=supersecretvalue123 was removed.",
    });
    expect(out.closure.evidenceNote).not.toContain("supersecretvalue123");
    expect(JSON.stringify({ audits: h.audits, manual: h.manual }))
      .not.toContain("supersecretvalue123");
  });
});

// --- offboarding sweep ------------------------------------------------------

function install(fakes: Record<string, unknown>): void {
  const p = prisma as unknown as Record<string, unknown>;
  for (const key of Object.keys(p)) delete p[key];
  p.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  p.$executeRawUnsafe = async () => undefined;
  Object.assign(p, fakes);
}
const ctx = (): TenantContext => ({
  userId: "sa-1", keycloakId: "k-sa", role: "SUPER_ADMIN", tenantId: null,
  accessibleTenantIds: null, isActive: true, grants: [],
  authMethods: ["hwk"], authTimeSec: Math.floor(Date.now() / 1000),
} as TenantContext);

describe("R36-B member offboarding sweep record", () => {
  it("persists sweep + pending-manual records same tx; providerRevoked false", async () => {
    const outboxRows: Record<string, unknown>[] = [];
    const audits: Record<string, unknown>[] = [];
    const upd = (count: number) => async () => ({ count });
    install({
      user: {
        findUnique: async () => ({ id: "team-1", role: "TEAM", isActive: true }),
        update: async () => ({}),
      },
      powerGrant: { updateMany: upd(2) },
      clientAssignment: { updateMany: upd(1) },
      vaultAccess: { updateMany: upd(1) },
      previewSession: { updateMany: upd(1) },
      breakGlassGrant: { updateMany: upd(1) },
      connection: {
        findMany: async () => [
          {
            id: "conn-1", tenantId: "tenant-1", type: "META",
            state: "CONNECTED", version: 5,
            externalAccountId: "act_secret_roster",
            providerVerifiedAt: new Date(),
            verifiedExternalAccountId: "act_secret_roster",
            token: { id: "tok-1" },
          },
          {
            id: "conn-2", tenantId: null, type: "RAZORPAY",
            state: "NOT_CONNECTED", version: 1,
            externalAccountId: null, providerVerifiedAt: null,
            verifiedExternalAccountId: null, token: null,
          },
        ],
      },
      outboxEvent: {
        findFirst: async ({ where }: { where: { dedupeKey: string } }) =>
          outboxRows.find((r) => r.dedupeKey === where.dedupeKey) ?? null,
        createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
          outboxRows.push(...data);
          return { count: data.length };
        },
      },
      auditLog: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          audits.push(data); return {};
        },
        findMany: async () => [], findFirst: async () => null,
      },
    });
    const out = await tenantContextStorage.run(ctx(), () =>
      new OffboardingService().offboardMember("team-1", "left agency"));

    expect(out.sweep.recordPersisted).toBe(true);
    expect(out.sweep.grantsRevoked).toMatchObject({
      powerGrants: 2, vaultAccess: 1, assignmentsEnded: 1, previewsEnded: 2,
    });
    expect(out.sweep.connectionsReviewed).toHaveLength(2);
    expect(out.sweep.pendingManual).toHaveLength(1);
    expect(out.sweep.pendingManual[0]).toMatchObject({
      connectionId: "conn-1", storedMaterialPresent: true,
      wasProviderVerified: true, providerRevoked: false,
      manualActionDedupeKey: "connection-provider-revoke:offboard:team-1:conn-1:v5",
      manualActionDuplicate: false,
    });

    const pending = outboxRows.filter(
      (r) => r.eventType === PROVIDER_REVOKE_OUTBOX_EVENT);
    expect(pending).toHaveLength(1);
    expect(pending[0].status).toBeUndefined(); // PENDING by DB default
    expect(pending[0].payload).toMatchObject({
      providerRevoked: false, manualActionRequired: true,
      source: "member_offboarding", memberId: "team-1",
    });
    const sweepRows = outboxRows.filter(
      (r) => r.eventType === MEMBER_OFFBOARDING_SWEEP_EVENT);
    expect(sweepRows).toHaveLength(1);
    // Record, not a job: already DELIVERED so the notification
    // processor can never claim/retry/dead-letter it.
    expect(sweepRows[0].status).toBe("DELIVERED");
    expect(sweepRows[0].processedAt).toBeInstanceOf(Date);
    expect(sweepRows[0].payload).toMatchObject({
      memberId: "team-1", pendingManualCount: 1, providerRevoked: false,
    });
    expect(audits).toHaveLength(1);
    expect(audits[0].action).toBe("MEMBER_OFFBOARDED");
    const blob = JSON.stringify({ outboxRows, audits });
    expect(blob).not.toContain("act_secret_roster");
    expect(blob).not.toContain('"providerRevoked":true');
  });

  it("repeat offboard: pending-manual dedupe suppresses duplicate record", async () => {
    const outboxRows: Record<string, unknown>[] = [];
    const upd = (count: number) => async () => ({ count });
    install({
      user: {
        findUnique: async () => ({ id: "team-1", role: "TEAM", isActive: false }),
        update: async () => ({}),
      },
      powerGrant: { updateMany: upd(0) },
      clientAssignment: { updateMany: upd(0) },
      vaultAccess: { updateMany: upd(0) },
      previewSession: { updateMany: upd(0) },
      breakGlassGrant: { updateMany: upd(0) },
      connection: {
        findMany: async () => [{
          id: "conn-1", tenantId: "tenant-1", type: "META",
          state: "CONNECTED", version: 5, externalAccountId: "act_x",
          providerVerifiedAt: null, verifiedExternalAccountId: null,
          token: { id: "tok-1" },
        }],
      },
      outboxEvent: {
        findFirst: async ({ where }: { where: { dedupeKey: string } }) =>
          outboxRows.find((r) => r.dedupeKey === where.dedupeKey) ?? null,
        createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
          outboxRows.push(...data);
          return { count: data.length };
        },
      },
      auditLog: {
        create: async () => ({}),
        findMany: async () => [], findFirst: async () => null,
      },
    });
    const svc = new OffboardingService();
    await tenantContextStorage.run(ctx(), () => svc.offboardMember("team-1", "left"));
    const second = await tenantContextStorage.run(ctx(), () =>
      svc.offboardMember("team-1", "left (repeat)"));
    expect(second.sweep.pendingManual[0].manualActionDuplicate).toBe(true);
    expect(outboxRows.filter(
      (r) => r.eventType === PROVIDER_REVOKE_OUTBOX_EVENT)).toHaveLength(1);
    expect(outboxRows.filter(
      (r) => r.eventType === MEMBER_OFFBOARDING_SWEEP_EVENT)).toHaveLength(2);
  });
});
