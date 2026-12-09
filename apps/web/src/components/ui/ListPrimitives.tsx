// List scaling primitives (Run25-E, audit C-04: all rows render, no
// pagination / sticky toolbar; Integrations was 3554px at 390px with
// only 9 seed clients). Presentational: callers own data, filters and
// URL state; lib/pagination.ts owns the math.
"use client";

import type { ReactNode } from "react";
import { pageSummary, type PageSlice } from "@/lib/pagination";

/**
 * Toolbar that stays reachable while a long list scrolls: search +
 * filters + primary action. Sticky under the shell topbar via
 * --mh-topbar-height (falls back to 0 where no topbar exists).
 */
export function StickyToolbar({
  label,
  children,
}: {
  /** Accessible name, e.g. "Filter invoices". */
  label: string;
  children: ReactNode;
}) {
  return (
    <div role="toolbar" aria-label={label} className="mh-sticky-toolbar">
      {children}
    </div>
  );
}

export function Pagination({
  slice,
  onPageChange,
  label = "List pages",
}: {
  slice: Pick<
    PageSlice<unknown>,
    "page" | "totalPages" | "from" | "to" | "totalItems" | "hasPrev" | "hasNext"
  >;
  onPageChange: (page: number) => void;
  label?: string;
}) {
  if (slice.totalItems === 0) {
    return (
      <nav aria-label={label} className="mh-pagination">
        <span className="mh-pagination-summary">{pageSummary(slice)}</span>
      </nav>
    );
  }
  return (
    <nav aria-label={label} className="mh-pagination">
      <span className="mh-pagination-summary" aria-live="polite">
        {pageSummary(slice)}
      </span>
      <span className="mh-pagination-controls">
        <button
          type="button"
          className="mh-btn mh-btn-secondary"
          disabled={!slice.hasPrev}
          onClick={() => onPageChange(slice.page - 1)}
        >
          ← Prev
        </button>
        <span className="mh-pagination-page">
          Page {slice.page} of {slice.totalPages}
        </span>
        <button
          type="button"
          className="mh-btn mh-btn-secondary"
          disabled={!slice.hasNext}
          onClick={() => onPageChange(slice.page + 1)}
        >
          Next →
        </button>
      </span>
    </nav>
  );
}
