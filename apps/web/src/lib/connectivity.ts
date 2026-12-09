// Pure connectivity/staleness logic (Run25-E, audit C-07: offline/stale
// was invisible — a cached workspace looked live). The banner component
// owns browser events; this file owns the words and thresholds so they
// are unit-testable without a DOM.
//
// Honesty rules:
// - Never claim data is fresh. We only know (a) browser online/offline
//   signals and (b) an optional caller-supplied "data as of" timestamp.
// - navigator.onLine=true does NOT prove the API is reachable; the copy
//   says "back online", never "data updated".

export type ConnectivityState = "online" | "offline" | "reconnected";

/** Data older than this is labelled stale when a timestamp is known. */
export const STALE_AFTER_MS = 5 * 60 * 1000;

export function isStale(dataAsOf: number | null | undefined, now: number): boolean {
  if (dataAsOf == null || !Number.isFinite(dataAsOf)) return false;
  return now - dataAsOf > STALE_AFTER_MS;
}

export function formatClock(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export interface BannerCopy {
  show: boolean;
  tone: "warning" | "info";
  text: string;
}

export function bannerCopy(
  state: ConnectivityState,
  opts: { offlineSince?: number | null; dataAsOf?: number | null; now: number },
): BannerCopy {
  if (state === "offline") {
    const asOf = opts.dataAsOf ?? opts.offlineSince ?? null;
    return {
      show: true,
      tone: "warning",
      text:
        asOf != null
          ? `Offline — showing data as of ${formatClock(asOf)}. Changes cannot be saved until you reconnect.`
          : "Offline — what you see may be out of date. Changes cannot be saved until you reconnect.",
    };
  }
  if (state === "reconnected") {
    return {
      show: true,
      tone: "info",
      text: "Back online. Refresh to load the latest data — this screen has not been updated yet.",
    };
  }
  if (isStale(opts.dataAsOf, opts.now)) {
    return {
      show: true,
      tone: "warning",
      text: `Showing data as of ${formatClock(opts.dataAsOf as number)} — it may have changed since. Refresh for the latest.`,
    };
  }
  return { show: false, tone: "info", text: "" };
}
