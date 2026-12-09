// apps/api/test/jest-globals.d.ts
// Ambient declarations for Jest's runtime globals.
// WHY THIS FILE EXISTS (honest, temporary): the proper fix is
//   pnpm add -D @jest/globals @types/jest
// but `pnpm add` is BLOCKED in this sandbox: it fails with
//   EPERM: operation not permitted, chown 'pnpm-lock.yaml.<tmp>'
// when rewriting the lockfile (see FOUNDATION-GAPS.md G-6). On
// build-start day (normal machine / CI), run the `pnpm add` above and
// DELETE this file. Until then this declares ONLY the surface the
// suite actually uses (Run20: typed, no `any` — matcher arguments are
// `unknown`, which is what expect() accepts). Jest supplies the real
// globals at runtime. Do NOT grow this into a Jest-types replacement:
// a new matcher/global means it is time to install @types/jest.
type JestTestFn = () => void | Promise<void>;
interface JestAsyncMatchers {
  toBe(expected: unknown): Promise<void>;
  toEqual(expected: unknown): Promise<void>;
  toMatchObject(expected: unknown): Promise<void>;
  toThrow(expected?: string | RegExp): Promise<void>;
  toBeDefined(): Promise<void>;
}
interface JestMatchers {
  not: JestMatchers;
  rejects: JestAsyncMatchers;
  resolves: JestAsyncMatchers;
  toBe(expected: unknown): void;
  toEqual(expected: unknown): void;
  toMatchObject(expected: unknown): void;
  toContain(expected: unknown): void;
  toHaveLength(expected: number): void;
  toHaveProperty(keyPath: string, value?: unknown): void;
  toMatch(expected: string | RegExp): void;
  toThrow(expected?: string | RegExp): void;
  toBeNull(): void;
  toBeUndefined(): void;
  toBeDefined(): void;
  toBeTruthy(): void;
  toBeGreaterThan(expected: number): void;
  toBeGreaterThanOrEqual(expected: number): void;
  toBeInstanceOf(expected: abstract new (...args: never[]) => unknown): void;
}
interface JestExpect {
  (actual: unknown): JestMatchers;
  arrayContaining(expected: readonly unknown[]): unknown;
}
interface JestDescribe {
  (name: string, fn: JestTestFn): void;
  skip(name: string, fn: JestTestFn): void;
}
interface JestIt {
  (name: string, fn: JestTestFn, timeout?: number): void;
  skip(name: string, fn: JestTestFn, timeout?: number): void;
  each<T>(cases: readonly T[]):
    (name: string, fn: (arg: T) => void | Promise<void>, timeout?: number) => void;
}
type JestHook = (fn: JestTestFn, timeout?: number) => void;
declare const describe: JestDescribe;
declare const it: JestIt;
declare const expect: JestExpect;
declare const beforeAll: JestHook;
declare const afterAll: JestHook;
declare const beforeEach: JestHook;
declare const afterEach: JestHook;
