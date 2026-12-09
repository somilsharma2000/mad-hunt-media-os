// apps/api/src/health/health.controller.ts
// Health routes — @Public(), no client data, no tokens. (Checks report
// only ok/down/not_configured per dependency, never connection details.)
//  GET /health            liveness only (process up). Says nothing about
//                         deps. Excluded from the "api" global prefix.
//  GET /api/health/ready  readiness: DB actually queried, queue AUTH+PING
//                         answered, JWKS fetched with usable keys.
//                         503 unless every check is ok.
//  GET /health/ready      alias of the above for probes (registered in
//                         http-config.ts; same probeReadiness(), so the
//                         two paths can never disagree). Run17 Loop-2:
//                         previously this documented path 404'd.
import { Controller, Get, HttpException, HttpStatus } from "@nestjs/common";
import { Public } from "../auth/roles.decorator";
import { prisma } from "../tenancy/tenant.prisma";
import {
  checkAuthReadiness,
  checkQueueReadiness,
  evaluateReadiness,
  withTimeout,
  type CheckState,
  type ReadinessChecks,
} from "./readiness";

const CHECK_TIMEOUT_MS = 1500;

async function checkDatabase(): Promise<CheckState> {
  if (!process.env.DATABASE_URL) return "not_configured";
  try {
    await withTimeout(prisma.$queryRawUnsafe("SELECT 1"), CHECK_TIMEOUT_MS);
    return "ok";
  } catch {
    return "down";
  }
}

/** One readiness probe shared by /api/health/ready (controller below)
 *  and the /health/ready alias (http-config.ts). */
export async function probeReadiness(): Promise<{
  statusCode: number;
  body: { status: string; service: string; checks: ReadinessChecks };
}> {
  const [database, queue, auth] = await Promise.all([
    checkDatabase(),
    checkQueueReadiness(process.env, CHECK_TIMEOUT_MS),
    checkAuthReadiness(process.env, CHECK_TIMEOUT_MS),
  ]);
  const result = evaluateReadiness({ database, queue, auth });
  return {
    statusCode: result.status === "ready" ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE,
    body: { status: result.status, service: "agency-os-api", checks: result.checks },
  };
}

@Controller("health")
export class HealthController {
  @Public()
  @Get()
  check() {
    return { status: "ok", service: "agency-os-api", version: "0.1.0-foundation" };
  }

  @Public()
  @Get("ready")
  async ready() {
    const { statusCode, body } = await probeReadiness();
    if (statusCode !== HttpStatus.OK) throw new HttpException(body, statusCode);
    return body;
  }
}
