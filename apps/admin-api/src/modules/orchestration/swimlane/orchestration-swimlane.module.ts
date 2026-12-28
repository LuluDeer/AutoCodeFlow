import { Module } from "@nestjs/common";

import { OrchestrationSwimlaneController } from "./orchestration-swimlane.controller";
import { OrchestrationSwimlaneService } from "./orchestration-swimlane.service";

/**
 * Self-contained Multi-Agent Swimlane Sequence Timeline, Redacted Replay
 * Dossier & Typed Handoff Contract Validator module.
 *
 * Zero database migrations required:
 *  - Reads `orchestration_run`, `orchestration_graph`, `orchestration_node_run`,
 *    `orchestration_node`, `orchestration_edge`, and optional tables
 *    (`orchestration_trace_span`, `orchestration_intervention`, `employee`,
 *    `employee_node`, `employee_grant`) via parameterized `@InjectDataSource()`
 *    queries, failing open to empty results when optional tables are absent.
 */
@Module({
  controllers: [OrchestrationSwimlaneController],
  providers: [OrchestrationSwimlaneService],
  exports: [OrchestrationSwimlaneService],
})
export class OrchestrationSwimlaneModule {}
