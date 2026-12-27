import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ProjectMember } from "../project/entities/project-member.entity";
import { IncidentWarRoomEvent } from "./entities/incident-war-room-event.entity";
import { IncidentWarRoom } from "./entities/incident-war-room.entity";
import { IncidentWarRoomController } from "./incident-war-room.controller";
import { IncidentWarRoomService } from "./incident-war-room.service";

/**
 * Enterprise SRE Incident War-Room & Auto-Postmortem module.
 *
 * Dependency boundaries:
 *  - Registers `IncidentWarRoom`, `IncidentWarRoomEvent`, plus read-only
 *    reference repository `ProjectMember` via `TypeOrmModule.forFeature`
 *    (avoids importing `ProjectsModule` and prevents circular dependencies);
 *  - Global `@Global() AuditModule` injects `AuditService` via `@Optional()`.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      IncidentWarRoom,
      IncidentWarRoomEvent,
      ProjectMember,
    ]),
  ],
  controllers: [IncidentWarRoomController],
  providers: [IncidentWarRoomService],
  exports: [IncidentWarRoomService],
})
export class IncidentWarRoomModule {}
