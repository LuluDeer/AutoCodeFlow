import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentPermissionRule } from "./entities/agent-permission-rule.entity";
import { PermissionRulesController } from "./permission-rules.controller";
import { PermissionRulesService } from "./permission-rules.service";

/**
 * 声明式 Agent 权限规则可视化引擎与模拟器模块。
 *
 * 依赖面：
 *  - `TypeOrmModule.forFeature([AgentPermissionRule])` 注册主实体；
 *  - 审计留痕消费全局 `AuditService`（`@Optional()` 容错装配）。
 */
@Module({
  imports: [TypeOrmModule.forFeature([AgentPermissionRule])],
  controllers: [PermissionRulesController],
  providers: [PermissionRulesService],
  exports: [PermissionRulesService],
})
export class PermissionRulesModule {}
