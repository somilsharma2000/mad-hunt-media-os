// apps/web/src/lib/api/index.ts — Run 15 Worker E; Run17 Track B
// (authenticated local mode). Barrel for the read-only API client.
// Import from "@/lib/api", not the inner files.
export {
  apiGet,
  isApiConfigured,
  isAuthenticatedMode,
  getAccessToken,
  setAccessToken,
  API_SETUP_PENDING_MESSAGE,
} from "./client";
export { getCurrentIdentity, parseAuthIdentity, resolveReadRole } from "./auth";
export type { AuthIdentity, ServerRole } from "./auth";
export { getRosterClients, getRosterClient, getHomeSummary } from "./roster";
export {
  deriveHomeSummary,
  parseRosterClientDto,
  parseRosterClientList,
  toRosterClient,
} from "./contracts";
export type {
  ApiFailureKind,
  ApiResult,
  HomeSummary,
  RosterClient,
  RosterClientDto,
  RosterClientStatus,
  RosterEvidenceKind,
  RosterRelationshipKind,
} from "./contracts";
