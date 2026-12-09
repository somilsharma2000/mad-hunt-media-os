// apps/api/src/app.module.ts
// Module order is deliberate: Auth + RBAC + tenant isolation FIRST, then
// CRM + Projects, then Finance, then Ads/Analytics sync, then Approvals +
// Tickets, then Client Portal (PLAN.md Phase 5 build order).
import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { BullModule } from "@nestjs/bullmq";
import { ScheduleModule } from "@nestjs/schedule";
import { KeycloakGuard } from "./auth/keycloak.guard";
import { TenantContextInterceptor } from "./auth/tenant-context.interceptor";
import { AuditService } from "./audit/audit.service";
import { BreakGlassService } from "./auth/break-glass.service";
import { CrmService } from "./crm/crm.service";
import { ProjectsService } from "./projects/projects.service";
import { SpecialistsService } from "./specialists/specialists.service";
import { SpecialistsController } from "./specialists/specialists.controller";
import { AssignmentsService } from "./assignments/assignments.service";
import { ThreadsService } from "./comms/threads.service";
import { NotificationsService, NotificationJobs } from "./notifications/notifications.service";
import { VaultService } from "./vault/vault.service";
import { OpsController } from "./ops/ops.controller";
import { HealthController } from "./health/health.controller";
import { resolveValkeyConnection } from "./jobs/valkey-config";
import { DomainModule } from "./domain/domain.module";
import { RevocationService } from "./auth/revocation.service";
import { RazorpayWebhookController } from "./finance/razorpay.controller";
import { AuthController } from "./auth/auth.controller";
import { PowerGrantsService } from "./auth/grants.service";
import { OffboardingService } from "./auth/offboarding.service";
import { WiringModule } from "./wiring/wiring.module";
import { CraftModule } from "./craft/craft.module";
import { DeliveryGateModule } from "./notifications/delivery-gate.module";
import { ArtefactPreviewModule } from "./artefacts/artefact-preview.module";
import { ImportModule } from "./import/import.module";
import { ConnectionsModule } from "./connections/connections.module";
import { ExternalActionsModule } from "./external-actions/external-actions.module";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    // BullMQ on Valkey. Connection resolves VALKEY_URL first (canonical in
    // .env.example/CI), then VALKEY_HOST/VALKEY_PORT fallback — the same
    // resolver the readiness probe uses, so they cannot disagree. Nothing
    // configured keeps the previous localhost:6379 default; a malformed
    // configured value throws at startup (credential-free message).
    BullModule.forRoot({
      connection: resolveValkeyConnection() ?? { host: "localhost", port: 6379 },
    }),
    // @nestjs/schedule for the notification engine's cron jobs (due checks
    // every 15 min, daily checks 08:00 IST). See notifications.service.ts.
    ScheduleModule.forRoot(),
    // Core domain routes (/domain/*) behind the global Keycloak guard.
    // Repository is local dummy in-memory until DB-backed repo lands.
    DomainModule,
    // R27-B pure-logic wiring (money jobs/taxonomy/revenue-truth only;
    // competitor/claims/KPI canonical owner is CraftModule — see
    // pure-logic.controller.ts dedupe note) + R27-C craft CRUD.
    WiringModule,
    CraftModule,
    // R29-G DeliveryModule gate: DeliveryModule is imported only when
    // TOKEN_ENCRYPTION_KEY is present + well-formed in the process env;
    // otherwise it stays out of the graph and GET /delivery/status
    // reports honest NOT_CONNECTED (providers are NOT_CONNECTED either
    // way until a verified adapter lands — never fake a sent state).
    DeliveryGateModule.register(),
    // R29-G local artefact preview: OFF (NOT_CONNECTED, blind approval
    // blocked) unless ARTEFACT_LOCAL_PREVIEW_ENABLED=true; when on, the
    // store is EPHEMERAL_LOCAL in-memory/filesystem, never claimed as
    // object storage. See artefacts/artefact-preview.ts.
    ArtefactPreviewModule,
    // R30-B data import (SA/Admin, dry-run+commit, tenant-pinned).
    // No web UI yet — routes declared disabled-with-reason in
    // scripts/r26-route-accounting.json (production BLOCK).
    ImportModule,
    // R31-A connections backend SA-only (slots/credential/revoke/test honest NOT_CONNECTED).
    ConnectionsModule,
    // Unified external-action gate + emergency stop (Appendix B): every
    // external executor must pass this gate; no live channel enabled.
    ExternalActionsModule,
  ],
  // AuthController (Run16 B2): power grants, break-glass two-step,
  // offboarding, back-channel logout. Global guard + @Roles apply;
  // only the logout receiver is @Public (it verifies the signed token).
  controllers: [HealthController, SpecialistsController, OpsController, RazorpayWebhookController, AuthController],
  providers: [
    // The Keycloak guard is GLOBAL: every route is authenticated + role
    // checked unless explicitly @Public() (health check only). Deny by default.
    { provide: APP_GUARD, useClass: KeycloakGuard },
    // Re-enters the guard-installed tenant context around the handler;
    // without it ALS context is lost between guard and handler (Run17).
    { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
    AuditService,
    BreakGlassService,
    CrmService,
    ProjectsService,
    SpecialistsService,
    AssignmentsService,
    ThreadsService,
    NotificationsService,
    NotificationJobs,
    VaultService,
    RevocationService,
    PowerGrantsService,
    OffboardingService,
  ],
})
export class AppModule {}
