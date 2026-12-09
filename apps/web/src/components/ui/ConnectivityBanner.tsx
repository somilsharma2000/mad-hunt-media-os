// Offline / stale banner (Run25-E, audit C-07). Mounted once in the root
// layout so every role/section gets it without touching section files.
// - role="status" (polite), not alert: connectivity is context, not an
//   emergency (audit C-33: alert overuse).
// - "Reconnected" state is transient and honest: it says the screen has
//   NOT been updated; it never claims fresh data.
// - Optional dataAsOf: pass when a screen knows its data timestamp to get
//   the stale warning. Layout mounts it without one (no invented time).
"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  bannerCopy,
  type ConnectivityState,
} from "@/lib/connectivity";
import { getDataAsOf, subscribeDataAsOf } from "@/lib/dataFreshness";

const RECONNECTED_HOLD_MS = 8000;

export function ConnectivityBanner({ dataAsOf: dataAsOfProp }: { dataAsOf?: number | null }) {
  // R27-F: when no caller passes a timestamp, read the last real data
  // load recorded via lib/dataFreshness.markDataLoaded(). Null until a
  // caller marks one — demo seed never does, so no freshness is claimed.
  const storedDataAsOf = useSyncExternalStore(
    subscribeDataAsOf,
    getDataAsOf,
    () => null,
  );
  const dataAsOf = dataAsOfProp ?? storedDataAsOf;
  const [state, setState] = useState<ConnectivityState>("online");
  const [offlineSince, setOfflineSince] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const goOffline = () => {
      if (timer.current) clearTimeout(timer.current);
      setOfflineSince(Date.now());
      setState("offline");
    };
    const goOnline = () => {
      setState((prev) => (prev === "offline" ? "reconnected" : prev));
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setState("online"), RECONNECTED_HOLD_MS);
    };
    if (!navigator.onLine) goOffline();
    window.addEventListener("offline", goOffline);
    window.addEventListener("online", goOnline);
    // Re-evaluate staleness once a minute while mounted.
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      window.removeEventListener("offline", goOffline);
      window.removeEventListener("online", goOnline);
      clearInterval(tick);
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const copy = bannerCopy(state, { offlineSince, dataAsOf, now });
  if (!copy.show) return null;
  // Labelled region landmark (axe `region`): the banner sits outside
  // every page's main/header in the root layout. The live announcement
  // stays on the inner status span.
  return (
    <div
      role="region"
      aria-label="Connection status"
      data-tone={copy.tone}
      className="mh-connectivity-banner"
    >
      <span aria-hidden="true">{copy.tone === "warning" ? "⚠" : "✓"}</span>
      <span role="status">{copy.text}</span>
    </div>
  );
}
