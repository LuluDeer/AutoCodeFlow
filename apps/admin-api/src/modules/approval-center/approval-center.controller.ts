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
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { ApprovalCenterService } from "./approval-center.service";
import {
  ApprovalCosignDetailDto,
  RequireCosignDto,
  RequireCosignResultDto,
} from "./dto/approval-cosign.dto";
import {
  ApprovalItemListDto,
  BatchDecisionDto,
  BatchDecisionResultDto,
  CreateSlaRuleDto,
  ListApprovalItemsQueryDto,
  SlaRuleDto,
  SlaRuleListDto,
  UpdateSlaRuleDto,
} from "./dto/approval-center.dto";

/**
 * 统一审批中心（R40-W2 / W41 A-1+A-2）——`/approval-center`。
 *
 * ## 鉴权口径
 *
 * - 类级 `@Roles(ADMIN)` 守住管理面（SLA 规则 CRUD、设置会签门槛）；
 * - `GET /items`、`POST /batch-decision`、`GET /cosign/:approvalKey` 方法级放宽
 *   `@Roles(ADMIN, USER)`，并在服务层按 `assertCanDecide` / `listItems` 可见性精确
 *   收口：普通用户仅可见/处置本人会话的 `agent_approval` 或生效委托覆盖范围内的待办；
 * - 角色门控即满足写面声明，不叠加 `@WriteGuard`。
 */
@ApiTags("Approval Center")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("approval-center")
export class ApprovalCenterController {
  constructor(private readonly approvalCenter: ApprovalCenterService) {}

  @Get("items")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "跨源待办统一列表（ADMIN 全量；普通用户限本人待办与生效委托）",
  })
  @ApiOkResponse({ type: ApprovalItemListDto })
  listItems(
    @Query() query: ListApprovalItemsQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ApprovalItemListDto> {
    return this.approvalCenter.listItems(query, user);
  }

  @Post("batch-decision")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(200)
  @ApiOperation({
    summary:
      "批量批准 / 拒绝（逐条服务层鉴权 + 底层 service 处置，可部分成功）",
  })
  @ApiOkResponse({ type: BatchDecisionResultDto })
  batchDecision(
    @Body() dto: BatchDecisionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<BatchDecisionResultDto> {
    return this.approvalCenter.batchDecide(user, dto);
  }

  @Get("cosign/:approvalKey")
  // 方法级放宽：ADMIN 或审批相关人（会话创建者 / 已投票审批人），
  // 服务层按 identity 精确收口，无关用户见 403 APPROVAL_COSIGN_FORBIDDEN。
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "查询会签决策轨迹与进度（ADMIN 或审批相关人）",
    description:
      "返回逐人决策轨迹、approvedBy 清单与 approvalProgress；非管理员且非相关人返回 403。",
  })
  @ApiOkResponse({ type: ApprovalCosignDetailDto })
  @ApiNotFoundResponse({ description: "APPROVAL_COSIGN_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "APPROVAL_COSIGN_FORBIDDEN" })
  cosignDetail(
    @CurrentUser() user: AuthUser,
    @Param("approvalKey") approvalKey: string,
  ): Promise<ApprovalCosignDetailDto> {
    return this.approvalCenter.getCosignDetail(user, approvalKey);
  }

  @Post("cosign/:approvalKey/require")
  @HttpCode(200)
  @ApiOperation({
    summary: "设置会签所需审批人数（2..5，ADMIN；仅 pending 且未裁决）",
    description:
      "仅允许在审批单仍为 pending、cosignStatus=none 且无任何决策轨迹时调用；已裁决返回 409。",
  })
  @ApiOkResponse({ type: RequireCosignResultDto })
  @ApiNotFoundResponse({ description: "APPROVAL_COSIGN_NOT_FOUND" })
  @ApiConflictResponse({ description: "APPROVAL_COSIGN_INVALID_STATE" })
  @ApiForbiddenResponse({ description: "APPROVAL_COSIGN_FORBIDDEN" })
  requireCosign(
    @CurrentUser() user: AuthUser,
    @Param("approvalKey") approvalKey: string,
    @Body() dto: RequireCosignDto,
  ): Promise<RequireCosignResultDto> {
    return this.approvalCenter.requireCosign(user, approvalKey, dto);
  }

  @Get("sla-rules")
  @ApiOperation({ summary: "SLA 催办规则列表" })
  @ApiOkResponse({ type: SlaRuleListDto })
  listRules(): Promise<SlaRuleListDto> {
    return this.approvalCenter.listRules();
  }

  @Post("sla-rules")
  @ApiOperation({ summary: "新建 SLA 催办规则" })
  @ApiOkResponse({ type: SlaRuleDto })
  createRule(
    @Body() dto: CreateSlaRuleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SlaRuleDto> {
    return this.approvalCenter.createRule(user, dto);
  }

  @Patch("sla-rules/:id")
  @ApiOperation({ summary: "更新 SLA 催办规则" })
  @ApiOkResponse({ type: SlaRuleDto })
  updateRule(
    @Param("id") id: string,
    @Body() dto: UpdateSlaRuleDto,
  ): Promise<SlaRuleDto> {
    return this.approvalCenter.updateRule(id, dto);
  }

  @Delete("sla-rules/:id")
  @HttpCode(204)
  @ApiOperation({ summary: "删除 SLA 催办规则" })
  @ApiNoContentResponse({ description: "删除成功" })
  removeRule(@Param("id") id: string): Promise<void> {
    return this.approvalCenter.deleteRule(id);
  }
}
