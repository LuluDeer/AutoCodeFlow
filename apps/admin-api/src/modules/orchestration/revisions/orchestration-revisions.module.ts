import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { OrchestrationEdge } from "../entities/orchestration-edge.entity";
import { OrchestrationGraph } from "../entities/orchestration-graph.entity";
import { OrchestrationNodeRun } from "../entities/orchestration-node-run.entity";
import { OrchestrationNode } from "../entities/orchestration-node.entity";
import { OrchestrationGraphRevision } from "./entities/orchestration-graph-revision.entity";
import { OrchestrationRevisionsController } from "./orchestration-revisions.controller";
import { OrchestrationRevisionsService } from "./orchestration-revisions.service";

/**
 * W49-5-ORCH-BE · 编排图不可变版本快照、语义 Diff 与一键安全回滚独立模块。
 *
 * 仅通过 `TypeOrmModule.forFeature` 声明本域实体与只读/事务写入关联的编排表实体，
 * 不反向 import `OrchestrationModule`，避免任何循环依赖；由主控在应用入口集中接入。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      OrchestrationGraphRevision,
      OrchestrationGraph,
      OrchestrationNode,
      OrchestrationEdge,
      OrchestrationNodeRun,
    ]),
  ],
  controllers: [OrchestrationRevisionsController],
  providers: [OrchestrationRevisionsService],
  exports: [OrchestrationRevisionsService],
})
export class OrchestrationRevisionsModule {}
