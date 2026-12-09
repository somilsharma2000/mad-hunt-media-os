// R27-F frontend floor tests: draft envelope, data-as-of store, and a
// systematic static a11y scan of NON-slice UI (client/task/approval/
// ticket files are another team's this run and are excluded by name —
// their counts are reported in run27-f-hardening/00-REPORT.md, not
// silently passed here). Static scan proves labelling/target-size
// hygiene in source; it is NOT rendered/axe proof (Playwright NOT-RUN).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  decodeDraft,
  draftKey,
  encodeDraft,
  MAX_DRAFT_CHARS,
} from "../src/lib/drafts.ts";
import {
  getDataAsOf,
  markDataLoaded,
  resetDataAsOfForTests,
  subscribeDataAsOf,
} from "../src/lib/dataFreshness.ts";

test("draft envelope round-trips, expires, rejects corrupt/foreign/oversize", () => {
  const now = 1_000_000;
  const raw = encodeDraft("hello", now, 60_000);
  assert.equal(decodeDraft(raw, now + 1), "hello");
  assert.equal(decodeDraft(raw, now + 60_001), null);
  assert.equal(decodeDraft("not json", now), null);
  assert.equal(decodeDraft(JSON.stringify({ v: 99, text: "x", expiresAt: now + 9 }), now), null);
  assert.equal(encodeDraft("", now), null);
  assert.equal(encodeDraft("x".repeat(MAX_DRAFT_CHARS + 1), now), null);
  assert.equal(draftKey("ticket-reply: t1 "), "mh-draft:v1:ticket-reply:-t1");
  assert.throws(() => draftKey("  "));
});

test("dataAsOf: null until a real load is marked, subscribers notified", () => {
  resetDataAsOfForTests();
  assert.equal(getDataAsOf(), null);
  let calls = 0;
  const off = subscribeDataAsOf(() => calls++);
  markDataLoaded(123_456);
  assert.equal(getDataAsOf(), 123_456);
  assert.equal(calls, 1);
  off();
  markDataLoaded(Number.NaN);
  assert.equal(getDataAsOf(), 123_456);
  resetDataAsOfForTests();
});

// --- static a11y scan ---
const SLICE_FILES = new Set([
  "ClientsSection.tsx",
  "ApprovalsSection.tsx",
  "TicketsSection.tsx",
  "TeamSection.tsx",
  "ClientDetail.tsx",
  "SetupDrawer.tsx",
  "page.tsx", // slice hub / ask form owner this run
]);

function tsxFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...tsxFiles(path));
    else if (name.endsWith(".tsx") && !SLICE_FILES.has(name)) out.push(path);
  }
  return out;
}

/** Extract JSX opening tags for `names`, respecting {…} nesting so an
 *  arrow function in onChange does not end the tag early. */
function openingTags(source, names) {
  const tags = [];
  const re = new RegExp(`<(${names.join("|")})\\b`, "g");
  let m;
  while ((m = re.exec(source)) !== null) {
    let i = m.index + m[0].length;
    let depth = 0;
    while (i < source.length) {
      const c = source[i];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) break;
      i++;
    }
    tags.push({ name: m[1], text: source.slice(m.index, i + 1) });
  }
  return tags;
}

const files = tsxFiles(new URL("../src", import.meta.url).pathname);

test(`a11y scan: every field in ${files.length} non-slice files is labelled`, () => {
  const violations = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    // Form primitives label via Field htmlFor + generated id.
    for (const tag of openingTags(source, ["input", "select", "textarea"])) {
      const labelled =
        /aria-label/.test(tag.text) ||
        /aria-labelledby/.test(tag.text) ||
        /\bid=/.test(tag.text);
      if (!labelled) violations.push(`${file}: <${tag.name}> ${tag.text.slice(0, 80)}`);
    }
    // Primitive usages must pass a label prop.
    for (const tag of openingTags(source, ["TextInput", "TextArea", "Select", "SearchInput"])) {
      if (!/\blabel=/.test(tag.text)) {
        violations.push(`${file}: <${tag.name}> without label prop`);
      }
    }
    // Images need alt (empty alt only when decorative, still explicit).
    for (const tag of openingTags(source, ["img"])) {
      if (!/\balt=/.test(tag.text)) violations.push(`${file}: <img> without alt`);
    }
  }
  assert.deepEqual(violations, []);
});

test("a11y scan: no inline touch target below 44px on interactive elements", () => {
  const violations = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const tag of openingTags(source, ["button", "input", "select", "textarea", "a"])) {
      const m = tag.text.match(/minHeight:\s*(\d+)/);
      if (m && Number(m[1]) > 0 && Number(m[1]) < 44) {
        violations.push(`${file}: <${tag.name}> minHeight ${m[1]}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test("a11y floor: focus-visible + 44px primitives exist in globals.css", () => {
  const css = readFileSync(
    new URL("../src/app/globals.css", import.meta.url),
    "utf8",
  );
  assert.match(css, /:focus-visible/);
  assert.match(css, /\.mh-btn \{[^}]*min-height: 44px/);
  assert.match(css, /\.mh-input \{[^}]*min-height: 44px/);
  assert.match(css, /@media \(max-width: 768px\) \{ \.mh-input \{ font-size: 16px; \} \}/);
});
