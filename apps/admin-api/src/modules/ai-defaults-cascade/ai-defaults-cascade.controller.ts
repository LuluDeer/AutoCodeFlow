import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { AiDefaultsCascadeService } from "./ai-defaults-cascade.service";
import {
  ProjectAiDefaultsViewDto,
  ResolveAiDefaultsDto,
  ResolveAiDefaultsResponseDto,
  UpdateUserWorkbenchPrefDto,
  UpsertProjectAiDefaultsDto,
  UserWorkbenchPrefViewDto,
} from "./dto/ai-defaults-cascade.dto";

/**
 * 项目 -> 文件夹 -> 会话级联 AI 默认参数解析与用户工作台偏好控制器（`/api/ai-defaults`）。
 *
 * 鉴权与路由纪律：
 *  - 类级 `@UseGuards(JwtAuthGuard)`（配合全局 `RolesGuard`）+ 方法级显式 `@Roles(...)`；
 *  - 严禁叠加 `@WriteGuard`（符合 `write-guard-coverage.spec.ts` 与 `route-authz-matrix.spec.ts` 守卫）；
 *  - 静态路由（`me/workbench-prefs`、`resolve`）严格声明在参数化 `projects/:projectId` 路由之前；
 *  - `/me/workbench-prefs` 读写严格按 `req.user.id` 作用域隔离，绝不接受请求体指定他人 `userId`。
 */
@ApiTags("AI Defaults Cascade")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("ai-defaults")
export class AiDefaultsCascadeController {
  constructor(private readonly service: AiDefaultsCascadeService) {}

  // ─── Static Routes (strictly BEFORE parameterized :projectId routes) ─────

  @Get("me/workbench-prefs")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "获取当前用户工作台 AI 偏好（置顶预设最多 8 个、默认无痕与采样参数）",
  })
  @ApiOkResponse({ type: UserWorkbenchPrefViewDto })
  getMyWorkbenchPrefs(
    @CurrentUser() user: RequestUser,
  ): Promise<UserWorkbenchPrefViewDto> {
    return this.service.getMyWorkbenchPrefs(user);
  }

  @Put("me/workbench-prefs")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "更新当前用户工作台 AI 偏好（严格限定当前登录用户）",
  })
  @ApiOkResponse({ type: UserWorkbenchPrefViewDto })
  @ApiBadRequestResponse({
    description: "参数校验失败（如置顶预设超 8 个或采样参数越界）",
  })
  upsertMyWorkbenchPrefs(
    @CurrentUser() user: RequestUser,
    @Body() dto: UpdateUserWorkbenchPrefDto,
  ): Promise<UserWorkbenchPrefViewDto> {
    return this.service.upsertMyWorkbenchPrefs(user, dto);
  }

  @Post("resolve")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "实时执行项目 -> 文件夹 -> 会话 AI 默认参数级联解析",
    description:
      "按优先级 Project Locked > Session Override > Folder Override > Project Default > System Default 计算有效参数、字段级来源归因与被锁定策略拒绝的覆盖清单。",
  })
  @ApiOkResponse({ type: ResolveAiDefaultsResponseDto })
  @ApiBadRequestResponse({ description: "输入参数校验失败或采样参数越界" })
  resolveCascade(
    @Body() dto: ResolveAiDefaultsDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ResolveAiDefaultsResponseDto> {
    return this.service.resolveCascade(dto, user);
  }

  // ─── Parameterized :projectId Routes ─────────────────────────────────────

  @Get("projects/:projectId")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "查询指定项目的 AI 默认配置与锁定字段（未配置时返回干净默认对象）",
  })
  @ApiParam({ name: "projectId", format: "uuid", description: "项目 UUID" })
  @ApiOkResponse({ type: ProjectAiDefaultsViewDto })
  @ApiForbiddenResponse({ description: "无权访问指定项目的 AI 默认配置" })
  getProjectDefaults(
    @Param("projectId", ParseUuidShapePipe) projectId: string,
    @CurrentUser() user: RequestUser,
  ): Promise<ProjectAiDefaultsViewDto> {
    return this.service.getProjectDefaults(projectId, user);
  }

  @Put("projects/:projectId")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "创建或更新指定项目的 AI 默认配置与锁定字段并写入审计日志（仅 ADMIN）",
  })
  @ApiParam({ name: "projectId", format: "uuid", description: "项目 UUID" })
  @ApiOkResponse({ type: ProjectAiDefaultsViewDto })
  @ApiBadRequestResponse({ description: "采样参数越界或锁定字段非法" })
  @ApiForbiddenResponse({ description: "仅管理员可修改项目级 AI 默认配置" })
  upsertProjectDefaults(
    @Param("projectId", ParseUuidShapePipe) projectId: string,
    @Body() dto: UpsertProjectAiDefaultsDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ProjectAiDefaultsViewDto> {
    return this.service.upsertProjectDefaults(projectId, dto, user);
  }
}
