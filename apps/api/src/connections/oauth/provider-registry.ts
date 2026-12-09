// R32-B OAuth/provider adapter slots — founder connects WhatsApp / Meta /
// Google / Instagram / GA4 / Drive / Calendar / Razorpay LATER, from the
// one Super Admin connections section. This registry is the slot design:
// every provider is NOT_CONNECTED and stays that way until (a) its app
// credentials + redirect allowlist are configured in the vault/env,
// (b) a real adapter implements code exchange + account verification,
// and (c) verification proves the provider account id equals the slot's
// pre-pinned externalAccountId for that exact client/agency tenant.
// Config presence alone NEVER yields CONNECTED (no fake connected).
//
// R34-C scope trim + reconnect + revoke slots:
// - defaultScopes are least-privilege (read-only where a read scope
//   exists); write/send scopes sit in optInScopes and are requested
//   only when the SA explicitly passes them (still ceiling-checked).
//   allowedScopes = defaultScopes + optInScopes, the hard ceiling for
//   both requested and GRANTED scopes (granted check matters when a
//   provider-side configuration, not our scope string, decides).
// - Google reconnect sends prompt=consent (+ access_type=offline):
//   Google issues a refresh token only on first authorization
//   (R33-E official-doc verify), so a reconnect/rotation without
//   consent can silently return access-token-only. Google slots
//   therefore REQUIRE a refresh token at exchange (see oauth.service).
// - Provider-side revoke is an honest slot on every descriptor:
//   implemented:false everywhere today. Local revoke (connections
//   service) deletes only our stored credential; it must never be
//   presented as provider-side revocation.
// - Meta dialog + WhatsApp Embedded Signup request shapes remain
//   UNVERIFIED against official Meta docs (R33-E and R34-C passes:
//   official pages not fetched/indexed; only the Instagram Unified
//   Login permissions page verified). Their endpoints/config ids are
//   therefore env-pinned REQUIRED config — start fails closed until
//   the SA pins values verified at app-setup time. No Meta endpoint,
//   version, config_id shape or rerequest param is hard-coded here.
import { TokenEncryption } from "../../security/token-encryption";
import {
  providerRevokeContract, type ProviderRevokeContract,
} from "../provider-revoke";

export type OAuthFlowKind =
  | "authorization_code"        // Google family, Meta, Instagram
  | "embedded_signup_code"      // WhatsApp: JS-SDK signup returns a code
  | "api_key";                  // Razorpay own-account: key id/secret

export type PkcePolicy =
  | "s256_required"             // Google family (RFC 7636)
  | "verify_at_setup"           // Meta family: state + server-side secret
                                // exchange; enable PKCE only if the
                                // configured Login product supports it
  | "not_applicable";

export type ProviderDocsStatus =
  | "verified_official"         // endpoints/scopes checked on official docs
  | "partially_verified"        // some facts official, request shape not
  | "unverified_env_pinned";    // nothing hard-coded; pin at setup

export interface ProviderRevokeSlot {
  /** Provider-side token revocation. False for every slot today. */
  implemented: false;
  mode: "not_implemented" | "manual_console_only";
  /** Env NAME for a future verified revoke endpoint, if any. */
  endpointEnv?: string;
  /** R35-C canonical endpoint contract (provider-revoke.ts). */
  contract: ProviderRevokeContract;
  note: string;
}

// R35-C: slot is derived from the canonical contract registry so the
// OAuth catalogue and the revoke path can never disagree. Endpoint
// env names/defaults/docs status live there, not duplicated here.
const revokeSlot = (connectionType: string): ProviderRevokeSlot => {
  const contract = providerRevokeContract(connectionType);
  return {
    implemented: false,
    mode: contract.mode === "manual_console_only"
      ? "manual_console_only" : "not_implemented",
    ...(contract.endpointEnv ? { endpointEnv: contract.endpointEnv } : {}),
    contract,
    note: contract.note,
  };
};

