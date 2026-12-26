import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { UserRole } from "../users/entities/user.entity";
import { AiFallbackService } from "./ai-fallback.service";
import {
  AiFallbackAdminViewWithMetaDto,
  AiFallbackPolicyViewDto,
  GetFallbackPolicyQueryDto,
  SaveAiFallbackWithMetaDto,
  SaveFallbackPolicyDto,
  SimulateFallbackDto,
  SimulateFallbackResultDto,
} from "./ai-fallback-policy.dto";

/**
 * R40-S12 + W44-5：用途级 Provider 备选链、冷却状态与降级编排策略管理。
 *
 * 与 `PUT /ai/routes` 同姿态：读面回显备选拓扑与策略，写面可改出站降级目标与
 * 预算终态——全部 ADMIN-only，方法级 `@Roles(ADMIN)`（由全局 RolesGuard 强制，
 * 满足全路由鉴权与写面覆盖约束；按仓库规范不与 `@WriteGuard` 冗余共存）。
 */
@ApiTags("AI Config")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("ai/fallbacks")
export class AiFallbackController {
  constructor(private readonly fallbackService: AiFallbackService) {}

  @Get()
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "获取各用途备选链 + 各 provider 当前冷却状态" })
  @ApiOkResponse({ type: AiFallbackAdminViewWithMetaDto })
  async list(): Promise<AiFallbackAdminViewWithMetaDto> {
    return this.fallbackService.listAdminView();
  }

  @Put()
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "保存某用途的有序备选 provider 链（支持档位/成本/能力元数据；空数组 = 清空）",
  })
  @ApiOkResponse({ type: AiFallbackAdminViewWithMetaDto })
  async save(
    @Body() dto: SaveAiFallbackWithMetaDto,
  ): Promise<AiFallbackAdminViewWithMetaDto> {
    await this.fallbackService.saveFallbacks(dto.purpose, dto.fallbacks);
    return this.fallbackService.listAdminView();
  }

  @Get("policy")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "读取用途级模型降级编排策略（按 purpose 或全用途）",
  })
  @ApiOkResponse({ type: AiFallbackPolicyViewDto })
  async getPolicy(
    @Query() query: GetFallbackPolicyQueryDto,
  ): Promise<AiFallbackPolicyViewDto> {
    return this.fallbackService.listPolicies(query.purpose);
  }

  @Put("policy")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "保存某用途的模型降级编排策略（档位 / 成本 / 能力与预算终态）",
  })
  @ApiOkResponse({ type: AiFallbackPolicyViewDto })
  async savePolicy(
    @Body() dto: SaveFallbackPolicyDto,
  ): Promise<AiFallbackPolicyViewDto> {
    await this.fallbackService.savePolicy(dto.purpose, {
      strategy: dto.strategy,
      maxRetries: dto.maxRetries,
      maxChainLatencyMs: dto.maxChainLatencyMs,
      onExhausted: dto.onExhausted,
      primaryTier: dto.primaryTier,
      primaryCapabilities: dto.primaryCapabilities,
    });
    return this.fallbackService.listPolicies(dto.purpose);
  }

  @Post("simulate")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Dry-run 模拟某用途的模型降级编排顺序、被剔除原因与预算终态预测（不落库、不调用上游）",
  })
  @ApiOkResponse({ type: SimulateFallbackResultDto })
  async simulate(
    @Body() dto: SimulateFallbackDto,
  ): Promise<SimulateFallbackResultDto> {
    return this.fallbackService.simulate({
      purpose: dto.purpose,
      requiredCapabilities: dto.requiredCapabilities,
      unavailableProviders: dto.unavailableProviders,
      ignoreLiveCooldown: dto.ignoreLiveCooldown,
      primaryProvider: dto.primaryProvider,
      primaryModel: dto.primaryModel,
      primaryTier: dto.primaryTier,
      policyOverride: dto.policyOverride,
      fallbacksOverride: dto.fallbacksOverride,
      simulatedAttemptLatencyMs: dto.simulatedAttemptLatencyMs,
    });
  }
}
