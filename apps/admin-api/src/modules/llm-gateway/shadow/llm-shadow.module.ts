import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { LlmShadowRule } from "./entities/llm-shadow-rule.entity";
import { LlmShadowSample } from "./entities/llm-shadow-sample.entity";
import { LlmShadowController } from "./llm-shadow.controller";
import { LlmShadowService } from "./llm-shadow.service";

/**
 * LLM 网关灰度影子流量镜像（Dark-Launch / Shadow-Traffic）子模块。
 *
 * 依赖单向无环：
 *  - 仅通过 `TypeOrmModule.forFeature` 注册 `LlmShadowRule` 与 `LlmShadowSample`；
 *  - `AuditModule` 为 `@Global()`，`AuditService` 以 `@Optional()` 注入；
 *  - 可直接在 `LlmGatewayModule`（或 `AppModule`）中导入装配并导出 `LlmShadowService`。
 */
@Module({
  imports: [TypeOrmModule.forFeature([LlmShadowRule, LlmShadowSample])],
  controllers: [LlmShadowController],
  providers: [LlmShadowService],
  exports: [LlmShadowService],
})
export class LlmShadowModule {}
