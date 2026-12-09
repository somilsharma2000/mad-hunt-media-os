// Rank-reason chip text (Run26-C, audit A-10: ranking unexplained).
// Pure: derives the visible "why here" from fields the queue already
// carries (kind/status/context) — never invents a score or input.
export interface RankableItem {
  kind: string;
  statusWord?: string;
  context?: string;
  rank?: number;
}

export function rankReason(item: RankableItem): string {
  const ctx = (item.context ?? "").toLowerCase();
  if (item.kind === "invoice" && /overdue|unpaid/.test(`${item.statusWord ?? ""} ${ctx}`.toLowerCase()))
    return "Why here: overdue money";
  if (item.kind === "ticket" && ctx.includes("breached"))
    return "Why here: SLA breached";
  if (item.kind === "ticket" && ctx.includes("due"))
    return "Why here: due today";
  if (item.kind === "approval") {
    const m = /waiting (\d+)h/.exec(ctx);
    return m ? `Why here: waiting ${m[1]}h, longest first` : "Why here: waiting on review";
  }
  if (item.kind === "setup" || item.kind === "token")
    return "Why here: setup blocks other work";
  if (item.kind === "task") return "Why here: your due work first";
  if (item.kind === "invoice") return "Why here: payment due";
  return "Why here: ranked by urgency, oldest first";
}
