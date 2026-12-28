import { Module } from "@nestjs/common";
import { AiModule } from "../../ai/ai.module";
import { SystemConfigModule } from "../../config/config.module";
import { LlmGatewayModule } from "../llm-gateway.module";
import { FallbackSimulatorController } from "./fallback-simulator.controller";
import { FallbackSimulatorService } from "./fallback-simulator.service";

/**
 * Standalone NestJS module for Multi-Provider Failover Chaos Simulator &
 * Cost/Latency Pareto Frontier API (zero DB migration, 100% read-only).
 *
 * Register in `AppModule.imports` (after `LlmGatewayModule`) with zero circular dependencies.
 */
@Module({
  imports: [SystemConfigModule, AiModule, LlmGatewayModule],
  controllers: [FallbackSimulatorController],
  providers: [FallbackSimulatorService],
  exports: [FallbackSimulatorService],
})
export class FallbackSimulatorModule {}
