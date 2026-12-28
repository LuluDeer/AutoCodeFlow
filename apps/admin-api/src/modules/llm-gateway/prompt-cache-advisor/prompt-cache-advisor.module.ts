import { Module } from "@nestjs/common";
import { PromptCacheAdvisorController } from "./prompt-cache-advisor.controller";
import { PromptCacheAdvisorService } from "./prompt-cache-advisor.service";

/**
 * Standalone NestJS module for Prompt-Cache Prefix Stability & KV-Cache Hit-Rate
 * Optimizer API (zero DB migration, read-only ledger aggregation, fail-open).
 *
 * Depends only on the global TypeORM `DataSource` (`@Optional()`), so it can be
 * registered in `AppModule.imports` with zero circular dependencies.
 */
@Module({
  controllers: [PromptCacheAdvisorController],
  providers: [PromptCacheAdvisorService],
  exports: [PromptCacheAdvisorService],
})
export class PromptCacheAdvisorModule {}
