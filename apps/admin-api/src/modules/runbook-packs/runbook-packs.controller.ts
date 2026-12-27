import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateCustomRunbookPackDto,
  InstallRunbookPackDto,
  InstallRunbookPackResponseDto,
  ListRunbookPackInstallsQueryDto,
  ListRunbookPacksQueryDto,
  PreflightRunbookPackDto,
  RunbookPackInstallListResponseDto,
  RunbookPackListResponseDto,
  RunbookPackPreflightResponseDto,
  RunbookPackViewDto,
} from "./dto/runbook-packs.dto";
import { RunbookPacksService } from "./runbook-packs.service";

/**
 * 企业级自动化 Runbook Pack 注册表与安全一键安装器控制器（`/api/runbook-packs`）。
 *
 * 鉴权与路由纪律：
 *  - 类级 `@UseGuards(JwtAuthGuard)`（配合全局 `RolesGuard`）+ 方法级显式 `@Roles(...)`；
 *  - 严禁叠加 `@WriteGuard`（符合 `write-guard-coverage.spec.ts` 与 `route-authz-matrix.spec.ts` 守卫）；
 *  - 静态路由（`""`、`installs`、`custom`）严格声明在参数化 `:slug` 路由之前；
 *  - 安全默认：所有安装的 SOP 强制以 `draft` 状态落地，所有触发器/定时模板保持 `disabled`。
 */
@ApiTags("Runbook Packs")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("runbook-packs")
export class RunbookPacksController {
  constructor(private readonly service: RunbookPacksService) {}

  // ─── Static Routes (strictly BEFORE parameterized :slug routes) ──────────

  @Get()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "查询内置企业级与组织自定义 Runbook Pack 列表（含安装统计）",
  })
  @ApiOkResponse({ type: RunbookPackListResponseDto })
  listPacks(
    @Query() query: ListRunbookPacksQueryDto,
  ): Promise<RunbookPackListResponseDto> {
    return this.service.listPacks(query);
  }

  @Get("installs")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "查询 Runbook Pack 安装历史与已创建资源快照",
  })
  @ApiOkResponse({ type: RunbookPackInstallListResponseDto })
  @ApiForbiddenResponse({
    description: "非管理员按未授权项目 ID 过滤安装历史时返回 403",
  })
  listInstalls(
    @Query() query: ListRunbookPackInstallsQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<RunbookPackInstallListResponseDto> {
    return this.service.listInstalls(query, user);
  }

  @Post("custom")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "注册组织自定义签名 Runbook Pack（acf-runbook-pack/1，校验 SHA-256 与原型污染防护，仅 ADMIN）",
  })
  @ApiCreatedResponse({ type: RunbookPackViewDto })
  @ApiBadRequestResponse({
    description: "清单格式非法、包含原型污染键或 SHA-256 摘要不匹配",
  })
  @ApiConflictResponse({ description: "包 slug 与内置包或已有自定义包冲突" })
  @ApiForbiddenResponse({ description: "仅管理员可注册自定义 Runbook Pack" })
  createCustomPack(
    @Body() dto: CreateCustomRunbookPackDto,
    @CurrentUser() user: RequestUser,
  ): Promise<RunbookPackViewDto> {
    return this.service.createCustomPack(dto, user);
  }

  // ─── Parameterized :slug Routes (strictly AFTER static routes) ───────────

  @Post(":slug/preflight")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "对指定 Runbook Pack 执行零写库预检（兼容性、能力与权限面风险、环境变量清单与 SOP slug 冲突预览）",
  })
  @ApiParam({ name: "slug", description: "Runbook Pack 唯一 slug" })
  @ApiOkResponse({ type: RunbookPackPreflightResponseDto })
  @ApiNotFoundResponse({ description: "未找到指定的 Runbook Pack" })
  preflightPack(
    @Param("slug") slug: string,
    @Body() dto: PreflightRunbookPackDto,
  ): Promise<RunbookPackPreflightResponseDto> {
    return this.service.preflightPack(slug, dto);
  }

  @Post(":slug/install")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "安全一键安装指定 Runbook Pack（所有 SOP 强制 draft、触发器保持 disabled、持久化安装记录并写审计，仅 ADMIN）",
  })
  @ApiParam({ name: "slug", description: "Runbook Pack 唯一 slug" })
  @ApiOkResponse({ type: InstallRunbookPackResponseDto })
  @ApiBadRequestResponse({
    description: "必填参数缺失或高风险包未显式确认 acknowledgeRisk=true",
  })
  @ApiConflictResponse({
    description: "目标 SOP slug 冲突或清单 SHA-256 完整性校验失败",
  })
  @ApiNotFoundResponse({ description: "未找到指定的 Runbook Pack" })
  @ApiForbiddenResponse({ description: "仅管理员可执行 Runbook Pack 安装" })
  installPack(
    @Param("slug") slug: string,
    @Body() dto: InstallRunbookPackDto,
    @CurrentUser() user: RequestUser,
  ): Promise<InstallRunbookPackResponseDto> {
    return this.service.installPack(slug, dto, user);
  }
}
