import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ProjectMember } from "../../project/entities/project-member.entity";
import { EmployeeShiftHandoffBrief } from "./entities/employee-shift-handoff-brief.entity";
import { EmployeeShiftRoster } from "./entities/employee-shift-roster.entity";
import { ShiftRosterController } from "./shift-roster.controller";
import { ShiftRosterService } from "./shift-roster.service";

/**
 * Digital Employee 24x7 Shift Roster, Coverage Gap Radar & Automated Handoff Briefings module.
 *
 * Dependency boundaries:
 *  - Registers `EmployeeShiftRoster`, `EmployeeShiftHandoffBrief`, and read-only
 *    reference repository `ProjectMember` via `TypeOrmModule.forFeature`
 *    (avoids importing `ProjectsModule` and prevents circular dependencies);
 *  - Uses global TypeORM `DataSource` via `@InjectDataSource()` for fail-open
 *    cross-domain operational telemetry snapshots;
 *  - Global `@Global() AuditModule` injects `AuditService` via `@Optional()`.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      EmployeeShiftRoster,
      EmployeeShiftHandoffBrief,
      ProjectMember,
    ]),
  ],
  controllers: [ShiftRosterController],
  providers: [ShiftRosterService],
  exports: [ShiftRosterService],
})
export class ShiftRosterModule {}
