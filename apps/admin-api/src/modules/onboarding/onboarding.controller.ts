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
import { OnboardingService } from "./onboarding.service";
import {
  CreateOnboardingRunDto,
  CreateOnboardingTemplateDto,
  ListOnboardingRunsQueryDto,
  ListOnboardingTemplatesQueryDto,
  PatchOnboardingRunItemDto,
  UpdateOnboardingTemplateDto,
} from "./dto/onboarding.dto";
import {
  OnboardingRunListDto,
  OnboardingRunProgressDto,
  OnboardingRunViewDto,
  OnboardingTemplateListDto,
  OnboardingTemplateViewDto,
} from "./dto/onboarding-view.dto";

/**
 * W6-3 入职清单 —— `/onboarding`。
 *
 * ## 授权形态
 *
 * - 读端点：类级 `JwtAuthGuard`，登录即可；模板读面对非管理员只返回启用行，
 *   实例读面按「员工本人 / 主管 / ADMIN」过滤（越权与不存在同形 404）。
 * - 模板写端点：`@Roles(ADMIN)`（本切片无 HR 角色；`UserRole` 只有 admin/user，
 *   故 HR 口径由 ADMIN 承担，待 HR 角色落地后放开）。
 * - 实例写端点：`@WriteGuard("onboarding", { scope: "authenticated" })` —— 登录即可
 *   发起（HR / 主管给新员工开清单），真正的归属谓词在 service 内
 *   （`canWriteRun`：员工本人 / 主管 / ADMIN），越权显式 403。
 */
@ApiTags("Onboarding")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("onboarding")
export class OnboardingController {
  constructor(private readonly svc: OnboardingService) {}

  // ── 模板 ────────────────────────────────────────────────────────────────

  @Get("templates")
  @ApiOperation({
    summary: "入职模板列表（ADMIN 全量，其他登录用户只看启用模板）",
  })
  @ApiOkResponse({ type: OnboardingTemplateListDto })
  listTemplates(
    @CurrentUser() user: AuthUser,
    @Query() query: ListOnboardingTemplatesQueryDto,
  ): Promise<OnboardingTemplateListDto> {
    return this.svc.listTemplates(user, query);
  }

  @Post("templates")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "新建入职模板（ADMIN）",
    description: "清单项至少 1 项、最多 50 项，key 不得重复。",
  })
  @ApiCreatedResponse({ type: OnboardingTemplateViewDto })
  createTemplate(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateOnboardingTemplateDto,
  ): Promise<OnboardingTemplateViewDto> {
    return this.svc.createTemplate(user, dto);
  }

  @Patch("templates/:id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "更新入职模板（ADMIN；传 items 即整组替换）" })
  @ApiOkResponse({ type: OnboardingTemplateViewDto })
  @ApiNotFoundResponse({ description: "ONBOARDING_TEMPLATE_NOT_FOUND" })
  updateTemplate(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateOnboardingTemplateDto,
  ): Promise<OnboardingTemplateViewDto> {
    return this.svc.updateTemplate(user, id, dto);
  }

  @Delete("templates/:id")
  @Roles(UserRole.ADMIN)
  @HttpCode(204)
  @ApiOperation({
    summary: "删除入职模板（ADMIN；已有实例时 409）",
  })
  @ApiNoContentResponse({ description: "已删除" })
  @ApiNotFoundResponse({ description: "ONBOARDING_TEMPLATE_NOT_FOUND" })
  async removeTemplate(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    await this.svc.removeTemplate(user, id);
  }

  // ── 实例 ────────────────────────────────────────────────────────────────

  @Get("runs")
  @ApiOperation({
    summary: "入职清单实例列表（我的 / 我管理的；ADMIN 缺省看全量）",
  })
  @ApiOkResponse({ type: OnboardingRunListDto })
  listRuns(
    @CurrentUser() user: AuthUser,
    @Query() query: ListOnboardingRunsQueryDto,
  ): Promise<OnboardingRunListDto> {
    return this.svc.listRuns(user, query);
  }

  @Post("runs")
  @WriteGuard("onboarding", { scope: "authenticated" })
  @ApiOperation({
    summary: "给新员工实例化入职清单",
    description:
      "事务内复制模板项，按 dueOffsetDays 由 startedAt 算绝对 dueAt；成功后给员工与主管各发一条站内通知（失败不阻断创建）。",
  })
  @ApiCreatedResponse({ type: OnboardingRunViewDto })
  createRun(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateOnboardingRunDto,
  ): Promise<OnboardingRunViewDto> {
    return this.svc.createRun(user, dto);
  }

  @Get("runs/:id")
  @ApiOperation({ summary: "入职清单详情（非参与者与不存在同形 404）" })
  @ApiOkResponse({ type: OnboardingRunViewDto })
  @ApiNotFoundResponse({ description: "ONBOARDING_RUN_NOT_FOUND" })
  getRun(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<OnboardingRunViewDto> {
    return this.svc.getRun(user, id);
  }

  @Get("runs/:id/progress")
  @ApiOperation({ summary: "入职清单进度（total / done / overdue / percent）" })
  @ApiOkResponse({ type: OnboardingRunProgressDto })
  @ApiNotFoundResponse({ description: "ONBOARDING_RUN_NOT_FOUND" })
  progress(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<OnboardingRunProgressDto> {
    return this.svc.getRunProgress(user, id);
  }

  @Patch("runs/:id/items/:key")
  @WriteGuard("onboarding", { scope: "authenticated" })
  @ApiOperation({
    summary: "勾选 / 取消勾选与备注（仅员工本人、主管或 ADMIN）",
    description: "终态（completed / cancelled）实例拒绝修改（409）。",
  })
  @ApiOkResponse({ type: OnboardingRunViewDto })
  patchRunItem(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("key") key: string,
    @Body() dto: PatchOnboardingRunItemDto,
  ): Promise<OnboardingRunViewDto> {
    return this.svc.patchRunItem(user, id, key, dto);
  }

  @Post("runs/:id/complete")
  @WriteGuard("onboarding", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "完成入职清单（重复提交幂等）",
  })
  @ApiOkResponse({ type: OnboardingRunViewDto })
  completeRun(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<OnboardingRunViewDto> {
    return this.svc.completeRun(user, id);
  }

  @Post("runs/:id/cancel")
  @WriteGuard("onboarding", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({ summary: "取消入职清单（重复提交幂等）" })
  @ApiOkResponse({ type: OnboardingRunViewDto })
  cancelRun(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<OnboardingRunViewDto> {
    return this.svc.cancelRun(user, id);
  }
}