export interface ProviderDescriptor {
  provider: string;
  /** Connection.type this slot binds to (tenant pinning anchor). */
  connectionType: string;
  label: string;
  flow: OAuthFlowKind;
  pkce: PkcePolicy;
  docsStatus: ProviderDocsStatus;
  /** Env NAMES only — values are vault secrets, never returned/audited. */
  env: {
    clientId?: string;
    clientSecretEnvName?: string;
    /** Version-pinned authorization endpoint (Meta family, unverified). */
    authorizationEndpoint?: string;
    /** Well-known endpoint; env may override, absence is not a secret. */
    defaultAuthorizationEndpoint?: string;
    /** Login-for-Business configuration id (Meta family, unverified
     *  request shape): required config, sent as config_id when pinned. */
    configId?: string;
    /** Env-pinned token-exchange endpoint (Meta family, unverified). */
    tokenEndpoint?: string;
    /** Well-known token endpoint; env may override (Google, verified). */
    defaultTokenEndpoint?: string;
    tokenEndpointEnv?: string;
  };
  /** Our scope ceiling. Requested/granted scopes must be a subset;
   *  widening this list is a reviewed code change, not a runtime input. */
  allowedScopes: readonly string[];
  /** Least-privilege scopes requested when the SA passes none. */
  defaultScopes: readonly string[];
  /** Write/send scopes inside the ceiling, requested only on explicit
   *  SA opt-in (passed scopes), never by default. */
  optInScopes: readonly string[];
  /** Extra authorization-URL params on every start (Google offline). */
  authorizationParams?: Readonly<Record<string, string>>;
  /** Extra params only on reconnect/rotation (Google prompt=consent).
   *  Absent = no verified reconnect param; none is invented. */
  reconnectAuthorizationParams?: Readonly<Record<string, string>>;
  /** Exchange must return a refresh token or the slot stays
   *  NOT_CONNECTED (Google sync slots; access-only is not enough). */
  requiresRefreshToken?: boolean;
  providerRevoke: ProviderRevokeSlot;
  /** What verification must prove before CONNECTED is reachable. */
  verification: string;
}

const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const google = (
  connectionType: string, label: string,
  defaultScopes: readonly string[], optInScopes: readonly string[],
  verification: string,
): ProviderDescriptor => ({
  provider: connectionType, connectionType, label,
  flow: "authorization_code", pkce: "s256_required",
  docsStatus: "verified_official",
  env: {
    clientId: "GOOGLE_OAUTH_CLIENT_ID",
    clientSecretEnvName: "GOOGLE_OAUTH_CLIENT_SECRET",
    defaultAuthorizationEndpoint: GOOGLE_AUTH,
    defaultTokenEndpoint: GOOGLE_TOKEN,
    tokenEndpointEnv: "GOOGLE_OAUTH_TOKEN_ENDPOINT",
  },
  allowedScopes: [...defaultScopes, ...optInScopes],
  defaultScopes, optInScopes,
  authorizationParams: { access_type: "offline" },
  reconnectAuthorizationParams: { access_type: "offline", prompt: "consent" },
  requiresRefreshToken: true,
  providerRevoke: revokeSlot(connectionType),
  verification,
});

