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
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import {
  CreatePromptSnippetDto,
  DiffPromptSnippetVersionQueryDto,
  ImportLocalPromptSnippetsDto,
  ListPromptSnippetsQueryDto,
  ListPromptSnippetVersionsQueryDto,
  RenderPromptSnippetDto,
  RestorePromptSnippetVersionDto,
  UpdatePromptSnippetDto,
} from "./dto/prompt-snippet.dto";
import {
  ImportLocalPromptSnippetsResponseDto,
  PromptSnippetListResponseDto,
  PromptSnippetMacroCatalogResponseDto,
  PromptSnippetResponseDto,
  PromptSnippetVersionDiffResponseDto,
  PromptSnippetVersionListResponseDto,
  RenderPromptSnippetResponseDto,
  RestorePromptSnippetVersionResponseDto,
} from "./dto/prompt-snippet-response.dto";
import type { PromptSnippetVersionDiffResult } from "./prompt-snippet-diff.util";
import type {
  PromptSnippetMacroCatalog,
  RenderSnippetResult,
} from "./prompt-snippet-template.util";
import {
  PromptSnippetsService,
  type ImportLocalResult,
  type PromptSnippetListResult,
  type PromptSnippetRestoreResult,
  type PromptSnippetVersionListResult,
  type PromptSnippetView,
} from "./prompt-snippets.service";

/**
 * 服务端持久化企业指令片段 / 参数化 Playbook 库 —— `/api/prompt-snippets`。
 *
 * ## 鉴权与写守卫口径
 * - 全部端点走 `JwtAuthGuard`（登录用户）；
 * - 静态路由（`GET /macros`、`POST /import-local`）严格排在 `:id` 路由之前；
 * - 读面 `team` 全员可见，`private` 严格仅属主本人可见（他人访问同形 404）；
 * - `POST /`、`POST /import-local`、`POST /:id/render` 声明 `@WriteGuard(..., { scope: "authenticated" })`；
 * - `PATCH /:id`、`DELETE /:id`、`POST /:id/versions/:version/restore` 声明 `@WriteGuard(..., { scope: "ownership" })`，
 *   由服务层 `assertOwnerOrAdmin` 落证并经全局 `WriteGuardEnforcementInterceptor` 运行时强校验。
 */
@ApiTags("Prompt Snippets")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("prompt-snippets")
export class PromptSnippetsController {
  constructor(private readonly svc: PromptSnippetsService) {}

