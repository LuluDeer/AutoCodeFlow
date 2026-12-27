import { BullModule } from "@nestjs/bullmq";
import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { ConfigDriftController } from "./config-drift.controller";
import { ConfigDriftService } from "./config-drift.service";

/**
 * Standalone NestJS module for the Control-Plane Config Drift & Skew Auditor.
 *
 * Coordinator wiring options (see WIRING_SPEC):
 * - Preferred: register `ConfigDriftController` & `ConfigDriftService` directly
 *   inside `HealthModule` (mirroring `DiagnosticBundleController` /
 *   `DiagnosticBundleService`), which automatically wires `HealthService`,
 *   `DataSource`, `ConfigService`, `LeaderGateService`, and `task-queue`.
 * - Alternative: import `ConfigDriftModule` in `AppModule` / `HealthModule`.
 */
@Module({
  imports: [ConfigModule, BullModule.registerQueue({ name: "task-queue" })],
  controllers: [ConfigDriftController],
  providers: [ConfigDriftService],
  exports: [ConfigDriftService],
})
export class ConfigDriftModule {}
