import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { KbDoc } from "../knowledge-base/entities/kb-doc.entity";

import { KbShareLink } from "./entities/kb-share-link.entity";
import { KbSharesController } from "./kb-share.controller";
import { KbSharesPublicController } from "./kb-share-public.controller";
import { KbShareService } from "./kb-share.service";

/**
 * W16-7 知识库外部分享模块。
 *
 * `forFeature` 注册本模块 `kb_share_links` 与只读的 `KbDoc`（创建时复制标题/
 * 正文快照，并校验属主），不 import KnowledgeBaseModule 以免成环；
 * `AuditModule` 为 @Global，service 内经 @Optional() 注入。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([KbShareLink, KbDoc])],
  controllers: [KbSharesController, KbSharesPublicController],
  providers: [KbShareService],
  exports: [KbShareService],
})
export class KbSharesModule {}
