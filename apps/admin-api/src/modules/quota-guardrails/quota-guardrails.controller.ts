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
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateQuotaBudgetDto,
  DeleteQuotaBudgetResponseDto,
  EvaluateQuotaGuardrailDto,
  EvaluateQuotaGuardrailResponseDto,
  ListQuotaBudgetsQueryDto,
  QuotaBudgetEnrichedViewDto,
  QuotaBudgetListResponseDto,
  UpdateQuotaBudgetDto,
} from "./dto/quota-guardrails.dto";
import { QuotaGuardrailsService } from "./quota-guardrails.service";

/**
 * 实时多作用域 AI 预算护栏与自动限流控制器 —— `/api/quota-guardrails`。
 *
 * 鉴权与路由规范：
 *  - 类级 `@UseGuards(JwtAuthGuard)`（配合全局 `RolesGuard`）+ 方法级显式 `@Roles(...)`；
 *  - 严禁与 `@WriteGuard` 共用；
 *  - 静态路由（`budgets`、`evaluate`）严格声明在 `:id` 参数路由之前。
 */
@ApiTags("AI 预算护栏")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("quota-guardrails")
export class QuotaGuardrailsController {
  constructor(private readonly guardrailsService: QuotaGuardrailsService) {}

  @Get("budgets")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "列出预算护栏配置并附加实时 ai_usage_ledger 消耗、使用率与周期末燃烧率预测",
  })
  @ApiOkResponse({ type: QuotaBudgetListResponseDto })
  listBudgets(
    @Query() query: ListQuotaBudgetsQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<QuotaBudgetListResponseDto> {
    return this.guardrailsService.listBudgets(query, user);
  }

  @Post("budgets")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "创建多作用域 AI 预算护栏规则（仅 ADMIN，写审计日志）",
  })
  @ApiCreatedResponse({ type: QuotaBudgetEnrichedViewDto })
  @ApiBadRequestResponse({ description: "预算护栏参数非法" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  createBudget(
    @Body() dto: CreateQuotaBudgetDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<QuotaBudgetEnrichedViewDto> {
    return this.guardrailsService.createBudget(dto, user);
  }

  @Post("evaluate")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "对拟发起请求执行跨作用域实时预算护栏预检，按最严优先序返回放行/告警/降级/审批/阻断决策",
  })
  @ApiOkResponse({ type: EvaluateQuotaGuardrailResponseDto })
  @ApiBadRequestResponse({ description: "预检请求参数非法" })
  @ApiForbiddenResponse({ description: "无权探测其他用户或无权限作用域的预算" })
  evaluate(
    @Body() dto: EvaluateQuotaGuardrailDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<EvaluateQuotaGuardrailResponseDto> {
    return this.guardrailsService.evaluateGuardrails(dto, user);
  }

  @Patch("budgets/:id")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "更新或启停 AI 预算护栏规则（仅 ADMIN，写审计日志）",
  })
  @ApiParam({ name: "id", description: "预算护栏规则 UUID" })
  @ApiOkResponse({ type: QuotaBudgetEnrichedViewDto })
  @ApiBadRequestResponse({ description: "更新参数非法" })
  @ApiNotFoundResponse({ description: "预算护栏规则不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  updateBudget(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateQuotaBudgetDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<QuotaBudgetEnrichedViewDto> {
    return this.guardrailsService.updateBudget(id, dto, user);
  }

  @Delete("budgets/:id")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "删除 AI 预算护栏规则（仅 ADMIN，写审计日志）",
  })
  @ApiParam({ name: "id", description: "预算护栏规则 UUID" })
  @ApiOkResponse({ type: DeleteQuotaBudgetResponseDto })
  @ApiNotFoundResponse({ description: "预算护栏规则不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  deleteBudget(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<DeleteQuotaBudgetResponseDto> {
    return this.guardrailsService.deleteBudget(id, user);
  }
}
