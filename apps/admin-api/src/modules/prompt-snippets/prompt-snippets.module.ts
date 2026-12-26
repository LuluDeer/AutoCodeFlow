import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { PromptSnippet } from "./entities/prompt-snippet.entity";
import { PromptSnippetVersion } from "./entities/prompt-snippet-version.entity";
import { PromptSnippetsController } from "./prompt-snippets.controller";
import { PromptSnippetsService } from "./prompt-snippets.service";

/**
 * 企业指令片段 / 参数化 Playbook 库独立模块（含类型化变量、上下文宏与不可变版本历史）。
 *
 * 零循环依赖：仅注册本域 `PromptSnippet` 与 `PromptSnippetVersion` 实体；审计服务走 `@Optional()`
 * 注入（全局 `AuditModule` 可用时自动记录留痕，裁剪装配下安全降级为 null）。
 */
@Module({
  imports: [TypeOrmModule.forFeature([PromptSnippet, PromptSnippetVersion])],
  controllers: [PromptSnippetsController],
  providers: [PromptSnippetsService],
  exports: [PromptSnippetsService],
})
export class PromptSnippetsModule {}
