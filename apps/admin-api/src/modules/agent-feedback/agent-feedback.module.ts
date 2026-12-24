import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentFeedback } from "./entities/agent-feedback.entity";
import { AgentFeedbackService } from "./agent-feedback.service";
import { AgentFeedbackController } from "./agent-feedback.controller";

/**
 * W6-4：AI 回答反馈与质量分析独立模块。
 *
 * 依赖面：`forFeature` 只注册本模块实体；`AuditService` 由 @Global 的
 * AuditModule 提供并以 @Optional() 注入（缺席时降级为不写审计，不阻断主链）。
 * 不 import 大模块，避免模块环。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([AgentFeedback])],
  controllers: [AgentFeedbackController],
  providers: [AgentFeedbackService],
  exports: [AgentFeedbackService],
})
export class AgentFeedbackModule {}
