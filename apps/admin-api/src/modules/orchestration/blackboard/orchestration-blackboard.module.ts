import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { OrchestrationBlackboardEntry } from "./entities/orchestration-blackboard-entry.entity";
import { OrchestrationBlackboardController } from "./orchestration-blackboard.controller";
import { OrchestrationBlackboardService } from "./orchestration-blackboard.service";

/**
 * Self-contained Multi-Agent Blackboard & Peer-Review Protocol module.
 *
 * Dependencies:
 *  - Registers `OrchestrationBlackboardEntry` via `TypeOrmModule.forFeature`;
 *  - Reads `orchestration_run` / `orchestration_graph` / `orchestration_node_run` /
 *    `employee_node` / `employee_grant` via parameterized `@InjectDataSource()`
 *    queries to avoid circular module dependencies;
 *  - Consumes global `AuditService` (`@Optional()` for fault-tolerant wiring).
 */
@Module({
  imports: [TypeOrmModule.forFeature([OrchestrationBlackboardEntry])],
  controllers: [OrchestrationBlackboardController],
  providers: [OrchestrationBlackboardService],
  exports: [OrchestrationBlackboardService],
})
export class OrchestrationBlackboardModule {}
