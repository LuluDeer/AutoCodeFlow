import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { GuardrailPolicy } from "./entities/guardrail-policy.entity";
import { GuardrailHit } from "./entities/guardrail-hit.entity";
import { GuardrailsController } from "./guardrails.controller";
import { GuardrailsService } from "./guardrails.service";
import { OutboundGuardrailService } from "./outbound-guardrail.service";

/**
 * W7-3：内容安全护栏独立模块（策略 CRUD / 评估引擎 / 测试预览 / 命中记录）。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块两张表（guardrail_policies / guardrail_hits）；
 *  - 审计走 `@Optional()` 注入的 AuditService（AuditModule 为 @Global），
 *    审计失败 fail-open，不阻断策略写；
 *  - 不依赖其它业务模块，无环。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块，并按需把
 * `guardrails` 加入 `JWT_ONLY_API_KEY_PATHS` / 审计标签 / 路由表。
 */
@Module({
  imports: [TypeOrmModule.forFeature([GuardrailPolicy, GuardrailHit])],
  controllers: [GuardrailsController],
  providers: [GuardrailsService, OutboundGuardrailService],
  exports: [GuardrailsService, OutboundGuardrailService],
})
export class GuardrailsModule {}
