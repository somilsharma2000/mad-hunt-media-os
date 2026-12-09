// R40-B inbox callers: the three R39-B actor-self routes, wired to
// the shell bell (components/shell/InboxNotifications.tsx).
//
// Honesty contract (same as client.ts): API unconfigured =>
// setup_pending with ZERO fetches; only a validated 2xx body is "ok";
// mark-read has no optimistic path — the row changes only after the
// server ack. Identity is the verified session/token server-side;
// no user/tenant id is ever sent by the client.
import { apiGet, apiPost } from "./client";
import type { ApiResult } from "./contracts";
import {
  parseInboxPage,
  parseMarkRead,
  parseUnreadCount,
  type InboxPage,
} from "./inbox-contracts";

export type { InboxNotification, InboxPage } from "./inbox-contracts";

const enc = encodeURIComponent;

/** One page of the actor's in-app inbox, newest first. Cursor is the
 *  last row id of the previous page (server contract). */
export function listInboxNotifications(opts?: {
  cursor?: string;
  limit?: number;
}): Promise<ApiResult<InboxPage>> {
  const limit = opts?.limit ?? 20;
  const cursor = opts?.cursor ? `&cursor=${enc(opts.cursor)}` : "";
  return apiGet(
    `/api/notifications/inbox?limit=${limit}${cursor}`,
    parseInboxPage,
  );
}

export function getInboxUnreadCount(): Promise<ApiResult<number>> {
  return apiGet("/api/notifications/inbox/unread-count", parseUnreadCount);
}

/** Mark one notification read. Ack { updated: 1 } = marked by this
 *  call; { updated: 0 } = already read / not the actor's row. The
 *  route takes no body; {} keeps the shared write transport. */
export function markInboxNotificationRead(
  id: string,
): Promise<ApiResult<{ updated: number }>> {
  return apiPost(`/api/notifications/inbox/${enc(id)}/read`, {}, parseMarkRead);
}
