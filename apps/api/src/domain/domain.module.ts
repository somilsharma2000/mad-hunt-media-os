// Nest module for the domain surfaces + DB-backed workflows.
// R26 one-truth completion: CanonicalDomainService is the ONLY domain
// runtime truth (DB rows, same as /workflows/*); it fails closed
// without a database. The in-memory DomainService/repository are
// test-fixture code only and are deliberately NOT provided here, so
// no seed roster can ever serve as runtime truth again.
import { Module } from "@nestjs/common";
import { CanonicalDomainService } from "./canonical-domain.service";
import { DomainController } from "./domain.controller";
import { DbWorkflowController } from "./db-workflow.controller";
import { DbLifecycleFinanceService } from "./db-lifecycle-finance.service";
import { DbContentWorkflowService } from "./db-content-workflow.service";
import { WorkflowRepository } from "./db-workflow-repository";
import { DbInvoiceService } from "../finance/db-invoice.service";

@Module({
  controllers: [DomainController, DbWorkflowController],
  providers: [
    { provide: WorkflowRepository, useFactory: () => new WorkflowRepository() },
    {
      provide: CanonicalDomainService,
      useFactory: (repo: WorkflowRepository) => new CanonicalDomainService(repo),
      inject: [WorkflowRepository],
    },
    {
      provide: DbLifecycleFinanceService,
      useFactory: (repo: WorkflowRepository) => new DbLifecycleFinanceService(repo),
      inject: [WorkflowRepository],
    },
    // R27-D/R27-G: GST-snapshot invoice path (C-01). Default port wraps
    // WorkflowRepository; agency TaxProfile absent = setup-pending 503,
    // jurisdiction never guessed from a caller boolean.
    { provide: DbInvoiceService, useFactory: () => new DbInvoiceService() },
    {
      provide: DbContentWorkflowService,
      useFactory: (repo: WorkflowRepository) => new DbContentWorkflowService(repo),
      inject: [WorkflowRepository],
    },
  ],
  exports: [CanonicalDomainService, DbLifecycleFinanceService, DbContentWorkflowService, DbInvoiceService],
})
export class DomainModule {}
