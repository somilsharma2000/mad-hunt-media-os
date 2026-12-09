// R31-A connections module. NOT wired into app.module.ts by this team
// (one-file-one-writer) — coordinator adds ConnectionsModule to imports
// and registers the 7 routes disabled-with-reason in
// scripts/r26-route-accounting.json (no web caller yet; the SA
// Integrations section still renders demo data until a UI team wires it).
import { Module } from "@nestjs/common";
import { AuditService } from "../audit/audit.service";
import { ConnectionsController } from "./connections.controller";
import { PrismaConnectionsRepository } from "./connections-repository";
import { ConnectionsService } from "./connections.service";
import { OAuthConnectionsController } from "./oauth/oauth.controller";
import { OAuthRoutesService } from "./oauth/oauth-routes.service";
import { OAuthFlowService } from "./oauth/oauth.service";
import { PrismaOAuthPendingStore } from "./oauth/prisma-pending-store";

@Module({
  controllers: [ConnectionsController, OAuthConnectionsController],
  providers: [
    AuditService,
    {
      provide: PrismaConnectionsRepository,
      useFactory: (audit: AuditService) => new PrismaConnectionsRepository(audit),
      inject: [AuditService],
    },
    {
      provide: ConnectionsService,
      useFactory: (repo: PrismaConnectionsRepository) =>
        new ConnectionsService(repo, process.env),
      inject: [PrismaConnectionsRepository],
    },
    {
      // R33-D: durable Prisma pending store (atomic single-use consume,
      // RLS SA-only). Adapters remain stubs, so CONNECTED stays
      // unreachable; start/callback are disabled-with-reason in
      // scripts/r26-route-accounting.json until a web caller exists
      // and provider config is supplied by the founder.
      provide: OAuthFlowService,
      useFactory: () =>
        new OAuthFlowService(process.env, new PrismaOAuthPendingStore()),
    },
    {
      provide: OAuthRoutesService,
      useFactory: (repo: PrismaConnectionsRepository, flow: OAuthFlowService) =>
        new OAuthRoutesService(repo, flow),
      inject: [PrismaConnectionsRepository, OAuthFlowService],
    },
  ],
  exports: [ConnectionsService, OAuthFlowService, OAuthRoutesService],
})
export class ConnectionsModule {}