  @Get()
  @ApiOperation({
    summary: "列出当前用户可见的指令片段（本人私有 + 团队共享）",
  })
  @ApiOkResponse({
    type: PromptSnippetListResponseDto,
    description: "指令片段分页列表（置顶优先，其次按使用次数与更新时间倒序）",
  })
  async list(
    @Query() query: ListPromptSnippetsQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<PromptSnippetListResult> {
    return this.svc.list(user, query);
  }

  @Get("macros")
  @ApiOperation({
    summary: "获取支持的内置动态上下文宏目录与类型化变量简写语法示例",
  })
  @ApiOkResponse({
    type: PromptSnippetMacroCatalogResponseDto,
    description: "内置上下文宏清单、类型简写语法示例与受支持的表单控件类型",
  })
  macros(): PromptSnippetMacroCatalog {
    return this.svc.getMacroCatalog();
  }

  @Post()
  @WriteGuard("prompt-snippet", { scope: "authenticated" })
  @ApiOperation({
    summary:
      "创建指令片段（自动提取 {{var}} / 类型简写占位符并写入 v1 版本快照）",
  })
  @ApiCreatedResponse({
    type: PromptSnippetResponseDto,
    description: "已创建的指令片段",
  })
  @ApiConflictResponse({
    description: "PROMPT_SNIPPET_SLASH_CONFLICT（斜杠指令已被占用）",
  })
  async create(
    @Body() dto: CreatePromptSnippetDto,
    @CurrentUser() user: AuthUser,
  ): Promise<PromptSnippetView> {
    return this.svc.create(user, dto);
  }

  @Post("import-local")
  @WriteGuard("prompt-snippet", { scope: "authenticated" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "批量导入旧浏览器 localStorage 私有常用语（按标题幂等去重）",
  })
  @ApiOkResponse({
    type: ImportLocalPromptSnippetsResponseDto,
    description: "导入统计与本次新落库的片段列表",
  })
  async importLocal(
    @Body() dto: ImportLocalPromptSnippetsDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ImportLocalResult> {
    return this.svc.importLocal(user, dto);
  }

  @Get(":id")
  @ApiOperation({ summary: "读取单条指令片段详情" })
  @ApiOkResponse({
    type: PromptSnippetResponseDto,
    description: "指令片段详情",
  })
  @ApiNotFoundResponse({
    description: "PROMPT_SNIPPET_NOT_FOUND（不存在或不可见，同形 404）",
  })
  async detail(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<PromptSnippetView> {
    return this.svc.detail(user, id);
  }

  @Patch(":id")
  @WriteGuard("prompt-snippet", { scope: "ownership" })
  @ApiOperation({
    summary: "更新指令片段（仅属主或管理员，并写入新的不可变版本快照）",
  })
  @ApiOkResponse({
    type: PromptSnippetResponseDto,
    description: "更新后的指令片段",
  })
  @ApiForbiddenResponse({
    description: "PROMPT_SNIPPET_FORBIDDEN（非属主且非管理员）",
  })
  @ApiNotFoundResponse({
    description: "PROMPT_SNIPPET_NOT_FOUND（不存在或为他人私有）",
  })
  @ApiConflictResponse({
    description: "PROMPT_SNIPPET_SLASH_CONFLICT（斜杠指令已被占用）",
  })
  async update(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdatePromptSnippetDto,
    @CurrentUser() user: AuthUser,
  ): Promise<PromptSnippetView> {
    return this.svc.update(user, id, dto);
  }

  @Delete(":id")
  @WriteGuard("prompt-snippet", { scope: "ownership" })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "删除指令片段（仅属主或管理员）" })
  @ApiNoContentResponse({ description: "指令片段已删除" })
  @ApiForbiddenResponse({
    description: "PROMPT_SNIPPET_FORBIDDEN（非属主且非管理员）",
  })
  @ApiNotFoundResponse({
    description: "PROMPT_SNIPPET_NOT_FOUND（不存在或为他人私有）",
  })
  async remove(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<void> {
    await this.svc.remove(user, id);
  }

  @Post(":id/render")
  @WriteGuard("prompt-snippet", { scope: "authenticated" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "按变量值与动态上下文宏渲染最终提示词（校验必填与类型约束并在就绪时自增使用次数）",
  })
  @ApiOkResponse({
    type: RenderPromptSnippetResponseDto,
    description: "渲染后的提示词、缺失必填变量、已解析宏与类型校验错误",
  })
  @ApiNotFoundResponse({
    description: "PROMPT_SNIPPET_NOT_FOUND（不存在或为他人私有）",
  })
  async render(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: RenderPromptSnippetDto,
    @CurrentUser() user: AuthUser,
  ): Promise<RenderSnippetResult> {
    return this.svc.render(user, id, dto);
  }

  @Get(":id/versions")
  @ApiOperation({ summary: "列出指令片段的不可变历史版本（按版本号倒序）" })
  @ApiOkResponse({
    type: PromptSnippetVersionListResponseDto,
    description: "历史版本分页列表",
  })
  @ApiNotFoundResponse({
    description: "PROMPT_SNIPPET_NOT_FOUND（不存在或为他人私有）",
  })
  async listVersions(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: ListPromptSnippetVersionsQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<PromptSnippetVersionListResult> {
    return this.svc.listVersions(user, id, query);
  }

  @Get(":id/versions/:version/diff")
  @ApiOperation({
    summary: "计算指定历史版本与上一版本 / 当前内容 / 目标版本的行级 Diff",
  })
  @ApiOkResponse({
    type: PromptSnippetVersionDiffResponseDto,
    description: "结构化行级差异、元信息变更标记与统一 Diff 文本",
  })
  @ApiNotFoundResponse({
    description: "PROMPT_SNIPPET_NOT_FOUND 或 PROMPT_SNIPPET_VERSION_NOT_FOUND",
  })
  async diffVersion(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("version", ParseIntPipe) version: number,
    @Query() query: DiffPromptSnippetVersionQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<PromptSnippetVersionDiffResult> {
    return this.svc.diffVersion(user, id, version, query);
  }

  @Post(":id/versions/:version/restore")
  @WriteGuard("prompt-snippet", { scope: "ownership" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "将指令片段回滚到指定历史版本（仅属主或管理员，并写入新版本快照与审计日志）",
  })
  @ApiOkResponse({
    type: RestorePromptSnippetVersionResponseDto,
    description: "回滚后的指令片段及新写入的版本快照",
  })
  @ApiForbiddenResponse({
    description: "PROMPT_SNIPPET_FORBIDDEN（非属主且非管理员）",
  })
  @ApiNotFoundResponse({
    description: "PROMPT_SNIPPET_NOT_FOUND 或 PROMPT_SNIPPET_VERSION_NOT_FOUND",
  })
  @ApiConflictResponse({
    description: "PROMPT_SNIPPET_SLASH_CONFLICT（历史斜杠指令已被占用）",
  })
  async restoreVersion(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("version", ParseIntPipe) version: number,
    @Body() dto: RestorePromptSnippetVersionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<PromptSnippetRestoreResult> {
    return this.svc.restoreVersion(user, id, version, dto);
  }
}
