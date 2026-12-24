import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { UserFeedback } from "./entities/user-feedback.entity";
import { UserFeedbackVote } from "./entities/user-feedback-vote.entity";
import { UserFeedbackService } from "./user-feedback.service";
import { UserFeedbackController } from "./user-feedback.controller";

/**
 * W7-6：员工建议与问题反馈箱独立模块。
 *
 * 依赖面：`forFeature` 只注册本模块两个实体（UserFeedback / UserFeedbackVote）；
 * 事务经注入的 `DataSource`（TypeOrmModule.forRoot 全局提供）执行；审计走
 * `@Optional()` AuditService（AuditModule 为 @Global），缺席 / 失败不阻断主链。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([UserFeedback, UserFeedbackVote])],
  controllers: [UserFeedbackController],
  providers: [UserFeedbackService],
  exports: [UserFeedbackService],
})
export class UserFeedbackModule {}
