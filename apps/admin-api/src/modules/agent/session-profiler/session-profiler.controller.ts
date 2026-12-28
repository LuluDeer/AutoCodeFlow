import { Controller, Get, Param, UseGuards } from "@nestjs/common";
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
import {
  SessionProfileExportResponseDto,
  SessionProfileResponseDto,
} from "./dto/session-profiler.dto";
import { SessionProfilerService } from "./session-profiler.service";

/**
 * 会话执行火焰图与工具瓶颈剖析器只读控制器（零迁移、零密钥、严格归属拦截）。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - `GET /api/agent/session-profiler/:sessionId/export`
 *  - `GET /api/agent/session-profiler/:sessionId`
 *
 * 鉴权说明：
 *  - 严格只读控制器：仅使用 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN, UserRole.USER)`，
 *    不混用 `@WriteGuard`；
 *  - 服务层强制通过 `assertAgentSessionAccess(viewer ?? null, session, { mode: "read" })` 执行 fail-closed 归属拦截；
 *  - 所有工具错误与标题均经 `sanitizeSecrets` 脱敏，火焰图 Span 永不包含原始提示词或凭据。
 */
@ApiTags("Agent Session Profiler")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/session-profiler")
export class SessionProfilerController {
  constructor(private readonly profilerService: SessionProfilerService) {}

  @Get(":sessionId/export")
  @ApiOperation({
    summary:
      "导出会话执行火焰图与工具瓶颈剖析报告（脱敏 Markdown + JSON 摘要 + SHA-256）",
    description:
      "生成确定性、已脱敏的 Markdown 性能剖析报告与结构化摘要（含 profileSha256 与 markdownSha256），可直接贴入故障/性能工单；非属主与不存在同形返回 404。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: SessionProfileExportResponseDto,
    description: "脱敏后的确定性 Markdown 剖析报告与摘要",
  })
  @ApiBadRequestResponse({
    description: "sessionId 非合法 UUID 形状（INVALID_VALUE_FORMAT）",
  })
  @ApiNotFoundResponse({
    description: "目标会话不存在或当前用户无只读访问权",
  })
  exportSessionProfile(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<SessionProfileExportResponseDto> {
    return this.profilerService.exportSessionProfile(sessionId, user ?? null);
  }

  @Get(":sessionId")
  @ApiOperation({
    summary:
      "获取会话执行火焰图、工具瓶颈榜、Token/缓存曲线与优化建议（只读、零迁移）",
    description:
      "按泳道（llm_turn / tool_call / approval_wait / retry_gap）构建有序火焰图，计算工具 P95 瓶颈排行、逐轮 Token 增长与 Prompt Cache 命中曲线以及确定性优化建议（含 PTC 批处理提示）；ai_usage_ledger 查询异常时 fail-open 降级。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: SessionProfileResponseDto,
    description: "完整会话执行火焰图与工具瓶颈剖析结果",
  })
  @ApiBadRequestResponse({
    description: "sessionId 非合法 UUID 形状（INVALID_VALUE_FORMAT）",
  })
  @ApiNotFoundResponse({
    description: "目标会话不存在或当前用户无只读访问权",
  })
  getSessionProfile(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<SessionProfileResponseDto> {
    return this.profilerService.getSessionProfile(sessionId, user ?? null);
  }
}
