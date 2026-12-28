import { Module } from "@nestjs/common";

import { DeliveryDiagnosticsController } from "./delivery-diagnostics.controller";
import { DeliveryDiagnosticsService } from "./delivery-diagnostics.service";

/**
 * Unified Outbound Delivery Diagnostics & Replay module.
 *
 * Zero DB migrations required: queries existing outbound delivery tables directly
 * through the global TypeORM `DataSource` (`@InjectDataSource()`), consumes global
 * `AuditService` (`@Global()` `AuditModule`), and lazily resolves
 * `OutboundEventDispatcher` via `ModuleRef` (`{ strict: false }`) for targeted
 * dead-letter replay without introducing circular module dependencies.
 */
@Module({
  controllers: [DeliveryDiagnosticsController],
  providers: [DeliveryDiagnosticsService],
  exports: [DeliveryDiagnosticsService],
})
export class DeliveryDiagnosticsModule {}
