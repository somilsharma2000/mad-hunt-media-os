// R28-A operations wire types + validators. Pure (no imports) so the
// node test runner can exercise them directly; callers live in
// operations.ts. Money null is never coerced; one bad row poisons a
// list read.
// ------------------------------------------------------------ wire types
export type OpsHomeSummary = {
  rosterTotal: number; setupPending: number; onboarding: number;
  active: number; paused: number; offboarding: number;
  archived: number; churned: number;
  retainerTotal: number | null; currency: string | null; source: string;
};
export type OpsClientMoney = {
  clientId: string; retainerAmount: number | null; currency: string;
};
export type OpsUser = {
  id: string; name: string; role: string; specialist?: string;
  contactType?: string; clientId?: string;
  capacityHoursPerWeek: number | null; active: boolean;
};
export type OpsGrant = {
  id: string; userId: string; permission: string; clientId?: string;
  expiresAt: string | null; revokedAt?: string; grantedBy: string;
};
export type OpsWorkload = {
  userId: string; capacityHoursPerWeek: number | null;
  allocatedOpenHours: number; remainingHours: number | null;
  openTaskCount: number;
};
export type OpsAssignment = {
  id: string; userId: string; clientId: string; kind: string; active: boolean;
};
export type OpsLead = {
  id: string; name: string; status: string; ownerId?: string;
  estimatedValue?: number;
};
export type OpsProject = { id: string; clientId: string; title: string; status: string };
export type OpsTaskDetail = {
  id: string; projectId: string; clientId: string; title: string;
  status: string; assigneeId?: string; priority?: string; module?: string;
  brief?: string; blockedReason?: string;
};
export type OpsReport = {
  id: string; clientId: string; title: string; status: string;
  makerId: string; sections: Record<string, string>;
  verdict?: string; badNews?: string; version: number; revision: number;
  approvedBy?: string; publishedAt?: string;
};
export type OpsFile = {
  id: string; clientId: string; name: string; mime?: string;
  sizeBytes?: number; visibility: string;
};
export type OpsAgreement = { id: string; clientId: string; status: string };
export type OpsSetting = {
  key: string; value: unknown; updatedBy: string; updatedAt: string;
};
export type OpsAuditEvent = {
  id: string; seq: number; at: string; actorId: string; action: string;
  entityType: string; entityId: string;
};

// ------------------------------------------------------------ validators
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const optStr = (v: unknown): string | undefined => (str(v) ? v : undefined);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const numOrNull = (v: unknown): number | null | undefined =>
  v === null ? null : num(v) ? v : undefined;

