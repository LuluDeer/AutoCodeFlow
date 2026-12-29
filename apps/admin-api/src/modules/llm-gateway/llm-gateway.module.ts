import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { SystemConfigModule } from "../config/config.module";
import { AiModule } from "../ai/ai.module";
import { ApiKey } from "../api-keys/entities/api-key.entity";
import { LlmGatewayKeyPolicy } from "./entities/llm-gateway-key-policy.entity";
import { LlmGatewayCallLog } from "./entities/llm-gateway-call-log.entity";
import { LlmGatewayRateBucket } from "./entities/llm-gateway-rate-bucket.entity";
import { ModelPrice } from "./entities/model-price.entity";
import { LlmGatewayRoutingVariant } from "./entities/llm-gateway-routing-variant.entity";
import { LlmGatewayAliasService } from "./llm-gateway-alias.service";
import { LlmGatewayBudgetService } from "./llm-gateway-budget.service";
import { LlmGatewayPolicyService } from "./llm-gateway-policy.service";
import { LlmGatewayRoutingService } from "./llm-gateway-routing.service";
import { LlmGatewayRoutingVariantsService } from "./llm-gateway-routing-variants.service";
import { LlmGatewayPlanService } from "./llm-gateway-plan.service";
import { LlmGatewayKeyGuard } from "./llm-gateway-key.guard";
import { LlmGatewayController } from "./llm-gateway.controller";
import { LlmGatewayAdminController } from "./llm-gateway-admin.controller";
import { LlmMaskingController } from "./masking/llm-masking.controller";
import { LlmMaskingService } from "./masking/llm-masking.service";
import { ResponsesController } from "./responses/responses.controller";

/**
 * W4-1：OpenAI 兼容 LLM 网关模块（独立装配，lead 在 `app.module.ts` 登记）。
 *
 * 依赖：
 * - `AiModule`：复用 AiService 的配额闸与备选链（不改 `modules/ai/` 现有文件）；
 * - `SystemConfigModule`：别名映射落系统配置；
 * - `ApiKeysService`（@Global）：Bearer 凭据校验。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      LlmGatewayKeyPolicy,
      LlmGatewayCallLog,
      LlmGatewayRateBucket,
      ModelPrice,
      LlmGatewayRoutingVariant,
      ApiKey,
    ]),
    SystemConfigModule,
    AiModule,
  ],
  controllers: [
    LlmGatewayController,
    LlmGatewayAdminController,
    LlmMaskingController,
    ResponsesController,
  ],
  providers: [
    LlmGatewayAliasService,
    LlmGatewayBudgetService,
    LlmGatewayPolicyService,
    LlmGatewayRoutingService,
    LlmGatewayRoutingVariantsService,
    LlmGatewayPlanService,
    LlmGatewayKeyGuard,
    LlmMaskingService,
  ],
  exports: [
    LlmGatewayAliasService,
    LlmGatewayBudgetService,
    LlmGatewayPolicyService,
    LlmGatewayRoutingService,
    LlmGatewayRoutingVariantsService,
    LlmGatewayPlanService,
    LlmMaskingService,
  ],
})
export class LlmGatewayModule {}
