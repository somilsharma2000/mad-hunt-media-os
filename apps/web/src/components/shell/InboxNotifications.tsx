// R40-B: bell-panel Notifications block — the web caller for the
// R39-B inbox routes (list / unread-count via Shell badge / mark-read).
// One purpose, separate from the ranked "Needs you" decisions block
// above it in the same panel; the two counts are never merged into a
// single unexplained number (the bell label spells both out).
//
// Honesty:
// - API unconfigured: setup-pending copy, ZERO fetches (guarded here
//   before any caller runs; apiGet/apiPost guard again), no unread
//   count claimed, no mark-read offered.
// - Configured: list loads on panel open; only validated rows render.
//   Mark-read changes the row ONLY after the server ack
//   (updated: 1); updated: 0 says so plainly and refreshes.
// - Errors render as errors with Retry — never as an empty inbox.
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isApiConfigured } from "@/lib/api/client";
import {
  getInboxUnreadCount,
  listInboxNotifications,
  markInboxNotificationRead,
  type InboxNotification,
} from "@/lib/api/inbox";
import { inboxCategoryLabel } from "@/lib/api/inbox-contracts";

type ListState =
  | { kind: "setup_pending" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ok"; rows: InboxNotification[]; nextCursor: string | null };

const dateFmt = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
});

