// R26 RETIRED AS RUNTIME TRUTH: pure logic / test fixture only.
// Canonical runtime path is the DB service named in run26/a-one-truth
// docs; nothing in app.module/domain.module wires this store.
// Run16 Worker E — lead -> client lifecycle, LOCAL DUMMY in-memory only.
// Canonical stages/statuses from @agency-os/shared (Run15). Fixes OA2-01/03/06/12
// at logic level: WON is not a dead end, conversion is gated + idempotent, and
// SIGNED can never be a staff click (provider proof required). No persistence,
// no auth wiring, no real client/contact data — fixtures supply dummy values.
import {
  CLIENT_TRANSITIONS, PROPOSAL_TRANSITIONS,
  type ClientStatus, type LeadStage, type ProposalStatus, type Role,
} from "@agency-os/shared";
import { conflict, forbidden, notFoundOpaque, validation } from "../domain/errors";

export interface LifecycleActor { id: string; role: Role; tenantId?: string | null }
export interface LeadRecord {
  id: string; companyLabel: string; source: string; niche: string;
  stage: LeadStage; ownerId?: string; tenantId?: string; // set once, at conversion
  lostReason?: string; nextFollowUpAt?: string; revision: number;
}
export interface ProposalRecord {
  id: string; leadId: string; title: string; status: ProposalStatus;
  amountPaise?: number; validUntil?: string; decidedAt?: string; revision: number;
}
/** Signature evidence from an e-sign provider callback — never a staff flag. */
export interface SignatureProof { provider: string; providerRef: string; verifiedAt: string }
export interface ClientRecord {
  id: string; leadId: string; name: string; status: ClientStatus; niche: string;
  accountManagerId?: string; onboarding: OnboardingChecklist; revision: number;
}
export interface OnboardingChecklist {
  contactsSupplied: boolean; servicesSupplied: boolean; taxProfileSupplied: boolean;
  accountManagerAssigned: boolean; agreementSigned: boolean;
}
export interface LifecycleAudit { seq: number; at: string; actorId: string; action: string; entityId: string }

const LEAD_FLOW: Record<LeadStage, readonly LeadStage[]> = {
  LEAD: ["DISCOVERY", "LOST"], DISCOVERY: ["PROPOSAL", "LOST"],
  PROPOSAL: ["SIGNED_CONTRACT", "LOST"], SIGNED_CONTRACT: ["ONBOARDING"],
  ONBOARDING: ["KICKOFF"], KICKOFF: ["MONTHLY_WORK"], MONTHLY_WORK: ["REPORT"],
  REPORT: ["RENEW"], RENEW: ["MONTHLY_WORK"], LOST: [],
};
const clone = <T>(v: T): T => structuredClone(v);
const req = (v: unknown, f: string): string => {
  if (typeof v !== "string" || !v.trim()) throw validation(`${f} is required`, "REQUIRED");
  return v.trim();
};

export class LifecycleStore {
  readonly kind = "LOCAL_DUMMY_IN_MEMORY" as const;
  private leads = new Map<string, LeadRecord>();
  private proposals = new Map<string, ProposalRecord>();
  private clients = new Map<string, ClientRecord>();
  private auditLog: LifecycleAudit[] = [];
  private counter = 0;
  constructor(private readonly now: () => Date = () => new Date()) {}

  private nextId(p: string): string { this.counter += 1; return `${p}-local-${this.counter}`; }
  private audit(actor: LifecycleActor, action: string, entityId: string): void {
    this.auditLog.push({ seq: this.auditLog.length + 1, at: this.now().toISOString(), actorId: actor.id, action, entityId });
  }
  listAudit(actor: LifecycleActor): LifecycleAudit[] {
    if (actor.role !== "SUPER_ADMIN") throw forbidden("Audit is Super Admin only");
    return clone(this.auditLog);
  }
  private requireStaff(actor: LifecycleActor): void {
    if (!["SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER"].includes(actor.role)) throw forbidden("Lead pipeline is staff-only");
  }
  private lead(actor: LifecycleActor, id: string): LeadRecord {
    this.requireStaff(actor);
    const lead = this.leads.get(id);
    // AM sees only own pipeline; opaque 404 so other leads' existence never leaks.
    if (!lead || (actor.role === "ACCOUNT_MANAGER" && lead.ownerId !== actor.id)) throw notFoundOpaque();
    return lead;
  }

