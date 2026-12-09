// R26-B (R25F-02): competitors are manual, dated, source-labelled
// observations only. No scraping, no estimated/fake metrics. The client
// projection is opt-in per competitor AND per observation, unexpired,
// and strips every internal field.
import { identifiableDataProblems } from "./identifiable-data";

export const COMPETITOR_SOURCES = [
  "MANUAL_PUBLIC_PAGE", "MANUAL_IN_PERSON", "MANUAL_CLIENT_REPORTED", "MANUAL_OTHER",
] as const;
export type CompetitorSource = (typeof COMPETITOR_SOURCES)[number];

export interface CompetitorObservationInput {
  tenantId: string;
  competitorId: string;
  source: string;
  sourceLabel: string;
  observedAt: Date;
  summary: string;
  pricePaise?: number | null;
  offerText?: string | null;
  clientVisible?: boolean;
  expiresAt?: Date | null;
  [extra: string]: unknown;
}

const FORBIDDEN_METRIC_KEYS = [
  "scrapedTraffic", "estimatedTraffic", "estimatedRevenue", "followerEstimate",
  "scrapedPrice", "rankEstimate", "adSpendEstimate",
];

export function competitorObservationProblems(
  obs: CompetitorObservationInput, now: Date,
): string[] {
  const problems: string[] = [];
  if (!obs.tenantId?.trim()) problems.push("tenantId is required");
  if (!obs.competitorId?.trim()) problems.push("competitorId is required");
  if (!(COMPETITOR_SOURCES as readonly string[]).includes(obs.source)) {
    problems.push(`source "${obs.source}" is not a manual source — scraping/automated collection is not allowed`);
  }
  if (!obs.sourceLabel?.trim()) problems.push("sourceLabel is required (where was this seen?)");
  if (!(obs.observedAt instanceof Date) || Number.isNaN(obs.observedAt.getTime())) {
    problems.push("observedAt is required — undated competitor notes are not evidence");
  } else if (obs.observedAt.getTime() > now.getTime()) {
    problems.push("observedAt cannot be in the future");
  }
  if (!obs.summary?.trim()) problems.push("summary is required");
  if (obs.pricePaise != null && (!Number.isSafeInteger(obs.pricePaise) || obs.pricePaise < 0)) {
    problems.push("pricePaise must be non-negative integer paise (observed shelf price only)");
  }
  for (const k of FORBIDDEN_METRIC_KEYS) {
    if (obs[k] !== undefined) problems.push(`${k} is forbidden — no scraped/estimated competitor metrics`);
  }
  problems.push(...identifiableDataProblems({ summary: obs.summary, offerText: obs.offerText ?? "" }));
  return problems;
}

export interface CompetitorLike {
  id: string; name: string; websiteUrl?: string | null;
  locationLabel?: string | null; internalNotes?: string | null;
  clientVisible: boolean;
}
export interface ObservationLike {
  id: string; source: string; sourceLabel: string; observedAt: Date;
  summary: string; pricePaise?: number | null; offerText?: string | null;
  clientVisible: boolean; expiresAt?: Date | null; observedById?: string | null;
}

/** Client-safe projection, or null when the competitor is not client-visible. */
export function projectCompetitorForClient(
  competitor: CompetitorLike, observations: ObservationLike[], now: Date,
) {
  if (!competitor.clientVisible) return null;
  return {
    name: competitor.name,
    websiteUrl: competitor.websiteUrl ?? null,
    locationLabel: competitor.locationLabel ?? null,
    observations: observations
      .filter((o) => o.clientVisible && (!o.expiresAt || o.expiresAt.getTime() > now.getTime()))
      .map((o) => ({
        summary: o.summary,
        pricePaise: o.pricePaise ?? null,
        offerText: o.offerText ?? null,
        observedAt: o.observedAt.toISOString(),
        label: `Manual observation on ${o.observedAt.toISOString().slice(0, 10)} (${o.sourceLabel}) — not measured or scraped data`,
      })),
  };
}
