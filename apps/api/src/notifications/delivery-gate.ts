// R29-G DeliveryModule gate (prod-blockage: DeliveryModule was simply
// not imported because its TOKEN_ENCRYPTION factory throws without
// TOKEN_ENCRYPTION_KEY — correct fail-closed, but invisible: no status
// surface said so, and nothing would import it once the key landed).
//
// Gate law:
// - TOKEN_ENCRYPTION_KEY present AND well-formed (TokenEncryption.status
//   CONFIGURED, incl. a well-formed _PREVIOUS when set) => DeliveryModule
//   is imported; its providers construct for real.
// - Absent or malformed => DeliveryModule is NOT imported (its factory
//   never runs, boot never crashes on a missing secret) and the gate
//   reports honest NOT_CONNECTED with the missing/invalid config named.
//   Key material is never included in any status/reason.
// - Importing the module does NOT make delivery "connected": every
//   provider slot stays NOT_CONNECTED until a verified adapter lands
//   (delivery-providers.ts). The gate status says both facts separately
//   so nobody reads "module imported" as "messages send".
// - The key must be in the PROCESS env (secrets vault injection) at
//   module-decoration time, same as resolveValkeyConnection in
//   app.module.ts. A key only in a .env file reads as absent here and
//   fails closed to NOT_CONNECTED — never to a fake connected state.
import { TokenEncryption, TOKEN_ENCRYPTION_KEY_ENV } from "../security/token-encryption";
import { createDeliveryProviderRegistry } from "./delivery-providers";

export interface DeliveryGateStatus {
  /** IMPORTED only when the key gate passed and DeliveryModule is in
   *  the Nest imports; otherwise NOT_CONNECTED (module absent). */
  moduleState: "IMPORTED" | "NOT_CONNECTED";
  importModule: boolean;
  tokenEncryption: { state: "CONFIGURED" | "NOT_CONFIGURED"; reason: string };
  /** Provider slots are NOT_CONNECTED in BOTH branches until a verified
   *  adapter replaces a slot — listed so the status cannot overclaim. */
  providers: readonly {
    channel: string; connected: boolean; state: string;
    reason: string; missingConfig: readonly string[];
  }[];
  reason: string;
}

export function deliveryGateStatus(
  env: Record<string, string | undefined> = process.env,
): DeliveryGateStatus {
  const tokenEncryption = TokenEncryption.status(env);
  const importModule = tokenEncryption.state === "CONFIGURED";
  return {
    moduleState: importModule ? "IMPORTED" : "NOT_CONNECTED",
    importModule,
    tokenEncryption,
    providers: createDeliveryProviderRegistry(env).statusList(),
    reason: importModule
      ? `DeliveryModule imported: ${TOKEN_ENCRYPTION_KEY_ENV} present and well-formed (value withheld). Provider slots remain NOT_CONNECTED until a verified adapter is connected — no message sends yet.`
      : `DeliveryModule NOT imported (NOT_CONNECTED): ${tokenEncryption.reason} Provision ${TOKEN_ENCRYPTION_KEY_ENV} via the secure flow to import it; delivery providers are setup pending either way.`,
  };
}
