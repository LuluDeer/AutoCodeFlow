import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import {
  CreateSessionWorkspaceItemDto,
  DeleteSessionWorkspaceItemResponseDto,
  DiffSessionWorkspaceItemQueryDto,
  ListSessionWorkspaceItemsQueryDto,
  PinSessionWorkspaceItemDto,
  PromoteSessionWorkspaceItemDto,
  ReorderSessionWorkspaceItemsDto,
  RestoreSessionWorkspaceItemDto,
  SessionWorkspaceDiffResponseDto,
  SessionWorkspaceItemDetailDto,
  SessionWorkspaceItemListResponseDto,
  SessionWorkspacePromoteResponseDto,
  UpdateSessionWorkspaceItemDto,
} from "./dto/session-workspace.dto";
import { SessionWorkspaceService } from "./session-workspace.service";

/**
 * 工作台实时会话画布与置顶产物 HTTP 面。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - `GET    /api/agent/sessions/:sessionId/workspace-items`
 *  - `POST   /api/agent/sessions/:sessionId/workspace-items`
 *  - `PATCH  /api/agent/sessions/:sessionId/workspace-items/reorder`
 *  - `GET    /api/agent/sessions/:sessionId/workspace-items/:itemId/diff`
 *  - `PATCH  /api/agent/sessions/:sessionId/workspace-items/:itemId/pin`
 *  - `POST   /api/agent/sessions/:sessionId/workspace-items/:itemId/restore/:version`
 *  - `POST   /api/agent/sessions/:sessionId/workspace-items/:itemId/promote`
 *  - `GET    /api/agent/sessions/:sessionId/workspace-items/:itemId`
 *  - `PATCH  /api/agent/sessions/:sessionId/workspace-items/:itemId`
 *  - `DELETE /api/agent/sessions/:sessionId/workspace-items/:itemId`
 *
 * 鉴权与路由纪律：
 *  - 类级仅挂 `@UseGuards(JwtAuthGuard)`，不与 `@Roles` 共存；
 *  - 全部写端点声明 `@WriteGuard("session_workspace", { scope: "ownership" })`，
 *    服务层执行严格会话归属校验并落 `recordOwnershipAssertion("session_workspace", "write")` 证据；
 *  - 静态路由（`reorder`）注册于 `:itemId` 参数路由之前。
 */
@ApiTags("Session Workspace Canvas")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent/sessions/:sessionId/workspace-items")
export class SessionWorkspaceController {
  constructor(private readonly workspace: SessionWorkspaceService) {}

