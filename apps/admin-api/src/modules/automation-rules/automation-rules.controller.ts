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
import { AutomationRulesService } from "./automation-rules.service";
import {
  AutomationEventRuleViewDto,
  AutomationRuleDetailViewDto,
  AutomationRuleListResponseDto,
  CreateAutomationRuleDto,
  DeleteAutomationRuleResponseDto,
  GetAutomationRuleDetailQueryDto,
  ListAutomationRulesQueryDto,
  SimulateAutomationRuleDto,
  SimulateAutomationRuleResponseDto,
  UpdateAutomationRuleDto,
} from "./dto/automation-rules.dto";

/**
 * 声明式事件规则自动化与告警风暴抑制引擎控制器（`/api/automation-rules`）。
 *
 * 鉴权与路由纪律：
 *  - 所有端点均挂显式方法级 `@Roles(...)`，绝不叠加 `@WriteGuard`（满足
 *    `route-authz-matrix.spec.ts` 与 `write-guard-coverage.spec.ts` 守卫要求）；
 *  - 静态路由（`GET /`、`POST /`、`POST /simulate`）严格声明在参数化 `:id` 路由之前。
 */
@ApiTags("Automation Rules")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("automation-rules")
export class AutomationRulesController {
  constructor(private readonly automationRules: AutomationRulesService) {}

  // ─── Static Routes (strictly BEFORE parameterized :id routes) ────────────

  @Get()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "列出声明式自动化事件规则列表",
    description:
      "支持按 projectId、eventSource、actionKind、enabled 与关键字过滤分页；非 ADMIN 仅可见全局规则、所属项目规则及本人创建规则。",
  })
  @ApiOkResponse({ type: AutomationRuleListResponseDto })
  @ApiForbiddenResponse({ description: "无权访问目标项目的自动化规则" })
  listRules(
    @Query() query: ListAutomationRulesQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AutomationRuleListResponseDto> {
    return this.automationRules.listRules(query, user);
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "创建声明式自动化事件规则（ADMIN）",
    description:
      "安全默认 enabled=false；严格校验 Glob 模式、结构化条件谓词（最多 12 条，防原型污染）与动作配置，并写入 automation_rule.create 审计日志。",
  })
  @ApiCreatedResponse({ type: AutomationEventRuleViewDto })
  @ApiBadRequestResponse({ description: "规则模式、条件谓词或动作配置不合法" })
  @ApiForbiddenResponse({ description: "仅管理员可创建自动化规则" })
  createRule(
    @Body() dto: CreateAutomationRuleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AutomationEventRuleViewDto> {
    return this.automationRules.createRule(dto, user);
  }

  @Post("simulate")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "零写入模拟测试事件规则与告警风暴抑制轨迹",
    description:
      "对全部可见规则或指定 ruleId 执行纯内存试运行（不落库、不递增计数、不派发真实动作），返回逐条件 pass/fail 诊断轨迹与冷却/小时上限/SHA-256 去重抑制裁决。",
  })
  @ApiOkResponse({ type: SimulateAutomationRuleResponseDto })
  @ApiBadRequestResponse({ description: "样本事件参数或模拟历史时间戳不合法" })
  @ApiForbiddenResponse({ description: "无权访问目标项目或规则" })
  @ApiNotFoundResponse({ description: "指定的 ruleId 不存在" })
  simulate(
    @Body() dto: SimulateAutomationRuleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SimulateAutomationRuleResponseDto> {
    return this.automationRules.simulate(dto, user);
  }

  // ─── Parameterized :id Routes ────────────────────────────────────────────

  @Get(":id")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "获取单条自动化规则详情及近期评估流水",
    description: "返回规则配置、防风暴计数与最近评估记录（按时间倒序）。",
  })
  @ApiParam({ name: "id", description: "自动化规则 UUID" })
  @ApiOkResponse({ type: AutomationRuleDetailViewDto })
  @ApiForbiddenResponse({ description: "无权访问该项目的自动化规则" })
  @ApiNotFoundResponse({ description: "自动化规则不存在" })
  getRuleDetail(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: GetAutomationRuleDetailQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AutomationRuleDetailViewDto> {
    return this.automationRules.getRuleDetail(id, query, user);
  }

  @Patch(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "更新或启停自动化事件规则（ADMIN）",
    description:
      "支持局部更新匹配模式、条件谓词、动作配置、防风暴阈值与启停开关，并写入 automation_rule.update 审计日志。",
  })
  @ApiParam({ name: "id", description: "自动化规则 UUID" })
  @ApiOkResponse({ type: AutomationEventRuleViewDto })
  @ApiBadRequestResponse({ description: "更新参数不合法" })
  @ApiForbiddenResponse({ description: "仅管理员可修改自动化规则" })
  @ApiNotFoundResponse({ description: "自动化规则不存在" })
  updateRule(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateAutomationRuleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AutomationEventRuleViewDto> {
    return this.automationRules.updateRule(id, dto, user);
  }

  @Delete(":id")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "删除自动化事件规则并级联清理评估历史（ADMIN）",
    description:
      "删除规则并通过外键 ON DELETE CASCADE 清理关联评估流水，同时写入 automation_rule.delete 审计日志。",
  })
  @ApiParam({ name: "id", description: "自动化规则 UUID" })
  @ApiOkResponse({ type: DeleteAutomationRuleResponseDto })
  @ApiForbiddenResponse({ description: "仅管理员可删除自动化规则" })
  @ApiNotFoundResponse({ description: "自动化规则不存在" })
  deleteRule(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<DeleteAutomationRuleResponseDto> {
    return this.automationRules.deleteRule(id, user);
  }
}
