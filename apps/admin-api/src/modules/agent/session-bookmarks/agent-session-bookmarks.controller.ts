import {
  Body,
  Controller,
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
  ApiBadRequestResponse,
  ApiBearerAuth,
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
import { AgentSessionBookmarksService } from "./agent-session-bookmarks.service";
import {
  BatchTagSessionBookmarksDto,
  BatchTagSessionBookmarksResultDto,
  ListSessionBookmarksQueryDto,
  SessionBookmarkListDto,
  UpsertSessionBookmarkDto,
  UpsertSessionBookmarkResponseDto,
} from "./dto/session-bookmark.dto";

/**
 * FEAT-SESSION-PINS-BOOKMARKS：工作台会话置顶 / 星标 / 自定义标签 HTTP 面。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - `GET  /api/agent/session-bookmarks`
 *  - `PUT  /api/agent/sessions/:sessionId/bookmark`
 *  - `POST /api/agent/session-bookmarks/batch-tag`
 *
 * 鉴权与隔离：
 *  - 全部端点仅使用 `@UseGuards(JwtAuthGuard)`，不与 `@Roles` 共存；
 *  - 写面端点声明 `@WriteGuard("agent_session", { scope: "ownership" })`，服务层强制校验
 *    目标会话可读/归属并写入 `recordOwnershipAssertion("agent_session", "write")` 证据；
 *  - 所有书签行严格按当前登录用户 `user_id` 隔离，无权访问或不存在会话一律同形 404。
 */
@ApiTags("Agent Session Bookmarks")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent")
export class AgentSessionBookmarksController {
  constructor(private readonly bookmarks: AgentSessionBookmarksService) {}

  @Get("session-bookmarks")
  @ApiOperation({
    summary: "列出当前用户的会话置顶 / 星标 / 自定义标签记录及聚合标签计数",
    description:
      "支持按 pinned、starred、tag 过滤返回 items；tagCounts 基于当前用户全部可读会话书签聚合返回。",
  })
  @ApiOkResponse({ type: SessionBookmarkListDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListSessionBookmarksQueryDto,
  ): Promise<SessionBookmarkListDto> {
    return this.bookmarks.list(user, query);
  }

  @Put("sessions/:sessionId/bookmark")
  @WriteGuard("agent_session", { scope: "ownership" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "幂等更新当前用户对指定会话的置顶 / 星标 / 标签 / 色标 / 短备注",
    description:
      "自动维护 pinnedAt；合并后若 pinned=false && starred=false 且 tags/color/note 均为空则自动清理空行。",
  })
  @ApiParam({ name: "sessionId", description: "目标 Agent 会话 ID（UUID）" })
  @ApiOkResponse({ type: UpsertSessionBookmarkResponseDto })
  @ApiBadRequestResponse({
    description: "参数非法（标签超 10 个、单标签超 32 字符、色标或备注不合法）",
  })
  @ApiNotFoundResponse({ description: "目标会话不存在或当前用户无权访问" })
  upsert(
    @CurrentUser() user: AuthUser,
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: UpsertSessionBookmarkDto,
  ): Promise<UpsertSessionBookmarkResponseDto> {
    return this.bookmarks.upsert(user, sessionId, dto);
  }

  @Post("session-bookmarks/batch-tag")
  @WriteGuard("agent_session", { scope: "ownership" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "批量为最多 50 个会话追加或移除自定义标签",
    description:
      "在单个数据库事务内逐条校验会话归属与标签上限（单会话最多 10 个），任一条失败整批回滚；移除标签后为空且未置顶/未星标的记录自动清理。",
  })
  @ApiOkResponse({ type: BatchTagSessionBookmarksResultDto })
  @ApiBadRequestResponse({
    description:
      "会话数超 50、标签参数非法、未提供增删标签或合并后超 10 个标签",
  })
  @ApiNotFoundResponse({ description: "任一目标会话不存在或当前用户无权访问" })
  batchTag(
    @CurrentUser() user: AuthUser,
    @Body() dto: BatchTagSessionBookmarksDto,
  ): Promise<BatchTagSessionBookmarksResultDto> {
    return this.bookmarks.batchTag(user, dto);
  }
}
