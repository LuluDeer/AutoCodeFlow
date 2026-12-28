import { Module } from "@nestjs/common";

import { MemoryCrystallizerController } from "./memory-crystallizer.controller";
import { MemoryCrystallizerService } from "./memory-crystallizer.service";

/**
 * Standalone zero-DB-migration module for Memory Decay Radar, Contradiction
 * Auto-Triage & Episodic-to-Procedural Skill Crystallizer.
 *
 * Uses `@InjectDataSource()` for parameterized SQL and `@Optional()` `AuditService`
 * so it can be imported directly into `AppModule` or `MemoryGovernanceModule`
 * without introducing circular dependencies or schema migrations.
 */
@Module({
  controllers: [MemoryCrystallizerController],
  providers: [MemoryCrystallizerService],
  exports: [MemoryCrystallizerService],
})
export class MemoryCrystallizerModule {}
