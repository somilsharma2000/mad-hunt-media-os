// R27-E worker process entrypoint — separate from the API (src/main.ts).
// Run: node dist/worker/worker-main.js   (coordinator adds the package
// script / process definition; package.json is outside this team's files)
//      node dist/worker/worker-main.js --check   (status only, no jobs)
// No HTTP listener. SIGTERM/SIGINT stop new ticks and drain the in-flight
// pass. Boot is fail-closed: missing TOKEN_ENCRYPTION_KEY or malformed
// Valkey config exits non-zero with a credential-free message instead of
// running half-configured. Unconfigured Valkey/providers are NOT_CONNECTED
// and logged as such — never claimed live/sent.
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { createDeliveryProviderRegistry } from "../notifications/delivery-providers";
import { TokenEncryption } from "../security/token-encryption";
import { WorkerModule, WORKER_RUNNER } from "./worker.module";
import { workerQueueStatus, type WorkerRunner } from "./worker-runner";

export function workerStatusReport(env: Record<string, string | undefined> = process.env) {
  return {
    process: "agency-os-worker",
    queue: workerQueueStatus(env),
    deliveryProviders: createDeliveryProviderRegistry(env).statusList(),
    tokenEncryption: TokenEncryption.status(env),
  };
}

async function bootstrap(): Promise<void> {
  if (process.argv.includes("--check")) {
    console.log(JSON.stringify(workerStatusReport(), null, 2));
    return;
  }
  const status = workerStatusReport();
  console.log(`Agency OS worker starting: queue=${status.queue.state} tokenEncryption=${status.tokenEncryption.state} providers=${status.deliveryProviders.map((p) => `${p.channel}:${p.state}`).join(",")}`);
  if (status.queue.state === "INVALID_CONFIG") throw new Error(status.queue.reason);
  const app = await NestFactory.createApplicationContext(WorkerModule, { logger: ["error", "warn", "log"] });
  const runner = app.get<WorkerRunner>(WORKER_RUNNER);
  runner.start();
  void runner.tick(true);
  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return; stopping = true;
    console.log(`Agency OS worker ${signal}: draining in-flight pass`);
    void runner.stop().then(() => app.close()).then(() => process.exit(0));
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

if (require.main === module) {
  bootstrap().catch((err: unknown) => {
    console.error(`Agency OS worker failed to start (fail-closed): ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
