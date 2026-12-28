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
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from "class-validator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { UserRole } from "../users/entities/user.entity";
import { AiOpsService } from "./ai-ops.service";
import { AiQuotaService } from "./ai-quota.service";
import { AiKeyPoolService } from "./ai-key-pool.service";
import {
  AI_KEY_STATUSES,
  type AiKeyStatus,
} from "./entities/ai-provider-key-state.entity";
import type { ProviderBudgetHealthState } from "./ai-provider-budget.service";
import { ResetKeysDto, SaveKeysDto, SaveQuotaRuleDto } from "./dto/ai-ops.dto";

/** PATCH /ai/ops/keys/:providerId/:fingerprint：编辑单把 Key 权重/备注/禁用态或重置耗尽态。 */
export class UpdateKeyStateDto {
  @ApiPropertyOptional({
    description: "加权池调度权重（1..100 的整数）",
    minimum: 1,
    maximum: 100,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  weight?: number;

  @ApiPropertyOptional({
    description: "单把 Key 备注标签（null 或空串表示清空）",
    maxLength: 64,
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(64)
  label?: string | null;

  @ApiPropertyOptional({
    description: "是否人工禁用该 Key（true=disabled，false=恢复为 ok）",
  })
  @IsOptional()
  @IsBoolean()
  disabled?: boolean;

  @ApiPropertyOptional({
    description: "是否手动重置耗尽 / 冷却态为 ok（清空冷却与连续失败计数）",
  })
  @IsOptional()
  @IsBoolean()
  resetStatus?: boolean;

  @ApiPropertyOptional({
    enum: ["ok", "disabled"],
    description: "可选直接指定目标管理态（ok 恢复/重置，disabled 禁用）",
  })
  @IsOptional()
  @IsIn(["ok", "disabled"])
  status?: "ok" | "disabled";
}

/** 单把 Key 状态视图 DTO（Swagger 响应模型）。 */
export class AiKeyViewResponseDto {
  @ApiProperty() fingerprint: string;
  @ApiProperty() maskedPreview: string;
  @ApiProperty() inPool: boolean;
  @ApiProperty() inCooldown: boolean;
  @ApiPropertyOptional({ nullable: true }) cooldownUntil: string | null;
  @ApiProperty() consecutiveFailures: number;
  @ApiProperty() totalCalls: number;
  @ApiProperty() totalFailures: number;
  @ApiPropertyOptional({ nullable: true }) lastSuccessAt: string | null;
  @ApiPropertyOptional({ nullable: true }) lastFailureAt: string | null;
  @ApiProperty({ enum: AI_KEY_STATUSES }) status: AiKeyStatus;
  @ApiProperty() weight: number;
  @ApiPropertyOptional({ nullable: true }) label: string | null;
  @ApiPropertyOptional({ nullable: true }) lastErrorKind: string | null;
  @ApiPropertyOptional({ nullable: true }) cooldownReason: string | null;
}

/** DELETE /ai/ops/model-cooldowns 可选请求体（亦支持同名 query 参数）。 */
export class ClearModelCooldownDto {
  @ApiPropertyOptional({ description: "限定清除的 Provider ID", maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  providerId?: string;

  @ApiPropertyOptional({ description: "限定清除的模型名", maxLength: 128 })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  model?: string;

  @ApiPropertyOptional({ description: "限定清除的 Key 指纹", maxLength: 16 })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  keyFingerprint?: string;
}

/** 模型级隔离冷却响应条目 DTO。 */
export class ModelCooldownViewResponseDto {
  @ApiProperty() providerId: string;
  @ApiProperty() model: string;
  @ApiPropertyOptional({ nullable: true }) keyFingerprint: string | null;
  @ApiProperty() cooldownUntil: string;
  @ApiProperty() remainingMs: number;
  @ApiProperty() reason: string;
  @ApiProperty() refusalCount: number;
  @ApiProperty() updatedAt: string;
}

/** DELETE /ai/ops/model-cooldowns 响应体 DTO。 */
export class ClearModelCooldownResponseDto {
  @ApiProperty({ description: "本次清除的冷却条目数" })
  cleared: number;

  @ApiProperty({
    type: [ModelCooldownViewResponseDto],
    description: "清除后仍生效的模型级冷却列表",
  })
  remaining: ModelCooldownViewResponseDto[];
}

/** 单条 Provider 级窗口预算规则 DTO。 */
export class ProviderBudgetRuleDto {
  @ApiProperty({
    description: "Provider ID（小写字母数字与 ._-）",
    maxLength: 64,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  providerId: string;

  @ApiPropertyOptional({
    description: "日花费上限（USD，>0，null 表示不限）",
    nullable: true,
    minimum: 0.000001,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0.000001)
  dailyBudgetUsd?: number | null;

  @ApiPropertyOptional({
    description: "月花费上限（USD，>0，null 表示不限）",
    nullable: true,
    minimum: 0.000001,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0.000001)
  monthlyBudgetUsd?: number | null;

  @ApiPropertyOptional({
    description: "是否启用预算出池（默认 true）",
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: "告警阈值百分比（1..100，默认 80）",
    default: 80,
    minimum: 1,
    maximum: 100,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(1)
  @Max(100)
  warnThresholdPercent?: number;

  @ApiPropertyOptional({ description: "备注", nullable: true, maxLength: 200 })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(200)
  note?: string | null;
}

/** PUT /ai/ops/provider-budgets 请求体 DTO。 */
export class SaveProviderBudgetsDto {
  @ApiProperty({
    type: [ProviderBudgetRuleDto],
    description: "Provider 级日/月预算上限规则列表（整体覆盖）",
  })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ProviderBudgetRuleDto)
  budgets: ProviderBudgetRuleDto[];
}

/** Provider 级预算实时状态响应 DTO。 */
export class ProviderBudgetStatusResponseDto {
  @ApiProperty() providerId: string;
  @ApiProperty() enabled: boolean;
  @ApiPropertyOptional({ nullable: true }) dailyBudgetUsd: number | null;
  @ApiPropertyOptional({ nullable: true }) monthlyBudgetUsd: number | null;
  @ApiProperty() warnThresholdPercent: number;
  @ApiPropertyOptional({ nullable: true }) note: string | null;
  @ApiProperty() dailySpendUsd: number;
  @ApiProperty() monthlySpendUsd: number;
  @ApiProperty() dailySpendMicroUsd: string;
  @ApiProperty() monthlySpendMicroUsd: string;
  @ApiProperty() dailyTokens: number;
  @ApiProperty() monthlyTokens: number;
  @ApiProperty() dailyCalls: number;
  @ApiProperty() monthlyCalls: number;
  @ApiProperty() unpricedMonthlyCalls: number;
  @ApiPropertyOptional({ nullable: true }) dailyUtilizationPercent:
    number | null;
  @ApiPropertyOptional({ nullable: true }) monthlyUtilizationPercent:
    number | null;
  @ApiProperty() overDailyBudget: boolean;
  @ApiProperty() overMonthlyBudget: boolean;
  @ApiProperty() overBudget: boolean;
  @ApiProperty({ enum: ["ok", "warning", "exceeded", "unlimited"] })
  status: ProviderBudgetHealthState;
  @ApiProperty() dayWindowStart: string;
  @ApiProperty() monthWindowStart: string;
  @ApiProperty() evaluatedAt: string;
}

/**
 * W3-2：AI Ops 管理面（配额闸 / 台账 / 多 Key 池 / 健康看板）。
 *
 * 与 `ai/fallbacks` 同姿态：ADMIN-only，`@UseGuards(JwtAuthGuard)` + 方法级
 * `@Roles(ADMIN)`（全局 RolesGuard 读取）。
 */
@ApiTags("AI Ops")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("ai/ops")
export class AiOpsController {
  constructor(
    private readonly ops: AiOpsService,
    private readonly quota: AiQuotaService,
    private readonly keyPool: AiKeyPoolService,
  ) {}

  // ── 看板 ─────────────────────────────────────────────────────────────

  @Get("health-dashboard")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "Provider 健康 + Key 池 + 近窗口用量聚合看板" })
  @ApiQuery({
    name: "windowHours",
    required: false,
    type: String,
    description: "统计窗口小时数（缺省 1）",
  })
  async dashboard(@Query("windowHours") windowHours?: string) {
    const hours = Number(windowHours);
    return this.ops.dashboard(Number.isFinite(hours) && hours > 0 ? hours : 1);
  }

  @Post("health-probe")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "对启用的 provider 做有界并发连通性探测并回写健康状态",
  })
  async probe() {
    return this.ops.probe();
  }

  // ── 配额规则 ─────────────────────────────────────────────────────────

  @Get("quota-rules")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "配额规则 + 当前周期已用量 / 剩余量" })
  async listRules() {
    return this.quota.ruleUsageView();
  }

  @Post("quota-rules")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: "新建配额规则" })
  async createRule(@Body() dto: SaveQuotaRuleDto) {
    return this.quota.createRule(dto);
  }

  @Put("quota-rules/:id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "更新配额规则" })
  async updateRule(@Param("id") id: string, @Body() dto: SaveQuotaRuleDto) {
    return this.quota.updateRule(id, dto);
  }

  @Delete("quota-rules/:id")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "删除配额规则" })
  async deleteRule(@Param("id") id: string): Promise<void> {
    await this.quota.deleteRule(id);
  }

  @Get("quota-ledger")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "最近消耗台账记录（可按 provider 过滤）" })
  @ApiQuery({
    name: "limit",
    required: false,
    type: String,
    description: "返回条数上限",
  })
  @ApiQuery({
    name: "providerId",
    required: false,
    type: String,
    description: "按 AI 提供方标识过滤",
  })
  async ledger(
    @Query("limit") limit?: string,
    @Query("providerId") providerId?: string,
  ) {
    const n = Number(limit);
    return this.quota.recentLedger(
      Number.isFinite(n) && n > 0 ? n : 50,
      providerId || null,
    );
  }

