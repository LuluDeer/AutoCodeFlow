import { Module } from "@nestjs/common";

import { CapabilityGapRadarController } from "./gap-radar.controller";
import { CapabilityGapRadarService } from "./gap-radar.service";

/**
 * Employee Capability / Skill Gap Radar & Verified Craft-to-Skill Promotion module.
 *
 * Zero database migrations required:
 * - Reads existing runtime/governance tables via parameterized `DataSource` queries
 *   with fail-open degradation per optional telemetry signal.
 * - Inserts verified draft SOP rows directly into existing `sops` table.
 * - Uses globally provided `AuditService` via `@Optional()` injection.
 */
@Module({
  controllers: [CapabilityGapRadarController],
  providers: [CapabilityGapRadarService],
  exports: [CapabilityGapRadarService],
})
export class CapabilityGapRadarModule {}
