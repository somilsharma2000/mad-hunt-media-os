// R40-B regressions: bell inbox caller (R39-B routes). Parser honesty
// (projection drops internals, bad row poisons page, cursor contract,
// no coerced zero), badge never faked, literal callers + accounting,
// zero-fetch unconfigured (real transport, fetch stubbed to count),
// configured transport hits exactly the 3 routes (child process so
// NEXT_PUBLIC_API_BASE_URL is set before client.ts loads), Shell /
// panel a11y + setup-pending surface.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { register } from "node:module";

// App sources use bundler-style extensionless imports; teach Node to
// resolve them to .ts so the real transport can run in this suite.
const resolveHook =
  "export async function resolve(s,c,n){try{return await n(s,c)}" +
  "catch(e){if(s.startsWith('./')||s.startsWith('../'))" +
  "return n(s+'.ts',c);throw e}}";
register("data:text/javascript," + encodeURIComponent(resolveHook), import.meta.url);
import {
  badgeLabelFor,
  inboxCategoryLabel,
  parseInboxNotification,
  parseInboxPage,
  parseMarkRead,
  parseUnreadCount,
} from "../src/lib/api/inbox-contracts.ts";

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const callers = src("lib/api/inbox.ts");
const panel = src("components/shell/InboxNotifications.tsx");
const shell = src("components/shell/Shell.tsx");
const accounting = JSON.parse(
  readFileSync(
    new URL("../../../scripts/r26-route-accounting.json", import.meta.url),
    "utf8",
  ),
);

const row = {
  id: "n1",
  userId: "u-secret",
  tenantId: "t1",
  category: "SECURITY_ALERT",
  channel: "IN_APP",
  title: "Break-glass used",
  body: "A grant was used.",
  status: "SENT",
  scheduledFor: "2026-12-09T08:00:00.000Z",
  sentAt: "2026-12-09T08:00:01.000Z",
  dedupeKey: "internal-key",
  readAt: null,
  createdAt: "2026-12-09T08:00:00.000Z",
};

test("row parser projects display fields only", () => {
  const parsed = parseInboxNotification(row);
  assert.deepEqual(Object.keys(parsed).sort(), [
    "body",
    "category",
    "id",
    "readAt",
    "scheduledFor",
    "title",
  ]);
  assert.equal(parsed.readAt, null);
  assert.equal(
    parseInboxNotification({ ...row, readAt: "2026-12-09T09:00:00.000Z" })
      .readAt,
    "2026-12-09T09:00:00.000Z",
  );
});

test("row parser rejects non-inbox / malformed rows", () => {
  assert.equal(parseInboxNotification({ ...row, channel: "EMAIL" }), null);
  assert.equal(parseInboxNotification({ ...row, status: "PENDING" }), null);
  assert.equal(parseInboxNotification({ ...row, title: "" }), null);
  assert.equal(parseInboxNotification({ ...row, scheduledFor: "soon" }), null);
  assert.equal(parseInboxNotification({ ...row, readAt: undefined }), null);
  assert.equal(parseInboxNotification({ ...row, readAt: 0 }), null);
  assert.equal(parseInboxNotification(null), null);
});

test("page parser: cursor contract, dupes and bad rows poison", () => {
  const row2 = { ...row, id: "n2" };
  assert.deepEqual(parseInboxPage({ rows: [], hasMore: false, nextCursor: null }), {
    rows: [],
    hasMore: false,
    nextCursor: null,
  });
  assert.equal(
    parseInboxPage({ rows: [row, row2], hasMore: true, nextCursor: "n2" })
      .rows.length,
    2,
  );
  // hasMore without a cursor continuing from the last row = broken page.
  assert.equal(parseInboxPage({ rows: [row], hasMore: true, nextCursor: null }), null);
  assert.equal(parseInboxPage({ rows: [row], hasMore: true, nextCursor: "zz" }), null);
  assert.equal(parseInboxPage({ rows: [], hasMore: true, nextCursor: "n1" }), null);
  assert.equal(parseInboxPage({ rows: [row], hasMore: false, nextCursor: "n1" }), null);
  assert.equal(
    parseInboxPage({ rows: [row, row], hasMore: false, nextCursor: null }),
    null,
  );
  assert.equal(
    parseInboxPage({ rows: [row, { bad: true }], hasMore: false, nextCursor: null }),
    null,
  );
});

test("counts: no coerced zero, fractional/negative invalid", () => {
  assert.equal(parseUnreadCount({ unread: 0 }), 0);
  assert.equal(parseUnreadCount({ unread: 7 }), 7);
  assert.equal(parseUnreadCount({}), null);
  assert.equal(parseUnreadCount({ unread: -1 }), null);
  assert.equal(parseUnreadCount({ unread: 1.5 }), null);
  assert.equal(parseUnreadCount({ unread: "3" }), null);
  assert.deepEqual(parseMarkRead({ updated: 1 }), { updated: 1 });
  assert.deepEqual(parseMarkRead({ updated: 0 }), { updated: 0 });
  assert.equal(parseMarkRead({}), null);
  assert.equal(parseMarkRead({ updated: -1 }), null);
});

