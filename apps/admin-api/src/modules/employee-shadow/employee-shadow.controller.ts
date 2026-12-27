import {
  Body,
  Controller,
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
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateShadowCampaignDto,
  ListShadowCampaignsQueryDto,
  ListShadowComparisonsQueryDto,
  PromoteCheckDto,
  PromoteCheckResponseDto,
  RecordShadowComparisonDto,
  SetComparisonVerdictDto,
  ShadowCampaignListResponseDto,
  ShadowCampaignViewDto,
  ShadowComparisonListResponseDto,
  ShadowComparisonViewDto,
  UpdateShadowCampaignDto,
} from "./dto/employee-shadow.dto";
import { EmployeeShadowService } from "./employee-shadow.service";

/**
 * 数字员工入职灰度影子演练（Shadow-Run）与差异比对控制器 ——
 * `/api/employees/:employeeId/shadow-campaigns`。
 *
 * 鉴权与路由规范：
 *  - 类级 `@UseGuards(JwtAuthGuard)`（配合全局 `RolesGuard`）+ 方法级显式 `@Roles(...)`；
 *  - 严禁与 `@WriteGuard` 共用；
 *  - 集合路由严格声明在 `:campaignId` 参数路由之前。
 */
@ApiTags("Employee Shadow Campaigns")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("employees/:employeeId/shadow-campaigns")
export class EmployeeShadowController {
  constructor(private readonly service: EmployeeShadowService) {}

  // ─── Collection Routes (strictly BEFORE :campaignId routes) ───────────────

  @Get()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "列出指定数字员工的灰度影子演练活动",
  })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiOkResponse({ type: ShadowCampaignListResponseDto })
  @ApiForbiddenResponse({ description: "无权访问该数字员工" })
  @ApiNotFoundResponse({ description: "数字员工不存在" })
  listCampaigns(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Query() query: ListShadowCampaignsQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ShadowCampaignListResponseDto> {
    return this.service.listCampaigns(employeeId, query, user);
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "创建灰度影子演练活动（仅 ADMIN）",
    description:
      "绑定生产对照版本与候选版本（两者必须不同），配置采样率、来源与写操作拦截开关并留存审计日志。",
  })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiCreatedResponse({ type: ShadowCampaignViewDto })
  @ApiBadRequestResponse({ description: "参数非法或生产/候选版本相同" })
  @ApiNotFoundResponse({ description: "数字员工或指定版本不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  createCampaign(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Body() dto: CreateShadowCampaignDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<ShadowCampaignViewDto> {
    return this.service.createCampaign(employeeId, dto, user);
  }

  // ─── Parameterized :campaignId Routes ─────────────────────────────────────

  @Patch(":campaignId")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "更新灰度影子演练活动状态或采样配置（仅 ADMIN）",
  })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiParam({ name: "campaignId", description: "演练活动 UUID" })
  @ApiOkResponse({ type: ShadowCampaignViewDto })
  @ApiBadRequestResponse({ description: "参数非法或无有效更新字段" })
  @ApiNotFoundResponse({ description: "演练活动不存在" })
  @ApiConflictResponse({ description: "活动已处于终态或并发冲突" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  updateCampaign(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Param("campaignId", ParseUuidShapePipe) campaignId: string,
    @Body() dto: UpdateShadowCampaignDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<ShadowCampaignViewDto> {
    return this.service.updateCampaign(employeeId, campaignId, dto, user);
  }

  @Get(":campaignId/comparisons")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "查询影子演练活动的比对样本明细与差异汇总",
  })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiParam({ name: "campaignId", description: "演练活动 UUID" })
  @ApiOkResponse({ type: ShadowComparisonListResponseDto })
  @ApiForbiddenResponse({ description: "无权访问该数字员工" })
  @ApiNotFoundResponse({ description: "演练活动不存在" })
  listComparisons(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Param("campaignId", ParseUuidShapePipe) campaignId: string,
    @Query() query: ListShadowComparisonsQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ShadowComparisonListResponseDto> {
    return this.service.listComparisons(employeeId, campaignId, query, user);
  }

  @Post(":campaignId/comparisons")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "写入一条影子演练对照样本并自动计算差异分值（仅 ADMIN）",
    description:
      "对事件引用与工具参数执行凭据脱敏，校验 maxShadowRuns 上限，计算确定性差异分值与结构化摘要。",
  })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiParam({ name: "campaignId", description: "演练活动 UUID" })
  @ApiCreatedResponse({ type: ShadowComparisonViewDto })
  @ApiBadRequestResponse({ description: "样本参数非法" })
  @ApiNotFoundResponse({ description: "演练活动不存在" })
  @ApiConflictResponse({ description: "活动非 active、已过期或达到样本上限" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  recordComparison(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Param("campaignId", ParseUuidShapePipe) campaignId: string,
    @Body() dto: RecordShadowComparisonDto,
  ): Promise<ShadowComparisonViewDto> {
    return this.service.recordComparison(employeeId, campaignId, dto);
  }

  @Post(":campaignId/comparisons/:comparisonId/verdict")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "为单条影子比对样本写入人工复核裁决（仅 ADMIN）",
  })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiParam({ name: "campaignId", description: "演练活动 UUID" })
  @ApiParam({ name: "comparisonId", description: "比对样本 UUID" })
  @ApiOkResponse({ type: ShadowComparisonViewDto })
  @ApiBadRequestResponse({ description: "裁决值非法" })
  @ApiNotFoundResponse({ description: "演练活动或样本不存在" })
  @ApiConflictResponse({ description: "活动已处于终态或并发冲突" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  setComparisonVerdict(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Param("campaignId", ParseUuidShapePipe) campaignId: string,
    @Param("comparisonId", ParseUuidShapePipe) comparisonId: string,
    @Body() dto: SetComparisonVerdictDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<ShadowComparisonViewDto> {
    return this.service.setComparisonVerdict(
      employeeId,
      campaignId,
      comparisonId,
      dto,
      user,
    );
  }

  @Post(":campaignId/promote-check")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "校验影子演练晋升就绪门禁，并在确认后标记活动为 promoted（仅 ADMIN）",
    description:
      "零样本、存在 regressed 样本或存在未复核高差异（>= 0.5）样本时返回 ready=false 与阻断原因；满足条件且 confirmPromote=true 时原子晋升并写审计。",
  })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiParam({ name: "campaignId", description: "演练活动 UUID" })
  @ApiOkResponse({ type: PromoteCheckResponseDto })
  @ApiNotFoundResponse({ description: "演练活动不存在" })
  @ApiConflictResponse({ description: "并发状态冲突" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  promoteCheck(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Param("campaignId", ParseUuidShapePipe) campaignId: string,
    @Body() dto: PromoteCheckDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<PromoteCheckResponseDto> {
    return this.service.promoteCheck(employeeId, campaignId, dto, user);
  }
}
