// R40-B inbox contracts: wire shapes for the R39-B actor-self inbox
// routes (GET /api/notifications/inbox, .../unread-count,
// POST .../inbox/:id/read). Pure parsers, no transport import, so the
// web test suite can exercise them directly.
//
// Honesty rules (same as contracts.ts): a body that fails validation
// parses to null and the caller renders invalid_response — never a
// partial list, never a coerced zero. The server returns full
// Notification rows; the parser projects ONLY display fields, so
// userId/tenantId/dedupeKey/subject internals never reach the UI.

export type InboxNotification = {
  id: string;
  title: string;
  body: string;
  /** Raw server category; label via inboxCategoryLabel (unknown
   *  categories still render — a new server category must not blank
   *  the whole inbox). */
  category: string;
  /** ISO timestamp the notification became due/visible. */
  scheduledFor: string;
  /** ISO timestamp, or null while unread. */
  readAt: string | null;
};

export type InboxPage = {
  rows: InboxNotification[];
  hasMore: boolean;
  /** Cursor for the next page; non-null iff hasMore. */
  nextCursor: string | null;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isIsoDate = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0 && !Number.isNaN(Date.parse(v));

export function parseInboxNotification(v: unknown): InboxNotification | null {
  if (!isRecord(v)) return null;
  const { id, title, body, category, channel, status, scheduledFor, readAt } = v;
  if (typeof id !== "string" || !id) return null;
  if (typeof title !== "string" || !title) return null;
  if (typeof body !== "string") return null;
  if (typeof category !== "string" || !category) return null;
  // The inbox route only ever serves IN_APP SENT rows; anything else
  // in the payload is a shape the UI must not present as an inbox item.
  if (channel !== undefined && channel !== "IN_APP") return null;
  if (status !== undefined && status !== "SENT") return null;
  if (!isIsoDate(scheduledFor)) return null;
  if (readAt !== null && !isIsoDate(readAt)) return null;
  return { id, title, body, category, scheduledFor, readAt };
}

export function parseInboxPage(v: unknown): InboxPage | null {
  if (!isRecord(v)) return null;
  const { rows, hasMore, nextCursor } = v;
  if (!Array.isArray(rows)) return null;
  if (typeof hasMore !== "boolean") return null;
  const parsed: InboxNotification[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const item = parseInboxNotification(row);
    if (!item) return null; // one bad row poisons the page — no partial list
    if (seen.has(item.id)) return null; // duplicate id = broken pagination
    seen.add(item.id);
    parsed.push(item);
  }
  if (hasMore) {
    // Cursor must continue from the last row shown (service contract).
    if (typeof nextCursor !== "string" || !nextCursor) return null;
    if (parsed.length === 0 || nextCursor !== parsed[parsed.length - 1].id)
      return null;
  } else if (nextCursor !== null) {
    return null;
  }
  return { rows: parsed, hasMore, nextCursor: hasMore ? nextCursor : null };
}

/** GET .../unread-count -> { unread: number }. A missing/negative/
 *  fractional count is invalid, never rendered as zero. */
export function parseUnreadCount(v: unknown): number | null {
  if (!isRecord(v)) return null;
  const { unread } = v;
  if (typeof unread !== "number" || !Number.isSafeInteger(unread) || unread < 0)
    return null;
  return unread;
}

/** POST .../inbox/:id/read -> { updated: number }. updated 1 = this
 *  call marked it read; 0 = already read or not the actor's row (the
 *  API deliberately does not distinguish — no existence leak). */
export function parseMarkRead(v: unknown): { updated: number } | null {
  if (!isRecord(v)) return null;
  const { updated } = v;
  if (typeof updated !== "number" || !Number.isSafeInteger(updated) || updated < 0)
    return null;
  return { updated };
}

const CATEGORY_LABELS: Record<string, string> = {
  DUE_SOON: "Due soon",
  OVERDUE: "Overdue",
  APPROVAL_WAITING: "Approval waiting",
  CLIENT_WAITING: "Client waiting",
  TOKEN_EXPIRY: "Connection expiry",
  INVOICE_DUE: "Invoice due",
  RENEWAL_DUE: "Renewal due",
  SECURITY_ALERT: "Security",
};

export function inboxCategoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? "Notification";
}

/** Badge text for a count, or null when no badge may show. Unknown
 *  (null: unconfigured / not loaded / failed) and zero both render NO
 *  badge — the UI never invents an unread count. */
export function badgeLabelFor(count: number | null): string | null {
  if (count === null || count <= 0) return null;
  return count > 99 ? "99+" : String(count);
}
