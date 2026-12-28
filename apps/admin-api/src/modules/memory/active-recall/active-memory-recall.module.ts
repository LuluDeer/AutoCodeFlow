import { Module } from "@nestjs/common";

import { ActiveMemoryRecallController } from "./active-memory-recall.controller";
import { ActiveMemoryRecallService } from "./active-memory-recall.service";

/**
 * Wave 57 (BE-10) — Standalone Conditional Deep-Recall Active Memory Sidecar module.
 *
 * Zero DB migration & zero entity registration: uses `@Optional() DataSource` with
 * parameterized read-only SQL and fail-open degradation on missing tables.
 * Wired into `AppModule` (and optionally `MemoryModule` / `AgentRuntimeService`) by
 * Central Integrator A via `WIRING_SPEC`.
 */
@Module({
  controllers: [ActiveMemoryRecallController],
  providers: [ActiveMemoryRecallService],
  exports: [ActiveMemoryRecallService],
})
export class ActiveMemoryRecallModule {}