  // ── 多 Key 池 ─────────────────────────────────────────────────────────

  @Get("providers/:id/keys")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "查看 provider Key 池（指纹 / 掩码 / 冷却状态，不含明文）",
  })
  async listKeys(@Param("id") providerId: string) {
    return this.keyPool.listKeyViews(providerId);
  }

  @Put("providers/:id/keys")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "整体替换 provider 多 Key 池（加密落库）" })
  async saveKeys(@Param("id") providerId: string, @Body() dto: SaveKeysDto) {
    await this.keyPool.saveKeys(providerId, dto.keys);
    return this.keyPool.listKeyViews(providerId);
  }

  @Delete("providers/:id/keys/:fingerprint")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "删除指定指纹的 Key" })
  async removeKey(
    @Param("id") providerId: string,
    @Param("fingerprint") fingerprint: string,
  ): Promise<void> {
    await this.keyPool.removeKey(providerId, fingerprint);
  }

  @Post("providers/:id/keys/reset")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "重置 Key 冷却（缺省 provider 全部 Key）" })
  async resetKeys(@Param("id") providerId: string, @Body() dto: ResetKeysDto) {
    await this.keyPool.resetCooldown(providerId, dto.fingerprint);
    return this.keyPool.listKeyViews(providerId);
  }

  @Patch("keys/:providerId/:fingerprint")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "更新单把 Key 权重、备注、启用状态或手动重置耗尽/冷却态",
  })
  @ApiParam({ name: "providerId", description: "AI Provider ID" })
  @ApiParam({ name: "fingerprint", description: "Key 16 位 hex 指纹" })
  @ApiOkResponse({ type: AiKeyViewResponseDto })
  async updateKeyState(
    @Param("providerId") providerId: string,
    @Param("fingerprint") fingerprint: string,
    @Body() dto: UpdateKeyStateDto,
  ) {
    return this.keyPool.updateKeyState(providerId, fingerprint, dto);
  }

  // ── 模型级隔离冷却 ────────────────────────────────────────────────────

  @Get("model-cooldowns")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "查看当前生效的模型级隔离冷却列表" })
  @ApiQuery({
    name: "providerId",
    required: false,
    type: String,
    description: "按 Provider ID 过滤",
  })
  @ApiQuery({
    name: "model",
    required: false,
    type: String,
    description: "按模型名过滤",
  })
  @ApiOkResponse({ type: [ModelCooldownViewResponseDto] })
  async listModelCooldowns(
    @Query("providerId") providerId?: string,
    @Query("model") model?: string,
  ) {
    return this.ops.listModelCooldowns({ providerId, model });
  }

  @Delete("model-cooldowns")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "一键解除指定（或全部）模型级隔离冷却" })
  @ApiQuery({
    name: "providerId",
    required: false,
    type: String,
    description: "限定清除的 Provider ID",
  })
  @ApiQuery({
    name: "model",
    required: false,
    type: String,
    description: "限定清除的模型名",
  })
  @ApiQuery({
    name: "keyFingerprint",
    required: false,
    type: String,
    description: "限定清除的 Key 指纹",
  })
  @ApiOkResponse({ type: ClearModelCooldownResponseDto })
  async clearModelCooldowns(
    @Query("providerId") queryProviderId?: string,
    @Query("model") queryModel?: string,
    @Query("keyFingerprint") queryKeyFp?: string,
    @Body() dto?: ClearModelCooldownDto,
  ) {
    return this.ops.clearModelCooldown({
      providerId: dto?.providerId ?? queryProviderId,
      model: dto?.model ?? queryModel,
      keyFingerprint: dto?.keyFingerprint ?? queryKeyFp,
    });
  }

  // ── Provider 级窗口预算出池 ───────────────────────────────────────────

  @Get("provider-budgets")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "查看 Provider 级日/月预算上限与当前消耗状态" })
  @ApiQuery({
    name: "providerId",
    required: false,
    type: String,
    description: "按 Provider ID 过滤",
  })
  @ApiOkResponse({ type: [ProviderBudgetStatusResponseDto] })
  async listProviderBudgets(@Query("providerId") providerId?: string) {
    return this.ops.listProviderBudgets(providerId);
  }

  @Put("provider-budgets")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "更新 Provider 级日/月预算上限配置" })
  @ApiOkResponse({ type: [ProviderBudgetStatusResponseDto] })
  async saveProviderBudgets(@Body() dto: SaveProviderBudgetsDto) {
    return this.ops.saveProviderBudgets(dto.budgets);
  }
}
