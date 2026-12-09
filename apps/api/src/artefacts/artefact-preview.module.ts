// R29-G artefact preview module. The service resolves its config from
// the process env at construction: local preview OFF unless
// ARTEFACT_LOCAL_PREVIEW_ENABLED=true (fail-closed NOT_CONNECTED, the
// pre-R29-G behaviour). No Prisma/schema involvement — metadata lives
// with the ephemeral local store, never as DB truth.
import { Module } from "@nestjs/common";
import { ArtefactPreviewController } from "./artefact-preview.controller";
import { ArtefactPreviewService } from "./artefact-preview";

@Module({
  controllers: [ArtefactPreviewController],
  providers: [
    { provide: ArtefactPreviewService, useFactory: () => ArtefactPreviewService.fromEnv() },
  ],
  exports: [ArtefactPreviewService],
})
export class ArtefactPreviewModule {}
