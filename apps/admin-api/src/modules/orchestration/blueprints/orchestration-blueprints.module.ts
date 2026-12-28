import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { Employee } from "../../employee/entities/employee.entity";
import { OrchestrationEdge } from "../entities/orchestration-edge.entity";
import { OrchestrationGraph } from "../entities/orchestration-graph.entity";
import { OrchestrationNode } from "../entities/orchestration-node.entity";
import { OrchestrationBlueprintsController } from "./orchestration-blueprints.controller";
import { OrchestrationBlueprintsService } from "./orchestration-blueprints.service";

/**
 * Self-contained Reusable Multi-Employee Crew Blueprints & Role-Binding module.
 *
 * Dependencies:
 *  - Registers `OrchestrationGraph`, `OrchestrationNode`, `OrchestrationEdge`,
 *    and `Employee` via `TypeOrmModule.forFeature` (zero schema migration needed);
 *  - Uses `DataSource.transaction` for atomic graph + node + edge creation;
 *  - Consumes global `AuditService` (`@Optional()` for fault-tolerant wiring).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      OrchestrationGraph,
      OrchestrationNode,
      OrchestrationEdge,
      Employee,
    ]),
  ],
  controllers: [OrchestrationBlueprintsController],
  providers: [OrchestrationBlueprintsService],
  exports: [OrchestrationBlueprintsService],
})
export class OrchestrationBlueprintsModule {}