export const PROVIDERS: readonly ProviderDescriptor[] = [
  {
    provider: "META", connectionType: "META", label: "Meta (Facebook Ads/Pages)",
    flow: "authorization_code", pkce: "verify_at_setup",
    docsStatus: "unverified_env_pinned",
    env: {
      clientId: "META_OAUTH_CLIENT_ID",
      clientSecretEnvName: "META_OAUTH_CLIENT_SECRET",
      authorizationEndpoint: "META_OAUTH_AUTHORIZATION_ENDPOINT",
      configId: "META_OAUTH_CONFIG_ID",
      tokenEndpoint: "META_OAUTH_TOKEN_ENDPOINT",
    },
    allowedScopes: ["ads_read", "pages_read_engagement", "pages_show_list"],
    defaultScopes: ["ads_read"],
    optInScopes: ["pages_read_engagement", "pages_show_list"],
    providerRevoke: revokeSlot("META"),
    verification: "Graph /me + ad-account lookup must return the slot's pinned ad account id (act_*) before CONNECTED. Dialog endpoint/version, config_id-vs-scope shape and pages_* permission status UNVERIFIED official (R34-C): pin env values from official docs at app setup; granted scopes are ceiling-checked regardless.",
  },
  {
    provider: "INSTAGRAM", connectionType: "INSTAGRAM", label: "Instagram",
    flow: "authorization_code", pkce: "verify_at_setup",
    docsStatus: "partially_verified",
    env: {
      clientId: "INSTAGRAM_OAUTH_CLIENT_ID",
      clientSecretEnvName: "INSTAGRAM_OAUTH_CLIENT_SECRET",
      authorizationEndpoint: "INSTAGRAM_OAUTH_AUTHORIZATION_ENDPOINT",
      configId: "INSTAGRAM_OAUTH_CONFIG_ID",
      tokenEndpoint: "INSTAGRAM_OAUTH_TOKEN_ENDPOINT",
    },
    // Both read-only (official Unified Login permissions page,
    // updated 2026-10-14). Never the default configuration template:
    // it also grants messages/comments/publish/ads_management.
    allowedScopes: ["instagram_basic", "instagram_manage_insights"],
    defaultScopes: ["instagram_basic", "instagram_manage_insights"],
    optInScopes: [],
    providerRevoke: revokeSlot("INSTAGRAM"),
    verification: "IG user lookup must return the slot's pinned IG user id. Permissions verified official (Unified Login uses Facebook Login for Business permissions; clients without an app role need Advanced Access + Live mode); dialog/config_id request shape UNVERIFIED: use a custom least-privilege configuration holding only the ceiling scopes, pin env values at setup.",
  },
  {
    provider: "WHATSAPP", connectionType: "WHATSAPP", label: "WhatsApp Business",
    flow: "embedded_signup_code", pkce: "not_applicable",
    docsStatus: "unverified_env_pinned",
    env: {
      clientId: "WHATSAPP_OAUTH_CLIENT_ID",
      clientSecretEnvName: "WHATSAPP_OAUTH_CLIENT_SECRET",
      configId: "WHATSAPP_OAUTH_CONFIG_ID",
      tokenEndpoint: "WHATSAPP_OAUTH_TOKEN_ENDPOINT",
    },
    allowedScopes: ["whatsapp_business_management", "whatsapp_business_messaging"],
    // Messaging (send) is explicit opt-in, not a default grant.
    defaultScopes: ["whatsapp_business_management"],
    optInScopes: ["whatsapp_business_messaging"],
    providerRevoke: revokeSlot("WHATSAPP"),
    verification: "Embedded Signup code exchange, then WABA lookup must return the slot's pinned WABA id. No authorization-URL flow is offered here. Embedded Signup shape (config_id, code TTL, WABA/phone-id return channel, permission names) UNVERIFIED official (R34-C): pin env values from official docs at setup; F-120 WABA inventory unchanged.",
  },
  // adwords is full read/write — Google offers no read-only Ads scope
  // (R33-E official scope list); it stays the sole default, noted here
  // rather than pretending a trim exists.
  google("GOOGLE_ADS", "Google Ads",
    ["https://www.googleapis.com/auth/adwords"], [],
    "Accessible-customers lookup must include the slot's pinned Google Ads customer id."),
  google("GA4", "Google Analytics 4",
    ["https://www.googleapis.com/auth/analytics.readonly"], [],
    "Account-summaries lookup must include the slot's pinned GA4 property id."),
  google("DRIVE", "Google Drive (per-client)",
    ["https://www.googleapis.com/auth/drive.readonly"],
    ["https://www.googleapis.com/auth/drive.file"],
    "Drive lookup must return the slot's pinned Shared Drive id (per-client, D-07); default read-only, drive.file (create/write) only on explicit opt-in."),
  google("CALENDAR", "Google Calendar (per-client)",
    ["https://www.googleapis.com/auth/calendar.readonly"],
    ["https://www.googleapis.com/auth/calendar.events"],
    "Calendar-list lookup must include the slot's pinned calendar id (per-client, D-07); default read-only, calendar.events (write) only on explicit opt-in."),
  {
    provider: "RAZORPAY", connectionType: "RAZORPAY", label: "Razorpay",
    flow: "api_key", pkce: "not_applicable",
    docsStatus: "verified_official",
    env: {
      clientId: "RAZORPAY_KEY_ID",
      clientSecretEnvName: "RAZORPAY_KEY_SECRET",
    },
    allowedScopes: [], defaultScopes: [], optInScopes: [],
    providerRevoke: revokeSlot("RAZORPAY"),
    verification: "Own-account API-key auth (no OAuth redirect); an authenticated account lookup must return the slot's pinned merchant/account id. Webhook secret is a separate vault item; money truth stays the webhook.",
  },
];

