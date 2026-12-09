// R26 RETIRED AS RUNTIME TRUTH: pure logic / test fixture only.
// Canonical runtime path is the DB service named in run26/a-one-truth
// docs; nothing in app.module/domain.module wires this store.
// Run16 Worker E — F-120 tracker, LOCAL DUMMY in-memory only.
// OA6-17: deadline real (WhatsApp-only cut-off 2026-12-31), inventory unknown,
// OS tracked none of it. This is the state machine + honest readiness math.
// It seeds NO accounts: an empty inventory reports UNKNOWN, never 100% ready.
// Integrations are Super-Admin-only, so every verb here is SA-only.
import type { F120ItemStatus, Role } from "@agency-os/shared";
import { conflict, forbidden, notFoundOpaque, validation } from "./errors";

export const F120_DEADLINE = "2026-12-31T23:59:59.999Z";
export interface F120Actor { id: string; role: Role }
export interface F120Item {
  id: string; surface: string; accountLabel?: string; tenantId?: string | null;
  status: F120ItemStatus; ownerId?: string; dueDate: string;
  evidenceNote?: string; blockedReason?: string; verifiedAt?: string; verifiedById?: string;
  revision: number;
}
export interface F120Summary {
  total: number; byStatus: Record<F120ItemStatus, number>;
  readiness: "UNKNOWN" | "IN_PROGRESS" | "READY";
  /** null when inventory is empty — unknown is not 100%. */
  readyPct: number | null;
  overdueIds: string[]; blockedIds: string[]; atRiskIds: string[]; unownedIds: string[];
  deadline: string; daysToDeadline: number;
}
const FLOW: Record<F120ItemStatus, readonly F120ItemStatus[]> = {
  NOT_STARTED: ["INVENTORIED", "BLOCKED", "NOT_APPLICABLE"],
  INVENTORIED: ["IN_PROGRESS", "BLOCKED", "NOT_APPLICABLE"],
  IN_PROGRESS: ["VERIFIED", "BLOCKED", "NOT_APPLICABLE"],
  BLOCKED: ["IN_PROGRESS", "NOT_APPLICABLE"],
  VERIFIED: [], NOT_APPLICABLE: [],
};
const clone = <T>(v: T): T => structuredClone(v);
const req = (v: unknown, f: string): string => {
  if (typeof v !== "string" || !v.trim()) throw validation(`${f} is required`, "REQUIRED");
  return v.trim();
};

export class F120Tracker {
  readonly kind = "LOCAL_DUMMY_IN_MEMORY" as const;
  private items = new Map<string, F120Item>();
  private counter = 0;
  constructor(private readonly now: () => Date = () => new Date()) {}

  private requireSA(actor: F120Actor): void {
    if (actor.role !== "SUPER_ADMIN") throw forbidden("F-120 / integrations are Super Admin only");
  }
  /** Inventory one surface/account the founder actually supplied. */
  addItem(actor: F120Actor, dto: { surface: string; accountLabel?: string; tenantId?: string | null; ownerId?: string; dueDate?: string }): F120Item {
    this.requireSA(actor);
    this.counter += 1;
    const item: F120Item = {
      id: `f120-local-${this.counter}`, surface: req(dto.surface, "surface"),
      accountLabel: dto.accountLabel, tenantId: dto.tenantId ?? null,
      status: "NOT_STARTED", ownerId: dto.ownerId,
      dueDate: dto.dueDate ?? F120_DEADLINE, revision: 1,
    };
    if (Number.isNaN(Date.parse(item.dueDate))) throw validation("dueDate must be an ISO date", "DATE");
    this.items.set(item.id, item);
    return clone(item);
  }
  list(actor: F120Actor): F120Item[] { this.requireSA(actor); return clone([...this.items.values()]); }

  transition(actor: F120Actor, id: string, to: F120ItemStatus, opts: {
    evidenceNote?: string; blockedReason?: string; ownerId?: string; expectedRevision?: number;
  } = {}): F120Item {
    this.requireSA(actor);
    const item = this.items.get(id);
    if (!item) throw notFoundOpaque();
    if (opts.expectedRevision !== undefined && opts.expectedRevision !== item.revision)
      throw conflict(`Stale revision ${opts.expectedRevision}, current ${item.revision}`, "STALE_REVISION");
    if (!FLOW[item.status].includes(to))
      throw conflict(`F-120 item cannot move ${item.status} -> ${to}`, "INVALID_TRANSITION");
    if (opts.ownerId) item.ownerId = opts.ownerId;
    if (to === "IN_PROGRESS" && !item.ownerId)
      throw validation("An owner is required before work starts", "GATE_OWNER");
    if (to === "BLOCKED") item.blockedReason = req(opts.blockedReason, "blockedReason");
    if (to === "NOT_APPLICABLE") item.evidenceNote = req(opts.evidenceNote, "evidenceNote (why N/A)");
    if (to === "VERIFIED") {
      item.evidenceNote = req(opts.evidenceNote, "evidenceNote (what was verified)");
      if (item.ownerId === actor.id)
        throw forbidden("Verifier cannot be the item owner (maker != checker)", "SELF_VERIFY");
      item.verifiedAt = this.now().toISOString(); item.verifiedById = actor.id;
    }
    if (to === "IN_PROGRESS") item.blockedReason = undefined;
    item.status = to; item.revision += 1;
    return clone(item);
  }

  summary(actor: F120Actor): F120Summary {
    this.requireSA(actor);
    const now = this.now();
    const byStatus = { NOT_STARTED: 0, INVENTORIED: 0, IN_PROGRESS: 0, VERIFIED: 0, BLOCKED: 0, NOT_APPLICABLE: 0 } as Record<F120ItemStatus, number>;
    const overdueIds: string[] = [], blockedIds: string[] = [], atRiskIds: string[] = [], unownedIds: string[] = [];
    for (const item of this.items.values()) {
      byStatus[item.status] += 1;
      const open = item.status !== "VERIFIED" && item.status !== "NOT_APPLICABLE";
      if (!open) continue;
      const due = new Date(item.dueDate).getTime();
      if (due < now.getTime()) overdueIds.push(item.id);
      else if (due - now.getTime() <= 30 * 86_400_000) atRiskIds.push(item.id);
      if (item.status === "BLOCKED") blockedIds.push(item.id);
      if (!item.ownerId) unownedIds.push(item.id);
    }
    const total = this.items.size;
    const done = byStatus.VERIFIED + byStatus.NOT_APPLICABLE;
    return {
      total, byStatus,
      readiness: total === 0 ? "UNKNOWN" : done === total ? "READY" : "IN_PROGRESS",
      readyPct: total === 0 ? null : Math.floor((done * 100) / total),
      overdueIds, blockedIds, atRiskIds, unownedIds,
      deadline: F120_DEADLINE,
      daysToDeadline: Math.ceil((new Date(F120_DEADLINE).getTime() - now.getTime()) / 86_400_000),
    };
  }
}