export function InboxNotifications({
  unreadCount,
  onUnreadCount,
}: {
  /** Server unread count owned by Shell (null = unknown/unconfigured). */
  unreadCount: number | null;
  onUnreadCount: (count: number | null) => void;
}) {
  const configured = isApiConfigured();
  const [state, setState] = useState<ListState>(
    configured ? { kind: "loading" } : { kind: "setup_pending" },
  );
  const [loadingMore, setLoadingMore] = useState(false);
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refreshCount = useCallback(async () => {
    if (!isApiConfigured()) return; // zero fetch when unconfigured
    const result = await getInboxUnreadCount();
    if (!mounted.current) return;
    onUnreadCount(result.status === "ok" ? result.data : null);
  }, [onUnreadCount]);

  const applyFirstPage = useCallback(
    (result: Awaited<ReturnType<typeof listInboxNotifications>>) => {
      if (!mounted.current) return;
      if (result.status === "ok") {
        setState({
          kind: "ok",
          rows: result.data.rows,
          nextCursor: result.data.nextCursor,
        });
      } else if (result.status === "setup_pending") {
        setState({ kind: "setup_pending" });
      } else {
        setState({ kind: "error", message: result.message });
      }
    },
    [],
  );

  // Retry / refresh from an event handler may show loading again.
  const load = useCallback(async () => {
    if (!isApiConfigured()) {
      setState({ kind: "setup_pending" });
      return; // zero fetch when unconfigured
    }
    setState({ kind: "loading" });
    applyFirstPage(await listInboxNotifications({ limit: 20 }));
  }, [applyFirstPage]);

  // Panel open = mount: load the list and re-sync the badge count.
  // Initial state already says loading / setup_pending; the result
  // lands via .then (no synchronous setState in the effect).
  useEffect(() => {
    if (!isApiConfigured()) return; // zero fetch when unconfigured
    let live = true;
    void listInboxNotifications({ limit: 20 }).then((result) => {
      if (live) applyFirstPage(result);
    });
    void refreshCount();
    return () => {
      live = false;
    };
  }, [applyFirstPage, refreshCount]);

  const loadMore = async () => {
    if (state.kind !== "ok" || !state.nextCursor || loadingMore) return;
    setLoadingMore(true);
    const result = await listInboxNotifications({
      limit: 20,
      cursor: state.nextCursor,
    });
    if (!mounted.current) return;
    setLoadingMore(false);
    if (result.status === "ok") {
      setState((prev) =>
        prev.kind === "ok"
          ? {
              kind: "ok",
              rows: [...prev.rows, ...result.data.rows],
              nextCursor: result.data.nextCursor,
            }
          : prev,
      );
    } else {
      setNote(
        result.status === "setup_pending"
          ? result.message
          : `More notifications could not be loaded. ${result.message}`,
      );
    }
  };

  const markRead = async (item: InboxNotification) => {
    if (markingId) return;
    setMarkingId(item.id);
    setNote(null);
    const result = await markInboxNotificationRead(item.id);
    if (!mounted.current) return;
    setMarkingId(null);
    if (result.status === "ok" && result.data.updated === 1) {
      // Server-confirmed only: now the row may show as read.
      setState((prev) =>
        prev.kind === "ok"
          ? {
              ...prev,
              rows: prev.rows.map((r) =>
                r.id === item.id
                  ? { ...r, readAt: new Date().toISOString() }
                  : r,
              ),
            }
          : prev,
      );
      if (unreadCount !== null)
        onUnreadCount(Math.max(0, unreadCount - 1));
      else void refreshCount();
    } else if (result.status === "ok") {
      setNote("That notification was already read — list refreshed.");
      void load();
      void refreshCount();
    } else {
      setNote(
        result.status === "setup_pending"
          ? result.message
          : `Could not mark as read. ${result.message}`,
      );
    }
  };

  return (
    <section aria-label="Notifications">
      <h3
        className="mh-section-title"
        style={{
          padding: "12px 10px 8px",
          display: "flex",
          gap: 8,
          alignItems: "center",
          flexWrap: "wrap",
        }}
      >
        <span>
          Notifications
          {unreadCount !== null && unreadCount > 0
            ? ` · ${unreadCount} unread`
            : ""}
        </span>
      </h3>

      {state.kind === "setup_pending" ? (
        <p
          style={{
            margin: 0,
            padding: "0 10px 10px",
            fontSize: 13,
            color: "var(--text-secondary)",
          }}
        >
          Notifications setup pending — no API is configured for this
          deployment yet, so no inbox is fetched and no unread count is
          shown.
        </p>
      ) : state.kind === "loading" ? (
        <p
          role="status"
          style={{
            margin: 0,
            padding: "0 10px 10px",
            fontSize: 13,
            color: "var(--text-secondary)",
          }}
        >
          Loading notifications…
        </p>
      ) : state.kind === "error" ? (
        <div style={{ padding: "0 10px 10px" }}>
          <p
            role="alert"
            style={{
              margin: "0 0 8px",
              fontSize: 13,
              color: "var(--text-secondary)",
            }}
          >
            Notifications could not be loaded. {state.message}
          </p>
          <button
            type="button"
            className="mh-btn"
            style={{ minHeight: 44, padding: "6px 14px", fontSize: 13 }}
            onClick={() => void load()}
          >
            Retry
          </button>
        </div>
      ) : state.rows.length === 0 ? (
        <p
          style={{
            margin: 0,
            padding: "0 10px 10px",
            fontSize: 13,
            color: "var(--text-secondary)",
          }}
        >
          No notifications yet.
        </p>
      ) : (
        <>
          {state.rows.map((item) => {
            const unread = item.readAt === null;
            return (
              <div
                key={item.id}
                style={{
                  padding: "10px",
                  borderTop: "1px solid var(--border)",
                }}
              >
                <p
                  style={{
                    margin: 0,
                    fontSize: 14,
                    fontWeight: unread ? 650 : 500,
                    color: unread
                      ? "var(--text-primary)"
                      : "var(--text-secondary)",
                    display: "flex",
                    gap: 8,
                    alignItems: "baseline",
                  }}
                >
                  {unread ? (
                    <span
                      aria-hidden
                      style={{
                        flex: "0 0 auto",
                        width: 8,
                        height: 8,
                        borderRadius: "50%",
                        background: "var(--maroon)",
                        alignSelf: "center",
                      }}
                    />
                  ) : null}
                  <span>
                    {item.title}
                    {unread ? (
                      <span className="mh-visually-hidden"> (unread)</span>
                    ) : null}
                  </span>
                </p>
                {item.body ? (
                  <p
                    style={{
                      margin: "2px 0 0",
                      fontSize: 13,
                      color: "var(--text-secondary)",
                    }}
                  >
                    {item.body}
                  </p>
                ) : null}
                <p
                  style={{
                    margin: "4px 0 0",
                    fontSize: 12,
                    color: "var(--text-muted)",
                  }}
                >
                  {inboxCategoryLabel(item.category)} ·{" "}
                  {dateFmt.format(new Date(item.scheduledFor))}
                  {unread ? "" : " · Read"}
                </p>
                {unread ? (
                  <button
                    type="button"
                    className="mh-btn"
                    style={{
                      minHeight: 44,
                      padding: "6px 14px",
                      fontSize: 13,
                      marginTop: 8,
                    }}
                    aria-label={`Mark read — ${item.title}`}
                    aria-busy={markingId === item.id || undefined}
                    disabled={markingId !== null}
                    onClick={() => void markRead(item)}
                  >
                    {markingId === item.id ? "Marking…" : "Mark read"}
                  </button>
                ) : null}
              </div>
            );
          })}
          {state.nextCursor ? (
            <div style={{ padding: "10px" }}>
              <button
                type="button"
                className="mh-btn"
                style={{ minHeight: 44, padding: "6px 14px", fontSize: 13 }}
                aria-busy={loadingMore || undefined}
                disabled={loadingMore}
                onClick={() => void loadMore()}
              >
                {loadingMore ? "Loading…" : "Load more notifications"}
              </button>
            </div>
          ) : null}
        </>
      )}

      {note ? (
        <p
          role="status"
          style={{
            margin: 0,
            padding: "0 10px 10px",
            fontSize: 13,
            color: "var(--text-secondary)",
          }}
        >
          {note}
        </p>
      ) : null}
    </section>
  );
}
