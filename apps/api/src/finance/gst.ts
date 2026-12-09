// apps/api/src/finance/gst.ts
// GST computation. Razorpay does NOT compute GST — the app does.
// Intra-state: CGST 9% + SGST 9%. Inter-state: IGST 18% (shared GST const;
// CA confirms SAC/rate before real invoicing).
// ALL money is integer paise; float money is rejected, never rounded into
// existence. Tax is rounded to the NEAREST RUPEE (seed arithmetic:
// 9% of 40,127 = 3,611.43 -> 3,611; 18% of 100,637 = 18,114.66 -> 18,115),
// computed with BigInt integer arithmetic so no float ever touches money.
import { GST } from "@agency-os/shared";

export interface GstBreakdown {
  basePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
}

/** Guard: a money value must be a non-negative safe integer (paise). */
export function assertPaise(value: number, field = "amountPaise"): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid money: ${field} must be a non-negative integer number of paise, got ${value}. Float money is never accepted.`);
  }
  return value;
}

export function computeGst(basePaise: number, interState: boolean): GstBreakdown {
  return computeGstAtRate(basePaise, interState, GST.igstPct * 100);
}

/** GST at an explicit rate (basis points, from TaxProfile.gstRateBps —
 *  D-16: the rate is data, not a hard-coded 18% assumption; CA confirms
 *  SAC/rate before real invoicing). Total tax rounded to nearest rupee;
 *  intra-state split halves it (odd rupee to CGST) so cgst+sgst == igst
 *  at the same rate, always. */
export function computeGstAtRate(basePaise: number, interState: boolean, gstRateBps: number): GstBreakdown {
  assertPaise(basePaise, "basePaise");
  if (!Number.isSafeInteger(gstRateBps) || gstRateBps < 0 || gstRateBps > 10000) {
    throw new Error(`Invalid GST rate: gstRateBps must be an integer 0..10000, got ${gstRateBps}.`);
  }
  // Per-component rounding to nearest rupee (seed arithmetic preserved:
  // CGST and SGST each round separately, so intra-state total can differ
  // by a rupee from IGST at the same rate — that is the existing law).
  const component = (bps: number): number =>
    Number(((BigInt(basePaise) * BigInt(bps) + 500_000n) / 1_000_000n) * 100n);
  if (interState) {
    const igstPaise = component(gstRateBps);
    return { basePaise, cgstPaise: 0, sgstPaise: 0, igstPaise, totalPaise: basePaise + igstPaise };
  }
  const cgstPaise = component(Math.ceil(gstRateBps / 2));
  const sgstPaise = component(Math.floor(gstRateBps / 2));
  return { basePaise, cgstPaise, sgstPaise, igstPaise: 0, totalPaise: basePaise + cgstPaise + sgstPaise };
}

// --- Place-of-supply derivation (D-16) -------------------------------------
// Inter-state is DERIVED from agency vs client state, never trusted from
// a caller boolean. State identity comes from a GSTIN prefix (first two
// digits) or an explicit state code/name; conflicting or missing inputs
// refuse — guessing a tax jurisdiction silently is how wrong GST ships.
const STATE_NAMES: Record<string, string> = {
  "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab",
  "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana", "07": "Delhi",
  "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim",
  "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur",
  "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam",
  "19": "West Bengal", "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh",
  "23": "Madhya Pradesh", "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu",
  "27": "Maharashtra", "29": "Karnataka", "30": "Goa", "31": "Lakshadweep",
  "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
  "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh",
  "38": "Ladakh",
};
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export interface TaxPartyInput {
  gstin?: string | null;
  /** State code ("08"), "Rajasthan (08)", or a state name. */
  placeOfSupply?: string | null;
  stateCode?: string | null;
}

export function stateCodeOf(party: TaxPartyInput, label: string): string {
  const found = new Set<string>();
  const gstin = party.gstin?.trim().toUpperCase();
  if (gstin) {
    if (!GSTIN_RE.test(gstin)) throw new Error(`Invalid ${label} GSTIN format; refusing to derive place of supply.`);
    found.add(gstin.slice(0, 2));
  }
  for (const raw of [party.stateCode, party.placeOfSupply]) {
    const v = raw?.trim();
    if (!v) continue;
    const codeMatch = v.match(/\b([0-9]{2})\b/);
    if (codeMatch) { found.add(codeMatch[1]); continue; }
    const byName = Object.entries(STATE_NAMES).find(([, n]) => n.toLowerCase() === v.toLowerCase());
    if (!byName) throw new Error(`Unknown ${label} place of supply "${v}"; refusing to guess GST jurisdiction.`);
    found.add(byName[0]);
  }
  if (found.size === 0) throw new Error(`Missing ${label} GSTIN/place of supply; cannot derive inter-state vs intra-state.`);
  if (found.size > 1) throw new Error(`Conflicting ${label} state inputs (${[...found].join(", ")}); refusing to derive place of supply.`);
  const [code] = found;
  if (!STATE_NAMES[code]) throw new Error(`Unknown ${label} GST state code ${code}; refusing to derive place of supply.`);
  return code;
}

export interface PlaceOfSupply {
  agencyStateCode: string;
  clientStateCode: string;
  placeOfSupply: string; // client state name — the supply destination
  interState: boolean;
}

export function derivePlaceOfSupply(agency: TaxPartyInput, client: TaxPartyInput): PlaceOfSupply {
  const agencyStateCode = stateCodeOf(agency, "agency");
  const clientStateCode = stateCodeOf(client, "client");
  return {
    agencyStateCode, clientStateCode,
    placeOfSupply: STATE_NAMES[clientStateCode],
    interState: agencyStateCode !== clientStateCode,
  };
}

/** Frozen tax snapshot taken at issue (D-16): derivation inputs + rate +
 *  SAC + lines + totals in one immutable record, so a later TaxProfile
 *  edit can never rewrite what an issued invoice charged. Persist into
 *  Invoice.lineItems / placeOfSupply / sacCode on the DB path. */
export interface InvoiceTaxSnapshot extends GstBreakdown {
  interState: boolean;
  agencyStateCode: string;
  clientStateCode: string;
  placeOfSupply: string;
  sacCode: string | null;
  gstRateBps: number;
  lines: readonly { description: string | null; quantity: number; unitPaise: number; discountPaise: number; lineBasePaise: number }[];
  discountPaise: number;
  snapshotAt: string;
}

export function buildInvoiceTaxSnapshot(input: {
  agency: TaxPartyInput;
  client: TaxPartyInput;
  lines: InvoiceLineInput[];
  sacCode?: string | null;
  gstRateBps?: number;
  now?: Date;
}): InvoiceTaxSnapshot {
  const pos = derivePlaceOfSupply(input.agency, input.client);
  const gstRateBps = input.gstRateBps ?? GST.igstPct * 100;
  const totals = computeInvoiceTotals(input.lines, pos.interState);
  // Recompute at the explicit rate (computeInvoiceTotals uses the shared
  // default); totals.basePaise/line bases are rate-independent.
  const gst = computeGstAtRate(totals.basePaise, pos.interState, gstRateBps);
  assertInvoiceMath(gst);
  const snapshot: InvoiceTaxSnapshot = {
    ...gst, interState: pos.interState,
    agencyStateCode: pos.agencyStateCode, clientStateCode: pos.clientStateCode,
    placeOfSupply: pos.placeOfSupply,
    sacCode: input.sacCode?.trim() || null, gstRateBps,
    lines: input.lines.map((l, i) => ({
      description: l.description?.trim() || null, quantity: l.quantity,
      unitPaise: l.unitPaise, discountPaise: l.discountPaise ?? 0,
      lineBasePaise: totals.lineBasePaise[i],
    })),
    discountPaise: totals.discountPaise,
    snapshotAt: (input.now ?? new Date()).toISOString(),
  };
  return Object.freeze({ ...snapshot, lines: Object.freeze(snapshot.lines.map((l) => Object.freeze(l))) });
}

export interface InvoiceLineInput {
  description?: string;
  /** Whole units only; fractional quantity must be modelled as unitPaise. */
  quantity: number;
  unitPaise: number;
  discountPaise?: number;
}

export interface InvoiceTotals extends GstBreakdown {
  lineBasePaise: number[];
  discountPaise: number;
}

/** Invoice totals derived from lines: base = Σ(qty×unit − discount), then GST.
 *  A discount larger than its line, an empty invoice, or any float is refused. */
export function computeInvoiceTotals(lines: InvoiceLineInput[], interState: boolean): InvoiceTotals {
  if (!Array.isArray(lines) || lines.length === 0) throw new Error("Invalid invoice: at least one line is required.");
  const lineBasePaise: number[] = [];
  let discountPaise = 0;
  for (const [i, line] of lines.entries()) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) {
      throw new Error(`Invalid invoice line ${i}: quantity must be a positive integer, got ${line.quantity}.`);
    }
    assertPaise(line.unitPaise, `lines[${i}].unitPaise`);
    const discount = assertPaise(line.discountPaise ?? 0, `lines[${i}].discountPaise`);
    const gross = line.quantity * line.unitPaise;
    if (!Number.isSafeInteger(gross)) throw new Error(`Invalid invoice line ${i}: amount exceeds safe integer paise.`);
    if (discount > gross) throw new Error(`Invalid invoice line ${i}: discount exceeds line amount.`);
    lineBasePaise.push(gross - discount);
    discountPaise += discount;
  }
  const basePaise = lineBasePaise.reduce((a, b) => a + b, 0);
  const gst = computeGst(basePaise, interState);
  assertInvoiceMath(gst);
  return { ...gst, lineBasePaise, discountPaise };
}

/** Invariant: total = base + tax, every field integer paise, and exactly one
 *  tax shape (CGST+SGST xor IGST). A row that fails is never saved. */
export function assertInvoiceMath(b: GstBreakdown): void {
  for (const [field, v] of Object.entries(b)) assertPaise(v, field);
  if (b.igstPaise > 0 && (b.cgstPaise > 0 || b.sgstPaise > 0)) {
    throw new Error("Invoice math broken: IGST and CGST/SGST cannot both apply. Refusing to save.");
  }
  if (b.basePaise + b.cgstPaise + b.sgstPaise + b.igstPaise !== b.totalPaise) {
    throw new Error(`Invoice math broken: base ${b.basePaise} + tax does not equal total ${b.totalPaise}. Refusing to save.`);
  }
}
