// R35-A craft/wiring contracts. Parsers validate server bodies only;
// nothing here invents rows, states, or success. Secret-shaped keys are
// dropped. NOT_CONNECTED / setup-pending states pass through verbatim
// so the UI can never relabel them as connected/sent/synced.
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const SECRET_KEY = /secret|token|password|credential|api[_-]?key/i;

export type CraftRow = {
  id: string | null;
  label: string;
  status: string | null;
  version: number | null;
  fields: Record<string, string>;
};

export function parseCraftRow(v: unknown): CraftRow | null {
  if (!isRecord(v)) return null;
  const label = [v.title, v.name, v.claimText, v.summary, v.niche, v.id]
    .find(str);
  if (!label) return null;
  const fields: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) {
    if (SECRET_KEY.test(k) || val === null || val === undefined) continue;
    if (typeof val === "string" || typeof val === "number" || typeof val === "boolean")
      fields[k] = String(val);
    else if (Array.isArray(val) && val.every((x) => typeof x === "string"))
      fields[k] = val.join(", ");
  }
  return {
    id: str(v.id) ? v.id : null,
    label,
    status: str(v.status) ? v.status : null,
    version: typeof v.version === "number" ? v.version : null,
    fields,
  };
}

export type CraftPage = {
  items: CraftRow[];
  hasMore: boolean;
  nextOffset: number | null;
};

/** R34-E pagination contract: hasMore/nextOffset come from the server;
 *  a page without them is invalid, never guessed from page size. */
export function parseCraftPage(v: unknown): CraftPage | null {
  if (!isRecord(v) || !Array.isArray(v.items)) return null;
  if (typeof v.hasMore !== "boolean") return null;
  if (v.nextOffset !== null && typeof v.nextOffset !== "number") return null;
  if (v.hasMore && typeof v.nextOffset !== "number") return null;
  const items = v.items.map(parseCraftRow);
  if (items.some((i) => i === null)) return null;
  return { items: items as CraftRow[], hasMore: v.hasMore, nextOffset: v.nextOffset };
}

/** Lists without pagination (observations, applied KPI, templates). */
export function parseCraftItems(v: unknown): CraftRow[] | null {
  if (!isRecord(v) || !Array.isArray(v.items)) return null;
  const items = v.items.map(parseCraftRow);
  return items.some((i) => i === null) ? null : (items as CraftRow[]);
}

export type DeletedAck = { deleted: true; id: string };
export function parseDeletedAck(v: unknown): DeletedAck | null {
  return isRecord(v) && v.deleted === true && str(v.id)
    ? { deleted: true, id: v.id } : null;
}

export type KpiSlot = {
  slot: string; requiredSource: string; allowedSourceKinds: string[];
  lagged: boolean; derived: boolean;
};
export type KpiTemplate = { niche: string; slots: KpiSlot[] };

function parseKpiSlot(v: unknown): KpiSlot | null {
  if (!isRecord(v) || !str(v.slot) || !str(v.requiredSource)) return null;
  if (!Array.isArray(v.allowedSourceKinds) ||
      !v.allowedSourceKinds.every((x) => typeof x === "string")) return null;
  return {
    slot: v.slot, requiredSource: v.requiredSource,
    allowedSourceKinds: v.allowedSourceKinds as string[],
    lagged: v.lagged === true, derived: v.derived === true,
  };
}
export function parseKpiTemplate(v: unknown): KpiTemplate | null {
  if (!isRecord(v) || !str(v.niche) || !Array.isArray(v.slots)) return null;
  const slots = v.slots.map(parseKpiSlot);
  return slots.some((s) => s === null)
    ? null : { niche: v.niche, slots: slots as KpiSlot[] };
}
export function parseKpiTemplates(v: unknown): KpiTemplate[] | null {
  if (!isRecord(v) || !Array.isArray(v.items)) return null;
  const items = v.items.map(parseKpiTemplate);
  return items.some((i) => i === null) ? null : (items as KpiTemplate[]);
}

/** Wiring report: curated, honest summary of a server body. State
 *  fields are quoted verbatim; counts only from real arrays. */
export type WiringReport = {
  headline: string;
  lines: string[];
  notConnected: boolean;
};
const STATE_KEYS = ["state", "senderState", "outboundProviders", "adapterState",
  "connectionState", "status", "tier"] as const;

export function parseWiringReport(v: unknown): WiringReport | null {
  if (!isRecord(v)) return null;
  const lines: string[] = [];
  let notConnected = false;
  for (const k of STATE_KEYS) {
    if (str(v[k])) {
      lines.push(`${k}: ${v[k]}`);
      if (/NOT_CONNECTED|SETUP_PENDING|PROVIDER_UNAVAILABLE/.test(v[k] as string))
        notConnected = true;
    }
  }
  for (const [k, val] of Object.entries(v)) {
    if (SECRET_KEY.test(k) || (STATE_KEYS as readonly string[]).includes(k)) continue;
    if (Array.isArray(val)) lines.push(`${k}: ${val.length} item(s)`);
    else if (typeof val === "number" || typeof val === "boolean")
      lines.push(`${k}: ${String(val)}`);
    else if (k === "note" && str(val)) lines.push(val);
    else if (k === "valuesSource" && str(val)) lines.push(`values: ${val}`);
  }
  if (isRecord(v.tiers))
    for (const [k, val] of Object.entries(v.tiers))
      if (str(val) || typeof val === "number") lines.push(`${k}: ${String(val)}`);
  if (Array.isArray(v.connections))
    for (const c of v.connections)
      if (isRecord(c) && str(c.type))
        lines.push(`${c.type}: ${str(c.connectionState) ? c.connectionState : "unknown"}` +
          ` (adapter ${str(c.adapterState) ? c.adapterState : "unknown"})`);
  if (lines.length === 0) return null;
  const state = STATE_KEYS.map((k) => v[k]).find(str);
  return {
    headline: state ?? "Server report received",
    lines, notConnected,
  };
}

/** Deep-link builder (exact object links into /operations blocks). */
export function craftDeepLink(params: Record<string, string>, block: string): string {
  const q = new URLSearchParams(params).toString();
  return `/operations${q ? `?${q}` : ""}#${block}`;
}
