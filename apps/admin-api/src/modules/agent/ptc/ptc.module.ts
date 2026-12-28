import { Module } from "@nestjs/common";

import { AgentPtcController } from "./ptc.controller";
import { AgentPtcService } from "./ptc.service";

/**
 * Programmatic Tool Calling (PTC) Sandboxed Batch Read-Only Orchestrator module.
 *
 * Zero database migrations, zero entity registrations, zero circular module
 * dependencies: directly importable into `AppModule` or `AgentModule`.
 */
@Module({
  controllers: [AgentPtcController],
  providers: [AgentPtcService],
  exports: [AgentPtcService],
})
export class AgentPtcModule {}
