import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { WorkspaceInstructionDoc } from "./entities/workspace-instruction-doc.entity";
import { WorkspaceInstructionController } from "./workspace-instruction.controller";
import { WorkspaceInstructionService } from "./workspace-instruction.service";

/**
 * Wave 21（w21-workspace-instructions）：工作区指令独立模块。
 *
 * - TypeOrmModule.forFeature([WorkspaceInstructionDoc]) 只注册本切片新表；
 * - 导入 AgentModule 以消费其导出的 AgentSessionService（loadForSession 取会话）；
 * - 本文件不改 app.module.ts —— 由 lead 在集成时把本模块加入 imports。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([WorkspaceInstructionDoc])],
  controllers: [WorkspaceInstructionController],
  providers: [WorkspaceInstructionService],
  exports: [WorkspaceInstructionService],
})
export class WorkspaceInstructionsModule {}

export { WorkspaceInstructionsModule as WorkspaceInstructionModule };
