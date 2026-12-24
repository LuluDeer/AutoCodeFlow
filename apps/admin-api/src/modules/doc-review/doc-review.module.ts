import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { KbDoc } from "../knowledge-base/entities/kb-doc.entity";
import { UserNotificationModule } from "../user-notification/user-notification.module";
import { KbDocReview } from "./entities/kb-doc-review.entity";
import { KbDocReviewController } from "./kb-doc-review.controller";
import { KbDocReviewService } from "./kb-doc-review.service";

/**
 * 知识库文档复审独立模块（W6-8）。
 *
 * 依赖方向单向：本模块 `forFeature` 注册自己的 `kb_doc_reviews` 与只读的
 * `KbDoc`（取文档创建者做默认负责人、取标题做列表展示），**不 import
 * KnowledgeBaseModule**——避免与其 service 形成模块环，也不需要它的写面。
 *
 * `UserNotificationModule` 已标 @Global，这里显式 import 只是把到期提醒的依赖
 * 写明；standalone 装配缺席时 service 内通知为 null（扫描只记日志，不阻断）。
 * `AuditModule` / `LeaderGateModule` 同为 @Global，经 @Optional() 注入。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([KbDocReview, KbDoc]),
    UserNotificationModule,
  ],
  controllers: [KbDocReviewController],
  providers: [KbDocReviewService],
  exports: [KbDocReviewService],
})
export class DocReviewModule {}
