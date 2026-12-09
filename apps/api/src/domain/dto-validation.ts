// R25 — runtime DTO validation for domain/workflows/ops bodies
// (audit D-30). Controllers typed bodies as interfaces/`never`, so the
// global ValidationPipe had nothing to validate: unknown fields were
// silently carried into services and wrong types could 500. Every
// body-bearing route on these surfaces now declares a field spec;
// unknown fields, wrong types, oversize strings and non-object bodies
// are a 400 validation error, never a 500 and never silently ignored.
import { validation } from "./errors";

export type FieldSpec =
  | { kind: "string"; required?: boolean; max?: number; enum?: readonly string[] }
  | { kind: "number"; required?: boolean; min?: number; max?: number; integer?: boolean }
  | { kind: "boolean"; required?: boolean }
  | { kind: "stringArray"; required?: boolean; maxItems?: number }
  | { kind: "object"; required?: boolean }
  | { kind: "any"; required?: boolean };

export type DtoSpec = Record<string, FieldSpec>;

const fail = (msg: string): never => { throw validation(msg, "DTO"); };

/** Validate + return a clean copy containing ONLY declared fields. */
export function validateDto<T = Record<string, unknown>>(
  body: unknown, spec: DtoSpec, opts: { allowEmpty?: boolean } = {},
): T {
  if (body === undefined || body === null) {
    if (opts.allowEmpty) return {} as T;
    fail("request body must be a JSON object");
  }
  if (typeof body !== "object" || Array.isArray(body))
    fail("request body must be a JSON object");
  const input = body as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (!(key in spec)) fail(`unknown field: ${key}`);
  }
  const out: Record<string, unknown> = {};
  for (const [key, f] of Object.entries(spec)) {
    const v = input[key];
    if (v === undefined) {
      if (f.required) fail(`${key} is required`);
      continue;
    }
    switch (f.kind) {
      case "string": {
        if (typeof v !== "string") fail(`${key} must be a string`);
        if (f.required && (v as string).trim() === "") fail(`${key} is required`);
        if ((v as string).length > (f.max ?? 2000)) fail(`${key} is too long`);
        if (f.enum && !f.enum.includes(v as string))
          fail(`${key} must be one of ${f.enum.join(", ")}`);
        out[key] = v;
        break;
      }
      case "number": {
        if (typeof v !== "number" || !Number.isFinite(v)) fail(`${key} must be a number`);
        if (f.integer && !Number.isInteger(v)) fail(`${key} must be an integer`);
        if (f.min !== undefined && (v as number) < f.min) fail(`${key} must be >= ${f.min}`);
        if (f.max !== undefined && (v as number) > f.max) fail(`${key} must be <= ${f.max}`);
        out[key] = v;
        break;
      }
      case "boolean":
        if (typeof v !== "boolean") fail(`${key} must be a boolean`);
        out[key] = v;
        break;
      case "stringArray": {
        if (!Array.isArray(v) || v.some((x) => typeof x !== "string"))
          fail(`${key} must be an array of strings`);
        if ((v as unknown[]).length > (f.maxItems ?? 100)) fail(`${key} has too many items`);
        out[key] = v;
        break;
      }
      case "object":
        if (typeof v !== "object" || v === null || Array.isArray(v))
          fail(`${key} must be an object`);
        out[key] = v;
        break;
      case "any":
        out[key] = v;
        break;
    }
  }
  return out as T;
}

export const idempotencyKey: FieldSpec = { kind: "string", max: 200 };
export const reqString = (max = 500): FieldSpec => ({ kind: "string", required: true, max });
export const optString = (max = 500): FieldSpec => ({ kind: "string", max });
