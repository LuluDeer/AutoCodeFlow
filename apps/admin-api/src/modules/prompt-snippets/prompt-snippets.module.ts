import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { PromptSnippet } from "./entities/prompt-snippet.entity";
import { PromptSnippetsController } from "./prompt-snippets.controller";
import { PromptSnippetsService } from "./prompt-snippets.service";

/**
 * W44-8：企业指令片段 / 参数化 Playbook 库独立模块。
 *
 * 零循环依赖：仅注册本域 `PromptSnippet` 实体；审计服务走 `@Optional()` 注入
 * （全局 `AuditModule` 可用时自动记录留痕，裁剪装配下安全降级为 null）。
 * 由集成编排在 `app.module.ts` 接入 `imports: [PromptSnippetsModule]`。
 */
@Module({
  imports: [TypeOrmModule.forFeature([PromptSnippet])],
  controllers: [PromptSnippetsController],
  providers: [PromptSnippetsService],
  exports: [PromptSnippetsService],
})
export class PromptSnippetsModule {}
