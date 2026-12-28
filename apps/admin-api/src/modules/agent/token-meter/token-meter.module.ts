/**
 * W19 Token Meter 独立模块。
 *
 * 装配纪律（与该轮其它独立 slice 同款）：本文件只描述模块，不改
 * `app.module.ts` —— 由 lead 集成时在 `app.module.ts` 的 imports 接入
 * `AgentTokenMeterModule`。它只消费 `AgentModule.exports` 已有的
 * `AgentSessionService` / `AgentBudgetService`，不反向注入私有 provider。
 * 无新实体、无迁移。
 */
import { Module } from "@nestjs/common";
import { AgentModule } from "../agent.module";
import { AgentTokenMeterController } from "./token-meter.controller";
import { AgentTokenMeterService } from "./token-meter.service";

@Module({
  imports: [AgentModule],
  controllers: [AgentTokenMeterController],
  providers: [AgentTokenMeterService],
  exports: [AgentTokenMeterService],
})
export class AgentTokenMeterModule {}
