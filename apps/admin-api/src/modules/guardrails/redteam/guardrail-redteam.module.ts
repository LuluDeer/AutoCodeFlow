import { Module } from "@nestjs/common";

import { GuardrailRedteamController } from "./guardrail-redteam.controller";
import { GuardrailRedteamService } from "./guardrail-redteam.service";

/**
 * INNOV-14：企业「提示词注入红队自测与防线评估引擎」独立模块（零数据库迁移）。
 *
 * 装配说明（无循环依赖）：
 *  - `GuardrailRedteamService` 通过 `@Optional()` 注入或 `ModuleRef.get(..., { strict: false })`
 *    惰性解析 `OutboundGuardrailService` 与 `AgentBoundaryService`，同时内置实测
 *    `RuntimeSecretScrubber`；
 *  - 主控集成时只需将 `GuardrailRedteamModule` 加入 `apps/admin-api/src/app.module.ts` 的 `imports`
 *    （或接入 `GuardrailsModule`），并可按需将 `"guardrails/redteam"` 加入 `JWT_ONLY_API_KEY_PATHS`。
 */
@Module({
  controllers: [GuardrailRedteamController],
  providers: [GuardrailRedteamService],
  exports: [GuardrailRedteamService],
})
export class GuardrailRedteamModule {}
