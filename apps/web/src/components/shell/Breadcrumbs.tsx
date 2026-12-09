// apps/web/src/components/shell/Breadcrumbs.tsx
// Shared breadcrumb + back-link components (run11, SCREEN-F §3.4/§4.4).
// Built ONCE here, used everywhere — no screen writes its own back-button
// or breadcrumb markup (R-BACK-1/2/3).
//   Level 1 screens: NO breadcrumb, NO back button — the H1 is the location.
//   Level 2 (detail): breadcrumb + "← All {plural}", always, both.
//   Identity once (Run16 W2): the current crumb is the section/context,
//   never the record name — the detail header H2 is the sole identity
//   heading; a crumb repeating it re-creates the triple-identity bug.
//   Refusals: back button takes an explicit destination; "Dashboard" is
//   the fallback, never the silent default (NV-13).
"use client";

import type { BackTarget, CrumbItem } from "@/lib/navigation";
import { backLabelFor } from "@/lib/navigation";

// Run12: colour + hover live in globals (.mh-crumb-link) — maroon link,
// clay-deep on hover, always underlined (never colour-only).
const linkStyle: React.CSSProperties = {
  background: "none",
  border: "none",
  // 44px minimum target (placement 04 a11y) without changing text size.
  minHeight: 44,
  display: "inline-flex",
  alignItems: "center",
  padding: "4px 6px",
  fontFamily: "var(--font-sans)",
  fontSize: 13,
  fontWeight: 600,
  cursor: "pointer",
  textDecoration: "underline",
  textUnderlineOffset: 3,
  textAlign: "left",
};

/** One back button, one style, explicit destination (NV-13). */
export function BackLink({
  target,
  onNavigate,
  onBack,
}: {
  target: BackTarget;
  /** Navigate to a level-1 section. */
  onNavigate: (section: string) => void;
  /** Custom destination (e.g. back to the list a detail came from). */
  onBack?: () => void;
}) {
  const handleClick = () => {
    if (onBack) {
      onBack();
      return;
    }
    if (target.kind === "section") onNavigate(target.section);
    else onNavigate("dashboard");
  };
  return (
    <button type="button" onClick={handleClick} className="mh-crumb-link" style={linkStyle}>
      {backLabelFor(target)}
    </button>
  );
}

/** Breadcrumb: `Dashboard / Section / Name`. Ancestors are buttons that
 *  navigate; the current item is plain text, never a link to itself
 *  (R-BACK-2). Mandatory on every level-2 screen (R-BACK-1). */
export function Crumbs({ items }: { items: CrumbItem[] }) {
  return (
    <nav aria-label="Breadcrumb" style={{ marginBottom: 12 }}>
      <ol
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
          margin: 0,
          padding: 0,
          listStyle: "none",
          fontSize: 13,
        }}
      >
        {items.map((item, i) => {
          const isCurrent = i === items.length - 1;
          return (
            <li
              key={`${item.label}-${i}`}
              style={{ display: "flex", alignItems: "center", gap: 6 }}
            >
              {i > 0 ? (
                <span aria-hidden style={{ color: "var(--text-muted)" }}>
                  /
                </span>
              ) : null}
              {isCurrent || !item.onNavigate ? (
                <span
                  aria-current={isCurrent ? "page" : undefined}
                  style={
                    isCurrent
                      ? { color: "var(--text-primary)", fontWeight: 600 }
                      : { color: "var(--text-secondary)" }
                  }
                >
                  {item.label}
                </span>
              ) : (
                <button type="button" onClick={item.onNavigate} className="mh-crumb-link" style={linkStyle}>
                  {item.label}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
