import { Module } from "@nestjs/common";

import { GroundingVerifierController } from "./grounding-verifier.controller";
import { GroundingVerifierService } from "./grounding-verifier.service";

/**
 * Hybrid RAG Citation Verifier & Grounding Faithfulness Scorer Module.
 *
 * Wiring contract:
 * - Zero DB migration: read-only parameterized SQL via global `DataSource` + optional global `AuditService`;
 * - Import into `KbRetrievalModule` (or directly in `AppModule.imports` before any wildcard routes);
 * - Exposes `POST /api/kb-retrieval/grounding/verify` (`ADMIN` | `USER`).
 */
@Module({
  controllers: [GroundingVerifierController],
  providers: [GroundingVerifierService],
  exports: [GroundingVerifierService],
})
export class GroundingVerifierModule {}
