import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  CreateTeamTaskDto,
  ListTeamTasksQueryDto,
  TeamTaskActionDto,
} from "./dto/team-task.dto";
import { AgentTeamTaskService, type TeamTaskView } from "./team-task.service";

/**
 * Wave 19（w19-team-task）：多 Agent 共享任务板 REST 面。
 *
 * 权限：class 级 JwtAuthGuard + Roles(ADMIN, USER)；数据归属在 service 层用
 * `assertAgentSessionAccess(viewer, rootSession)` 校验（ADMIN 全量，USER 仅
 * 本人创建的 root session；非本人与不存在同形 404，不泄露存在性）。
 */
@ApiTags("Agent Team Tasks")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/team-tasks")
export class AgentTeamTaskController {
  constructor(private readonly teamTasks: AgentTeamTaskService) {}

  @Post()
  @ApiOperation({ summary: "创建团队任务（初始待认领，版本号 1）" })
  @ApiCreatedResponse({ description: "创建后的团队任务视图" })
  create(
    @Body() dto: CreateTeamTaskDto,
    @CurrentUser() user: AuthUser,
  ): Promise<TeamTaskView> {
    return this.teamTasks.create(dto, user);
  }

  @Get()
  @ApiOperation({
    summary: "列出根会话的团队任务（默认排除已删除）",
  })
  @ApiOkResponse({ description: "团队任务视图列表" })
  list(
    @Query() query: ListTeamTasksQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<TeamTaskView[]> {
    return this.teamTasks.list(
      query.rootSessionId,
      {
        status: query.status,
        ownerSessionId: query.ownerSessionId,
        includeDeleted: query.includeDeleted,
      },
      user,
    );
  }

  @Get(":id")
  @ApiOperation({
    summary: "读取单个团队任务（含可认领状态与写作用域告警）",
  })
  @ApiOkResponse({ description: "团队任务视图" })
  get(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<TeamTaskView> {
    return this.teamTasks.get(id, user);
  }

  @Post(":id/claim")
  @ApiOperation({ summary: "按版本号条件认领团队任务" })
  @ApiOkResponse({ description: "认领后的团队任务视图" })
  claim(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: TeamTaskActionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<TeamTaskView> {
    return this.teamTasks.claim(id, dto, user);
  }

  @Post(":id/complete")
  @ApiOperation({ summary: "完成任务（仅 in_progress 的 owner session）" })
  @ApiOkResponse({ description: "完成后的团队任务视图" })
  complete(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: TeamTaskActionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<TeamTaskView> {
    return this.teamTasks.complete(id, dto, user);
  }

  @Post(":id/release")
  @ApiOperation({
    summary: "释放任务：in_progress → pending，清 ownerSessionId",
  })
  @ApiOkResponse({ description: "释放后的团队任务视图" })
  release(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: TeamTaskActionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<TeamTaskView> {
    return this.teamTasks.release(id, dto, user);
  }

  @Post(":id/reopen")
  @ApiOperation({ summary: "重开任务：completed → pending" })
  @ApiOkResponse({ description: "重开后的团队任务视图" })
  reopen(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: TeamTaskActionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<TeamTaskView> {
    return this.teamTasks.reopen(id, dto, user);
  }
}
