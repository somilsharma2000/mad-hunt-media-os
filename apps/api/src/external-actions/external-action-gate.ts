// Unified external-action gate (MASTER-DOCUMENT Appendix B).
// Human control first: no external publish/message/ad/payment without
// explicit, version-bound authorization. Scheduling is not publishing.
// This is the single server-side checkpoint every external executor must
// call immediately before acting; UI hiding is never the control.

export type ExternalActionKind =
  | "content.publish"
  | "message.send"
  | "campaign.launch"
  | "campaign.pause"
  | "campaign.budget.change"
  | "payment.execute";

export type ActorKind = "human" | "ai_agent" | "automation" | "client";

export interface ExternalActor {
  id: string;
  kind: ActorKind;
  role: string;
  permissions: readonly string[];
  tenantId?: string | null;
}

export interface VersionBoundApproval {
  id: string;
  tenantId: string;
  resourceId: string;
  /** Exact content/resource version approved. Any edit bumps version and
   *  therefore voids this approval at the gate. */
  version: number;
  /** Hash of the approved payload (caption/asset/account/time). */
  payloadHash: string;
  approvedBy: string;
  makerId: string;
  status: "APPROVED" | "REVOKED" | "EXPIRED" | "PENDING" | "REJECTED";
  expiresAt?: string | null;
}

export interface ExternalActionRequest {
  kind: ExternalActionKind;
  tenantId: string;
  resourceId: string;
  version: number;
  payloadHash: string;
  platform: string;
  accountId: string;
  /** Tenant that owns the connected external account. */
  accountTenantId: string;
  connectionStatus: "CONNECTED" | "EXPIRED" | "REVOKED" | "NOT_CONNECTED";
  resourceStatus: "APPROVED" | "SCHEDULED" | "DRAFT" | "CANCELLED" | "EXPIRED" | "PAUSED";
  /** Explicit publishing/execution authorization, separate from approval
   *  and from scheduling. */
  executionAuthorized: boolean;
  approval?: VersionBoundApproval | null;
  idempotencyKey: string;
}

export interface GateDecision {
  allowed: boolean;
  reasons: string[];
}

export interface AuditEntry {
  at: string;
  actorId: string;
  actorKind: ActorKind;
  kind: ExternalActionKind | "emergency_stop.set" | "emergency_stop.clear";
  tenantId: string;
  resourceId: string;
  version?: number;
  allowed: boolean;
  reasons: string[];
}

const REQUIRED_PERMISSION: Record<ExternalActionKind, string> = {
  "content.publish": "content.publish",
  "message.send": "message.send",
  "campaign.launch": "campaign.launch",
  "campaign.pause": "campaign.pause",
  "campaign.budget.change": "campaign.budget.change",
  "payment.execute": "payment.execute",
};

/** Emergency stop registry: global, per-tenant, or per-platform.
 *  Only SUPER_ADMIN may set/clear. Checked at execution time, so queued
 *  jobs are halted too. In-memory here; production must persist it and
 *  check it in the worker (documented limitation, fail-closed default
 *  is per-process until then). */
export class EmergencyStop {
  private stops = new Set<string>();
  readonly audit: AuditEntry[] = [];

  private key(scope: "global" | "tenant" | "platform", id?: string): string {
    return scope === "global" ? "global" : `${scope}:${id ?? ""}`;
  }

  set(actor: ExternalActor, scope: "global" | "tenant" | "platform", id?: string): GateDecision {
    if (actor.role !== "SUPER_ADMIN") {
      return { allowed: false, reasons: ["emergency stop is SUPER_ADMIN only"] };
    }
    this.stops.add(this.key(scope, id));
    this.audit.push({
      at: new Date().toISOString(), actorId: actor.id, actorKind: actor.kind,
      kind: "emergency_stop.set", tenantId: id ?? "*", resourceId: scope,
      allowed: true, reasons: [],
    });
    return { allowed: true, reasons: [] };
  }

  clear(actor: ExternalActor, scope: "global" | "tenant" | "platform", id?: string): GateDecision {
    if (actor.role !== "SUPER_ADMIN") {
      return { allowed: false, reasons: ["emergency stop is SUPER_ADMIN only"] };
    }
    this.stops.delete(this.key(scope, id));
    this.audit.push({
      at: new Date().toISOString(), actorId: actor.id, actorKind: actor.kind,
      kind: "emergency_stop.clear", tenantId: id ?? "*", resourceId: scope,
      allowed: true, reasons: [],
    });
    return { allowed: true, reasons: [] };
  }

  isStopped(tenantId: string, platform: string): boolean {
    return this.stops.has("global") ||
      this.stops.has(`tenant:${tenantId}`) ||
      this.stops.has(`platform:${platform}`);
  }
}

/** Edit-after-approval invalidation: returns the approval status that
 *  must be persisted when a resource is edited. */
