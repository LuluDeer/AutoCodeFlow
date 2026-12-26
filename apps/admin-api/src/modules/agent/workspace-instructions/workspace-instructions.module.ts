import {
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { WorkspaceInstructionDoc } from "./entities/workspace-instruction-doc.entity";
import { WorkspaceInstructionController } from "./workspace-instruction.controller";
import {
  clearWorkspaceInstructionRuntimePort,
  setWorkspaceInstructionRuntimePort,
} from "./workspace-instruction-runtime.facade";
import { WorkspaceInstructionService } from "./workspace-instruction.service";

/**
 * Wave 21 / Wave 45（W45-4）：工作区指令独立模块。
 *
 * - TypeOrmModule.forFeature([WorkspaceInstructionDoc]) 只注册本切片新表；
 * - 导入 AgentModule 以消费其导出的 AgentSessionService（loadForSession 取会话）；
 * - 启动时自动向 `workspace-instruction-runtime.facade` 登记运行时端口，销毁时安全注销，
 *   让 `rebuildMessages()` 只需一行 `resolveInstructionPromptBlock(session)` 即可接入。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([WorkspaceInstructionDoc])],
  controllers: [WorkspaceInstructionController],
  providers: [WorkspaceInstructionService],
  exports: [WorkspaceInstructionService],
})
export class WorkspaceInstructionsModule
  implements OnModuleInit, OnModuleDestroy
{
  constructor(private readonly instructions: WorkspaceInstructionService) {}

  onModuleInit(): void {
    setWorkspaceInstructionRuntimePort(this.instructions);
  }

  onModuleDestroy(): void {
    clearWorkspaceInstructionRuntimePort(this.instructions);
  }
}

export { WorkspaceInstructionsModule as WorkspaceInstructionModule };
