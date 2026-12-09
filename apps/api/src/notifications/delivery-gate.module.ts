// R29-G delivery gate module: ALWAYS imported (so the status surface
// exists in both branches), conditionally imports DeliveryModule only
// when TOKEN_ENCRYPTION_KEY is present and well-formed. See
// delivery-gate.ts for the gate law. register(env) is explicit so tests
// prove both branches without mutating process.env.
import { Controller, DynamicModule, Get, Inject, Module } from "@nestjs/common";
import { Roles } from "../auth/roles.decorator";
import { deliveryGateStatus, type DeliveryGateStatus } from "./delivery-gate";
import { DeliveryModule } from "./delivery.module";

export const DELIVERY_GATE_STATUS = "DELIVERY_GATE_STATUS";

@Roles("SUPER_ADMIN", "ADMIN")
@Controller("delivery")
export class DeliveryGateController {
  constructor(@Inject(DELIVERY_GATE_STATUS) private readonly status: DeliveryGateStatus) {}
  /** Module gate + provider slots. SA/Admin only: config posture is
   *  operator information, and reasons never contain key material. */
  @Get("status")
  getStatus(): DeliveryGateStatus { return this.status; }
}

@Module({})
export class DeliveryGateModule {
  static register(
    env: Record<string, string | undefined> = process.env,
  ): DynamicModule {
    const status = deliveryGateStatus(env);
    return {
      module: DeliveryGateModule,
      // The whole point of the gate: absent/malformed key => the module
      // (and its throwing factory) is not in the graph at all.
      imports: status.importModule ? [DeliveryModule.register(env)] : [],
      controllers: [DeliveryGateController],
      providers: [{ provide: DELIVERY_GATE_STATUS, useValue: status }],
      exports: [DELIVERY_GATE_STATUS],
    };
  }
}
