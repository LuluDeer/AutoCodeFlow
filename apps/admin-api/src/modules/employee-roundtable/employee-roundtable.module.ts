import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AiModule } from "../ai/ai.module";
import { Employee } from "../employee/entities/employee.entity";
import { EmployeeDelegationModule } from "../employee-delegation/employee-delegation.module";
import { ProjectMember } from "../project/entities/project-member.entity";
import { RoundtableParticipant } from "./entities/roundtable-participant.entity";
import { RoundtableRoom } from "./entities/roundtable-room.entity";
import { RoundtableTurn } from "./entities/roundtable-turn.entity";
import { RoundtableController } from "./roundtable.controller";
import { RoundtableService } from "./roundtable.service";

/**
 * Multi-Employee Structured Roundtable & Collaborative Decision Room module.
 *
 * Dependency boundaries (acyclic):
 *  - Registers `RoundtableRoom`, `RoundtableParticipant`, `RoundtableTurn`,
 *    plus read-only reference repositories `ProjectMember` (visibility) and
 *    `Employee` (optional display name enrichment — NEVER private memories)
 *    via `TypeOrmModule.forFeature` to avoid importing `ProjectsModule` or
 *    `EmployeeModule`;
 *  - Imports `AiModule` so `AiService` is available when configured (still
 *    `@Optional()` on `RoundtableService` with deterministic grounded fallback);
 *  - Imports `EmployeeDelegationModule` so concluded action items can be
 *    converted into pending delegations through `EmployeeDelegationService.propose`
 *    (delegation module never imports roundtable → acyclic);
 *  - Global `@Global() AuditModule` injects `AuditService` via `@Optional()`.
 */
@Module({
  imports: [
    AiModule,
    EmployeeDelegationModule,
    TypeOrmModule.forFeature([
      RoundtableRoom,
      RoundtableParticipant,
      RoundtableTurn,
      ProjectMember,
      Employee,
    ]),
  ],
  controllers: [RoundtableController],
  providers: [RoundtableService],
  exports: [RoundtableService],
})
export class EmployeeRoundtableModule {}
