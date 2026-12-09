// Run18 Worker D — fallback runner for run18-db-runtime.spec.ts when
// Jest itself cannot write its transform/haste cache (observed
// 2026-12-09: /tmp tmpfs 100% full from parallel workers; Jest cache
// writes fail EPERM/ENOSPC before any test runs). This shim implements
// only the Jest globals/matchers that spec uses, executes suites
// sequentially in registration order, and exits nonzero on any failure.
// It is NOT a Jest replacement for the repo suite — the spec remains
// the canonical gated Jest test; this only proves the same assertions
// execute when the cache layer is unavailable.
//
// Run: RUN18_DB_RUNTIME=1 node <tsx-cli> scripts/run18-db/run-spec.ts
import { isDeepStrictEqual } from "node:util";

type Fn = () => unknown;
interface Suite { name: string; before: Fn[]; after: Fn[]; items: ({ kind: 'test'; name: string; fn: Fn } | { kind: 'suite'; suite: Suite })[] }
const root: Suite = { name: "root", before: [], after: [], items: [] };
let current: Suite = root;

function matchObject(actual: unknown, expected: unknown): boolean {
  if (expected === null || typeof expected !== "object") return Object.is(actual, expected);
  if (actual === null || typeof actual !== "object") return false;
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && expected.length === actual.length
      && expected.every((e, i) => matchObject((actual as unknown[])[i], e));
  }
  return Object.entries(expected as Record<string, unknown>)
    .every(([k, v]) => matchObject((actual as Record<string, unknown>)[k], v));
}
const show = (v: unknown): string => {
  try { return JSON.stringify(v)?.slice(0, 400) ?? String(v); } catch { return String(v); }
};
type ErrorLike = { message?: unknown; code?: unknown; reason?: unknown; meta?: unknown };
const errInfo = (e: unknown): ErrorLike =>
  (typeof e === "object" && e !== null ? e as ErrorLike : {});
interface Matchers {
  toBe(e: unknown): void;
  toEqual(e: unknown): void;
  toMatchObject(e: unknown): void;
  toContain(e: unknown): void;
  toHaveLength(n: number): void;
  toBeTruthy(): void;
  toBeGreaterThanOrEqual(n: number): void;
  not: { toBe(e: unknown): void };
  rejects: {
    toMatchObject(e: unknown): Promise<void>;
    toThrow(): Promise<void>;
  };
}
function expect(actual: unknown): Matchers {
  const fail = (msg: string): never => { throw new Error(`expect: ${msg}`); };
  const matchers = {
    toBe: (e: unknown) => { if (!Object.is(actual, e)) fail(`${show(actual)} !== ${show(e)}`); },
    toEqual: (e: unknown) => { if (!isDeepStrictEqual(actual, e)) fail(`${show(actual)} !=deep ${show(e)}`); },
    toMatchObject: (e: unknown) => { if (!matchObject(actual, e)) fail(`${show(actual)} does not match ${show(e)}`); },
    toContain: (e: unknown) => {
      if (!Array.isArray(actual) || !actual.some((x) => isDeepStrictEqual(x, e))) fail(`${show(actual)} lacks ${show(e)}`);
    },
    toHaveLength: (n: number) => {
      if ((actual as { length?: number })?.length !== n) fail(`length ${(actual as { length?: number })?.length} !== ${n}`);
    },
    toBeTruthy: () => { if (!actual) fail(`${show(actual)} not truthy`); },
    toBeGreaterThanOrEqual: (n: number) => { if (!((actual as number) >= n)) fail(`${show(actual)} < ${n}`); },
  };
  return {
    ...matchers,
    not: { toBe: (e: unknown) => { if (Object.is(actual, e)) fail(`${show(actual)} === ${show(e)} (not.toBe)`); } },
    rejects: {
      toMatchObject: async (e: unknown) => {
        try { await actual; } catch (err) {
          if (matchObject(err, e)) return;
          fail(`rejected with ${show({ code: errInfo(err).code, reason: errInfo(err).reason, message: errInfo(err).message })} not matching ${show(e)}`);
        }
        fail("expected rejection, resolved instead");
      },
      toThrow: async () => {
        try { await actual; } catch { return; }
        fail("expected rejection/throw, resolved instead");
      },
    },
  };
}

const g = globalThis as Record<string, unknown>;
const describeFn = Object.assign((name: string, fn: Fn) => {
  const suite: Suite = { name, before: [], after: [], items: [] };
  current.items.push({ kind: "suite", suite });
  const prev = current; current = suite;
  try { fn(); } finally { current = prev; }
}, { skip: (_name: string, _fn: Fn) => undefined });
g.describe = describeFn;
g.it = (name: string, fn: Fn) => { current.items.push({ kind: "test", name, fn }); };
g.beforeAll = (fn: Fn) => { current.before.push(fn); };
g.afterAll = (fn: Fn) => { current.after.push(fn); };
g.expect = expect;

let passed = 0; let failed = 0;
async function runSuite(suite: Suite, prefix: string): Promise<void> {
  for (const hook of suite.before) await hook();
  for (const item of suite.items) {
    if (item.kind === "suite") { await runSuite(item.suite, `${prefix}${suite.name} > `); continue; }
    try {
      await item.fn();
      passed += 1;
      console.log(`PASS ${prefix}${suite.name} > ${item.name}`);
    } catch (e) {
      failed += 1;
      const err = errInfo(e);
      console.log(`FAIL ${prefix}${suite.name} > ${item.name}\n  code=${err?.code ?? "-"} meta=${JSON.stringify(err?.meta ?? null)?.slice(0, 200)}\n  ${String(err?.message ?? e).replace(/\s+/g, " ").slice(-420)}`);
    }
  }
  for (const hook of suite.after) {
    try { await hook(); } catch (e) {
      failed += 1;
      console.log(`FAIL ${prefix}${suite.name} > afterAll: ${String(e).slice(0, 300)}`);
    }
  }
}

async function main(): Promise<void> {
  process.env.RUN18_DB_RUNTIME = "1";
  process.env.NODE_ENV = process.env.NODE_ENV ?? "test";
  await import("../../apps/api/test/run18-db-runtime.spec");
  await runSuite(root, "");
  console.log(`RUN18-SPEC-RESULT passed=${passed} failed=${failed} total=${passed + failed}`);
  process.exit(failed === 0 && passed > 0 ? 0 : 1);
}
main().catch((e) => { console.error("RUNNER-ERROR", e); process.exit(2); });
