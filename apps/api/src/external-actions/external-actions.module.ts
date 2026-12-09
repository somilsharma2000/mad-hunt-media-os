// External-actions module: provides the unified gate + emergency stop
// as injectable server-side services. No routes yet (no live channel is
// enabled); executors must inject ExternalActionGate and call
// authorize()/execute() immediately before any external action.
import { Injectable, Module } from "@nestjs/common";
import { EmergencyStop, ExternalActionGate } from "./external-action-gate";

@Injectable()
export class ExternalActionsService extends ExternalActionGate {
  constructor() {
    super(new EmergencyStop());
  }
}

@Module({
  providers: [ExternalActionsService],
  exports: [ExternalActionsService],
})
export class ExternalActionsModule {}
