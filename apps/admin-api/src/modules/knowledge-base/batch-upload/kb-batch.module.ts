import { Module } from "@nestjs/common";

import { KbBatchController } from "./kb-batch.controller";
import { KbBatchService } from "./kb-batch.service";

/**
 * KB Multi-File Batch Ingestion, Folder Tree & Index-Health / Stale Re-Chunking Module.
 *
 * Wiring contract (for `AppModule`):
 * - Zero DB migration: operates on existing `kb_docs`, `kb_doc_versions`, `kb_doc_chunks`,
 *   and `project_members` tables via global `DataSource` (zero DI cycle);
 * - Uses dedicated `/kb-batch` route prefix (no collision with `/kb-docs` or `/kb-retrieval`);
 * - Optional global `AuditService` injection for `kb_batch.upload` & `kb_batch.reindex_stale`.
 */
@Module({
  controllers: [KbBatchController],
  providers: [KbBatchService],
  exports: [KbBatchService],
})
export class KbBatchModule {}
