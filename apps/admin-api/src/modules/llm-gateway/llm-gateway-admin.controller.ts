import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { LlmGatewayAliasService } from "./llm-gateway-alias.service";
import { LlmGatewayBudgetService } from "./llm-gateway-budget.service";
import { LlmGatewayPolicyService } from "./llm-gateway-policy.service";
import { LlmGatewayRoutingService } from "./llm-gateway-routing.service";
import { LlmGatewayRoutingVariantsService } from "./llm-gateway-routing-variants.service";
import { LlmGatewayPlanService } from "./llm-gateway-plan.service";
import { validateCapabilityKey } from "./llm-gateway-routing.service";
import { LlmGatewayError } from "./llm-gateway.errors";
import {
  DryRunRequestDto,
  DryRunResponseDto,
  routingStrategiesResponseSchema,
  SaveRoutingStrategiesDto,
} from "./dto/llm-gateway-plan.dto";
import {
  aliasMapResponseSchema,
  capabilitiesResponseSchema,
  LogPageDto,
  LLM_BUDGET_PERIODS,
  ModelPriceViewDto,
  PolicyViewDto,
  RoutingStatRowDto,
  RoutingVariantGroupDto,
  SaveAliasesDto,
  SaveCapabilitiesDto,
  SavePolicyDto,
  SaveRoutingVariantsDto,
  SpendSummaryRowDto,
  UpsertModelPriceDto,
  type LlmBudgetPeriod,
} from "./dto/llm-gateway.dto";

/**
 * W4-1：网关管理面（ADMIN-only）。
 *
 * 别名映射、Key 模型白名单 / 速率策略、调用台账查询；与 `ai/ops` 同姿态：
 * `@UseGuards(JwtAuthGuard)` + 方法级 `@Roles(ADMIN)`。
 */
@ApiTags("LLM 网关管理")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("ai/llm-gateway")
export class LlmGatewayAdminController {
  constructor(
    private readonly aliases: LlmGatewayAliasService,
    private readonly policies: LlmGatewayPolicyService,
    private readonly routing: LlmGatewayRoutingService,
    private readonly budget: LlmGatewayBudgetService,
    private readonly routingVariants: LlmGatewayRoutingVariantsService,
    private readonly plan: LlmGatewayPlanService,
  ) {}

  // ── 别名映射 ──────────────────────────────────────────────────────────

