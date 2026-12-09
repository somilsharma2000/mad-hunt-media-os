// Pure pagination math (Run25-E, audit C-04: lists don't scale).
// No React, no fetching: callers own data + URL state. Every function is
// total — out-of-range input is clamped, never thrown — because a stale
// deep link (?page=99 after rows were deleted) must land on the last real
// page, not on an empty screen that reads as "no data".

export interface PageSlice<T> {
  items: T[];
  /** 1-based, clamped into [1, totalPages]. */
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  /** 1-based index of first shown row; 0 when the list is empty. */
  from: number;
  /** 1-based index of last shown row; 0 when the list is empty. */
  to: number;
  hasPrev: boolean;
  hasNext: boolean;
}

export function clampPage(page: number, totalItems: number, pageSize: number): number {
  const size = Math.max(1, Math.floor(pageSize) || 1);
  const totalPages = Math.max(1, Math.ceil(Math.max(0, totalItems) / size));
  if (!Number.isFinite(page)) return 1;
  return Math.min(totalPages, Math.max(1, Math.floor(page)));
}

export function paginate<T>(items: readonly T[], page: number, pageSize: number): PageSlice<T> {
  const size = Math.max(1, Math.floor(pageSize) || 1);
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / size));
  const clamped = clampPage(page, totalItems, size);
  const start = (clamped - 1) * size;
  const slice = items.slice(start, start + size);
  return {
    items: slice,
    page: clamped,
    pageSize: size,
    totalItems,
    totalPages,
    from: slice.length === 0 ? 0 : start + 1,
    to: slice.length === 0 ? 0 : start + slice.length,
    hasPrev: clamped > 1,
    hasNext: clamped < totalPages,
  };
}

/** "Showing 26–50 of 137" / "No results" — the count is never hidden (C-04). */
export function pageSummary(slice: Pick<PageSlice<unknown>, "from" | "to" | "totalItems">): string {
  if (slice.totalItems === 0) return "No results";
  return `Showing ${slice.from}–${slice.to} of ${slice.totalItems}`;
}
