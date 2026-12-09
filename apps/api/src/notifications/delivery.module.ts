// R27-E delivery module. Exports the provider registry (all slots
// NOT_CONNECTED until a verified adapter replaces one) and the
// fail-closed token encryption provider for API-side consumers.
// R29-G: imported ONLY through DeliveryGateModule.register(), which
// includes this module only when TOKEN_ENCRYPTION_KEY is present and
// well-formed; register(env) threads that same env into the factories
// so the gate decision and provider construction can never read
// different environments.
import { DynamicModule, Module } from "@nestjs/common";
import { TokenEncryption } from "../security/token-encryption";
import { createDeliveryProviderRegistry } from "./delivery-providers";

export const DELIVERY_REGISTRY = "DELIVERY_PROVIDER_REGISTRY";
export const TOKEN_ENCRYPTION = "TOKEN_ENCRYPTION";

const providersFor = (env: Record<string, string | undefined>) => [
  { provide: DELIVERY_REGISTRY, useFactory: () => createDeliveryProviderRegistry(env) },
  // Throws NOT_CONFIGURED at construction when TOKEN_ENCRYPTION_KEY is
  // absent/malformed — fail closed, no plaintext fallback. The R29-G
  // gate keeps this module out of the graph entirely in that state, so
  // the throw is a backstop, not the boot path.
  { provide: TOKEN_ENCRYPTION, useFactory: () => TokenEncryption.fromEnv(env) },
];

@Module({
  providers: providersFor(process.env),
  exports: [DELIVERY_REGISTRY, TOKEN_ENCRYPTION],
})
export class DeliveryModule {
  static register(
    env: Record<string, string | undefined> = process.env,
  ): DynamicModule {
    return {
      module: DeliveryModule,
      providers: providersFor(env),
      exports: [DELIVERY_REGISTRY, TOKEN_ENCRYPTION],
    };
  }
}
