import { Module } from "@nestjs/common";

import { EmployeeSkillMatrixController } from "./skill-matrix.controller";
import { EmployeeSkillMatrixService } from "./skill-matrix.service";

/**
 * Digital Employee Capability Matrix, SPOF Overlap Analyzer & Safe Handover Planner Module.
 *
 * Wiring contract (for `AppModule`):
 * - Zero DB migration: strictly read-only parameterized SQL via global `DataSource` (zero DI cycle);
 * - MUST be imported BEFORE `EmployeeModule` in `AppModule.imports` so static path
 *   `GET /api/employees/skill-matrix` takes precedence over `EmployeeController`'s `GET /api/employees/:id`.
 */
@Module({
  controllers: [EmployeeSkillMatrixController],
  providers: [EmployeeSkillMatrixService],
  exports: [EmployeeSkillMatrixService],
})
export class EmployeeSkillMatrixModule {}
