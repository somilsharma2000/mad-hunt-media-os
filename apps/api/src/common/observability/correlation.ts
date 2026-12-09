// apps/api/src/common/observability/correlation.ts — R29-E.
// Correlation-id resolution + AsyncLocalStorage context.
//
// Contract (obs-r28-README "Metrics to emit first"):
//  - Accepted from `x-request-id`, then `x-correlation-id`, then the
//    trace-id segment of a valid W3C `traceparent`.
//  - Echoed on EVERY response as both `x-request-id` and
//    `x-correlation-id` (same value), so clients/proxies using either
//    name can join logs to responses.
//  - A caller-supplied value is only honoured if it is a safe token
//    (bounded length, no whitespace/control/header-injection chars).
//    Anything else is replaced with a generated UUID — never echoed,
//    never logged verbatim (log-injection / header-splitting guard).
//  - Handler/service code reads it from ALS (installed by
//    CorrelationInterceptor, see http-observability.ts — enterWith in a
//    Fastify hook does not survive guard->handler under Nest+Fastify,
//    the same proven bug as tenant-context.interceptor.ts). Guard-phase
//    and hook-phase code reads the stash on the request object instead.
//  - Outbound propagation is explicit: correlationHeaders() for HTTP
//    calls, withCorrelationId() to stamp job/outbox payloads. Nothing
//    here invents a tenant/user identity; a correlation id is not auth.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

export const REQUEST_ID_HEADER = "x-request-id";
export const CORRELATION_ID_HEADER = "x-correlation-id";
export const TRACEPARENT_HEADER = "traceparent";

/** Safe caller-supplied id: 8–128 chars, token charset only. */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/;
/** W3C traceparent: version-traceid(32 hex, non-zero)-spanid(16 hex)-flags. */
const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

export interface CorrelationContext {
  correlationId: string;
  /** Where the id came from — for log honesty, never a trust signal. */
  source: "x-request-id" | "x-correlation-id" | "traceparent" | "generated";
}

export const correlationStorage = new AsyncLocalStorage<CorrelationContext>();

export function getCorrelationContext(): CorrelationContext | undefined {
  return correlationStorage.getStore();
}

export function getCorrelationId(): string | undefined {
  return correlationStorage.getStore()?.correlationId;
}

export function runWithCorrelation<T>(
  context: CorrelationContext,
  fn: () => T,
): T {
  return correlationStorage.run(context, fn);
}

type HeaderValue = string | string[] | undefined;
export type HeaderBag = Record<string, HeaderValue>;

function firstHeader(headers: HeaderBag, name: string): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  const single = Array.isArray(value) ? value[0] : value;
  const trimmed = single?.trim();
  return trimmed ? trimmed : undefined;
}

export function isSafeCorrelationId(value: string): boolean {
  return SAFE_ID.test(value);
}

/** Resolve the correlation context for one inbound request. Pure except
 *  for the injectable id generator (tests). */
export function resolveCorrelationContext(
  headers: HeaderBag,
  generateId: () => string = randomUUID,
): CorrelationContext {
  const requestId = firstHeader(headers, REQUEST_ID_HEADER);
  if (requestId && isSafeCorrelationId(requestId)) {
    return { correlationId: requestId, source: "x-request-id" };
  }
  const correlationId = firstHeader(headers, CORRELATION_ID_HEADER);
  if (correlationId && isSafeCorrelationId(correlationId)) {
    return { correlationId, source: "x-correlation-id" };
  }
  const traceparent = firstHeader(headers, TRACEPARENT_HEADER);
  const match = traceparent ? TRACEPARENT.exec(traceparent) : null;
  if (match && match[1] !== "0".repeat(32)) {
    return { correlationId: match[1], source: "traceparent" };
  }
  return { correlationId: generateId(), source: "generated" };
}

/** Headers to attach to an outbound HTTP call so the downstream service
 *  joins the same trace. Empty object outside a request context — a
 *  cron/internal caller must mint its own id, not borrow a stale one. */
export function correlationHeaders(
  context: CorrelationContext | undefined = getCorrelationContext(),
): Record<string, string> {
  if (!context) return {};
  return {
    [REQUEST_ID_HEADER]: context.correlationId,
    [CORRELATION_ID_HEADER]: context.correlationId,
  };
}

/** Stamp a job/outbox payload with the current correlation id (the
 *  obs-r28 contract: propagated into job payloads/outbox rows). Returns
 *  a copy; outside a context the payload is returned unchanged and the
 *  caller decides whether that is acceptable for its job type. */
export function withCorrelationId<T extends Record<string, unknown>>(
  payload: T,
  context: CorrelationContext | undefined = getCorrelationContext(),
): T & { correlationId?: string } {
  if (!context) return { ...payload };
  return { ...payload, correlationId: context.correlationId };
}
