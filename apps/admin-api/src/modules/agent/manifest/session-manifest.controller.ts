import { Controller, Get, Param, Query, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { SessionManifestService } from "./session-manifest.service";
import {
  SessionHookTracesQueryDto,
  SessionHookTracesResponseDto,
  SessionManifestResponseDto,
} from "./session-manifest.types";

/**
 * 会话有效能力清单与 Hook 执行追踪只读控制器（零迁移、零密钥暴露）。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - `GET /api/agent/sessions/:sessionId/manifest`
 *  - `GET /api/agent/sessions/:sessionId/manifest/hook-traces`
 *
 * 鉴权说明：
 *  - 严格只读控制器，使用 `@UseGuards(JwtAuthGuard)` 与 `@Roles(UserRole.ADMIN, UserRole.USER)`，
 *    不声明 `@WriteGuard`（全局 `RolesGuard` 负责角色校验）；
 *  - 服务层对目标会话强制执行 `assertAgentSessionAccess(..., { mode: "read" })` 归属拦截；
 *  - 非 ADMIN 调用者严格剥离 Hook 原始命令与 Webhook URL，永不返回凭据值。
 */
@ApiTags("Agent Session Manifest")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/sessions/:sessionId/manifest")
export class SessionManifestController {
  constructor(private readonly manifestService: SessionManifestService) {}

  @Get()
  @ApiOperation({
    summary:
      "查询会话有效能力、沙箱隔离诚实度与 Hook 聚合清单（严格只读、零密钥）",
    description:
      "汇总会话元信息、观测到的工具调用面、持久化审批票据、有效沙箱隔离诚实度、Hook 执行聚合以及凭据绑定计数；可选未迁移表按 fail-open 降级。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: SessionManifestResponseDto,
    description: "会话有效能力与沙箱清单快照",
  })
  @ApiNotFoundResponse({
    description: "目标会话不存在或当前用户无只读访问权",
  })
  getManifest(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<SessionManifestResponseDto> {
    return this.manifestService.getManifest(sessionId, user ?? null);
  }

  @Get("hook-traces")
  @ApiOperation({
    summary:
      "查询会话生命周期 Hook 执行追踪明细（非 ADMIN 自动脱敏剥离处理器）",
    description:
      "按时间倒序返回目标会话的 Hook 执行追踪；非 ADMIN 调用者严格剥离命令行与 Webhook URL 处理器，仅 ADMIN 可查看脱敏后的处理器摘要。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: SessionHookTracesResponseDto,
    description: "会话 Hook 执行追踪列表",
  })
  @ApiBadRequestResponse({
    description: "查询参数 limit 非法（必须为 1..100 的整数）",
  })
  @ApiNotFoundResponse({
    description: "目标会话不存在或当前用户无只读访问权",
  })
  getHookTraces(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Query() query: SessionHookTracesQueryDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<SessionHookTracesResponseDto> {
    return this.manifestService.getHookTraces(
      sessionId,
      user ?? null,
      query?.limit,
    );
  }
}