  createLead(actor: LifecycleActor, dto: { companyLabel: string; source: string; niche: string; ownerId?: string; nextFollowUpAt?: string }): LeadRecord {
    this.requireStaff(actor);
    const lead: LeadRecord = {
      id: this.nextId("lead"), companyLabel: req(dto.companyLabel, "companyLabel"),
      source: req(dto.source, "source"), niche: req(dto.niche, "niche"), stage: "LEAD",
      ownerId: actor.role === "ACCOUNT_MANAGER" ? actor.id : dto.ownerId,
      nextFollowUpAt: dto.nextFollowUpAt, revision: 1,
    };
    this.leads.set(lead.id, lead); this.audit(actor, "lead.create", lead.id);
    return clone(lead);
  }
  listLeads(actor: LifecycleActor): LeadRecord[] {
    this.requireStaff(actor);
    return clone([...this.leads.values()].filter((l) => actor.role !== "ACCOUNT_MANAGER" || l.ownerId === actor.id));
  }
  moveLead(actor: LifecycleActor, id: string, to: LeadStage, opts: { lostReason?: string; expectedRevision?: number } = {}): LeadRecord {
    const lead = this.lead(actor, id);
    if (opts.expectedRevision !== undefined && opts.expectedRevision !== lead.revision)
      throw conflict(`Stale revision ${opts.expectedRevision}, current ${lead.revision}`, "STALE_REVISION");
    if (!LEAD_FLOW[lead.stage].includes(to))
      throw conflict(`Lead cannot move ${lead.stage} -> ${to} (no stage skipping)`, "INVALID_TRANSITION");
    if (to === "LOST") lead.lostReason = req(opts.lostReason, "lostReason");
    if (to === "SIGNED_CONTRACT" && ![...this.proposals.values()].some((p) => p.leadId === id && p.status === "ACCEPTED"))
      throw conflict("SIGNED_CONTRACT requires an ACCEPTED proposal first", "GATE_PROPOSAL");
    lead.stage = to; lead.revision += 1; this.audit(actor, `lead.stage.${to}`, id);
    return clone(lead);
  }

  createProposal(actor: LifecycleActor, leadId: string, dto: { title: string; amountPaise?: number; validUntil?: string }): ProposalRecord {
    const lead = this.lead(actor, leadId);
    if (lead.stage === "LOST" || lead.tenantId) throw conflict(`Cannot propose for a ${lead.stage} lead`, "INVALID_TRANSITION");
    if (dto.amountPaise !== undefined && (!Number.isSafeInteger(dto.amountPaise) || dto.amountPaise < 0))
      throw validation("amountPaise must be non-negative integer paise", "MONEY");
    const p: ProposalRecord = {
      id: this.nextId("proposal"), leadId, title: req(dto.title, "title"), status: "DRAFT",
      amountPaise: dto.amountPaise, validUntil: dto.validUntil, revision: 1,
    };
    this.proposals.set(p.id, p); this.audit(actor, "proposal.create", p.id);
    return clone(p);
  }
  transitionProposal(actor: LifecycleActor, id: string, to: ProposalStatus): ProposalRecord {
    this.requireStaff(actor);
    const p = this.proposals.get(id);
    if (!p) throw notFoundOpaque();
    this.lead(actor, p.leadId); // scope check
    if (!PROPOSAL_TRANSITIONS[p.status].includes(to))
      throw conflict(`Proposal cannot move ${p.status} -> ${to}`, "INVALID_TRANSITION");
    if (to === "ACCEPTED" && p.validUntil && this.now().getTime() > new Date(p.validUntil).getTime())
      throw conflict("Proposal validity has expired; re-issue instead of accepting", "PROPOSAL_EXPIRED");
    p.status = to; p.revision += 1;
    if (["ACCEPTED", "REJECTED", "EXPIRED", "WITHDRAWN"].includes(to)) p.decidedAt = this.now().toISOString();
    this.audit(actor, `proposal.${to.toLowerCase()}`, id);
    return clone(p);
  }

