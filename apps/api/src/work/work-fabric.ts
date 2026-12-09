// Run25-D (audit B-09..B-13, B-22..B-24, B-32; D-11, D-13, D-14):
// daily task/ticket fabric law — brief/priority/blocked/dependency,
// cross-craft assignment guard, ticket category routing, thread
// visibility, first-response definition, SLA pause accounting.
// Pure functions; services enforce, tests pin.
import { CRAFT_FOR_MODULE, WORK_MODULES, type CraftType, type WorkModule } from "./craft-registry";

export const TASK_PRIORITIES = ["LOW", "MEDIUM", "HIGH", "URGENT"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
/** Sort weight: URGENT/P1 lane first (B-24). */
export const TASK_PRIORITY_RANK: Record<TaskPriority, number> =
  { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };

export interface TaskBriefInput {
  title?: string;
  brief?: string;
  priority?: string;
  module?: string;
  estimateHours?: number;
  dueAt?: string;
  dependsOnTaskIds?: string[];
}

/** A task a specialist can start without a WhatsApp brief-chase (B-10):
 *  brief + priority + module are mandatory, estimate/due validated when
 *  present. Returns problems; empty = valid. */
export function validateTaskBrief(dto: TaskBriefInput): string[] {
  const problems: string[] = [];
  if (!dto.title?.trim()) problems.push("title is required");
  if (!dto.brief?.trim() || dto.brief.trim().length < 10) {
    problems.push("brief is required (>=10 chars: what done looks like)");
  }
  if (!dto.priority || !(TASK_PRIORITIES as readonly string[]).includes(dto.priority)) {
    problems.push(`priority must be one of ${TASK_PRIORITIES.join("/")}`);
  }
  if (!dto.module || !(WORK_MODULES as readonly string[]).includes(dto.module)) {
    problems.push(`module must be one of ${WORK_MODULES.join("/")}`);
  }
  if (dto.estimateHours !== undefined && !(dto.estimateHours > 0)) {
    problems.push("estimateHours must be > 0");
  }
  if (dto.dueAt !== undefined && Number.isNaN(new Date(dto.dueAt).getTime())) {
    problems.push("dueAt must be an ISO date");
  }
  if (dto.dependsOnTaskIds?.some((id) => !id?.trim())) {
    problems.push("dependsOnTaskIds must not contain blank ids");
  }
  return problems;
}

/** Cross-craft guard (B-09): module work goes to a member holding that
 *  craft, or an explicit override with a reason (audited by the caller).
 *  Cross-cutting modules (CRM/PROJECTS/APPROVALS/REPORTS) have no owning
 *  craft and are assignable to any staff member. */
export function checkCraftAssignment(input: {
  module: WorkModule;
  assigneeCrafts: readonly CraftType[];
  overrideReason?: string;
}): { ok: true; override: boolean } | { ok: false; reason: string } {
  const owning = CRAFT_FOR_MODULE[input.module];
  if (!owning) return { ok: true, override: false };
  if (input.assigneeCrafts.includes(owning)) return { ok: true, override: false };
  if (input.overrideReason?.trim()) return { ok: true, override: true };
  return {
    ok: false,
    reason: `${input.module} work belongs to ${owning}; assignee holds ` +
      `[${input.assigneeCrafts.join(", ") || "no craft"}]. ` +
      `Reassign or pass overrideReason (audited).`,
  };
}

/** Blocked needs a reason a human can act on (B-10); unblocking clears it. */
export function validateBlockedTransition(to: string, blockedReason?: string): string[] {
  if (to === "BLOCKED" && (!blockedReason?.trim() || blockedReason.trim().length < 5)) {
    return ["blockedReason is required (>=5 chars) when moving a task to BLOCKED"];
  }
  return [];
}

/** A task may start only when every dependency is DONE (B-10). Unknown
 *  dependency ids are a problem, never silently ignored. */
export function dependencyProblems(
  dependsOnTaskIds: readonly string[],
  statusById: ReadonlyMap<string, string>,
): string[] {
  const problems: string[] = [];
  for (const id of dependsOnTaskIds) {
    const status = statusById.get(id);
    if (status === undefined) problems.push(`dependency ${id} does not exist`);
    else if (status !== "DONE") problems.push(`dependency ${id} is ${status}, not DONE`);
  }
  return problems;
}

// --- Tickets: category → craft routing (B-12) ------------------------------
export const TICKET_CATEGORIES = [
  "WEBSITE", "ADS", "SEO", "CONTENT", "DESIGN", "SHOOT", "BRANDING",
  "BILLING", "WHATSAPP", "ACCESS", "GENERAL",
] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

export const TICKET_ROUTE: Record<TicketCategory, CraftType> = {
  WEBSITE: "WEBSITE", ADS: "ADS", SEO: "SEO", CONTENT: "CONTENT",
  DESIGN: "DESIGNER", SHOOT: "SHOOT", BRANDING: "BRANDING",
  BILLING: "FINANCE_OPS", WHATSAPP: "SUPPORT", ACCESS: "SUPPORT",
  GENERAL: "SUPPORT",
};

/** Route a ticket to its fixing craft. Unknown category is refused, not
 *  dumped on Support by default — a P1 must reach the fixer (B-12). */
export function routeTicketCategory(category: string | undefined): CraftType {
  if (!category || !(TICKET_CATEGORIES as readonly string[]).includes(category)) {
    throw new Error(`ticket category must be one of ${TICKET_CATEGORIES.join("/")}`);
  }
  return TICKET_ROUTE[category as TicketCategory];
}

// --- Thread visibility + first response (B-13, D-13/D-14) ------------------
export interface ThreadMessageLike {
  id: string;
  authorId: string;
  authorRole: string;
  body: string;
  internal: boolean;
  createdAt: string;
}

/** Client sees the client-visible thread only; internal notes never leak.
 *  Staff see everything, oldest→newest (full thread, no 200-cap hiding). */
export function projectTicketThread<T extends ThreadMessageLike>(
  messages: readonly T[], viewerRole: string,
): T[] {
  return [...messages]
    .filter((m) => !(viewerRole === "CLIENT" && m.internal))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** First response = first CLIENT-VISIBLE staff message. An internal note
 *  does not stop the SLA clock (D-14). */
export function isFirstResponseMessage(m: ThreadMessageLike): boolean {
  return !m.internal && m.authorRole !== "CLIENT";
}
export function firstResponseAt(messages: readonly ThreadMessageLike[]): string | null {
  const hits = projectTicketThread(messages, "TEAM").filter(isFirstResponseMessage);
  return hits.length ? hits[0].createdAt : null;
}

// --- SLA pause accounting (B-32, D-14) -------------------------------------
export interface SlaPause { pausedAt: string; resumedAt?: string; reason: string }

/** Effective due time with pauses added back. An open pause freezes the
 *  clock at `now` (due shifts by the elapsed pause so far). Pause without
 *  a reason is invalid — waiting-on-client must be stated (D-06 law). */
export function slaEffectiveDueAt(dueAt: string, pauses: readonly SlaPause[], now: Date): string {
  let shiftMs = 0;
  for (const p of pauses) {
    if (!p.reason?.trim()) throw new Error("SLA pause requires a reason");
    const start = new Date(p.pausedAt).getTime();
    const end = p.resumedAt ? new Date(p.resumedAt).getTime() : now.getTime();
    if (Number.isNaN(start) || Number.isNaN(end) || end < start) {
      throw new Error("SLA pause interval is invalid");
    }
    shiftMs += end - start;
  }
  return new Date(new Date(dueAt).getTime() + shiftMs).toISOString();
}
