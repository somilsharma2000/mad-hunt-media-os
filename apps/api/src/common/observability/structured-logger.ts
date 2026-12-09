// apps/api/src/common/observability/structured-logger.ts — R29-E.
// Structured JSON logging: exactly one JSON object per line on stdout,
// so any log shipper can parse without regex. Replaces Nest's default
// text logger for the API process (main.ts passes this to NestFactory,
// which also routes `new Logger(...)` call sites through it).
//
// Every line carries: ts (ISO), level, service, event-or-message, and
// correlationId when inside a request context (correlation.ts ALS).
// Request lines additionally carry route TEMPLATE (never raw URL/query —
// cardinality + token-in-query leakage), status and durationMs; that
// shaping lives in http-observability.ts.
//
// Redaction is defence-in-depth, not a licence to log secrets: fields
// whose key looks credential-bearing are replaced, Bearer tokens and
// key=value secrets inside strings are scrubbed, and long strings are
// truncated. Callers must still never pass bodies/headers/tokens.
import type { LoggerService } from "@nestjs/common";
import { getCorrelationId } from "./correlation";

export type LogLevel = "debug" | "info" | "warn" | "error" | "fatal";

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  fatal: 50,
};

const SECRET_KEY =
  /authorization|cookie|password|passwd|secret|token|api[-_]?key|credential|private[-_]?key/i;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const KEY_VALUE_SECRET =
  /\b(password|passwd|secret|token|api[-_]?key|authorization)\s*[:=]\s*\S+/gi;
const MAX_STRING = 2000;
const REDACTED = "[REDACTED]";

export function redactValue(key: string, value: unknown): unknown {
  if (SECRET_KEY.test(key)) return REDACTED;
  if (typeof value === "string") return redactString(value);
  if (Array.isArray(value)) return value.map((v) => redactValue(key, v));
  if (value && typeof value === "object") {
    if (value instanceof Error) {
      return { name: value.name, message: redactString(value.message) };
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactValue(k, v);
    }
    return out;
  }
  return value;
}

export function redactString(value: string): string {
  const scrubbed = value
    .replace(BEARER, `Bearer ${REDACTED}`)
    .replace(KEY_VALUE_SECRET, `$1=${REDACTED}`);
  return scrubbed.length > MAX_STRING
    ? `${scrubbed.slice(0, MAX_STRING)}…[truncated]`
    : scrubbed;
}

export interface JsonLoggerOptions {
  service?: string;
  /** Minimum level emitted. Default: LOG_LEVEL env, else "info".
   *  An invalid LOG_LEVEL throws at startup (config typo must be loud,
   *  same law as parseCorsAllowedOrigins / rate-limit config). */
  level?: LogLevel;
  env?: Record<string, string | undefined>;
  /** Line sink, injectable for tests. Default stdout. */
  sink?: (line: string) => void;
  now?: () => Date;
}

function parseLevel(options: JsonLoggerOptions): LogLevel {
  if (options.level) return options.level;
  const raw = (options.env ?? process.env).LOG_LEVEL?.trim().toLowerCase();
  if (!raw) return "info";
  // Nest's "log" level name is accepted as an alias for info.
  const normalized = raw === "log" ? "info" : raw;
  if (!(normalized in LEVEL_ORDER)) {
    throw new Error(
      `LOG_LEVEL must be one of debug|info|warn|error|fatal, got: ${raw}`,
    );
  }
  return normalized as LogLevel;
}

export class JsonLogger implements LoggerService {
  private readonly service: string;
  private readonly minLevel: LogLevel;
  private readonly sink: (line: string) => void;
  private readonly now: () => Date;

  constructor(options: JsonLoggerOptions = {}) {
    this.service = options.service ?? "agency-os-api";
    this.minLevel = parseLevel(options);
    this.sink = options.sink ?? ((line) => process.stdout.write(`${line}\n`));
    this.now = options.now ?? (() => new Date());
  }

  /** Emit one structured event. `fields` are redacted; a caller-supplied
   *  correlationId wins over the ALS one (hook-phase code has the id on
   *  the request object, not in ALS). Reserved keys (ts/level/service/
   *  event) cannot be overridden by fields. */
  logEvent(
    event: string,
    fields: Record<string, unknown> = {},
    level: LogLevel = "info",
  ): void {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[this.minLevel]) return;
    const { correlationId: fieldCorrelationId, ...rest } = fields;
    const correlationId =
      typeof fieldCorrelationId === "string" && fieldCorrelationId
        ? fieldCorrelationId
        : getCorrelationId();
    const record: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rest)) {
      if (v !== undefined) record[k] = redactValue(k, v);
    }
    // Reserved keys written last so fields can never spoof them.
    record.ts = this.now().toISOString();
    record.level = level;
    record.service = this.service;
    record.event = event;
    if (correlationId) record.correlationId = correlationId;
    this.sink(JSON.stringify(record));
  }

  // --- Nest LoggerService surface -------------------------------------
  // Nest calls log(message, context?), error(message, stack?, context?),
  // warn/debug/verbose(message, context?). Message may be an object.
  log(message: unknown, ...optionalParams: unknown[]): void {
    this.fromNest("info", message, optionalParams);
  }
  error(message: unknown, ...optionalParams: unknown[]): void {
    this.fromNest("error", message, optionalParams);
  }
  warn(message: unknown, ...optionalParams: unknown[]): void {
    this.fromNest("warn", message, optionalParams);
  }
  debug(message: unknown, ...optionalParams: unknown[]): void {
    this.fromNest("debug", message, optionalParams);
  }
  verbose(message: unknown, ...optionalParams: unknown[]): void {
    this.fromNest("debug", message, optionalParams);
  }
  fatal(message: unknown, ...optionalParams: unknown[]): void {
    this.fromNest("fatal", message, optionalParams);
  }

  private fromNest(
    level: LogLevel,
    message: unknown,
    optionalParams: unknown[],
  ): void {
    const fields: Record<string, unknown> = {};
    // Last string param is Nest's context (class/module name); an
    // earlier string on error() is the stack trace.
    const params = [...optionalParams];
    const last = params[params.length - 1];
    if (typeof last === "string" && params.length > 0) {
      // A single string param on error() with newlines is a stack, not
      // a context; contexts are short identifiers.
      if (!(level === "error" && params.length === 1 && last.includes("\n"))) {
        fields.context = params.pop();
      }
    }
    const stack = params.find((p) => typeof p === "string");
    if (stack) fields.stack = redactString(stack as string);
    if (message instanceof Error) {
      fields.message = redactString(message.message);
      fields.errorName = message.name;
      if (!fields.stack && message.stack) {
        fields.stack = redactString(message.stack);
      }
    } else if (message && typeof message === "object") {
      Object.assign(fields, message as Record<string, unknown>);
      if (typeof fields.message === "string") {
        fields.message = redactString(fields.message);
      }
    } else {
      fields.message = redactString(String(message));
    }
    this.logEvent("log", fields, level);
  }
}
