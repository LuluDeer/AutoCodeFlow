import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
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
  ApiTags,
} from "@nestjs/swagger";
import type { Response } from "express";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  ApplyPromotionBundleDto,
  ApplyPromotionResponseDto,
  ApprovePromotionBundleDto,
  CreatePromotionBundleDto,
  ImportPreviewDto,
  ImportPromotionBundleDto,
  ListPromotionBundlesQueryDto,
  PreflightPromotionBundleDto,
  PreflightReportDto,
  PromotionBundleDetailDto,
  PromotionBundleListDto,
  PromotionExportResponseDto,
  RejectPromotionBundleDto,
  RollbackPromotionBundleDto,
  RollbackPromotionResponseDto,
} from "./dto/env-promotion.dto";
import { EnvPromotionService } from "./env-promotion.service";

/**
 * 可审计跨环境配置晋升控制器 —— `/api/env-promotion`（仅 ADMIN）。
 *
 * 授权形态：类级 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN)`（由全局 RolesGuard 强制），
 * 不叠挂 `@WriteGuard`，符合 `write-guard-coverage.spec.ts` 与 `route-authz-matrix.spec.ts` 守卫规则。
 *
 * 路由顺序：所有静态路由（`import/preview`、`import`、`bundles`）严格声明在参数路由 `bundles/:id` 之前。
 */
@ApiTags("Environment Promotion")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("env-promotion")
export class EnvPromotionController {
  constructor(private readonly envPromotion: EnvPromotionService) {}

  // ─── Static Routes (strictly BEFORE parameterized :id routes) ────────────

