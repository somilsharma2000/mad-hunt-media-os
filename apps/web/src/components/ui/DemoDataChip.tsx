// Shared demo narration (Run23 F-B02). Contract: demo/setup/scope state
// is stated ONCE per screen in a StatusLine; ordinary rows carry no
// chip. DemoDataChip is retained only on money/report figures and
// other exportable/croppable surfaces. Other sections still defining
// local copies migrate to this component in their own track.
import type { ReactNode } from "react";

export function DemoDataChip() {
  return <span className="mh-demo-chip">Demo data</span>;
}

/** The one status line per screen. `demo` renders the shared chip;
 *  children carry the single merged sentence (counts · setup · scope). */
export function StatusLine({
  demo = false,
  children,
}: {
  demo?: boolean;
  children: ReactNode;
}) {
  return (
    <p className="mh-status-line" role="status">
      {demo ? <DemoDataChip /> : null}
      <span>{children}</span>
    </p>
  );
}
