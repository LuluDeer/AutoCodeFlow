import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { AgentMindMapEdge } from "./entities/agent-mind-map-edge.entity";
import { AgentMindMapNode } from "./entities/agent-mind-map-node.entity";
import { AgentMindMapController } from "./mind-map.controller";
import { AgentMindMapService } from "./mind-map.service";

/**
 * Wave 20（w20-mind-map）：会话探索图（思维导图）模块。
 *
 * - `TypeOrmModule.forFeature([AgentMindMapNode, AgentMindMapEdge])` 只注册
 *   本切片的两张新表；
 * - 导入 `AgentModule` 以消费其导出的 `AgentSessionService`（归属校验用）；
 * - 本文件不改 `app.module.ts` —— 由 lead 在集成时把 `AgentMindMapModule`
 *   加入 imports。
 */
@Module({
  imports: [
    AgentModule,
    TypeOrmModule.forFeature([AgentMindMapNode, AgentMindMapEdge]),
  ],
  controllers: [AgentMindMapController],
  providers: [AgentMindMapService],
  exports: [AgentMindMapService],
})
export class AgentMindMapModule {}
