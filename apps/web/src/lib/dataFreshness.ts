// Data-as-of store (R27-F, prod-blockage NOW-4: offline dataAsOf absent).
// The ConnectivityBanner can label stale/offline data only if something
// records WHEN data last actually loaded. Until now nothing did, so the
// banner mounted with no timestamp and could only guess from the
// offline event. This tiny module store is that record:
// - markDataLoaded() is called by a data caller ONLY after a real load
//   succeeds. Demo-seed screens must NOT call it — seed data has no load
//   time and inventing one would claim freshness that does not exist.
// - Until a caller marks a load, getDataAsOf() is null and the banner
//   keeps its honest "may be out of date" copy.
// Wiring for the API-caller owner (one line after a successful read):
//   import { markDataLoaded } from "@/lib/dataFreshness"; markDataLoaded();

let dataAsOf: number | null = null;
const listeners = new Set<() => void>();

export function markDataLoaded(now: number = Date.now()): void {
  if (!Number.isFinite(now)) return;
  dataAsOf = now;
  for (const listener of listeners) listener();
}

export function getDataAsOf(): number | null {
  return dataAsOf;
}

/** useSyncExternalStore-compatible subscribe. */
export function subscribeDataAsOf(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Test-only reset so suites do not leak timestamps into each other. */
export function resetDataAsOfForTests(): void {
  dataAsOf = null;
}
