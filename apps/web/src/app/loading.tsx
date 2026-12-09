// Root loading boundary (Run25-E). Calm skeleton, no spinner theatre:
// aria-busy + a polite status line for assistive tech; shimmer is
// disabled under reduced-motion in globals.css (.mh-skeleton).

export default function Loading() {
  return (
    <main className="mh-boundary" aria-busy="true">
      <p role="status" className="mh-status-line">
        Loading workspace…
      </p>
      <div aria-hidden="true" className="mh-skeleton-stack">
        <div className="mh-skeleton" style={{ width: "42%" }} />
        <div className="mh-skeleton" style={{ width: "88%" }} />
        <div className="mh-skeleton" style={{ width: "72%" }} />
        <div className="mh-skeleton" style={{ width: "80%" }} />
      </div>
    </main>
  );
}
