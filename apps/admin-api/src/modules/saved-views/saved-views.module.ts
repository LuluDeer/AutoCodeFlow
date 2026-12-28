import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentSession } from "../agent/entities/agent-session.entity";
import { ProjectMember } from "../project/entities/project-member.entity";
import { AgentStepTag } from "./entities/agent-step-tag.entity";
import { SavedFilterView } from "./entities/saved-filter-view.entity";
import { SavedViewsController } from "./saved-views.controller";
import { SavedViewsService } from "./saved-views.service";

/**
 * Server-persisted saved filter views & step-level evidence tagging module.
 *
 * Dependency boundaries:
 *  - Registers `SavedFilterView`, `AgentStepTag`, plus read-only reference
 *    repositories `AgentSession` and `ProjectMember` via `TypeOrmModule.forFeature`
 *    (avoids importing `AgentModule` or `ProjectsModule`, preventing circular deps);
 *  - Global `@Global() AuditModule` injects `AuditService` via `@Optional()`.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      SavedFilterView,
      AgentStepTag,
      AgentSession,
      ProjectMember,
    ]),
  ],
  controllers: [SavedViewsController],
  providers: [SavedViewsService],
  exports: [SavedViewsService],
})
export class SavedViewsModule {}
