import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ProjectMember } from "../project/entities/project-member.entity";
import { SourceInvestigationRun } from "./entities/source-investigation-run.entity";
import { SourceWritebackLog } from "./entities/source-writeback-log.entity";
import { SourceInvestigationsController } from "./source-investigations.controller";
import { SourceInvestigationsService } from "./source-investigations.service";

/**
 * External Issue/Alert Source Auto-Investigation, Mid-Run Drift Reconciliation
 * & Governed Writeback Module.
 *
 * Dependency boundaries:
 *  - Registers `TypeOrmModule.forFeature([SourceInvestigationRun, SourceWritebackLog, ProjectMember])`;
 *  - Consumes global `ConfigService` and `AuditService` via `@Optional()` DI (zero circular deps).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      SourceInvestigationRun,
      SourceWritebackLog,
      ProjectMember,
    ]),
  ],
  controllers: [SourceInvestigationsController],
  providers: [SourceInvestigationsService],
  exports: [SourceInvestigationsService],
})
export class SourceInvestigationsModule {}
