import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { QuotaGuardrailBudget } from "./entities/quota-guardrail-budget.entity";
import { QuotaGuardrailsController } from "./quota-guardrails.controller";
import { QuotaGuardrailsService } from "./quota-guardrails.service";

/**
 * 实时多作用域 AI 预算护栏、燃烧率预测与自动限流模块。
 *
 * 依赖单向无环：
 *  - 仅通过 `TypeOrmModule.forFeature` 注册 `QuotaGuardrailBudget`；
 *  - `DataSource` 由全局 `TypeOrmModule` 提供，`AuditService` 由 `@Global() AuditModule` 提供，
 *    均以 `@Optional()` 注入以便隔离单测与平滑降级；
 *  - 导出 `QuotaGuardrailsService` 供网关、运行时或成本治理模块复用预检能力。
 */
@Module({
  imports: [TypeOrmModule.forFeature([QuotaGuardrailBudget])],
  controllers: [QuotaGuardrailsController],
  providers: [QuotaGuardrailsService],
  exports: [QuotaGuardrailsService],
})
export class QuotaGuardrailsModule {}
