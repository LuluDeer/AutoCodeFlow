import { Body, Controller, Get, Param, Post, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { AgentPlanService } from "./agent-plan.service";
import {
  ActivePlanResponseDto,
  ApproveCardDto,
  EnterPlanDto,
  ExitPlanResultResponseDto,
  PlanCardResponseDto,
} from "./dto/agent-plan.dto";

/**
 * W4-5：Plan 模式会话内切换 + 计划卡审批授权范围绑定 HTTP 面。
 *
 * 路由前缀 `/api/agent-plan`（全局前缀 `api`）。全部端点 JWT 会话；方法级
 * 放行 USER，归属校验在 service 内按会话 `createdBy` 收口（非本人与不存在
 * 同形 404，见 `agent-session-ownership`）。API Key 机器主体不开放。
 */
@ApiTags("AgentPlan")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent-plan")
export class AgentPlanController {
  constructor(private readonly plan: AgentPlanService) {}

  @Post("sessions/:sessionId/enter")
  @ApiOperation({
    summary: "进入计划模式并创建计划卡",
    description:
      "校验会话归属后读取原模式，生成或接收草稿步骤 / 提案授权范围，落为待批准计划卡；会话切到计划身份。已有活跃卡时幂等返回。",
  })
  @ApiParam({ name: "sessionId", description: "会话 ID", format: "uuid" })
  @ApiCreatedResponse({ type: PlanCardResponseDto })
  async enter(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: EnterPlanDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plan.enterPlanMode(sessionId, user, dto);
  }

  @Post("sessions/:sessionId/exit")
  @ApiOperation({
    summary: "退出计划模式并恢复原会话模式",
    description:
      "活跃卡转 exited，会话恢复进入前的原模式，contextJson 中的授权快照一并清除；退出后旧授权立即失效。",
  })
  @ApiParam({ name: "sessionId", description: "会话 ID", format: "uuid" })
  @ApiCreatedResponse({ type: ExitPlanResultResponseDto })
  async exit(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plan.exitPlanMode(sessionId, user);
  }

  @Get("sessions/:sessionId/active")
  @ApiOperation({
    summary: "查询会话当前活跃计划卡与授权快照摘要",
  })
  @ApiParam({ name: "sessionId", description: "会话 ID", format: "uuid" })
  @ApiOkResponse({ type: ActivePlanResponseDto })
  async active(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plan.getActive(sessionId, user);
  }

  @Get("cards/:id")
  @ApiOperation({ summary: "查看计划卡详情" })
  @ApiParam({ name: "id", description: "计划卡 ID", format: "uuid" })
  @ApiOkResponse({ type: PlanCardResponseDto })
  async getCard(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plan.getCard(id, user);
  }

  @Post("cards/:id/approve")
  @ApiOperation({
    summary: "批准计划卡并绑定授权范围",
    description:
      "提交当前卡摘要指纹做 TOCTOU 比对；批准范围须为提案子集（只能收紧）。CAS 抢占成功后授权快照写入会话 contextJson。",
  })
  @ApiParam({ name: "id", description: "计划卡 ID", format: "uuid" })
  @ApiCreatedResponse({ type: PlanCardResponseDto })
  async approve(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: ApproveCardDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plan.approveCard(id, user, dto);
  }

  @Post("cards/:id/reject")
  @ApiOperation({ summary: "驳回计划卡（proposed → rejected）" })
  @ApiParam({ name: "id", description: "计划卡 ID", format: "uuid" })
  @ApiCreatedResponse({ type: PlanCardResponseDto })
  async reject(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.plan.rejectCard(id, user);
  }
}
