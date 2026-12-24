import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { KbComment } from "./entities/kb-comment.entity";
import { KbCommentAnnotation } from "./entities/kb-comment-annotation.entity";
import { KbCommentsService } from "./kb-comments.service";
import { KbCommentsController } from "./kb-comments.controller";
import { KbCommentAnnotationsService } from "./kb-comment-annotations.service";
import { KbCommentAnnotationsController } from "./kb-comment-annotations.controller";

/**
 * W7-7 / W9-7：知识库文档评论与批注锚点独立模块。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块实体（KbComment / KbCommentAnnotation）；
 *  - 文档存在性通过注入的 `DataSource` 做参数化 SQL 查询 `kb_docs`，
 *    不 import KnowledgeBaseModule、不复制其 ACL 细节；
 *  - 审计走 `@Optional()` AuditService（AuditModule 为 @Global），fail-open。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([KbComment, KbCommentAnnotation])],
  controllers: [KbCommentsController, KbCommentAnnotationsController],
  providers: [KbCommentsService, KbCommentAnnotationsService],
  exports: [KbCommentsService, KbCommentAnnotationsService],
})
export class KbCommentsModule {}
