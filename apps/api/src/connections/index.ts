export { ConnectionsModule } from "./connections.module";
export { ConnectionsController } from "./connections.controller";
export {
  ConnectionsService, deriveStatus, toView,
  type ConnectionStatus, type ConnectionView, type ConnectionsActor,
} from "./connections.service";
export {
  PrismaConnectionsRepository,
  type ConnectionRow, type ConnectionsRepository, type ConnectionsTx,
} from "./connections-repository";
export {
  PROVIDERS, allProviderSlots, providerForType, providerSlotStatus,
  type ProviderDescriptor, type ProviderSlotStatus,
} from "./oauth/provider-registry";
export {
  FailClosedPendingStore, OAuthFlowService,
  type OAuthPendingStore, type OAuthSlotRef, type PendingAuthorization,
  type ProviderOAuthAdapter, type TokenBundle,
} from "./oauth/oauth.service";
export { OAuthConnectionsController } from "./oauth/oauth.controller";
export { OAuthRoutesService } from "./oauth/oauth-routes.service";
export { PrismaOAuthPendingStore } from "./oauth/prisma-pending-store";
export {
  PROVIDER_REVOKE_CONTRACTS, PROVIDER_REVOKE_OUTBOX_EVENT,
  buildManualRevokeClosurePayload, planProviderRevocation,
  providerRevokeContract, readManualRevokeClosure,
  resolveProviderRevokeEndpoint, validateProviderRevocationProof,
  type ManualRevokeClosure, type ProviderRevocationAdapter,
  type ProviderRevocationPlan, type ProviderRevocationProof,
  type ProviderRevokeContract,
} from "./provider-revoke";
