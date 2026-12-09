// Pure local-draft envelope (R27-F, prod-blockage NOW-4: offline drafts
// absent). A draft is unsent user text kept on THIS device so a reload,
// crash or accidental navigation does not eat it. Honesty rules:
// - A draft is never "saved" to the workspace and copy must say so.
// - Drafts expire (default 7 days) and are versioned: a corrupt, expired
//   or foreign-version payload decodes to null, never to a guess.
// - Keys are namespaced and caller-scoped (include role/record id in the
//   scope) so one room's text never surfaces in another (DS-12).
// Storage itself lives in components/ui/useLocalDraft.ts; this file is
// pure so node:test can prove the envelope without a DOM.

export const DRAFT_VERSION = 1;
export const DEFAULT_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Refuse absurd payloads rather than filling storage quota. */
export const MAX_DRAFT_CHARS = 20_000;

export function draftKey(scope: string): string {
  const clean = scope.trim().replace(/\s+/g, "-");
  if (!clean) throw new Error("draft scope must not be empty");
  return `mh-draft:v${DRAFT_VERSION}:${clean}`;
}

export interface DraftEnvelope {
  v: number;
  savedAt: number;
  expiresAt: number;
  text: string;
}

export function encodeDraft(
  text: string,
  now: number,
  ttlMs: number = DEFAULT_DRAFT_TTL_MS,
): string | null {
  if (!text || text.length > MAX_DRAFT_CHARS) return null;
  const envelope: DraftEnvelope = {
    v: DRAFT_VERSION,
    savedAt: now,
    expiresAt: now + Math.max(0, ttlMs),
    text,
  };
  return JSON.stringify(envelope);
}

/** Decoded draft text, or null for absent/corrupt/expired/foreign data. */
export function decodeDraft(raw: string | null | undefined, now: number): string | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const e = parsed as Partial<DraftEnvelope>;
  if (
    e.v !== DRAFT_VERSION ||
    typeof e.text !== "string" ||
    !e.text ||
    e.text.length > MAX_DRAFT_CHARS ||
    typeof e.expiresAt !== "number" ||
    !Number.isFinite(e.expiresAt) ||
    e.expiresAt <= now
  ) {
    return null;
  }
  return e.text;
}
