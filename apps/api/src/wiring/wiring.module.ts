// R27-B module: routes + cron adapters for R26 pure logic.
// COORDINATOR: register in app.module.ts imports with exactly:
//   import { WiringModule } from "./wiring/wiring.module";
//   ... imports: [ ..., WiringModule ]
// ScheduleModule.forRoot() is already registered there (NotificationJobs),
// so the @Cron adapters in WiringJobs activate on import. Providers use
// default ports: Prisma DB truth, NO settlement provider, NO dunning
// sender, NO outbound notification provider (all SETUP_PENDING until
// Super Admin connects real credentials — inject via PureLogicService
// factory here when that lands, do not fake a connected state).
import { Module } from "@nestjs/common";
import { PureLogicController } from "./pure-logic.controller";
import { PureLogicService } from "./pure-logic.service";
import { WiringJobs } from "./wiring-jobs";

@Module({
  controllers: [PureLogicController],
  providers: [
    { provide: PureLogicService, useFactory: () => new PureLogicService() },
    WiringJobs,
  ],
  exports: [PureLogicService],
})
export class WiringModule {}
