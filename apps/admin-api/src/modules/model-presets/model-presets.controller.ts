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
import { RolesGuard } from "../../common/guards/roles.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  AvailableModelPresetListResponseDto,
  AvailableModelPresetsQueryDto,
  CheckModelPresetAccessDto,
  CheckModelPresetAccessResponseDto,
  CreateModelPresetDto,
  DeleteModelPresetResponseDto,
  ListModelPresetsQueryDto,
  ModelPresetListResponseDto,
  ModelPresetVersionListResponseDto,
  ModelPresetViewDto,
  RestoreModelPresetVersionDto,
  UpdateModelPresetDto,
} from "./dto/model-presets.dto";
import { ModelPresetsService } from "./model-presets.service";

/**
 * 受治理虚拟模型预设与角色/项目/SCIM 组模型访问控制控制器（`/api/model-presets`）。
 *
 * 鉴权纪律：
 *  - 所有端点均挂显式方法级 `@Roles(...)`（不叠加 `@WriteGuard`，符合
 *    `write-guard-coverage.spec.ts` 与 `route-authz-matrix.spec.ts` 守卫要求）；
 *  - 静态路由 `GET /model-presets/available` 严格声明在 `:id` 参数路由之前。
 */
@ApiTags("Model Presets")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller("model-presets")
export class ModelPresetsController {
  constructor(private readonly presets: ModelPresetsService) {}

  // ─── Static Routes (strictly BEFORE parameterized :id routes) ────────────

  @Get("available")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "查询当前用户有权使用的已启用虚拟模型预设清单",
    description:
      "基于用户角色、项目成员关系与 SCIM 目录组归属执行 deny-wins 授权评估，仅返回当前主体被放行的已启用预设（ADMIN 可见全部已启用预设）。",
  })
  @ApiOkResponse({ type: AvailableModelPresetListResponseDto })
  listAvailable(
    @CurrentUser() user: AuthUser,
    @Query() query: AvailableModelPresetsQueryDto,
  ): Promise<AvailableModelPresetListResponseDto> {
    return this.presets.listAvailable(user, query);
  }

  @Get()
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "管理端分页查询全部虚拟模型预设（仅 ADMIN）",
  })
  @ApiOkResponse({ type: ModelPresetListResponseDto })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  listAdmin(
    @Query() query: ListModelPresetsQueryDto,
  ): Promise<ModelPresetListResponseDto> {
    return this.presets.listAdmin(query);
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "创建虚拟模型预设并生成 v1 不可变版本快照（仅 ADMIN）",
  })
  @ApiCreatedResponse({ type: ModelPresetViewDto })
  @ApiBadRequestResponse({ description: "参数校验失败" })
  @ApiConflictResponse({ description: "slug 已存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  create(
    @Body() dto: CreateModelPresetDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ModelPresetViewDto> {
    return this.presets.create(dto, user);
  }

  // ─── Parameterized :id Routes ────────────────────────────────────────────

  @Get(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "查询虚拟模型预设详情（仅 ADMIN）" })
  @ApiParam({ name: "id", description: "预设 UUID" })
  @ApiOkResponse({ type: ModelPresetViewDto })
  @ApiNotFoundResponse({ description: "预设不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  getById(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ModelPresetViewDto> {
    return this.presets.getById(id);
  }

  @Patch(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "更新虚拟模型预设、递增版本号并落库不可变快照（仅 ADMIN）",
  })
  @ApiParam({ name: "id", description: "预设 UUID" })
  @ApiOkResponse({ type: ModelPresetViewDto })
  @ApiBadRequestResponse({ description: "参数校验失败" })
  @ApiNotFoundResponse({ description: "预设不存在" })
  @ApiConflictResponse({ description: "目标 slug 已被占用" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  update(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateModelPresetDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ModelPresetViewDto> {
    return this.presets.update(id, dto, user);
  }

  @Delete(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "删除虚拟模型预设及其版本历史（仅 ADMIN）" })
  @ApiParam({ name: "id", description: "预设 UUID" })
  @ApiOkResponse({ type: DeleteModelPresetResponseDto })
  @ApiNotFoundResponse({ description: "预设不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  remove(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<DeleteModelPresetResponseDto> {
    return this.presets.remove(id, user);
  }

  @Get(":id/versions")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "查询虚拟模型预设的不可变版本历史（仅 ADMIN）" })
  @ApiParam({ name: "id", description: "预设 UUID" })
  @ApiOkResponse({ type: ModelPresetVersionListResponseDto })
  @ApiNotFoundResponse({ description: "预设不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  listVersions(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ModelPresetVersionListResponseDto> {
    return this.presets.listVersions(id);
  }

  @Post(":id/versions/:version/restore")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "将历史版本快照恢复为新版本（仅 ADMIN）",
    description:
      "不覆盖历史快照，而是递增版本号生成新的不可变版本记录并写审计日志。",
  })
  @ApiParam({ name: "id", description: "预设 UUID" })
  @ApiParam({ name: "version", description: "待恢复的历史版本号（正整数）" })
  @ApiOkResponse({ type: ModelPresetViewDto })
  @ApiNotFoundResponse({ description: "预设或目标版本不存在" })
  @ApiConflictResponse({ description: "历史快照中的 slug 已被其他预设占用" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  restoreVersion(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("version", ParseIntPipe) version: number,
    @Body() dto: RestoreModelPresetVersionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ModelPresetViewDto> {
    return this.presets.restoreVersion(id, version, dto, user);
  }

  @Post(":id/check-access")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "干跑评估指定用户/角色/项目/SCIM 组对该预设的访问权限（仅 ADMIN）",
    description:
      "支持纯假设干跑或基于真实用户 ID 自动补齐数据库项目/SCIM 组成员关系，逐条解释放行或 deny-wins 拒绝原因。",
  })
  @ApiParam({ name: "id", description: "预设 UUID" })
  @ApiOkResponse({ type: CheckModelPresetAccessResponseDto })
  @ApiNotFoundResponse({ description: "预设不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  checkAccess(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: CheckModelPresetAccessDto,
  ): Promise<CheckModelPresetAccessResponseDto> {
    return this.presets.checkAccess(id, dto);
  }
}
