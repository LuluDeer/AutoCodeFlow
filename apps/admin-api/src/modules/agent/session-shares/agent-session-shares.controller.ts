import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiGoneResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { AgentSessionSharesService } from "./agent-session-shares.service";
import {
  AgentSessionShareListResponseDto,
  CreateAgentSessionShareDto,
  CreateAgentSessionShareResponseDto,
  RevokeAgentSessionShareResponseDto,
  SharedAgentSessionReadResponseDto,
} from "./dto/session-share.dto";

/**
 * FEAT-SESSION-SHARE：企业级 Agent 会话只读脱敏快照分享控制器。
 *
 * 权限与合规纪律：
 *  - 全端点挂载 `@UseGuards(JwtAuthGuard)`，不开放无鉴权公网面；
 *  - 不挂 class 级 `@Roles(...)`，确保与 `@WriteGuard` 永不共存；
 *  - 写端点（创建 / 吊销）统一声明 `@WriteGuard("agent_session", { scope: "ownership" })`，
 *    由服务层校验属主或 ADMIN 并落 `recordOwnershipAssertion("agent_session", "write")` 证据。
 */
@ApiTags("Agent Session Shares")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent")
export class AgentSessionSharesController {
  constructor(private readonly shares: AgentSessionSharesService) {}

  @Post("sessions/:sessionId/shares")
  @WriteGuard("agent_session", { scope: "ownership" })
  @ApiOperation({
    summary: "创建会话只读脱敏快照分享链接（明文 shareToken 仅此一次返回）",
    description:
      "校验当前用户为会话属主或 ADMIN；抓取步骤、工具摘要与交付物经 RuntimeSecretScrubber 彻底脱敏后冻结为不可变快照并计算 SHA-256 摘要；生成高熵 acfsh_ 访问码，库内仅存 SHA-256 哈希与前 12 位展示前缀。",
  })
  @ApiParam({
    name: "sessionId",
    description: "源 Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiCreatedResponse({
    type: CreateAgentSessionShareResponseDto,
    description: "分享快照创建成功（明文 shareToken 仅返回一次）",
  })
  @ApiBadRequestResponse({
    description: "参数校验失败（如 expiresInHours 超出 1–720 范围）",
  })
  @ApiNotFoundResponse({
    description: "目标会话不存在或当前用户无权分享（AGENT_SESSION_NOT_FOUND）",
  })
  create(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: CreateAgentSessionShareDto,
    @CurrentUser() user: AuthUser,
  ): Promise<CreateAgentSessionShareResponseDto> {
    return this.shares.createShare(sessionId, dto ?? {}, user);
  }

  @Get("sessions/:sessionId/shares")
  @ApiOperation({
    summary: "列出指定会话的全部快照分享链接元数据",
    description:
      "返回该会话所有分享链接的生命周期状态（active/expired/revoked）、浏览次数、过期时间与展示前缀；不含 snapshotJson 全文与分享码哈希。",
  })
  @ApiParam({
    name: "sessionId",
    description: "源 Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: AgentSessionShareListResponseDto,
    description: "该会话的分享链接元数据列表（按创建时间倒序）",
  })
  @ApiNotFoundResponse({
    description: "目标会话不存在或当前用户无权访问（AGENT_SESSION_NOT_FOUND）",
  })
  list(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<AgentSessionShareListResponseDto> {
    return this.shares.listBySession(sessionId, user);
  }

  @Delete("sessions/shares/:shareId")
  @WriteGuard("agent_session", { scope: "ownership" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "立即吊销会话快照分享链接",
    description:
      "仅分享创建人、源会话属主或 ADMIN 可吊销；条件写 `revoked_at = NOW()`（已吊销幂等返回），吊销后读链接立即返回 410。",
  })
  @ApiParam({
    name: "shareId",
    description: "分享记录编号（UUID）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: RevokeAgentSessionShareResponseDto,
    description: "分享链接已吊销（支持幂等重入）",
  })
  @ApiForbiddenResponse({
    description: "非属主且非 ADMIN 无权吊销（AGENT_SESSION_SHARE_FORBIDDEN）",
  })
  @ApiNotFoundResponse({
    description: "分享记录不存在（AGENT_SESSION_SHARE_NOT_FOUND）",
  })
  revoke(
    @Param("shareId", ParseUuidShapePipe) shareId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<RevokeAgentSessionShareResponseDto> {
    return this.shares.revokeShare(shareId, user);
  }

  @Get("shared-sessions/:token")
  @Header("Cache-Control", "no-store")
  @ApiOperation({
    summary: "按分享访问码读取只读脱敏会话快照（需登录态）",
    description:
      "校验高熵访问码 SHA-256 存在、未吊销、未过期；条件原子递增 view_count 与 last_viewed_at，重算规范化快照 SHA-256 返回 integrityVerified。",
  })
  @ApiParam({
    name: "token",
    description: "分享访问码（acfsh_ 前缀，创建响应一次性返回）",
  })
  @ApiOkResponse({
    type: SharedAgentSessionReadResponseDto,
    description: "只读脱敏会话快照及完整性校验结果",
  })
  @ApiNotFoundResponse({
    description: "分享访问码不存在或格式无效（AGENT_SESSION_SHARE_NOT_FOUND）",
  })
  @ApiGoneResponse({
    description:
      "分享链接已吊销或已过期（AGENT_SESSION_SHARE_REVOKED / AGENT_SESSION_SHARE_EXPIRED）",
  })
  readShared(
    @Param("token") token: string,
    @CurrentUser() user: AuthUser,
  ): Promise<SharedAgentSessionReadResponseDto> {
    return this.shares.readByToken(token, user);
  }
}
