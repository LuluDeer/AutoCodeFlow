import { Module } from "@nestjs/common";

import { EmployeeActivityReplayController } from "./activity-replay.controller";
import { EmployeeActivityReplayService } from "./activity-replay.service";

/**
 * Digital Employee Cross-Entity Activity Audit Replay Timeline module.
 *
 * Zero database migrations required:
 * - Queries existing runtime/governance tables via parameterized `DataSource`
 *   queries with per-lane fail-open degradation on missing tables (`42P01`).
 * - Enforces active `employee_grant` fail-closed for non-ADMIN callers.
 * - Uses globally provided `AuditService` via `@Optional()` injection for
 *   metadata-only export audit logging (`employee.activity_replay.export`).
 */
@Module({
  controllers: [EmployeeActivityReplayController],
  providers: [EmployeeActivityReplayService],
  exports: [EmployeeActivityReplayService],
})
export class EmployeeActivityReplayModule {}