  /** Convert exactly once. Gates: SIGNED_CONTRACT stage, ACCEPTED proposal,
   *  provider signature proof, named AM. Replaying returns the same client —
   *  conversion can never duplicate a tenant (OA2-01). Client starts
   *  ONBOARDING, never ACTIVE: setup data must still be supplied. */
  convertToClient(actor: LifecycleActor, leadId: string, dto: {
    clientName: string; accountManagerId: string; signatureProof: SignatureProof;
  }): ClientRecord {
    const lead = this.lead(actor, leadId);
    if (lead.tenantId) {
      const existing = this.clients.get(lead.tenantId);
      if (existing) return clone(existing); // idempotent replay
    }
    if (lead.stage !== "SIGNED_CONTRACT")
      throw conflict(`Conversion requires SIGNED_CONTRACT, lead is ${lead.stage}`, "GATE_STAGE");
    if (![...this.proposals.values()].some((p) => p.leadId === leadId && p.status === "ACCEPTED"))
      throw conflict("Conversion requires an ACCEPTED proposal", "GATE_PROPOSAL");
    const proof = dto.signatureProof;
    if (!proof || !proof.provider?.trim() || !proof.providerRef?.trim() || Number.isNaN(Date.parse(proof.verifiedAt ?? "")))
      throw validation("Signed agreement needs provider signature proof (provider, providerRef, verifiedAt); a staff click is not a signature", "GATE_SIGNATURE");
    const client: ClientRecord = {
      id: this.nextId("client"), leadId, name: req(dto.clientName, "clientName"),
      status: "ONBOARDING", niche: lead.niche,
      accountManagerId: req(dto.accountManagerId, "accountManagerId"),
      onboarding: {
        contactsSupplied: false, servicesSupplied: false, taxProfileSupplied: false,
        accountManagerAssigned: true, agreementSigned: true,
      },
      revision: 1,
    };
    this.clients.set(client.id, client);
    lead.tenantId = client.id; lead.stage = "ONBOARDING"; lead.revision += 1;
    this.audit(actor, "lead.convert", client.id);
    return clone(client);
  }

  /** Setup-pending roster client (real brand, evidence only): no money,
   *  contacts, services or metrics are invented here — checklist starts empty
   *  and ACTIVE stays blocked until real setup supplies each item. */
  registerSetupPendingClient(actor: LifecycleActor, dto: { name: string; niche: string }): ClientRecord {
    if (actor.role !== "SUPER_ADMIN") throw forbidden("Roster registration is Super Admin only");
    const client: ClientRecord = {
      id: this.nextId("client"), leadId: "", name: req(dto.name, "name"),
      status: "SETUP_PENDING", niche: req(dto.niche, "niche"),
      onboarding: { contactsSupplied: false, servicesSupplied: false, taxProfileSupplied: false, accountManagerAssigned: false, agreementSigned: false },
      revision: 1,
    };
    this.clients.set(client.id, client); this.audit(actor, "client.setup_pending", client.id);
    return clone(client);
  }
  private client(actor: LifecycleActor, id: string): ClientRecord {
    const c = this.clients.get(id);
    const visible = c && (actor.role === "SUPER_ADMIN" || actor.role === "ADMIN" ||
      (actor.role === "ACCOUNT_MANAGER" && c.accountManagerId === actor.id) ||
      (actor.role === "CLIENT" && actor.tenantId === id));
    if (!visible) throw notFoundOpaque();
    return c;
  }
  getClient(actor: LifecycleActor, id: string): ClientRecord { return clone(this.client(actor, id)); }
  updateOnboarding(actor: LifecycleActor, id: string, patch: Partial<OnboardingChecklist> & { accountManagerId?: string }): ClientRecord {
    if (actor.role === "CLIENT" || actor.role === "TEAM") throw forbidden("Onboarding checklist is staff-only");
    const c = this.client(actor, id);
    // agreementSigned can only come from convertToClient's provider proof.
    if (patch.agreementSigned !== undefined && patch.agreementSigned !== c.onboarding.agreementSigned)
      throw validation("agreementSigned is set only by verified signature proof at conversion", "GATE_SIGNATURE");
    Object.assign(c.onboarding, patch);
    if (patch.accountManagerId) { c.accountManagerId = patch.accountManagerId; c.onboarding.accountManagerAssigned = true; }
    c.revision += 1; this.audit(actor, "client.onboarding", id);
    return clone(c);
  }
  transitionClient(actor: LifecycleActor, id: string, to: ClientStatus): ClientRecord {
    if (actor.role !== "SUPER_ADMIN" && actor.role !== "ADMIN") throw forbidden("Client lifecycle changes are Super Admin / Admin");
    const c = this.client(actor, id);
    if (!CLIENT_TRANSITIONS[c.status].includes(to))
      throw conflict(`Client cannot move ${c.status} -> ${to}`, "INVALID_TRANSITION");
    if (to === "ACTIVE") {
      const missing = Object.entries(c.onboarding).filter(([, v]) => !v).map(([k]) => k);
      if (missing.length) throw conflict(`Onboarding incomplete, missing: ${missing.join(", ")}`, "GATE_ONBOARDING");
    }
    c.status = to; c.revision += 1; this.audit(actor, `client.${to.toLowerCase()}`, id);
    return clone(c);
  }
}
