// Global error boundary (Run25-E): catches failures in the root layout
// itself, so it must render its own <html>/<body> and cannot rely on
// globals.css classes. Inline styles mirror the ivory/maroon tokens.
"use client";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          background: "#f7f2e9",
          color: "#2b2024",
          fontFamily:
            "Inter, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
        }}
      >
        <main style={{ maxWidth: 560, margin: "12vh auto", padding: 24 }}>
          <h1 style={{ fontSize: 24, margin: "0 0 12px" }}>
            Mad Hunt Media OS failed to start
          </h1>
          <p style={{ lineHeight: 1.6 }}>
            The workspace could not load. This is an app error, not a problem
            with your account or saved work.
            {error.digest ? ` Reference: ${error.digest}.` : ""}
          </p>
          <button
            type="button"
            onClick={reset}
            style={{
              minHeight: 44,
              padding: "10px 18px",
              borderRadius: 10,
              border: "1px solid #6b2737",
              background: "#6b2737",
              color: "#fffdf9",
              fontSize: 15,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