test("badge: unknown and zero show nothing, cap at 99+", () => {
  assert.equal(badgeLabelFor(null), null);
  assert.equal(badgeLabelFor(0), null);
  assert.equal(badgeLabelFor(3), "3");
  assert.equal(badgeLabelFor(99), "99");
  assert.equal(badgeLabelFor(100), "99+");
  assert.equal(inboxCategoryLabel("SECURITY_ALERT"), "Security");
  assert.equal(inboxCategoryLabel("SOME_FUTURE_CATEGORY"), "Notification");
});

test("all 3 routes have literal callers, accounting entries removed", () => {
  assert.ok(callers.includes("`/api/notifications/inbox?limit=${limit}${cursor}`"));
  assert.ok(callers.includes('apiGet("/api/notifications/inbox/unread-count"'));
  assert.ok(callers.includes("apiPost(`/api/notifications/inbox/${enc(id)}/read`"));
  for (const key of [
    "GET /api/notifications/inbox",
    "GET /api/notifications/inbox/unread-count",
    "POST /api/notifications/inbox/:id/read",
  ]) {
    assert.ok(!(key in accounting.disabled), `${key} still disabled`);
  }
});

test("unconfigured transport: setup_pending with ZERO fetches", async () => {
  let fetches = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => {
    fetches += 1;
    throw new Error("fetch must not run when unconfigured");
  };
  try {
    delete process.env.NEXT_PUBLIC_API_BASE_URL;
    const inbox = await import("../src/lib/api/inbox.ts");
    for (const result of [
      await inbox.listInboxNotifications(),
      await inbox.getInboxUnreadCount(),
      await inbox.markInboxNotificationRead("n1"),
    ]) {
      assert.equal(result.status, "setup_pending");
    }
    assert.equal(fetches, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("configured transport hits exactly the 3 inbox routes", () => {
  const inboxUrl = new URL("../src/lib/api/inbox.ts", import.meta.url).href;
  const script = `
    const { register } = await import("node:module");
    register("data:text/javascript," + encodeURIComponent(${JSON.stringify("export async function resolve(s,c,n){try{return await n(s,c)}catch(e){if(s.startsWith('./')||s.startsWith('../'))return n(s+'.ts',c);throw e}}")}), import.meta.url);
    const calls = [];
    const row = ${JSON.stringify(row)};
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), method: init.method, body: init.body ?? null });
      const payload = String(url).endsWith("/unread-count")
        ? { unread: 2 }
        : String(url).endsWith("/read")
          ? { updated: 1 }
          : { rows: [row], hasMore: false, nextCursor: null };
      return { ok: true, status: 200, json: async () => payload };
    };
    const inbox = await import(${JSON.stringify(inboxUrl)});
    const list = await inbox.listInboxNotifications({ limit: 20, cursor: "n 0" });
    const count = await inbox.getInboxUnreadCount();
    const read = await inbox.markInboxNotificationRead("n/1");
    console.log(JSON.stringify({ calls, list, count, read }));
  `;
  const out = execFileSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        NEXT_PUBLIC_API_BASE_URL: "https://api.example.test",
      },
    },
  );
  const { calls, list, count, read } = JSON.parse(out.trim().split("\n").pop());
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url}`),
    [
      "GET https://api.example.test/api/notifications/inbox?limit=20&cursor=n%200",
      "GET https://api.example.test/api/notifications/inbox/unread-count",
      "POST https://api.example.test/api/notifications/inbox/n%2F1/read",
    ],
  );
  assert.equal(calls[2].body, "{}");
  assert.equal(list.status, "ok");
  assert.equal(list.data.rows[0].id, "n1");
  assert.equal(count.data, 2);
  assert.equal(read.data.updated, 1);
});

test("panel: setup-pending, honest states, 44px mark-read, no optimistic", () => {
  assert.ok(panel.includes("Notifications setup pending"));
  assert.ok(panel.includes("no inbox is fetched and no unread count is"));
  assert.ok(panel.includes("if (!isApiConfigured())")); // zero-fetch guard
  assert.ok(panel.includes("No notifications yet."));
  assert.ok(panel.includes("Notifications could not be loaded."));
  assert.ok(panel.includes("already read — list refreshed"));
  assert.ok(panel.includes("aria-label={`Mark read — ${item.title}`}"));
  assert.ok(panel.includes("minHeight: 44"));
  assert.ok(panel.includes("(unread)")); // AT text, not dot-only
  // Row flips to read only in the updated===1 branch.
  const ackAt = panel.indexOf("result.data.updated === 1");
  const flipAt = panel.indexOf("readAt: new Date()");
  assert.ok(ackAt !== -1 && flipAt > ackAt);
});

test("shell: badge from server count only, bell always opens panel", () => {
  assert.ok(shell.includes("getInboxUnreadCount()"));
  assert.ok(shell.includes("zero fetch when unconfigured"));
  assert.ok(shell.includes("unread notification"));
  assert.ok(shell.includes("<InboxNotifications"));
  assert.ok(shell.includes('aria-haspopup="dialog"'));
  assert.ok(shell.includes("Go to Needs you now")); // F-B05 shortcut row
  // Unknown count contributes nothing to the badge total.
  assert.ok(shell.includes("actionableCount + (unreadCount ?? 0)"));
});
