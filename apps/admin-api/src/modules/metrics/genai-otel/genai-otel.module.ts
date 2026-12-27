import { Module } from "@nestjs/common";
import { GenAiOtelController } from "./genai-otel.controller";
import { GenAiOtelService } from "./genai-otel.service";

/**
 * Standalone Zero-DB-Migration module for OpenTelemetry `gen_ai.*` Semantic
 * Conventions tracing, bounded FIFO ring buffer, waterfall computation, and
 * OTLP/JSON export.
 *
 * Exports `GenAiOtelService` so `AiService` / `AgentRuntimeService` can
 * optionally inject it to record live GenAI spans without circular imports.
 */
@Module({
  controllers: [GenAiOtelController],
  providers: [GenAiOtelService],
  exports: [GenAiOtelService],
})
export class GenAiOtelModule {}
