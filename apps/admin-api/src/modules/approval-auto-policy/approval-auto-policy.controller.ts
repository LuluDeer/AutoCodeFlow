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
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { ApprovalAutoPolicyService } from "./approval-auto-policy.service";
import {
  ApprovalAutoPolicyRuleListDto,
  ApprovalAutoPolicyRuleViewDto,
  AtomicPermissionPresetListDto,
  CreateApprovalAutoPolicyRuleDto,
  DeleteApprovalAutoPolicyRuleResponseDto,
  ListApprovalAutoPolicyRulesQueryDto,
  SimulateApprovalAutoPolicyDto,
  SimulateApprovalAutoPolicyResponseDto,
  UpdateApprovalAutoPolicyRuleDto,
} from "./dto/approval-auto-policy.dto";

/**
 * 条件式审批自动放行策略引擎控制器（`/api/approval-auto-policy`）。
 *
 * 鉴权与路由纪律：
 *  - 所有端点均声明显式方法级 `@Roles(...)`，绝不叠加 `@WriteGuard(...)`；
 *  - 静态路由（`GET presets`、`GET rules`、`POST rules`）严格声明在所有 `:id` 路由之前。
 */
@ApiTags("Approval Auto Policy")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("approval-auto-policy")
export class ApprovalAutoPolicyController {
  constructor(private readonly service: ApprovalAutoPolicyService) {}

  // ─── Static Routes (strictly BEFORE parameterized :id routes) ────────────

  @Get("presets")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "获取 3 个规范化原子权限预设（read-only / workspace-standard / elevated-change）",
    description:
      "返回沙箱隔离模式、审批强度与会话签名授权资格的原子耦合预设清单。",
  })
  @ApiOkResponse({ type: AtomicPermissionPresetListDto })
  listPresets(): AtomicPermissionPresetListDto {
    return this.service.getPresets();
  }

  @Get("rules")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "查询条件式审批自动策略规则列表（按 priority ASC 排序）",
  })
  @ApiOkResponse({ type: ApprovalAutoPolicyRuleListDto })
  listRules(
    @Query() query: ListApprovalAutoPolicyRulesQueryDto,
  ): Promise<ApprovalAutoPolicyRuleListDto> {
    return this.service.listRules(query);
  }

  @Post("rules")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "创建条件式审批自动策略规则并写审计日志（仅 ADMIN，安全缺省 enabled=false）",
    description:
      "硬安全不变量：action=auto_approve 严禁设置 maxRiskLevel 为 high 或 critical（否则返回 400）。",
  })
  @ApiCreatedResponse({ type: ApprovalAutoPolicyRuleViewDto })
  @ApiBadRequestResponse({
    description: "参数非法或违反高危不可自动放行硬安全不变量",
  })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  createRule(
    @Body() dto: CreateApprovalAutoPolicyRuleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ApprovalAutoPolicyRuleViewDto> {
    return this.service.createRule(dto, user);
  }

  // ─── Parameterized :id Routes ────────────────────────────────────────────

  @Patch("rules/:id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "更新条件式审批自动策略规则并写审计日志（仅 ADMIN）",
  })
  @ApiParam({ name: "id", format: "uuid", description: "策略规则 UUID" })
  @ApiOkResponse({ type: ApprovalAutoPolicyRuleViewDto })
  @ApiBadRequestResponse({
    description: "参数非法或违反高危不可自动放行硬安全不变量",
  })
  @ApiNotFoundResponse({ description: "APPROVAL_AUTO_POLICY_RULE_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  updateRule(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateApprovalAutoPolicyRuleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ApprovalAutoPolicyRuleViewDto> {
    return this.service.updateRule(id, dto, user);
  }

  @Delete("rules/:id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "删除条件式审批自动策略规则并写审计日志（仅 ADMIN）",
  })
  @ApiParam({ name: "id", format: "uuid", description: "策略规则 UUID" })
  @ApiOkResponse({ type: DeleteApprovalAutoPolicyRuleResponseDto })
  @ApiNotFoundResponse({ description: "APPROVAL_AUTO_POLICY_RULE_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  deleteRule(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<DeleteApprovalAutoPolicyRuleResponseDto> {
    return this.service.deleteRule(id, user);
  }

  @Post("rules/:id/simulate")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "历史审批回放模拟（无副作用预览规则影响半径，仅 ADMIN）",
    description:
      "回放过去 windowDays（1..30，默认 14）天内的 agent_approvals 历史记录，返回命中数、将自动放行数、被高危安全墙阻断数及命中样本；底层表不可用时 fail-open 返回空统计。",
  })
  @ApiParam({ name: "id", format: "uuid", description: "策略规则 UUID" })
  @ApiOkResponse({ type: SimulateApprovalAutoPolicyResponseDto })
  @ApiBadRequestResponse({ description: "windowDays 参数超出 1..30 范围" })
  @ApiNotFoundResponse({ description: "APPROVAL_AUTO_POLICY_RULE_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  simulateRule(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: SimulateApprovalAutoPolicyDto = {},
  ): Promise<SimulateApprovalAutoPolicyResponseDto> {
    return this.service.simulateRule(id, dto);
  }

  @Post("rules/:id/reset-breaker")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "手动重置已熔断的自动审批策略规则并写审计日志（仅 ADMIN）",
  })
  @ApiParam({ name: "id", format: "uuid", description: "策略规则 UUID" })
  @ApiOkResponse({ type: ApprovalAutoPolicyRuleViewDto })
  @ApiNotFoundResponse({ description: "APPROVAL_AUTO_POLICY_RULE_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  resetBreaker(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<ApprovalAutoPolicyRuleViewDto> {
    return this.service.resetBreaker(id, user);
  }
}
