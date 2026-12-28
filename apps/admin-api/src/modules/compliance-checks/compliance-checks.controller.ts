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
import { Roles } from "../../common/decorators/roles.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { ComplianceChecksService } from "./compliance-checks.service";
import {
  CreateComplianceCheckTemplateDto,
  ListComplianceCheckTemplatesQueryDto,
  UpdateComplianceCheckTemplateDto,
} from "./dto/compliance-check-template.dto";
import {
  CreateComplianceCheckRunDto,
  ListComplianceCheckRunsQueryDto,
  PatchComplianceCheckResultDto,
} from "./dto/compliance-check-run.dto";
import {
  ComplianceCheckRunDetailDto,
  ComplianceCheckRunListDto,
  ComplianceCheckTemplateListDto,
  ComplianceCheckTemplateStatsDto,
  ComplianceCheckTemplateViewDto,
} from "./dto/compliance-check-view.dto";

/**
 * W7-9 合规巡检 —— `/compliance-checks`。
 *
 * ## 授权形态
 *
 * - 读端点：类级 `JwtAuthGuard`，登录即可；模板读面对非管理员只返回启用行，
 *   运行读面按「发起人 / ADMIN」过滤（越权与不存在同形 404）。
 * - 模板写端点：`@Roles(UserRole.ADMIN)`（controller 门控 + service assertAdmin）。
 * - 运行写端点（发起 / 填结果 / 完成）：`@WriteGuard("compliance-checks",
 *   { scope: "authenticated" })` —— 登录即可发起，真正的归属谓词在 service
 *   内（发起人或 ADMIN），越权显式 403。
 */
@ApiTags("Compliance Checks")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("compliance-checks")
export class ComplianceChecksController {
  constructor(private readonly svc: ComplianceChecksService) {}

  // ── 模板 ────────────────────────────────────────────────────────────────

  @Get("templates")
  @ApiOperation({
    summary: "合规巡检模板列表（非管理员只看启用模板；ADMIN 可含停用）",
  })
  @ApiOkResponse({ type: ComplianceCheckTemplateListDto })
  listTemplates(
    @CurrentUser() user: AuthUser,
    @Query() query: ListComplianceCheckTemplatesQueryDto,
  ): Promise<ComplianceCheckTemplateListDto> {
    return this.svc.listTemplates(user, query);
  }

  @Post("templates")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "新建合规巡检模板（ADMIN）",
    description:
      "检查项至少 1 项、最多 100 项，key 不得重复，severity 只允许 low / medium / high；name 唯一。",
  })
  @ApiCreatedResponse({ type: ComplianceCheckTemplateViewDto })
  createTemplate(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateComplianceCheckTemplateDto,
  ): Promise<ComplianceCheckTemplateViewDto> {
    return this.svc.createTemplate(user, dto);
  }

  @Get("templates/:id/stats")
  @ApiOperation({
    summary: "模板巡检统计（最近 20 次已完成运行通过率 + 累计运行数）",
  })
  @ApiOkResponse({ type: ComplianceCheckTemplateStatsDto })
  @ApiNotFoundResponse({ description: "COMPLIANCE_CHECK_TEMPLATE_NOT_FOUND" })
  templateStats(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ComplianceCheckTemplateStatsDto> {
    return this.svc.getTemplateStats(user, id);
  }

  @Get("templates/:id")
  @ApiOperation({ summary: "读取合规巡检模板详情" })
  @ApiOkResponse({ type: ComplianceCheckTemplateViewDto })
  @ApiNotFoundResponse({ description: "COMPLIANCE_CHECK_TEMPLATE_NOT_FOUND" })
  getTemplate(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ComplianceCheckTemplateViewDto> {
    return this.svc.getTemplate(user, id);
  }

  @Patch("templates/:id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "更新合规巡检模板（ADMIN；传 items 即整组替换）" })
  @ApiOkResponse({ type: ComplianceCheckTemplateViewDto })
  @ApiNotFoundResponse({ description: "COMPLIANCE_CHECK_TEMPLATE_NOT_FOUND" })
  updateTemplate(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateComplianceCheckTemplateDto,
  ): Promise<ComplianceCheckTemplateViewDto> {
    return this.svc.updateTemplate(user, id, dto);
  }

  @Delete("templates/:id")
  @Roles(UserRole.ADMIN)
  @HttpCode(204)
  @ApiOperation({
    summary: "删除合规巡检模板（ADMIN；历史运行保留模板名称快照）",
  })
  @ApiNoContentResponse({ description: "已删除" })
  @ApiNotFoundResponse({ description: "COMPLIANCE_CHECK_TEMPLATE_NOT_FOUND" })
  async removeTemplate(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    await this.svc.removeTemplate(user, id);
  }

  // ── 巡检运行 ────────────────────────────────────────────────────────────

  @Get("runs")
  @ApiOperation({
    summary: "巡检运行列表（分页；ADMIN 看全部，普通用户只看自己发起的）",
  })
  @ApiOkResponse({ type: ComplianceCheckRunListDto })
  listRuns(
    @CurrentUser() user: AuthUser,
    @Query() query: ListComplianceCheckRunsQueryDto,
  ): Promise<ComplianceCheckRunListDto> {
    return this.svc.listRuns(user, query);
  }

  @Post("runs")
  @WriteGuard("compliance-checks", { scope: "authenticated" })
  @ApiOperation({
    summary: "按模板发起一次合规巡检",
    description:
      "校验模板存在且启用；事务内创建运行并按模板 items 快照生成结果行（passed 初始为空）。",
  })
  @ApiCreatedResponse({ type: ComplianceCheckRunDetailDto })
  startRun(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateComplianceCheckRunDto,
  ): Promise<ComplianceCheckRunDetailDto> {
    return this.svc.startRun(user, dto);
  }

  @Get("runs/:id")
  @ApiOperation({
    summary: "巡检运行详情（含结果项列表；仅发起人或 ADMIN 可见）",
  })
  @ApiOkResponse({ type: ComplianceCheckRunDetailDto })
  @ApiNotFoundResponse({ description: "COMPLIANCE_CHECK_RUN_NOT_FOUND" })
  getRun(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ComplianceCheckRunDetailDto> {
    return this.svc.getRun(user, id);
  }

  @Patch("runs/:runId/results/:resultId")
  @WriteGuard("compliance-checks", { scope: "authenticated" })
  @ApiOperation({
    summary: "提交单项巡检结果（通过 / 不通过 + 备注 / 证据）",
    description:
      "运行必须进行中（否则 409）；结果项必须属于该运行（否则 404）；全部填写后自动完成运行。",
  })
  @ApiOkResponse({ type: ComplianceCheckRunDetailDto })
  patchResult(
    @CurrentUser() user: AuthUser,
    @Param("runId", ParseUuidShapePipe) runId: string,
    @Param("resultId", ParseUuidShapePipe) resultId: string,
    @Body() dto: PatchComplianceCheckResultDto,
  ): Promise<ComplianceCheckRunDetailDto> {
    return this.svc.patchResult(user, runId, resultId, dto);
  }

  @Post("runs/:id/complete")
  @WriteGuard("compliance-checks", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "手动完成巡检（要求所有结果项均已填写；重复完成 409）",
  })
  @ApiOkResponse({ type: ComplianceCheckRunDetailDto })
  @ApiNotFoundResponse({ description: "COMPLIANCE_CHECK_RUN_NOT_FOUND" })
  completeRun(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ComplianceCheckRunDetailDto> {
    return this.svc.completeRun(user, id);
  }
}
