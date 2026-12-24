import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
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
import { UserRole } from "../users/entities/user.entity";
import { LlmGatewayAliasService } from "./llm-gateway-alias.service";
import { LlmGatewayPolicyService } from "./llm-gateway-policy.service";
import { LlmGatewayRoutingService } from "./llm-gateway-routing.service";
import { validateCapabilityKey } from "./llm-gateway-routing.service";
import { LlmGatewayError } from "./llm-gateway.errors";
import {
  aliasMapResponseSchema,
  capabilitiesResponseSchema,
  LogPageDto,
  PolicyViewDto,
  SaveAliasesDto,
  SaveCapabilitiesDto,
  SavePolicyDto,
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
