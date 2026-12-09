// Root error boundary (Run25-E; audit: no error/loading/not-found
// boundaries existed). Honest copy: no fake "we've been notified" —
// there is no error-reporting pipeline yet (synthesis Rank 13), so the
// digest is shown for the user to quote instead.
"use client";

import { useEffect } from "react";
import Link from "next/link";

export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Local console only until an observability pipeline exists.
    console.error("[mh-os] route error", error);
  }, [error]);

  return (
    <main className="mh-boundary">
      <h1>This screen failed to load</h1>
      <p>
        Something broke while rendering this part of the OS. Your saved work
        is not affected by this screen error. Try again; if it keeps
        happening, share the reference below with whoever maintains the OS.
      </p>
      {error.digest ? (
        <p className="mh-boundary-ref">Reference: {error.digest}</p>
      ) : null}
      <div className="mh-boundary-actions">
        <button type="button" className="mh-btn mh-btn-primary" onClick={reset}>
          Try again
        </button>
        <Link className="mh-btn mh-btn-secondary" href="/">
          Go to workspace home
        </Link>
      </div>
    </main>
  );
}