  @Get()
  @ApiOperation({
    summary:
      "列出会话画布产物列表（置顶优先，支持按类型/置顶/标签/关键词过滤）",
  })
  @ApiParam({
    name: "sessionId",
    format: "uuid",
    description: "目标 Agent 会话 ID",
  })
  @ApiOkResponse({ type: SessionWorkspaceItemListResponseDto })
  @ApiNotFoundResponse({ description: "目标会话不存在或当前用户无权访问" })
  list(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Query() query: ListSessionWorkspaceItemsQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionWorkspaceItemListResponseDto> {
    return this.workspace.list(sessionId, query, user);
  }

  @Post()
  @WriteGuard("session_workspace", { scope: "ownership" })
  @ApiOperation({
    summary: "在会话画布中创建新产物（初始 v1，并落首条不可变版本快照）",
  })
  @ApiParam({
    name: "sessionId",
    format: "uuid",
    description: "目标 Agent 会话 ID",
  })
  @ApiCreatedResponse({ type: SessionWorkspaceItemDetailDto })
  @ApiBadRequestResponse({ description: "产物参数或内容格式非法" })
  @ApiConflictResponse({ description: "单会话画布产物数量已达上限" })
  @ApiNotFoundResponse({ description: "目标会话不存在或当前用户无权操作" })
  create(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: CreateSessionWorkspaceItemDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionWorkspaceItemDetailDto> {
    return this.workspace.create(sessionId, dto, user);
  }

  @Patch("reorder")
  @WriteGuard("session_workspace", { scope: "ownership" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "按拖拽后的 UUID 列表批量重排会话画布产物顺序（不递增正文版本）",
  })
  @ApiParam({
    name: "sessionId",
    format: "uuid",
    description: "目标 Agent 会话 ID",
  })
  @ApiOkResponse({ type: SessionWorkspaceItemListResponseDto })
  @ApiBadRequestResponse({ description: "排序列表为空或含重复 ID" })
  @ApiNotFoundResponse({ description: "会话或任一目标产物不存在 / 无权操作" })
  reorder(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: ReorderSessionWorkspaceItemsDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionWorkspaceItemListResponseDto> {
    return this.workspace.reorder(sessionId, dto, user);
  }

  @Get(":itemId/diff")
  @ApiOperation({
    summary:
      "计算画布产物任意两个历史修订版本之间的行级 Unified Diff 统计与 Hunk",
  })
  @ApiParam({
    name: "sessionId",
    format: "uuid",
    description: "目标 Agent 会话 ID",
  })
  @ApiParam({ name: "itemId", format: "uuid", description: "画布产物 ID" })
  @ApiOkResponse({ type: SessionWorkspaceDiffResponseDto })
  @ApiNotFoundResponse({ description: "会话、产物或指定修订版本不存在" })
  diff(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Param("itemId", ParseUuidShapePipe) itemId: string,
    @Query() query: DiffSessionWorkspaceItemQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionWorkspaceDiffResponseDto> {
    return this.workspace.diff(sessionId, itemId, query, user);
  }

  @Patch(":itemId/pin")
  @WriteGuard("session_workspace", { scope: "ownership" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "置顶 / 取消置顶或调整单个画布产物的排序权重（不递增正文版本）",
  })
  @ApiParam({
    name: "sessionId",
    format: "uuid",
    description: "目标 Agent 会话 ID",
  })
  @ApiParam({ name: "itemId", format: "uuid", description: "画布产物 ID" })
  @ApiOkResponse({ type: SessionWorkspaceItemDetailDto })
  @ApiBadRequestResponse({ description: "未提供 pinned 或 pinOrder" })
  @ApiNotFoundResponse({ description: "会话或产物不存在 / 无权操作" })
  pin(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Param("itemId", ParseUuidShapePipe) itemId: string,
    @Body() dto: PinSessionWorkspaceItemDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionWorkspaceItemDetailDto> {
    return this.workspace.pin(sessionId, itemId, dto, user);
  }

  @Post(":itemId/restore/:version")
  @WriteGuard("session_workspace", { scope: "ownership" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "恢复画布产物至指定历史版本（生成新版本快照，不覆写既有历史）",
  })
  @ApiParam({
    name: "sessionId",
    format: "uuid",
    description: "目标 Agent 会话 ID",
  })
  @ApiParam({ name: "itemId", format: "uuid", description: "画布产物 ID" })
  @ApiParam({
    name: "version",
    type: Number,
    description: "目标历史版本号（正整数）",
  })
  @ApiOkResponse({ type: SessionWorkspaceItemDetailDto })
  @ApiNotFoundResponse({ description: "会话、产物或目标版本号不存在" })
  restore(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Param("itemId", ParseUuidShapePipe) itemId: string,
    @Param("version", ParseIntPipe) version: number,
    @Body() dto: RestoreSessionWorkspaceItemDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionWorkspaceItemDetailDto> {
    return this.workspace.restore(sessionId, itemId, version, dto ?? {}, user);
  }

  @Post(":itemId/promote")
  @WriteGuard("session_workspace", { scope: "ownership" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "将画布产物一键沉淀为企业资产（直接落库知识库文档，或生成含血缘的 SOP / 任务草稿预填载荷）",
  })
  @ApiParam({
    name: "sessionId",
    format: "uuid",
    description: "目标 Agent 会话 ID",
  })
  @ApiParam({ name: "itemId", format: "uuid", description: "画布产物 ID" })
  @ApiOkResponse({ type: SessionWorkspacePromoteResponseDto })
  @ApiBadRequestResponse({ description: "沉淀目标或目标参数非法" })
  @ApiNotFoundResponse({ description: "会话或产物不存在 / 无权操作" })
  promote(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Param("itemId", ParseUuidShapePipe) itemId: string,
    @Body() dto: PromoteSessionWorkspaceItemDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionWorkspacePromoteResponseDto> {
    return this.workspace.promote(sessionId, itemId, dto, user);
  }

  @Get(":itemId")
  @ApiOperation({
    summary: "获取单个会话画布产物详情（包含不可变修订历史与沉淀血缘）",
  })
  @ApiParam({
    name: "sessionId",
    format: "uuid",
    description: "目标 Agent 会话 ID",
  })
  @ApiParam({ name: "itemId", format: "uuid", description: "画布产物 ID" })
  @ApiOkResponse({ type: SessionWorkspaceItemDetailDto })
  @ApiNotFoundResponse({ description: "会话或产物不存在 / 无权访问" })
  getOne(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Param("itemId", ParseUuidShapePipe) itemId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionWorkspaceItemDetailDto> {
    return this.workspace.getOne(sessionId, itemId, user);
  }

  @Patch(":itemId")
  @WriteGuard("session_workspace", { scope: "ownership" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "更新会话画布产物（版本号递增并追加不可变快照，历史窗口上限 20 版）",
  })
  @ApiParam({
    name: "sessionId",
    format: "uuid",
    description: "目标 Agent 会话 ID",
  })
  @ApiParam({ name: "itemId", format: "uuid", description: "画布产物 ID" })
  @ApiOkResponse({ type: SessionWorkspaceItemDetailDto })
  @ApiBadRequestResponse({ description: "更新参数非法" })
  @ApiConflictResponse({ description: "乐观锁 expectedVersion 冲突" })
  @ApiNotFoundResponse({ description: "会话或产物不存在 / 无权操作" })
  update(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Param("itemId", ParseUuidShapePipe) itemId: string,
    @Body() dto: UpdateSessionWorkspaceItemDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionWorkspaceItemDetailDto> {
    return this.workspace.update(sessionId, itemId, dto, user);
  }

  @Delete(":itemId")
  @WriteGuard("session_workspace", { scope: "ownership" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "删除单个会话画布产物" })
  @ApiParam({
    name: "sessionId",
    format: "uuid",
    description: "目标 Agent 会话 ID",
  })
  @ApiParam({ name: "itemId", format: "uuid", description: "画布产物 ID" })
  @ApiOkResponse({ type: DeleteSessionWorkspaceItemResponseDto })
  @ApiNotFoundResponse({ description: "会话或产物不存在 / 无权操作" })
  remove(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Param("itemId", ParseUuidShapePipe) itemId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<DeleteSessionWorkspaceItemResponseDto> {
    return this.workspace.remove(sessionId, itemId, user);
  }
}
