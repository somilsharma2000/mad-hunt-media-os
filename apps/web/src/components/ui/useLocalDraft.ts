// Local draft hook (R27-F). Persists unsent text to sessionStorage by
// default (tab-scoped: a shared-device next user never inherits it;
// pass storage="local" only for non-sensitive text that must survive
// tab close). Envelope/expiry rules live in lib/drafts.ts.
//
// Usage (slice forms — ticket reply, approval note, task assign):
//   const draft = useLocalDraft(`ticket-reply:${ticketId}:${role}`);
//   <textarea value={draft.text} onChange={(e) => draft.setText(e.target.value)} />
//   on successful send: draft.clear()
// Copy near the field must say the draft is on this device only and
// not sent/saved to the workspace.
"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { decodeDraft, draftKey, encodeDraft } from "@/lib/drafts";

function storageFor(kind: "session" | "local"): Storage | null {
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

// Same-tab writes fire no `storage` event, so writers notify readers
// here; cross-tab localStorage writes arrive via the `storage` event.
const listeners = new Set<() => void>();
function notifyDraftListeners(): void {
  for (const listener of listeners) listener();
}

export function useLocalDraft(
  scope: string,
  opts: { storage?: "session" | "local"; ttlMs?: number } = {},
) {
  const kind = opts.storage ?? "session";
  const ttlMs = opts.ttlMs;
  const key = draftKey(scope);

  // Storage is an external store: useSyncExternalStore reads it after
  // hydration (server snapshot is empty, so SSR renders empty with no
  // mismatch) and re-reads when the scope changes, so a different
  // record never shows the previous record's text.
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      // Drop a corrupt/expired envelope once, outside render.
      const store = storageFor(kind);
      const raw = store?.getItem(key) ?? null;
      if (raw && decodeDraft(raw, Date.now()) === null) {
        try {
          store?.removeItem(key);
        } catch {
          // Nothing persisted to clear.
        }
      }
      listeners.add(onStoreChange);
      const onStorage = (event: StorageEvent) => {
        if (event.key === null || event.key === key) onStoreChange();
      };
      window.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(onStoreChange);
        window.removeEventListener("storage", onStorage);
      };
    },
    [key, kind],
  );
  const getSnapshot = useCallback(
    () => decodeDraft(storageFor(kind)?.getItem(key) ?? null, Date.now()),
    [key, kind],
  );
  const storedText = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => null,
  );

  // The user's in-progress edit for the current scope wins over the
  // stored draft (and survives a storage quota/private-mode failure).
  const [edit, setEdit] = useState<{ key: string; text: string } | null>(
    null,
  );
  const editing = edit !== null && edit.key === key;
  const text = editing ? edit.text : (storedText ?? "");
  const restored = !editing && storedText !== null;

  const setText = useCallback(
    (next: string) => {
      setEdit({ key, text: next });
      const store = storageFor(kind);
      if (!store) return;
      try {
        const encoded = encodeDraft(next, Date.now(), ttlMs);
        if (encoded === null) store.removeItem(key);
        else store.setItem(key, encoded);
      } catch {
        // Quota/private-mode: draft simply does not persist; the typed
        // text stays in state. Never throw into the user's typing.
      }
      notifyDraftListeners();
    },
    [key, kind, ttlMs],
  );

  const clear = useCallback(() => {
    setEdit({ key, text: "" });
    try {
      storageFor(kind)?.removeItem(key);
    } catch {
      // Nothing persisted to clear.
    }
    notifyDraftListeners();
  }, [key, kind]);

  return { text, setText, clear, restored };
}
