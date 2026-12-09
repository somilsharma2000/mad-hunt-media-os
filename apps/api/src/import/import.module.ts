// R30-B import module. NOT wired into app.module.ts by this team
// (ownership boundary) — coordinator adds ImportModule to imports.
// AuditService is provided locally (stateless; same pattern as
// app.module's provider) so the module is self-contained.
import { Module } from "@nestjs/common";
import { AuditService } from "../audit/audit.service";
import { ImportController } from "./import.controller";
import { PrismaImportRepository } from "./import-repository";
import { ImportService } from "./import.service";

@Module({
  controllers: [ImportController],
  providers: [
    AuditService,
    {
      provide: PrismaImportRepository,
      useFactory: (audit: AuditService) => new PrismaImportRepository(audit),
      inject: [AuditService],
    },
    {
      provide: ImportService,
      useFactory: (repo: PrismaImportRepository) => new ImportService(repo),
      inject: [PrismaImportRepository],
    },
  ],
  exports: [ImportService],
})
export class ImportModule {}