export const providerForType = (type: string): ProviderDescriptor | undefined =>
  PROVIDERS.find((p) => p.connectionType === type);

/** Shared exact-match redirect allowlist (comma-separated env). */
export const REDIRECT_ALLOWLIST_ENV = "OAUTH_REDIRECT_URI_ALLOWLIST";

export interface ProviderSlotStatus {
  provider: string;
  connectionType: string;
  label: string;
  flow: OAuthFlowKind;
  pkce: PkcePolicy;
  docsStatus: ProviderDocsStatus;
  /** Always NOT_CONNECTED in this layer: CONNECTED is a per-slot DB
   *  state reachable only after live provider verification. */
  status: "NOT_CONNECTED";
  adapterVerified: false;
  configured: boolean;
  /** Missing env NAMES only — never values. */
  missingConfig: string[];
  encryptionGate: "CONFIGURED" | "NOT_CONFIGURED";
  reason: string;
  verification: string;
  defaultScopes: readonly string[];
  optInScopes: readonly string[];
  /** Honest provider-side revoke slot; never claims revoked. */
  providerRevoke: ProviderRevokeSlot;
}

export function providerSlotStatus(
  d: ProviderDescriptor,
  env: Record<string, string | undefined>,
): ProviderSlotStatus {
  const required = [
    d.env.clientId, d.env.clientSecretEnvName, d.env.authorizationEndpoint,
    d.env.configId, d.env.tokenEndpoint,
  ].filter((n): n is string => Boolean(n));
  if (d.flow === "authorization_code") required.push(REDIRECT_ALLOWLIST_ENV);
  const missingConfig = required.filter((n) => !env[n]?.trim());
  const encryptionGate = TokenEncryption.status(env).state;
  const configured = missingConfig.length === 0 && encryptionGate === "CONFIGURED";
  const reason = encryptionGate !== "CONFIGURED"
    ? "NOT_CONNECTED — token encryption vault not configured; nothing can be stored (no plaintext fallback)."
    : missingConfig.length > 0
      ? `NOT_CONNECTED — provider app not configured yet (missing: ${missingConfig.join(", ")}). Founder connects later from the Super Admin section.`
      : "NOT_CONNECTED — app configured, but no verified provider adapter/account verification has run; CONNECTED remains unreachable until it does.";
  return {
    provider: d.provider, connectionType: d.connectionType, label: d.label,
    flow: d.flow, pkce: d.pkce, docsStatus: d.docsStatus,
    status: "NOT_CONNECTED",
    adapterVerified: false, configured, missingConfig, encryptionGate,
    reason, verification: d.verification,
    defaultScopes: d.defaultScopes, optInScopes: d.optInScopes,
    providerRevoke: d.providerRevoke,
  };
}

export const allProviderSlots = (
  env: Record<string, string | undefined>,
): ProviderSlotStatus[] => PROVIDERS.map((d) => providerSlotStatus(d, env));
