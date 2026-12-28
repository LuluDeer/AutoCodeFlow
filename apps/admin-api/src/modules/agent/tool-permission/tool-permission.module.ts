import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentToolPermissionController } from "./agent-tool-permission.controller";
import { AgentToolPermissionService } from "./agent-tool-permission.service";
import { AgentToolPermissionRule } from "./entities/agent-tool-permission-rule.entity";

/**
 * Wave 21（w21-tool-permission）：统一工具权限规则独立模块。
 *
 * 装配：`TypeOrmModule.forFeature([AgentToolPermissionRule])` 注册规则仓库；
 * 导出 `AgentToolPermissionService` 供 `AgentBoundaryService.check` 的
 * lead 接线点在 tier 判定前评估（`evaluateFor` 的纯函数对应
 * `tool-permission.util.ts` 的 `evaluateToolPermission`）。
 *
 * 本文件不改 `app.module.ts` —— 由 lead 在集成时把 `AgentToolPermissionModule`
 * 加入 imports。
 */
@Module({
  imports: [TypeOrmModule.forFeature([AgentToolPermissionRule])],
  controllers: [AgentToolPermissionController],
  providers: [AgentToolPermissionService],
  exports: [AgentToolPermissionService],
})
export class AgentToolPermissionModule {}