  @Post("import/preview")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "外部晋升清单导入干跑预检（不落库，仅 ADMIN）",
    description:
      "校验可移植 JSON 清单的 SHA-256 指纹与密钥防泄漏红线，与当前环境实体做字段级 Diff，输出缺失依赖告警与低/中/高风险评级。",
  })
  @ApiOkResponse({ type: PreflightReportDto })
  @ApiBadRequestResponse({ description: "清单结构非法或 schema 版本不支持" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  previewImport(@Body() dto: ImportPreviewDto): Promise<PreflightReportDto> {
    return this.envPromotion.previewImport(dto);
  }

  @Post("import")
  @ApiOperation({
    summary: "导入已验签的可移植晋升清单到目标环境（仅 ADMIN）",
    description:
      "验证 SHA-256 contentHash 与密钥防泄漏红线后落库为 draft 或 pending_approval 晋升包，便于在目标环境走审批、应用与回滚闭环。",
  })
  @ApiCreatedResponse({ type: PromotionBundleDetailDto })
  @ApiBadRequestResponse({ description: "SHA-256 验签失败或清单结构非法" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  importBundle(
    @Body() dto: ImportPromotionBundleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<PromotionBundleDetailDto> {
    return this.envPromotion.importBundle(dto, user);
  }

  @Get("bundles")
  @ApiOperation({
    summary: "分页查询跨环境配置晋升包列表（仅 ADMIN）",
    description:
      "支持按 sourceEnv / targetEnv / status / keyword 过滤；列表投影不含大字段 bundleJson / rollbackSnapshotJson。",
  })
  @ApiOkResponse({ type: PromotionBundleListDto })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  listBundles(
    @Query() query: ListPromotionBundlesQueryDto,
  ): Promise<PromotionBundleListDto> {
    return this.envPromotion.listBundles(query);
  }

  @Post("bundles")
  @ApiOperation({
    summary: "创建跨环境配置晋升包（仅 ADMIN）",
    description:
      "按 ID 快照 task / sop / employee_version / orchestration_graph 脱敏定义（剥离所有密文与原始凭据，仅保留 credential_ref 名称），计算规范化 SHA-256 contentHash 并持久化。",
  })
  @ApiCreatedResponse({ type: PromotionBundleDetailDto })
  @ApiBadRequestResponse({ description: "环境或资产参数非法" })
  @ApiNotFoundResponse({ description: "部分选中资产不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  createBundle(
    @Body() dto: CreatePromotionBundleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<PromotionBundleDetailDto> {
    return this.envPromotion.createBundle(dto, user);
  }

  // ─── Parameterized :id Routes ─────────────────────────────────────────────

  @Get("bundles/:id")
  @ApiOperation({
    summary: "获取单份晋升包完整详情（含实时 SHA-256 完整性状态，仅 ADMIN）",
  })
  @ApiOkResponse({ type: PromotionBundleDetailDto })
  @ApiNotFoundResponse({ description: "晋升包不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  getBundle(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<PromotionBundleDetailDto> {
    return this.envPromotion.getBundle(id);
  }

  @Get("bundles/:id/export")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  @ApiOperation({
    summary: "导出可移植可验签 JSON 晋升清单（仅 ADMIN）",
    description:
      "返回含 contentHash 校验和的便携 JSON 清单，同时附加 X-Promotion-Sha256 响应头，可直接传入目标环境 POST /env-promotion/import/preview 或 /import。",
  })
  @ApiOkResponse({ type: PromotionExportResponseDto })
  @ApiNotFoundResponse({ description: "晋升包不存在" })
  @ApiConflictResponse({ description: "晋升包完整性校验未通过" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  async exportBundle(
    @Param("id", ParseUuidShapePipe) id: string,
    @Res({ passthrough: true }) res?: Response,
  ): Promise<PromotionExportResponseDto> {
    const payload = await this.envPromotion.exportBundle(id);
    if (res) {
      res.setHeader("X-Promotion-Sha256", payload.contentHash);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="promotion-bundle-${payload.bundleId}.json"`,
      );
    }
    return payload;
  }

  @Post("bundles/:id/submit")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "提交晋升包进入待审批状态：draft → pending_approval（仅 ADMIN）",
  })
  @ApiOkResponse({ type: PromotionBundleDetailDto })
  @ApiNotFoundResponse({ description: "晋升包不存在" })
  @ApiConflictResponse({ description: "当前状态不可提交审批或完整性异常" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  submitForApproval(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<PromotionBundleDetailDto> {
    return this.envPromotion.submitForApproval(id, user);
  }

  @Post("bundles/:id/preflight")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "干跑预检与结构化 Diff（仅 ADMIN）",
    description:
      "将晋升包与当前本地实体按自然键对比，产出字段级 Diff、缺失凭据/执行器/能力/员工等依赖告警以及 low/medium/high 风险评级。",
  })
  @ApiOkResponse({ type: PreflightReportDto })
  @ApiNotFoundResponse({ description: "晋升包不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  preflightBundle(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: PreflightPromotionBundleDto,
  ): Promise<PreflightReportDto> {
    return this.envPromotion.preflightBundle(id, dto);
  }

  @Post("bundles/:id/approve")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "审批通过晋升包（含职责分离自批防护，仅 ADMIN）",
    description:
      "验签后将 draft / pending_approval 转为 approved；启用 requireDualControl（目标为 prod 默认开启）时禁止创建者自批。",
  })
  @ApiOkResponse({ type: PromotionBundleDetailDto })
  @ApiNotFoundResponse({ description: "晋升包不存在" })
  @ApiConflictResponse({ description: "当前状态不可审批或完整性校验未通过" })
  @ApiForbiddenResponse({ description: "非管理员或触发职责分离自批拦截" })
  approveBundle(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: ApprovePromotionBundleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<PromotionBundleDetailDto> {
    return this.envPromotion.approveBundle(id, dto ?? {}, user);
  }

  @Post("bundles/:id/reject")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "拒绝晋升包（仅 ADMIN）",
  })
  @ApiOkResponse({ type: PromotionBundleDetailDto })
  @ApiNotFoundResponse({ description: "晋升包不存在" })
  @ApiBadRequestResponse({ description: "缺少拒绝原因" })
  @ApiConflictResponse({ description: "已应用或已终结的晋升包不可拒绝" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  rejectBundle(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: RejectPromotionBundleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<PromotionBundleDetailDto> {
    return this.envPromotion.rejectBundle(id, dto, user);
  }

  @Post("bundles/:id/apply")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "原子应用已审批晋升包并保存回滚快照（仅 ADMIN）",
    description:
      "验签 + 实时依赖预检通过后，在单一数据库事务内捕获 pre-apply rollbackSnapshotJson 并应用配置（绝不覆盖目标环境既有密钥）。",
  })
  @ApiOkResponse({ type: ApplyPromotionResponseDto })
  @ApiNotFoundResponse({ description: "晋升包不存在" })
  @ApiConflictResponse({
    description: "未审批、完整性失效或存在阻断性缺失依赖",
  })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  applyBundle(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: ApplyPromotionBundleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ApplyPromotionResponseDto> {
    return this.envPromotion.applyBundle(id, dto ?? {}, user);
  }

  @Post("bundles/:id/rollback")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "回滚已应用的晋升包（仅 ADMIN）",
    description:
      "基于应用前保存的 rollbackSnapshotJson 在单一数据库事务内逆序恢复被更新资产并清理新建资产，状态转为 rolled_back。",
  })
  @ApiOkResponse({ type: RollbackPromotionResponseDto })
  @ApiNotFoundResponse({ description: "晋升包不存在" })
  @ApiConflictResponse({ description: "非 applied 状态或缺少回滚快照" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  rollbackBundle(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: RollbackPromotionBundleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<RollbackPromotionResponseDto> {
    return this.envPromotion.rollbackBundle(id, dto ?? {}, user);
  }
}
