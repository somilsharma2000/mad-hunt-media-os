// R27-B cron adapters for the money pure-logic jobs. Lease/fencing is
// inside PureLogicService.runLeased (WorkerLeaseManager). With no provider
// or sender connected these runs log SETUP_PENDING/NOT_CONNECTED and do
// nothing else — they never settle, send, pause or block. A DB/provider
// failure is logged, never an unhandled rejection that kills the API.
// Schedules are chosen defaults (daily, after IST business hours start):
// reconciliation 07:00 IST (01:30 UTC), retainer catch-up scan 07:30 IST
// (02:00 UTC, plan-only), dunning 09:00 IST (03:30 UTC).
import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { PureLogicService } from "./pure-logic.service";

@Injectable()
export class WiringJobs {
  private readonly logger = new Logger(WiringJobs.name);
  constructor(private readonly svc: PureLogicService) {}

  @Cron("30 1 * * *")
  async reconciliationDaily(now: Date = new Date()): Promise<void> {
    try {
      const to = now.toISOString();
      const from = new Date(now.getTime() - 7 * 86_400_000).toISOString();
      const r = await this.svc.reconciliationRun(from, to);
      this.logger.log(
        `reconciliation state=${"state" in r ? r.state : "?"} flags=${"flags" in r ? r.flags.length : 0} settledByThisRun=0`);
    } catch (e) {
      this.logger.error(`reconciliation job failed (nothing settled): ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  @Cron("0 2 * * *")
  async retainerCatchUpDaily(): Promise<void> {
    try {
      const r = await this.svc.retainerCatchUpScan();
      this.logger.log(
        `retainer-catch-up state=${r.state} scanned=${r.retainersScanned} plannedPeriods=${r.plans.length} truncated=${r.truncatedRetainerIds.length} invoicesCreated=0`);
    } catch (e) {
      this.logger.error(`retainer catch-up scan failed (nothing created): ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  @Cron("30 3 * * *")
  async dunningDaily(): Promise<void> {
    try {
      const r = await this.svc.dunningRun();
      this.logger.log(
        `dunning state=${r.state} sent=${"sent" in r ? r.sent.length : 0} workPausedOrBlocked=0`);
    } catch (e) {
      this.logger.error(`dunning job failed (nothing sent/blocked): ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
