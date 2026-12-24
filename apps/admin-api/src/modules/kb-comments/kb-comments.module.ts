import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { KbComment } from "./entities/kb-comment.entity";
import { KbCommentsService } from "./kb-comments.service";
import { KbCommentsController } from "./kb-comments.controller";

/**
 * W7-7：知识库文档评论与批注独立模块。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块实体（KbComment）；
 *  - 文档存在性通过注入的 `DataSource` 做参数化 SQL 查询 `kb_docs`，
 *    不 import KnowledgeBaseModule、不复制其 ACL 细节；
 *  - 审计走 `@Optional()` AuditService（AuditModule 为 @Global），fail-open。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([KbComment])],
  controllers: [KbCommentsController],
  providers: [KbCommentsService],
  exports: [KbCommentsService],
})
export class KbCommentsModule {}
