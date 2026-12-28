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

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { CredentialPoolService } from "./credential-pool.service";
import {
  CreatePoolKeyDto,
  DeletePoolKeyResponseDto,
  ListPoolKeysQueryDto,
  ListPoolKeysResponseDto,
  LlmPoolKeyViewDto,
  ResetPoolKeyCircuitResponseDto,
  SimulatePoolRouteDto,
  SimulatePoolRouteResponseDto,
  UpdatePoolKeyDto,
} from "./dto/credential-pool.dto";

/**
 * LLM Provider 凭据池与订阅配额路由管理面控制器 ——
 * `/api/admin/llm-gateway/credential-pool`。
 *
 * 鉴权与路由规范：
 *  - 全路由 ADMIN-only：类级 `@UseGuards(JwtAuthGuard)` + 方法级显式 `@Roles(UserRole.ADMIN)`；
 *  - 严禁与 `@WriteGuard` 共用；
 *  - 静态路由（`keys`、`simulate-route`）严格声明在 `:id` 参数路由之前；
 *  - 任何响应/错误均只含脱敏掩码（`keyMask`）与 16 位指纹（`keyFingerprint`），绝不返回原文或密文。
 */
@ApiTags("LLM 网关管理")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("admin/llm-gateway/credential-pool")
export class CredentialPoolController {
  constructor(private readonly poolService: CredentialPoolService) {}

  // ── 静态路由（必须声明在 :id 路由之前）─────────────────────────────────

  @Get("keys")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "列出所有 LLM 凭据池条目（仅掩码/指纹）、实时 RPM/TPM 利用率、熔断状态与 Provider 汇总",
  })
  @ApiOkResponse({ type: ListPoolKeysResponseDto })
  @ApiForbiddenResponse({ description: "仅管理员可访问 LLM 网关凭据池" })
  listKeys(
    @Query() query: ListPoolKeysQueryDto,
  ): Promise<ListPoolKeysResponseDto> {
    return this.poolService.listKeys(query);
  }

  @Post("keys")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      "新增 LLM Provider 池化凭据（AES-256-GCM 加密落库，仅返回掩码与指纹）",
  })
  @ApiCreatedResponse({ type: LlmPoolKeyViewDto })
  @ApiBadRequestResponse({ description: "凭据参数或 Base URL 校验失败" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  createKey(
    @Body() dto: CreatePoolKeyDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<LlmPoolKeyViewDto> {
    return this.poolService.createKey(dto, user);
  }

  @Post("simulate-route")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "干跑路由模拟器：预览选定 Key、KV-Cache 亲和命中、备选切换链及跳过原因（不产生副作用）",
  })
  @ApiOkResponse({ type: SimulatePoolRouteResponseDto })
  @ApiBadRequestResponse({ description: "模拟参数非法" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  simulateRoute(
    @Body() dto: SimulatePoolRouteDto,
  ): Promise<SimulatePoolRouteResponseDto> {
    return this.poolService.simulateRoute(dto);
  }

  // ── 参数路由（:id）───────────────────────────────────────────────────────

  @Patch("keys/:id")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "更新池化凭据配额/权重/优先级/启停状态或在线轮换 API Key（写审计日志）",
  })
  @ApiParam({ name: "id", description: "凭据池条目 UUID" })
  @ApiOkResponse({ type: LlmPoolKeyViewDto })
  @ApiBadRequestResponse({ description: "更新参数非法或误传脱敏占位掩码" })
  @ApiNotFoundResponse({ description: "凭据池条目不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  updateKey(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdatePoolKeyDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<LlmPoolKeyViewDto> {
    return this.poolService.updateKey(id, dto, user);
  }

  @Delete("keys/:id")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "删除池化凭据并清理其内存配额滑窗（写审计日志）",
  })
  @ApiParam({ name: "id", description: "凭据池条目 UUID" })
  @ApiOkResponse({ type: DeletePoolKeyResponseDto })
  @ApiNotFoundResponse({ description: "凭据池条目不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  deleteKey(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<DeletePoolKeyResponseDto> {
    return this.poolService.deleteKey(id, user);
  }

  @Post("keys/:id/reset-circuit")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "人工闭合熔断器、清除冷却时间与连续失败计数（写审计日志）",
  })
  @ApiParam({ name: "id", description: "凭据池条目 UUID" })
  @ApiOkResponse({ type: ResetPoolKeyCircuitResponseDto })
  @ApiNotFoundResponse({ description: "凭据池条目不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  resetCircuit(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<ResetPoolKeyCircuitResponseDto> {
    return this.poolService.resetCircuit(id, user);
  }
}
