import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  CreateOrchestrationRevisionSnapshotDto,
  DiffOrchestrationRevisionsQueryDto,
  OrchestrationGraphRevisionDiffDto,
  OrchestrationGraphRevisionItemDto,
  OrchestrationGraphRevisionListDto,
  RollbackOrchestrationRevisionDto,
  RollbackOrchestrationRevisionResultDto,
} from "./dto/orchestration-revisions.dto";
import { OrchestrationRevisionsService } from "./orchestration-revisions.service";

function extractActorUserId(user: RequestUser | undefined): number | null {
  if (!user) return null;
  if (isApiKeyUser(user)) {
    return typeof user.userId === "number" ? user.userId : null;
  }
  return typeof user.id === "number" ? user.id : null;
}

/**
 * W49-5-ORCH-BE · 编排图不可变版本快照、语义 Diff 与一键安全回滚 HTTP 面。
 *
 * 与 `OrchestrationGraphController` 共用 `orchestration-graphs` 路由前缀，独立控制器文件
 * 满足全路由矩阵扫描规范；统一由 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN)`
 * 门控，严禁与 `@WriteGuard` 共存。
 */
@ApiTags("OrchestrationGraphs")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("orchestration-graphs")
export class OrchestrationRevisionsController {
  constructor(private readonly revisions: OrchestrationRevisionsService) {}

  @Post(":id/revisions/snapshot")
  @ApiOperation({
    summary: "为当前编排图落盘不可变版本快照（自动读取当前节点与边）",
  })
  @ApiCreatedResponse({ type: OrchestrationGraphRevisionItemDto })
  @ApiNotFoundResponse({ description: "ORCH_GRAPH_NOT_FOUND" })
  createSnapshot(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: CreateOrchestrationRevisionSnapshotDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<OrchestrationGraphRevisionItemDto> {
    return this.revisions.createSnapshot(id, dto, extractActorUserId(user));
  }

  @Get(":id/revisions/diff")
  @ApiOperation({
    summary:
      "对比两个修订版本的节点/边/SLA/inputMapping 语义差异与安全风险提示",
  })
  @ApiOkResponse({ type: OrchestrationGraphRevisionDiffDto })
  @ApiNotFoundResponse({
    description: "ORCH_GRAPH_NOT_FOUND / 修订快照版本不存在",
  })
  diffRevisions(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: DiffOrchestrationRevisionsQueryDto,
  ): Promise<OrchestrationGraphRevisionDiffDto> {
    return this.revisions.diffRevisions(id, query.from, query.to);
  }

  @Get(":id/revisions")
  @ApiOperation({ summary: "按 version DESC 返回编排图修订历史列表" })
  @ApiOkResponse({ type: OrchestrationGraphRevisionListDto })
  @ApiNotFoundResponse({ description: "ORCH_GRAPH_NOT_FOUND" })
  listRevisions(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<OrchestrationGraphRevisionListDto> {
    return this.revisions.listRevisions(id);
  }

  @Post(":id/revisions/:version/rollback")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "事务内将图单调升级至新版本（version + 1）并按目标快照安全恢复节点与边",
  })
  @ApiOkResponse({ type: RollbackOrchestrationRevisionResultDto })
  @ApiNotFoundResponse({
    description: "ORCH_GRAPH_NOT_FOUND / 目标修订快照不存在",
  })
  rollback(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("version", ParseIntPipe) version: number,
    @Body() dto: RollbackOrchestrationRevisionDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<RollbackOrchestrationRevisionResultDto> {
    return this.revisions.rollbackToVersion(
      id,
      version,
      dto,
      extractActorUserId(user),
    );
  }
}
