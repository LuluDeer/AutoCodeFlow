import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { KbRetrievalController } from "./kb-retrieval.controller";
import { KbRetrievalService } from "./kb-retrieval.service";
import { ChunkInspectorController } from "./chunk-inspector.controller";
import { ChunkInspectorService } from "./chunk-inspector.service";
import { KbDocChunk } from "./entities/kb-doc-chunk.entity";
import { GroundingVerifierModule } from "./grounding-verifier";

/**
 * W16-8 知识库检索问答引用溯源模块。
 *
 * - `forFeature` 只注册本模块的 `KbDocChunk`；
 * - 对 `kb_docs` / `project_members` 的只读联查走 `DataSource` 参数化 SQL，
 *   不 imports 巨型 KnowledgeBaseModule，避免与并行切片成环；
 * - 审计走 `@Optional() AuditService`（AuditModule 为 @Global），fail-open。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([KbDocChunk]), GroundingVerifierModule],
  controllers: [KbRetrievalController, ChunkInspectorController],
  providers: [KbRetrievalService, ChunkInspectorService],
  exports: [KbRetrievalService, ChunkInspectorService, GroundingVerifierModule],
})
export class KbRetrievalModule {}