export function approvalAfterEdit(
  approval: VersionBoundApproval,
  newVersion: number,
  newPayloadHash: string,
): VersionBoundApproval["status"] {
  if (approval.status !== "APPROVED") return approval.status;
  return newVersion === approval.version && newPayloadHash === approval.payloadHash
    ? "APPROVED"
    : "EXPIRED";
}

export class ExternalActionGate {
  readonly audit: AuditEntry[] = [];
  private executedKeys = new Set<string>();

  constructor(private readonly stop: EmergencyStop = new EmergencyStop()) {}

  get emergencyStop(): EmergencyStop {
    return this.stop;
  }

  authorize(
    actor: ExternalActor,
    req: ExternalActionRequest,
    now: Date = new Date(),
  ): GateDecision {
    const reasons: string[] = [];

    if (this.stop.isStopped(req.tenantId, req.platform)) {
      reasons.push("emergency stop active");
    }
    if (actor.kind === "ai_agent") {
      reasons.push("AI agents may draft/recommend, never execute external actions");
    }
    if (actor.kind === "client") {
      reasons.push("clients cannot execute external actions directly");
    }
    const perm = REQUIRED_PERMISSION[req.kind];
    if (!actor.permissions.includes(perm) && actor.role !== "SUPER_ADMIN") {
      reasons.push(`missing permission ${perm}`);
    }
    if (actor.tenantId && actor.tenantId !== req.tenantId) {
      reasons.push("actor tenant does not match resource tenant");
    }
    if (req.accountTenantId !== req.tenantId) {
      reasons.push("connected account belongs to another tenant");
    }
    if (req.connectionStatus !== "CONNECTED") {
      reasons.push(`connection not usable: ${req.connectionStatus}`);
    }
    if (req.resourceStatus === "DRAFT") {
      reasons.push("draft cannot bypass approval");
    }
    if (req.resourceStatus === "CANCELLED" || req.resourceStatus === "EXPIRED" ||
        req.resourceStatus === "PAUSED") {
      reasons.push(`resource is ${req.resourceStatus}`);
    }
    if (!req.executionAuthorized) {
      reasons.push("no explicit execution authorization (scheduling is not publishing)");
    }
    if (!req.idempotencyKey?.trim()) {
      reasons.push("idempotency key required");
    } else if (this.executedKeys.has(req.idempotencyKey)) {
      reasons.push("duplicate execution (idempotency key already used)");
    }

    const a = req.approval;
    if (!a) {
      reasons.push("no approval");
    } else {
      if (a.status !== "APPROVED") reasons.push(`approval is ${a.status}`);
      if (a.tenantId !== req.tenantId) reasons.push("approval tenant mismatch");
      if (a.resourceId !== req.resourceId) reasons.push("approval resource mismatch");
      if (a.version !== req.version) {
        reasons.push("approval version mismatch (edited after approval voids it)");
      }
      if (a.payloadHash !== req.payloadHash) {
        reasons.push("approval payload mismatch (edited after approval voids it)");
      }
      if (a.approvedBy === a.makerId) reasons.push("self-approval is not allowed");
      if (a.expiresAt && new Date(a.expiresAt).getTime() <= now.getTime()) {
        reasons.push("approval expired");
      }
    }

    const decision = { allowed: reasons.length === 0, reasons };
    this.audit.push({
      at: now.toISOString(), actorId: actor.id, actorKind: actor.kind,
      kind: req.kind, tenantId: req.tenantId, resourceId: req.resourceId,
      version: req.version, allowed: decision.allowed, reasons,
    });
    return decision;
  }

  /** Execute through the gate. The executor is only invoked when allowed.
   *  On ambiguous timeout the caller must verify platform state before
   *  retry; the idempotency key is consumed on success or ambiguity so a
   *  blind retry cannot duplicate. Rate-limit (429) does not consume. */
  async execute<T>(
    actor: ExternalActor,
    req: ExternalActionRequest,
    executor: () => Promise<T>,
    now: Date = new Date(),
  ): Promise<{ status: "EXECUTED"; result: T } | { status: "BLOCKED" | "RATE_LIMITED" | "AMBIGUOUS"; reasons: string[] }> {
    const decision = this.authorize(actor, req, now);
    if (!decision.allowed) return { status: "BLOCKED", reasons: decision.reasons };
    try {
      const result = await executor();
      this.executedKeys.add(req.idempotencyKey);
      return { status: "EXECUTED", result };
    } catch (err) {
      const e = err as { status?: number; code?: string; message?: string };
      if (e.status === 429 || e.code === "RATE_LIMITED") {
        return { status: "RATE_LIMITED", reasons: ["platform rate limit; retry with backoff"] };
      }
      if (e.code === "TIMEOUT" || e.code === "AMBIGUOUS") {
        this.executedKeys.add(req.idempotencyKey);
        return {
          status: "AMBIGUOUS",
          reasons: ["result ambiguous; verify platform state before any retry"],
        };
      }
      return { status: "BLOCKED", reasons: [`executor failed: ${e.message ?? "unknown"}`] };
    }
  }
}
