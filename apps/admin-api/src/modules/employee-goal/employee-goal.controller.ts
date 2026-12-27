import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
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
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import {
  GoalAccessibleEmployeeListDto,
  AddMilestoneDto,
  CreateGoalDto,
  GoalDetailDto,
  GoalPageDto,
  GoalViewDto,
  ListGoalsQueryDto,
  MilestoneViewDto,
  ToggleMilestoneDto,
  TransitionGoalDto,
  UpdateGoalDto,
  UpdateMilestoneDto,
} from "./dto/goal.dto";
import { EmployeeGoalService } from "./employee-goal.service";

/**
 * 员工目标与里程碑（R40-S1）——`/employee-goals`。
 *
 * ## 授权形态
 *
 * 类级 `JwtAuthGuard`；ADMIN 可操作全部目标；普通 USER 必须对目标所属员工持有
 * 有效 `EmployeeGrant`（active 且未过期），或是目标创建者。归属 / 授权校验全部在
 * service 内完成，`@WriteGuard(scope='ownership')` 只是声明 + 运行时证据强制，
 * 不替代 service 谓词。
 *
 * 不存在与无权访问同形 404（读面）；建目标时对员工无授权给 403。
 */
@ApiTags("Employee Goals")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("employee-goals")
export class EmployeeGoalController {
  constructor(private readonly svc: EmployeeGoalService) {}

  @Get("accessible-employees")
  @ApiOperation({ summary: "当前用户可访问的员工（目标选择器用）" })
  @ApiOkResponse({ type: GoalAccessibleEmployeeListDto })
  async accessibleEmployees(
    @CurrentUser() user: AuthUser,
  ): Promise<GoalAccessibleEmployeeListDto> {
    const data = await this.svc.listAccessibleEmployees(user);
    return { data };
  }

  @Get()
  @ApiOperation({ summary: "目标分页列表（按员工 / 状态过滤，SQL 分页）" })
  @ApiOkResponse({ type: GoalPageDto })
  async list(
    @Query() query: ListGoalsQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<GoalPageDto> {
    return this.svc.list(user, query);
  }

  @Post()
  @WriteGuard("employee-goal", { scope: "ownership" })
  @ApiOperation({ summary: "为指定员工创建目标" })
  @ApiCreatedResponse({ type: GoalViewDto })
  async create(
    @Body() dto: CreateGoalDto,
    @CurrentUser() user: AuthUser,
  ): Promise<GoalViewDto> {
    return this.svc.create(user, dto);
  }

  @Get(":id")
  @ApiOperation({ summary: "目标详情（含里程碑 + 收口建议提示）" })
  @ApiOkResponse({ type: GoalDetailDto })
  @ApiNotFoundResponse({
    description: "GOAL_NOT_FOUND（不存在 / 无权访问，同形）",
  })
  async detail(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<GoalDetailDto> {
    return this.svc.getDetail(user, id);
  }

  @Patch(":id")
  @WriteGuard("employee-goal", { scope: "ownership" })
  @ApiOperation({
    summary: "更新目标基本信息（标题 / 说明 / 优先级 / 截止 / 小结）",
  })
  @ApiOkResponse({ type: GoalDetailDto })
  async update(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateGoalDto,
    @CurrentUser() user: AuthUser,
  ): Promise<GoalDetailDto> {
    return this.svc.update(user, id, dto);
  }

  @Post(":id/transition")
  @WriteGuard("employee-goal", { scope: "ownership" })
  @HttpCode(200)
  @ApiOperation({
    summary:
      "状态流转（pause / resume / markWaitingUser / complete / cancel，CAS）",
  })
  @ApiOkResponse({ type: GoalDetailDto })
  async transition(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: TransitionGoalDto,
    @CurrentUser() user: AuthUser,
  ): Promise<GoalDetailDto> {
    return this.svc.transition(user, id, dto);
  }

  @Post(":id/milestones")
  @WriteGuard("employee-goal", { scope: "ownership" })
  @ApiOperation({ summary: "为目标新增里程碑" })
  @ApiCreatedResponse({ type: MilestoneViewDto })
  async addMilestone(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: AddMilestoneDto,
    @CurrentUser() user: AuthUser,
  ): Promise<MilestoneViewDto> {
    return this.svc.addMilestone(user, id, dto);
  }

  @Patch("milestones/:milestoneId")
  @WriteGuard("employee-goal", { scope: "ownership" })
  @ApiOperation({ summary: "更新里程碑（标题 / 状态 / 备注 / 截止 / 顺序）" })
  @ApiOkResponse({ type: MilestoneViewDto })
  async updateMilestone(
    @Param("milestoneId", ParseUuidShapePipe) milestoneId: string,
    @Body() dto: UpdateMilestoneDto,
    @CurrentUser() user: AuthUser,
  ): Promise<MilestoneViewDto> {
    return this.svc.updateMilestone(user, milestoneId, dto);
  }

  @Delete("milestones/:milestoneId")
  @WriteGuard("employee-goal", { scope: "ownership" })
  @HttpCode(204)
  @ApiOperation({ summary: "删除里程碑" })
  @ApiNotFoundResponse({ description: "GOAL_MILESTONE_NOT_FOUND" })
  async removeMilestone(
    @Param("milestoneId", ParseUuidShapePipe) milestoneId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<void> {
    await this.svc.removeMilestone(user, milestoneId);
  }

  @Post("milestones/:milestoneId/toggle")
  @WriteGuard("employee-goal", { scope: "ownership" })
  @HttpCode(200)
  @ApiOperation({ summary: "勾选 / 取消勾选里程碑（自动重算目标进度）" })
  @ApiOkResponse({ type: MilestoneViewDto })
  async toggleMilestone(
    @Param("milestoneId", ParseUuidShapePipe) milestoneId: string,
    @Body() dto: ToggleMilestoneDto,
    @CurrentUser() user: AuthUser,
  ): Promise<MilestoneViewDto> {
    return this.svc.toggleMilestone(user, milestoneId, dto);
  }
}
