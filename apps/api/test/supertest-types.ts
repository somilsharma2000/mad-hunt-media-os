// apps/api/test/supertest-types.ts
// Minimal typed boundary for supertest, which ships no types and
// @types/supertest is not installed (pnpm add blocked in sandbox,
// FOUNDATION-GAPS.md G-6; install it and delete this file then).
// Only the surface the HTTP specs use. Response `body` is untyped
// JSON at runtime: modelled as record-and-array of records so specs
// must cast at the assertion boundary instead of hiding behind any.
export type TestBody = Record<string, unknown> & Array<Record<string, unknown>>;
export interface TestResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: TestBody;
  text: string;
}
export interface TestRequest extends Promise<TestResponse> {
  set(name: string, value: string): TestRequest;
  set(headers: Record<string, string>): TestRequest;
  send(body: unknown): TestRequest;
  type(contentType: string): TestRequest;
  expect(status: number): Promise<TestResponse>;
}
export interface TestAgent {
  get(path: string): TestRequest;
  post(path: string): TestRequest;
  put(path: string): TestRequest;
  patch(path: string): TestRequest;
  delete(path: string): TestRequest;
  options(path: string): TestRequest;
}
export type Supertest = (server: unknown) => TestAgent;
