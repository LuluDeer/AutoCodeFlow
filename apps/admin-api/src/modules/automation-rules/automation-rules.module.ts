import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AutomationRulesController } from "./automation-rules.controller";
import { AutomationRulesService } from "./automation-rules.service";
import { AutomationEventRule } from "./entities/automation-event-rule.entity";
import { AutomationRuleEvaluation } from "./entities/automation-rule-evaluation.entity";

/**
 * 声明式事件规则自动化与告警风暴抑制模块（`AutomationRulesModule`）。
 *
 * 依赖边界极简且零循环依赖：
 *  - 注册 `TypeOrmModule.forFeature([AutomationEventRule, AutomationRuleEvaluation])`；
 *  - 全局 `@Global()` 的 `AuditService` 与 `DomainEventBus` 均以 `@Optional()` 注入；
 *  - 导出 `AutomationRulesService`，供事件总线或上游触发器调用 `evaluateEvent(...)`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([AutomationEventRule, AutomationRuleEvaluation]),
  ],
  controllers: [AutomationRulesController],
  providers: [AutomationRulesService],
  exports: [AutomationRulesService],
})
export class AutomationRulesModule {}
