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
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ApprovalDelegationService } from "./approval-delegation.service";
import {
  CreateApprovalDelegationDto,
  EffectiveApprovalDelegationQueryDto,
  UpdateApprovalDelegationDto,
} from "./dto/approval-delegation.dto";
import {
  ApprovalDelegationMineDto,
  ApprovalDelegationViewDto,
  EffectiveApprovalDelegationDto,
  NotifyApprovalDelegationResultDto,
} from "./dto/approval-delegation-view.dto";

/**
 * 审批外出委托（W6-1）——`/approval-delegations`。
 *
 * ## 鉴权口径
 *
 *  - 全部端点要 JWT；
 *  - `GET /mine` 只认当前用户，不接受 userId 参数查他人；
 *  - `GET /effective` 的目标受托人由 `userId` 显式给出：本人或 ADMIN 可查，
 *    越权 403（不是「隐藏他人数据」，而是拒绝越权查看）；
 *  - 创建 / 改 / 删 / 手动提醒：委托人本人或 ADMIN；越权与其他缺失一律 404
 *    （不暴露存在性，见 service `getManageable`）。
 *
 * 写面声明 `scope: "authenticated"`（无预置资源归属概念，归属断言在 service
 * 内按 `delegatorUserId === 当前用户` 落地）。
 */
@ApiTags("Approval Delegations")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("approval-delegations")
export class ApprovalDelegationController {
  constructor(private readonly delegations: ApprovalDelegationService) {}

  @Get("mine")
  @ApiOperation({
    summary: "当前用户给出与收到的委托（分两组，各按开始时间倒序）",
  })
  @ApiOkResponse({ type: ApprovalDelegationMineDto })
  mine(@CurrentUser() user: AuthUser): Promise<ApprovalDelegationMineDto> {
    return this.delegations.mine(user);
  }

  @Get("effective")
  @ApiOperation({
    summary: "查询某受托人在指定时刻命中的有效委托（仅本人或 ADMIN）",
    description:
      "多命中取 startsAt 最新的一条；matchedCount 如实给出命中条数。",
  })
  @ApiOkResponse({ type: EffectiveApprovalDelegationDto })
  effective(
    @CurrentUser() user: AuthUser,
    @Query() query: EffectiveApprovalDelegationQueryDto,
  ): Promise<EffectiveApprovalDelegationDto> {
    return this.delegations.effective(user, query);
  }

  @Post()
  @WriteGuard("approval-delegation", { scope: "authenticated" })
  @ApiOperation({
    summary: "创建外出委托",
    description:
      "普通用户只能以自己为委托人，ADMIN 可代建；校验时间窗、不能委托给自己、" +
      "同一委托人同来源的有效时间窗不得重叠（重叠 409）。",
  })
  @ApiCreatedResponse({ type: ApprovalDelegationViewDto })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateApprovalDelegationDto,
  ): Promise<ApprovalDelegationViewDto> {
    return this.delegations.create(user, dto);
  }

  @Patch(":id")
  @WriteGuard("approval-delegation", { scope: "authenticated" })
  @ApiOperation({ summary: "局部更新委托（仅委托人本人或 ADMIN）" })
  @ApiOkResponse({ type: ApprovalDelegationViewDto })
  update(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateApprovalDelegationDto,
  ): Promise<ApprovalDelegationViewDto> {
    return this.delegations.update(user, id, dto);
  }

  @Delete(":id")
  @WriteGuard("approval-delegation", { scope: "authenticated" })
  @HttpCode(204)
  @ApiOperation({ summary: "删除委托（仅委托人本人或 ADMIN）" })
  @ApiNoContentResponse({ description: "已删除" })
  remove(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    return this.delegations.remove(user, id);
  }

  @Post(":id/notify")
  @WriteGuard("approval-delegation", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "手动把委托摘要发给受托人（仅委托人本人或 ADMIN）",
    description:
      "不受自动提醒节流约束；投递成功才刷新 lastNotifiedAt，失败如实回传 reason。",
  })
  @ApiOkResponse({ type: NotifyApprovalDelegationResultDto })
  notify(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<NotifyApprovalDelegationResultDto> {
    return this.delegations.notifyDelegate(user, id);
  }
}
