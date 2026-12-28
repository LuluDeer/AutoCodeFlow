import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { ApprovalEscalationEngineService } from "./approval-escalation.service";
import {
  ApprovalEscalationRuleDto,
  ApprovalEscalationRuleListDto,
  CreateApprovalEscalationRuleDto,
  DeleteApprovalEscalationRuleResponseDto,
  ListApprovalEscalationRulesQueryDto,
  PendingApprovalSlaListDto,
  PendingSlaQueryDto,
  SimulateApprovalEscalationDto,
  SimulateApprovalEscalationResponseDto,
  UpdateApprovalEscalationRuleDto,
} from "./dto/approval-escalation.dto";

/**
 * 审批 SLA 分级升级与自动催办引擎控制器（`/api/approval-escalation`）。
 *
 * 鉴权与路由纪律：
 *  - 所有端点均声明显式方法级 `@Roles(...)`（绝不与 `@WriteGuard(...)` 叠加，
 *    满足 `write-guard-coverage.spec.ts` 与 `route-authz-matrix.spec.ts` 守卫要求）；
 *  - 静态路由（`rules`、`pending-sla`、`simulate`）严格声明在参数化 `:id` 路由之前。
 */
@ApiTags("Approval Escalation")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller("approval-escalation")
export class ApprovalEscalationController {
  constructor(private readonly escalation: ApprovalEscalationEngineService) {}

  // ─── Static Routes (strictly BEFORE parameterized :id routes) ────────────

  @Get("rules")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "查询审批 SLA 分级升级规则列表（按 priority ASC 排序）",
  })
  @ApiOkResponse({ type: ApprovalEscalationRuleListDto })
  listRules(
    @Query() query: ListApprovalEscalationRulesQueryDto,
  ): Promise<ApprovalEscalationRuleListDto> {
    return this.escalation.listRules(query);
  }

  @Get("pending-sla")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "查询当前待审批单的实时 SLA 态势（ok / warning / breached）",
    description:
      "基于参数化查询安全读取未过期 agent_approvals 待审批行（非 ADMIN 仅限本人发起或交接会话，支持真实项目过滤），匹配最高优先级启用升级规则并计算下一阶梯与剩余分钟数；底层表不可用时 fail-open 返回空列表。",
  })
  @ApiOkResponse({ type: PendingApprovalSlaListDto })
  getPendingSla(
    @Query() query: PendingSlaQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<PendingApprovalSlaListDto> {
    return this.escalation.getPendingSla(query, user);
  }

  @Post("simulate")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "干跑模拟审批升级路由与静默时段延后时间线",
    description:
      "无副作用地根据风险等级、工具名、项目作用域与模拟时刻匹配最高优先级启用规则，输出各级触发时间线与 quietHoursDeferred 标记。",
  })
  @ApiOkResponse({ type: SimulateApprovalEscalationResponseDto })
  @ApiBadRequestResponse({ description: "模拟入参校验失败" })
  simulate(
    @Body() dto: SimulateApprovalEscalationDto,
  ): Promise<SimulateApprovalEscalationResponseDto> {
    return this.escalation.simulate(dto);
  }

  @Post("rules")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "创建审批 SLA 分级升级规则并写审计日志（仅 ADMIN）",
  })
  @ApiCreatedResponse({ type: ApprovalEscalationRuleDto })
  @ApiBadRequestResponse({ description: "规则参数或阶梯升序校验失败" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  createRule(
    @Body() dto: CreateApprovalEscalationRuleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ApprovalEscalationRuleDto> {
    return this.escalation.createRule(dto, user);
  }

  // ─── Parameterized :id Routes ────────────────────────────────────────────

  @Patch("rules/:id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "更新审批 SLA 分级升级规则并写审计日志（仅 ADMIN）",
  })
  @ApiParam({ name: "id", description: "规则 UUID" })
  @ApiOkResponse({ type: ApprovalEscalationRuleDto })
  @ApiBadRequestResponse({ description: "规则参数或阶梯升序校验失败" })
  @ApiNotFoundResponse({ description: "升级规则不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  updateRule(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateApprovalEscalationRuleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ApprovalEscalationRuleDto> {
    return this.escalation.updateRule(id, dto, user);
  }

  @Delete("rules/:id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "删除审批 SLA 分级升级规则并写审计日志（仅 ADMIN）",
  })
  @ApiParam({ name: "id", description: "规则 UUID" })
  @ApiOkResponse({ type: DeleteApprovalEscalationRuleResponseDto })
  @ApiNotFoundResponse({ description: "升级规则不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  deleteRule(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<DeleteApprovalEscalationRuleResponseDto> {
    return this.escalation.deleteRule(id, user);
  }
}
