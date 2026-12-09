// R27-C: craft module. NOT wired into app.module.ts by this team
// (ownership boundary) — coordinator adds CraftModule to imports.
// Production repository is Prisma-only and fails closed while the
// generated client is stale / schema pending; no in-memory fallback.
import { Module } from "@nestjs/common";
import { CraftController } from "./craft.controller";
import { PrismaCraftRepository } from "./craft-repository";
import { CraftService } from "./craft.service";

@Module({
  controllers: [CraftController],
  providers: [
    {
      provide: CraftService,
      useFactory: () => new CraftService(new PrismaCraftRepository()),
    },
  ],
  exports: [CraftService],
})
export class CraftModule {}
