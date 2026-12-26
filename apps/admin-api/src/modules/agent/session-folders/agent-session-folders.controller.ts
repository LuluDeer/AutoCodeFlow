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
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { AgentSessionFoldersService } from "./agent-session-folders.service";
import { CreateAgentSessionFolderDto } from "./dto/create-agent-session-folder.dto";
import {
  AddFolderSessionsDto,
  ListAgentSessionFoldersQueryDto,
} from "./dto/folder-sessions.dto";
import {
  EffectiveSessionFolderContextDto,
  UpdateAgentSessionFolderContextDto,
} from "./dto/session-folder-context.dto";
import { UpdateAgentSessionFolderDto } from "./dto/update-agent-session-folder.dto";
import {
  AgentSessionFolderListDto,
  AgentSessionFolderViewDto,
  FolderSessionsMutationResultDto,
} from "./dto/agent-session-folder-view.dto";

/**
 * W44-7（r78 G2）：会话分组 / 项目文件夹 HTTP 面 —— `/api/agent/session-folders`。
 *
 * 鉴权与隔离：
 *  - 全部端点经 `JwtAuthGuard` 认证；
 *  - 私有文件夹仅归属用户可见、可管理，他人越权访问一律同形 404；
 *  - 团队文件夹对可见范围成员开放只读与协同归类，元信息编辑与删除仅属主或 ADMIN；
 *  - 删除文件夹 / 移出会话仅解除关联，绝不删除 `agent_sessions` 本体。
 */
@ApiTags("Agent Session Folders")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent/session-folders")
export class AgentSessionFoldersController {
  constructor(private readonly folders: AgentSessionFoldersService) {}

  @Get()
  @ApiOperation({
    summary:
      "列出当前用户可见的全部会话文件夹（附 sessionCount 与 sessionIds 映射）",
    description:
      "返回本人私有文件夹与所属/可见的团队共享文件夹，附每个文件夹内当前用户可读会话数量及会话 ID 列表，以及 sessionId→folderIds 反向映射。",
  })
  @ApiOkResponse({ type: AgentSessionFolderListDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListAgentSessionFoldersQueryDto,
  ): Promise<AgentSessionFolderListDto> {
    return this.folders.list(user, query);
  }

  @Post()
  @WriteGuard("agent-session-folders", { scope: "authenticated" })
  @ApiOperation({
    summary: "创建会话文件夹（私有或团队共享，支持工作区上下文配置）",
    description:
      "支持设置名称、scope、色标、图标、关联项目、排序序号及可继承上下文配置（追加指令、绑定知识库、默认模型/员工/执行器/工作目录、记忆隔离模式）；单用户私有文件夹上限 50 个。",
  })
  @ApiCreatedResponse({ type: AgentSessionFolderViewDto })
  @ApiBadRequestResponse({
    description: "参数不合法或单用户私有文件夹数量已达上限（50 个）",
  })
  @ApiNotFoundResponse({
    description: "指定绑定项目不存在或当前用户无权访问",
  })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateAgentSessionFolderDto,
  ): Promise<AgentSessionFolderViewDto> {
    return this.folders.create(user, dto);
  }

  @Get(":id/effective-context")
  @ApiOperation({
    summary: "获取文件夹解析后的可继承上下文快照",
    description:
      "校验属主/团队可见性（越权同形 404），返回文件夹级追加系统指令、绑定知识库、默认模型/员工/执行器/工作目录、记忆隔离模式及 hasContextOverrides 标记，供新会话启动前预览或继承。",
  })
  @ApiOkResponse({ type: EffectiveSessionFolderContextDto })
  @ApiNotFoundResponse({ description: "文件夹不存在或无权访问" })
  getEffectiveContext(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<EffectiveSessionFolderContextDto> {
    return this.folders.getEffectiveContext(user, id);
  }

  @Patch(":id/context")
  @WriteGuard("agent-session-folders", { scope: "ownership" })
  @ApiOperation({
    summary: "更新会话文件夹的可继承工作区上下文配置",
    description:
      "专用上下文配置更新入口：仅属主（私有）或属主 / ADMIN（团队）可编辑，写入专用审计日志；非属主同形 404。",
  })
  @ApiOkResponse({ type: AgentSessionFolderViewDto })
  @ApiBadRequestResponse({ description: "上下文配置参数不合法" })
  @ApiNotFoundResponse({ description: "文件夹不存在或无权操作" })
  updateContext(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateAgentSessionFolderContextDto,
  ): Promise<AgentSessionFolderViewDto> {
    return this.folders.updateContext(user, id, dto);
  }

  @Patch(":id")
  @WriteGuard("agent-session-folders", { scope: "ownership" })
  @ApiOperation({
    summary:
      "更新会话文件夹（重命名 / 改色 / 换图标 / 改排序 / 改绑定项目 / 上下文配置）",
    description: "仅属主（私有）或属主 / ADMIN（团队）可编辑，非属主同形 404。",
  })
  @ApiOkResponse({ type: AgentSessionFolderViewDto })
  @ApiBadRequestResponse({ description: "参数格式不合法" })
  @ApiNotFoundResponse({ description: "文件夹不存在或无权操作" })
  update(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateAgentSessionFolderDto,
  ): Promise<AgentSessionFolderViewDto> {
    return this.folders.update(user, id, dto);
  }

  @Delete(":id")
  @WriteGuard("agent-session-folders", { scope: "ownership" })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: "删除会话文件夹（仅解除关联，绝不删除会话本身）",
    description: "仅属主（私有）或属主 / ADMIN（团队）可删除，非属主同形 404。",
  })
  @ApiNoContentResponse({ description: "文件夹已删除，会话本体不受影响" })
  @ApiNotFoundResponse({ description: "文件夹不存在或无权操作" })
  remove(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    return this.folders.remove(user, id);
  }

  @Post(":id/sessions")
  @WriteGuard("agent-session-folders", { scope: "ownership" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "批量放入会话到文件夹（可选 moveFromFolderId 支持拖拽移动）",
    description:
      "校验所有会话对当前用户可读，幂等写入映射；指定 moveFromFolderId 时同步从源文件夹移出。",
  })
  @ApiOkResponse({ type: FolderSessionsMutationResultDto })
  @ApiBadRequestResponse({ description: "请求参数不合法" })
  @ApiNotFoundResponse({ description: "目标/源文件夹或指定会话不存在或不可见" })
  addSessions(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: AddFolderSessionsDto,
  ): Promise<FolderSessionsMutationResultDto> {
    return this.folders.addSessions(user, id, dto);
  }

  @Delete(":id/sessions/:sessionId")
  @WriteGuard("agent-session-folders", { scope: "ownership" })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: "从文件夹移出单条会话（仅解除关联，绝不删除会话本身）",
  })
  @ApiNoContentResponse({ description: "已从文件夹移出该会话" })
  @ApiNotFoundResponse({ description: "文件夹不存在或无权操作" })
  removeSession(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
  ): Promise<void> {
    return this.folders.removeSession(user, id, sessionId);
  }
}
