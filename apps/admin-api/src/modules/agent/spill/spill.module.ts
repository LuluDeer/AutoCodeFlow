import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { AgentSpillArtifact } from "./entities/agent-spill-artifact.entity";
import { AgentSpillController } from "./spill.controller";
import { AgentSpillService } from "./spill.service";
import { ReadSpillToolHandler } from "./spill-tool-handler";

/**
 * Wave 21 / W45-2：大工具结果溢写存储与 `read_spill` 回读模块。
 *
 * - `TypeOrmModule.forFeature([AgentSpillArtifact])` 只注册本切片新表；
 * - 导入 `AgentModule` 以消费其导出的 `AgentSessionService`（归属校验用）；
 * - 导出 `AgentSpillService` 与 `ReadSpillToolHandler` 供运行时与工具绑定器消费。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([AgentSpillArtifact])],
  controllers: [AgentSpillController],
  providers: [AgentSpillService, ReadSpillToolHandler],
  exports: [AgentSpillService, ReadSpillToolHandler],
})
export class AgentSpillModule {}

export { AgentSpillModule as SpillModule };