export function parseHomeSummary(v: unknown): OpsHomeSummary | null {
  if (!isRecord(v)) return null;
  const counts = ["rosterTotal", "setupPending", "onboarding", "active",
    "paused", "offboarding", "archived", "churned"] as const;
  for (const k of counts) if (!num(v[k])) return null;
  const retainerTotal = numOrNull(v.retainerTotal);
  if (retainerTotal === undefined) return null;
  if (v.currency !== null && !str(v.currency)) return null;
  if (!str(v.source)) return null;
  return {
    rosterTotal: v.rosterTotal as number, setupPending: v.setupPending as number,
    onboarding: v.onboarding as number, active: v.active as number,
    paused: v.paused as number, offboarding: v.offboarding as number,
    archived: v.archived as number, churned: v.churned as number,
    retainerTotal, currency: v.currency as string | null, source: v.source,
  };
}
export function parseClientMoney(v: unknown): OpsClientMoney | null {
  if (!isRecord(v) || !str(v.clientId) || !str(v.currency)) return null;
  const retainerAmount = numOrNull(v.retainerAmount);
  if (retainerAmount === undefined) return null;
  return { clientId: v.clientId, retainerAmount, currency: v.currency };
}
export function parseUser(v: unknown): OpsUser | null {
  if (!isRecord(v) || !str(v.id) || !str(v.name) || !str(v.role) ||
      typeof v.active !== "boolean") return null;
  const capacity = numOrNull(v.capacityHoursPerWeek);
  if (capacity === undefined) return null;
  return {
    id: v.id, name: v.name, role: v.role, active: v.active,
    capacityHoursPerWeek: capacity, specialist: optStr(v.specialist),
    contactType: optStr(v.contactType), clientId: optStr(v.clientId),
  };
}
export function parseGrant(v: unknown): OpsGrant | null {
  if (!isRecord(v) || !str(v.id) || !str(v.userId) || !str(v.permission) ||
      !str(v.grantedBy)) return null;
  if (v.expiresAt !== null && !str(v.expiresAt)) return null;
  return {
    id: v.id, userId: v.userId, permission: v.permission,
    expiresAt: v.expiresAt as string | null, grantedBy: v.grantedBy,
    clientId: optStr(v.clientId), revokedAt: optStr(v.revokedAt),
  };
}
export function parseWorkload(v: unknown): OpsWorkload | null {
  if (!isRecord(v) || !str(v.userId) || !num(v.allocatedOpenHours) ||
      !num(v.openTaskCount)) return null;
  const capacity = numOrNull(v.capacityHoursPerWeek);
  const remaining = numOrNull(v.remainingHours);
  if (capacity === undefined || remaining === undefined) return null;
  return {
    userId: v.userId, capacityHoursPerWeek: capacity,
    allocatedOpenHours: v.allocatedOpenHours, remainingHours: remaining,
    openTaskCount: v.openTaskCount,
  };
}
export function parseAssignment(v: unknown): OpsAssignment | null {
  if (!isRecord(v) || !str(v.id) || !str(v.userId) || !str(v.clientId) ||
      !str(v.kind) || typeof v.active !== "boolean") return null;
  return { id: v.id, userId: v.userId, clientId: v.clientId, kind: v.kind, active: v.active };
}
export function parseLead(v: unknown): OpsLead | null {
  if (!isRecord(v) || !str(v.id) || !str(v.name) || !str(v.status)) return null;
  return {
    id: v.id, name: v.name, status: v.status, ownerId: optStr(v.ownerId),
    // Money is SA-only projection; absent stays absent, never 0.
    ...(num(v.estimatedValue) ? { estimatedValue: v.estimatedValue } : {}),
  };
}
export function parseProject(v: unknown): OpsProject | null {
  if (!isRecord(v) || !str(v.id) || !str(v.clientId) || !str(v.title) ||
      !str(v.status)) return null;
  return { id: v.id, clientId: v.clientId, title: v.title, status: v.status };
}
export function parseTaskDetail(v: unknown): OpsTaskDetail | null {
  if (!isRecord(v) || !str(v.id) || !str(v.projectId) || !str(v.clientId) ||
      !str(v.title) || !str(v.status)) return null;
  return {
    id: v.id, projectId: v.projectId, clientId: v.clientId, title: v.title,
    status: v.status, assigneeId: optStr(v.assigneeId),
    priority: optStr(v.priority), module: optStr(v.module),
    brief: optStr(v.brief), blockedReason: optStr(v.blockedReason),
  };
}
export function parseReport(v: unknown): OpsReport | null {
  if (!isRecord(v) || !str(v.id) || !str(v.clientId) || !str(v.title) ||
      !str(v.status) || typeof v.makerId !== "string" ||
      !num(v.version) || !num(v.revision) || !isRecord(v.sections)) return null;
  const sections: Record<string, string> = {};
  for (const [k, val] of Object.entries(v.sections)) {
    if (typeof val !== "string") return null;
    sections[k] = val;
  }
  return {
    id: v.id, clientId: v.clientId, title: v.title, status: v.status,
    makerId: v.makerId, sections, version: v.version, revision: v.revision,
    verdict: optStr(v.verdict), badNews: optStr(v.badNews),
    approvedBy: optStr(v.approvedBy), publishedAt: optStr(v.publishedAt),
  };
}
export function parseFile(v: unknown): OpsFile | null {
  if (!isRecord(v) || !str(v.id) || !str(v.clientId) || !str(v.name) ||
      !str(v.visibility)) return null;
  return {
    id: v.id, clientId: v.clientId, name: v.name, visibility: v.visibility,
    mime: optStr(v.mime), ...(num(v.sizeBytes) ? { sizeBytes: v.sizeBytes } : {}),
  };
}
export function parseAgreement(v: unknown): OpsAgreement | null {
  // Status is a plain string: DB contract statuses (ACTIVE, EXPIRING…)
  // are wider than the legacy AgreementStatus union; render as-is.
  if (!isRecord(v) || !str(v.id) || !str(v.clientId) || !str(v.status)) return null;
  return { id: v.id, clientId: v.clientId, status: v.status };
}
export function parseSetting(v: unknown): OpsSetting | null {
  if (!isRecord(v) || !str(v.key) || typeof v.updatedBy !== "string" ||
      !str(v.updatedAt) || !("value" in v)) return null;
  return { key: v.key, value: v.value, updatedBy: v.updatedBy, updatedAt: v.updatedAt };
}
export function parseAuditEvent(v: unknown): OpsAuditEvent | null {
  if (!isRecord(v) || !str(v.id) || !num(v.seq) || !str(v.at) ||
      !str(v.actorId) || !str(v.action)) return null;
  return {
    id: v.id, seq: v.seq, at: v.at, actorId: v.actorId, action: v.action,
    entityType: typeof v.entityType === "string" ? v.entityType : "",
    entityId: typeof v.entityId === "string" ? v.entityId : "",
  };
}
export const listOf = <T>(parse: (v: unknown) => T | null) => (v: unknown): T[] | null => {
  if (!Array.isArray(v)) return null;
  const out: T[] = [];
  for (const item of v) {
    const parsed = parse(item);
    if (!parsed) return null; // one bad row poisons the read
    out.push(parsed);
  }
  return out;
};
