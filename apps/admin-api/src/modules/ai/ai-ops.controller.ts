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
  ApiOperation,
  ApiTags,
  ApiQuery,
} from "@nestjs/swagger";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { UserRole } from "../users/entities/user.entity";
import { AiOpsService } from "./ai-ops.service";
import { AiQuotaService } from "./ai-quota.service";
import { AiKeyPoolService } from "./ai-key-pool.service";
import { ResetKeysDto, SaveKeysDto, SaveQuotaRuleDto } from "./dto/ai-ops.dto";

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
}
