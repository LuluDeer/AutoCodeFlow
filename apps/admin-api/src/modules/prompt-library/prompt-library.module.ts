import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { PromptTemplate } from "./entities/prompt-template.entity";
import { PromptTemplateFavorite } from "./entities/prompt-template-favorite.entity";
import { PromptLibraryController } from "./prompt-library.controller";
import { PromptLibraryService } from "./prompt-library.service";

/**
 * W6-6：团队提示词库独立模块（模板 CRUD / 渲染 / 使用计数 / 克隆 / 收藏）。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块两张表，不 import 其它业务模块（无跨模块 service）；
 *  - 审计走 `@Optional()` 注入：`AuditModule` 是 `@Global()`，裁剪装配未挂时
 *    service 内审计为 null，审计失败 fail-open 不阻断业务写。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([PromptTemplate, PromptTemplateFavorite])],
  controllers: [PromptLibraryController],
  providers: [PromptLibraryService],
  exports: [PromptLibraryService],
})
export class PromptLibraryModule {}
