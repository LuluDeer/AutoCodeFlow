import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { AgentSpillArtifact } from "./entities/agent-spill-artifact.entity";
import { AgentSpillController } from "./spill.controller";
import { AgentSpillService } from "./spill.service";

/**
 * Wave 21（w21-spill）：大工具结果溢写存储模块。
 *
 * - `TypeOrmModule.forFeature([AgentSpillArtifact])` 只注册本切片新表；
 * - 导入 `AgentModule` 以消费其导出的 `AgentSessionService`（归属校验用）；
 * - 本文件不改 `app.module.ts` —— 由 lead 在集成时把 `AgentSpillModule`
 *   加入 imports。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([AgentSpillArtifact])],
  controllers: [AgentSpillController],
  providers: [AgentSpillService],
  exports: [AgentSpillService],
})
export class AgentSpillModule {}

export { AgentSpillModule as SpillModule };