  @Get("aliases")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "读取稳定模型别名映射" })
  @ApiOkResponse({
    schema: aliasMapResponseSchema,
    description: "稳定别名映射表",
  })
  async listAliases() {
    return this.aliases.getAliasesView();
  }

  @Put("aliases")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "整体保存稳定模型别名映射（含环检测与目标校验）" })
  @ApiOkResponse({
    schema: aliasMapResponseSchema,
    description: "已保存的别名映射表",
  })
  async saveAliases(@Body() dto: SaveAliasesDto) {
    return this.aliases.saveAliases(dto.aliases);
  }

  // ── 模型能力元数据 ───────────────────────────────────────────────────────

  @Get("capabilities")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "读取模型能力元数据（上下文窗口 / 视觉支持）" })
  @ApiOkResponse({ schema: capabilitiesResponseSchema })
  async listCapabilities() {
    return this.routing.readCapabilities();
  }

  @Put("capabilities")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "整体保存模型能力元数据表" })
  @ApiOkResponse({ schema: capabilitiesResponseSchema })
  async saveCapabilities(@Body() dto: SaveCapabilitiesDto) {
    for (const key of Object.keys(dto.capabilities ?? {})) {
      validateCapabilityKey(key);
    }
    return this.routing.saveCapabilities(dto.capabilities);
  }

  // ── Key 策略 ──────────────────────────────────────────────────────────

  @Get("policies")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "列出各 API Key 的网关策略" })
  @ApiOkResponse({ type: [PolicyViewDto] })
  async listPolicies() {
    return this.policies.listPolicies();
  }

  @Put("policies/:apiKeyId")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "保存指定 API Key 的模型白名单 / 速率策略" })
  @ApiOkResponse({ type: PolicyViewDto })
  async upsertPolicy(
    @Param("apiKeyId") apiKeyId: string,
    @Body() dto: SavePolicyDto,
  ) {
    const id = this.parseKeyId(apiKeyId);
    return this.policies.upsertPolicy(id, {
      allowedModels: dto.allowedModels ?? null,
      requestsPerMinute: dto.requestsPerMinute ?? null,
      maxConcurrentRequests: dto.maxConcurrentRequests ?? null,
      enabled: dto.enabled ?? true,
      spendCapPeriod: dto.spendCapPeriod ?? null,
      spendCapMicroUsd: dto.spendCapMicroUsd ?? null,
    });
  }

  @Delete("policies/:apiKeyId")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "删除指定 API Key 的网关策略（回落默认放行）" })
  @ApiNoContentResponse({
    description: "策略已删除（或本就不存在）",
  })
  async deletePolicy(@Param("apiKeyId") apiKeyId: string) {
    const id = this.parseKeyId(apiKeyId);
    await this.policies.deletePolicy(id);
  }

  // ── 调用台账 ──────────────────────────────────────────────────────────

  @Get("logs")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "分页查询网关调用台账（可按状态过滤）" })
  @ApiOkResponse({ type: LogPageDto })
  @ApiQuery({
    name: "page",
    required: false,
    type: String,
    description: "页码（缺省 1）",
  })
  @ApiQuery({
    name: "limit",
    required: false,
    type: String,
    description: "每页条数（缺省 20，上限 200）",
  })
  @ApiQuery({
    name: "status",
    required: false,
    type: String,
    description: "状态过滤：ok / error / denied / rate_limited",
  })
  async listLogs(
    @Query("page") page?: string,
    @Query("limit") limit?: string,
    @Query("status") status?: string,
  ) {
    const pageNum = Number(page);
    const limitNum = Number(limit);
    return this.policies.recentLogs(
      Number.isFinite(pageNum) && pageNum > 0 ? pageNum : 1,
      Number.isFinite(limitNum) && limitNum > 0 ? limitNum : 20,
      status || null,
    );
  }

  // ── 模型单价与窗口花费 ────────────────────────────────────────────────────

  @Get("prices")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "列出模型单价表（微美元 / 1k token）" })
  @ApiOkResponse({ type: [ModelPriceViewDto] })
  async listPrices() {
    return this.budget.listPrices();
  }

  @Post("prices")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "新增或更新指定提供方的模型单价并留审计" })
  @ApiOkResponse({ type: ModelPriceViewDto })
  async upsertPrice(@Body() dto: UpsertModelPriceDto) {
    return this.budget.upsertPrice(dto);
  }

  @Get("spend")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "按 API Key 汇总窗口花费与调用次数" })
  @ApiOkResponse({ type: [SpendSummaryRowDto] })
  @ApiQuery({
    name: "period",
    required: false,
    enum: [...LLM_BUDGET_PERIODS],
    description: "窗口覆盖：day / month / total；缺省按该 Key 预算周期",
  })
  async getSpend(@Query("period") period?: string) {
    const override =
      period && (LLM_BUDGET_PERIODS as readonly string[]).includes(period)
        ? (period as LlmBudgetPeriod)
        : null;
    return this.budget.getSpendSummary(override);
  }

  // ── 模型路由 A/B 变体 ──────────────────────────────────────────────────

  @Get("routing-variants/:alias")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "读取指定别名的路由变体组（权重 / 启用位）" })
  @ApiOkResponse({ type: RoutingVariantGroupDto })
  async getRoutingVariants(
    @Param("alias") alias: string,
    @CurrentUser() user?: AuthUser,
  ) {
    this.assertRoutingAdmin(user);
    return this.routingVariants.getVariants(alias);
  }

  @Put("routing-variants/:alias")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "整组替换指定别名的路由变体（权重和 ≤ 100，非法 400）",
  })
  @ApiOkResponse({ type: RoutingVariantGroupDto })
  async saveRoutingVariants(
    @Param("alias") alias: string,
    @Body() dto: SaveRoutingVariantsDto,
    @CurrentUser() user?: AuthUser,
  ) {
    this.assertRoutingAdmin(user);
    return this.routingVariants.replaceVariants(alias, dto.variants, {
      userId: user?.id,
      username: user?.username,
    });
  }

  @Get("routing-stats")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "按变体聚合路由调用数与错误率" })
  @ApiOkResponse({ type: [RoutingStatRowDto] })
  @ApiQuery({
    name: "alias",
    required: false,
    type: String,
    description: "按别名过滤；缺省聚合全部变体",
  })
  async getRoutingStats(
    @Query("alias") alias?: string,
    @CurrentUser() user?: AuthUser,
  ) {
    this.assertRoutingAdmin(user);
    return this.routingVariants.getStats(alias ?? null);
  }

  // ── W46-2：智能路由策略与零消耗 Dry-Run 模拟器 ────────────────────────────

  @Get("routing-strategies")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "读取各别名的智能选路策略（weighted / cheapest / fastest / context_fit）",
  })
  @ApiOkResponse({
    schema: routingStrategiesResponseSchema,
    description: "别名到选路策略的映射表",
  })
  async getRoutingStrategies() {
    return this.routingVariants.getRoutingStrategies();
  }

  @Put("routing-strategies")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "保存各别名的智能选路策略（weighted / cheapest / fastest / context_fit）",
  })
  @ApiOkResponse({
    schema: routingStrategiesResponseSchema,
    description: "已保存的别名选路策略映射表",
  })
  async saveRoutingStrategies(
    @Body() dto: SaveRoutingStrategiesDto,
    @CurrentUser() user?: AuthUser,
  ) {
    return this.routingVariants.saveRoutingStrategies(dto.strategies, {
      userId: user?.id,
      username: user?.username,
    });
  }

  @Post("dry-run")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "零消耗 Dry-Run 模拟路由策略、能力筛选、白名单与预算预检（不发上游、不落库、不扣限流）",
  })
  @ApiOkResponse({
    type: DryRunResponseDto,
    description: "结构化决策轨迹与候选评估结果",
  })
  async dryRun(@Body() dto: DryRunRequestDto) {
    return this.plan.simulateDryRun(dto);
  }

  private assertRoutingAdmin(user?: AuthUser): void {
    if (user?.role !== UserRole.ADMIN) {
      throw new LlmGatewayError("MODEL_ROUTING_FORBIDDEN", {
        detail: "仅 ADMIN 可管理模型路由变体",
      });
    }
  }

  private parseKeyId(raw: string): number {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
        detail: "apiKeyId 必须是正整数",
      });
    }
    return id;
  }
}
