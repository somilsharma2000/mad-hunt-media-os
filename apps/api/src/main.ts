// apps/api/src/main.ts
// Agency OS API — NestJS 11 (Fastify) + Node 22.
// SECURITY: the webhook route needs the RAW body (Razorpay HMAC over raw
// bytes). Fastify is configured with a raw-body parser for /webhooks/*
// BEFORE the JSON parser — never pre-parse a webhook body (TECH-STACK §9).
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";
import { ValidationPipe } from "@nestjs/common";
import { AppModule } from "./app.module";
import { configureHttp } from "./http-config";
import { installHttpHardening } from "./security/http-hardening";
import {
  CorrelationInterceptor,
  JsonLogger,
  installObservability,
} from "./common/observability";

async function bootstrap() {
  // R29-E: structured JSON logger for the whole process (framework +
  // `new Logger(...)` call sites + request/error lines). One JSON
  // object per line; correlation id attached inside request context.
  const logger = new JsonLogger();
  // rawBody: req.rawBody carries the exact bytes for webhook HMAC checks.
  // bodyLimit: 1 MiB cap — no route here accepts large payloads.
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ bodyLimit: 1024 * 1024 }),
    { rawBody: true, logger },
  );
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
  // R29-E: correlation-id echo/propagation + JSON request/error logging
  // + local alert hooks. Installed BEFORE http hardening so its 429s
  // also carry the correlation id and a request log line. The
  // interceptor re-enters the correlation ALS around handlers.
  const observability = installObservability(app, { logger });
  app.useGlobalInterceptors(new CorrelationInterceptor(observability.logger));
  // CORS exact-origin allowlist (CORS_ALLOWED_ORIGINS / WEB_URL),
  // "api" prefix + /health + /health/ready alias, SIGTERM/SIGINT
  // graceful shutdown — see http-config.ts (Run17 Loop-2).
  configureHttp(app);
  // R27-F: helmet-equivalent headers + per-IP rate limit on every
  // response (incl. 404/guard/429). trustProxy stays OFF until the
  // hosting proxy chain is known (see http-hardening.ts header).
  installHttpHardening(app);
  const port = Number(process.env.API_PORT ?? 3001);
  await app.listen(port, "0.0.0.0");
  logger.logEvent("api.listening", {
    port,
    nodeEnv: process.env.NODE_ENV ?? "development",
  });
}
bootstrap();
