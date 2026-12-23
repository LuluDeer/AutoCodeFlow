import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { KbDoc } from "./entities/kb-doc.entity";
import { KbDocVersion } from "./entities/kb-doc-version.entity";
import { KbDocController } from "./kb-doc.controller";
import { KbDocService } from "./kb-doc.service";

/**
 * 团队知识库 / 业务手册模块（R40-S4 KB Docs）。
 *
 * 独立模块：**不修改 `app.module.ts`**，由 lead 集成时接线（`imports: [KnowledgeBaseModule]`）。
 * 本模块自带 `TypeOrmModule.forFeature([KbDoc, KbDocVersion])`；项目成员判定只读
 * `project_members` 表（原生 SQL 参数化），不引入 ProjectModule 构造耦合。
 * 审计走 `@Optional()` 注入：AuditModule 为 @Global()，standalone 单测未装配时
 * audit 为 null，装配零变化。
 */
@Module({
  imports: [TypeOrmModule.forFeature([KbDoc, KbDocVersion])],
  controllers: [KbDocController],
  providers: [KbDocService],
  exports: [KbDocService],
})
export class KnowledgeBaseModule {}
