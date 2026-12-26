import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { Task } from "../task/entities/task.entity";
import { Sop } from "../sop/entities/sop.entity";
import { Employee } from "../employee/entities/employee.entity";
import { KbDoc } from "../knowledge-base/entities/kb-doc.entity";
import { AgentSession } from "../agent/entities/agent-session.entity";
import { ExecutionArtifactRow } from "../artifacts/entities/execution-artifact.entity";
import { Capability } from "../capability/entities/capability.entity";
import { Project } from "../project/project.entity";
import { ProjectMember } from "../project/entities/project-member.entity";
import { FacetedSearchService } from "./faceted-search.service";
import { SearchService } from "./search.service";
import { SearchController } from "./search.controller";

/**
 * W6-5 全局搜索与企业级分面搜索独立模块。
 *
 * 依赖面：只用 `forFeature` 注册**只读**实体仓储，不注入任何跨模块 service——
 * 搜索是读面聚合器，注入各域 service 会立刻形成模块环（task → search → task）。
 * 可见性谓词复用纯函数单一事实源（capability-visibility 的 visibleScopeWhere、
 * agent-session-ownership 的 viewerOwnerTokens、audit 的 escapeLikePattern），
 * 这些模块本身没有模块依赖，不引入环。
 *
 * 无迁移：本切片不建表、不加列。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Task,
      Sop,
      Employee,
      KbDoc,
      AgentSession,
      ExecutionArtifactRow,
      Capability,
      Project,
      ProjectMember,
    ]),
  ],
  controllers: [SearchController],
  providers: [SearchService, FacetedSearchService],
  exports: [SearchService, FacetedSearchService],
})
export class SearchModule {}
