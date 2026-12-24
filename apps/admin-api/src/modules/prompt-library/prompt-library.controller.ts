import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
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
import { PromptLibraryService } from "./prompt-library.service";
import {
  CreatePromptTemplateDto,
  ListPromptTemplatesQueryDto,
  RenderPromptTemplateDto,
  UpdatePromptTemplateDto,
} from "./dto/prompt-template.dto";
import {
  PromptTemplateFavoriteResultDto,
  PromptTemplateListDto,
  PromptTemplateRenderResultDto,
  PromptTemplateUseResultDto,
  PromptTemplateViewDto,
} from "./dto/prompt-template-view.dto";

/**
 * W6-6：团队提示词库 —— `/api/prompt-templates`。
 *
 * ## 鉴权口径
 *
 * 全部端点走全局 `JwtAuthGuard`（登录用户）。用户级数据按 JWT 当前用户隔离：
 * 不接收调用方传入的用户标识，越权读 / 改 / 删他人不可见模板一律 404；
 * 可见但非属主的模板（team / org）改删给 403。管理员可跨属主改删（治理面）。
 *
 * ## 写守卫声明
 *
 * 全部写端点声明 scope=`authenticated`：属主校验在 service 内
 * （`loadForWrite` 的属主 / ADMIN 断言）。若后续要把 PATCH / DELETE 升级为
 * `ownership`（由 `WriteGuardEnforcementInterceptor` 运行时强制），只需改
 * 装饰器 scope，并在 `write-guard-coverage.spec.ts` 的 ownership 清单登记——
 * service 侧的 `recordOwnershipAssertion("prompt-template", "write")` 已预埋。
 */
@ApiTags("Prompt Library")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("prompt-templates")
export class PromptLibraryController {
  constructor(private readonly library: PromptLibraryService) {}

  // ── 读面 ──────────────────────────────────────────────────────────────

  @Get()
  @ApiOperation({
    summary:
      "检索当前用户可见的提示词模板（分页 + 关键字 / 分类 / 可见性 / 我的 / 收藏）",
    description:
      "可见性：private 仅本人；team（无 teamKey）与 org 全员可见；已归档模板不进列表。",
  })
  @ApiOkResponse({ type: PromptTemplateListDto, description: "模板分页列表" })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListPromptTemplatesQueryDto,
  ): Promise<PromptTemplateListDto> {
    return this.library.list(user, query);
  }

  @Get(":id")
  @ApiOperation({ summary: "读取模板详情（已归档以 409 ARCHIVED 区分于 404）" })
  @ApiOkResponse({ type: PromptTemplateViewDto })
  @ApiNotFoundResponse({
    description: "PROMPT_LIBRARY_NOT_FOUND（不存在 / 不可见同形）",
  })
  get(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<PromptTemplateViewDto> {
    return this.library.get(user, id);
  }

  // ── 写面 ──────────────────────────────────────────────────────────────

  @Post()
  @WriteGuard("prompt-template", { scope: "authenticated" })
  @ApiOperation({
    summary: "新建提示词模板",
    description:
      "variables 由服务端从 body 的 {{var}} 占位提取，不接受调用方传入；teamKey 仅在 visibility=team 时保留。",
  })
  @ApiCreatedResponse({
    type: PromptTemplateViewDto,
    description: "已创建的模板",
  })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreatePromptTemplateDto,
  ): Promise<PromptTemplateViewDto> {
    return this.library.create(user, dto);
  }

  @Patch(":id")
  @WriteGuard("prompt-template", { scope: "authenticated" })
  @ApiOperation({
    summary: "更新模板（仅属主或管理员）",
    description: "正文改动时重算 variables；version 每次成功更新 +1。",
  })
  @ApiOkResponse({ type: PromptTemplateViewDto, description: "更新后的模板" })
  update(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdatePromptTemplateDto,
  ): Promise<PromptTemplateViewDto> {
    return this.library.update(user, id, dto);
  }

  @Delete(":id")
  @WriteGuard("prompt-template", { scope: "authenticated" })
  @HttpCode(204)
  @ApiOperation({
    summary: "归档模板（软删除，仅属主或管理员）",
    description:
      "写 archivedAt，行保留；归档后不可再编辑 / 渲染 / 使用 / 克隆。",
  })
  @ApiNoContentResponse({ description: "模板已归档" })
  remove(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    return this.library.remove(user, id);
  }

  // ── 渲染 / 使用 / 克隆 / 收藏 ─────────────────────────────────────────

  @Post(":id/render")
  @WriteGuard("prompt-template", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "渲染模板正文（{{var}} 纯文本替换，不做表达式求值）",
    description:
      "缺任一变量返回 400 PROMPT_LIBRARY_MISSING_VARIABLES，params.missing 列出全部缺失变量名。",
  })
  @ApiOkResponse({
    type: PromptTemplateRenderResultDto,
    description: "渲染结果",
  })
  render(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: RenderPromptTemplateDto,
  ): Promise<PromptTemplateRenderResultDto> {
    return this.library.render(user, id, dto.variables ?? {});
  }

  @Post(":id/use")
  @WriteGuard("prompt-template", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "使用计数 +1（原子 UPDATE，不读改写）",
    description: "返回自增后的累计次数；已归档模板 409。",
  })
  @ApiOkResponse({
    type: PromptTemplateUseResultDto,
    description: "自增后的计数",
  })
  use(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<PromptTemplateUseResultDto> {
    return this.library.use(user, id);
  }

  @Post(":id/clone")
  @WriteGuard("prompt-template", { scope: "authenticated" })
  @ApiOperation({
    summary: "克隆为当前用户的私有副本（标题追加「(副本)」）",
  })
  @ApiCreatedResponse({ type: PromptTemplateViewDto, description: "新副本" })
  clone(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<PromptTemplateViewDto> {
    return this.library.clone(user, id);
  }

  @Post(":id/favorite")
  @WriteGuard("prompt-template", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({ summary: "收藏模板（幂等：重复收藏不报错）" })
  @ApiOkResponse({ type: PromptTemplateFavoriteResultDto })
  favorite(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<PromptTemplateFavoriteResultDto> {
    return this.library.favorite(user, id);
  }

  @Delete(":id/favorite")
  @WriteGuard("prompt-template", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({ summary: "取消收藏（幂等：未收藏也返回成功）" })
  @ApiOkResponse({ type: PromptTemplateFavoriteResultDto })
  unfavorite(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<PromptTemplateFavoriteResultDto> {
    return this.library.unfavorite(user, id);
  }
}
