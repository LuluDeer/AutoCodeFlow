import { Body, Controller, Post, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { BulkOpsService } from "./bulk-ops.service";
import { BulkRunResultDto } from "./dto/bulk-common.dto";
import { BulkWorkItemsDto } from "./dto/bulk-work-items.dto";
import { BulkNotificationsDto } from "./dto/bulk-notifications.dto";
import { BulkDelegationsDto } from "./dto/bulk-delegations.dto";

/**
 * 批量操作面（W4-10）。
 *
 * 三组端点都只认 JWT 当前用户身份：归属在服务层逐项校验，权限外条目进失败
 * 列表，绝不按传入标识查他人数据。建议把 `bulk-ops` 加入 JWT 仅放行路径表
 * （机器凭据不具备「人」的归属语义）。
 */
@ApiTags("Bulk Ops")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("bulk-ops")
export class BulkOpsController {
  constructor(private readonly bulkOps: BulkOpsService) {}

  @Post("work-items")
  @WriteGuard("bulk-ops", { scope: "authenticated" })
  @ApiOperation({
    summary: "工作项批量操作（改派 / 改状态 / 改优先级 / 关闭）",
    description:
      "逐项校验归属与状态机合法性；预览模式不落库，返回每项预计成败与原因。普通用户仅可操作本人授权覆盖员工名下的工作项。",
  })
  @ApiOkResponse({ type: BulkRunResultDto })
  runWorkItems(
    @CurrentUser() user: AuthUser,
    @Body() dto: BulkWorkItemsDto,
  ): Promise<BulkRunResultDto> {
    return this.bulkOps.runWorkItems(user, dto);
  }

  @Post("notifications")
  @WriteGuard("bulk-ops", { scope: "authenticated" })
  @ApiOperation({
    summary: "通知批量标已读",
    description:
      "仅更新当前用户本人的通知；他人通知 id 进失败列表。预览模式不落库，返回每项预计成败与原因。",
  })
  @ApiOkResponse({ type: BulkRunResultDto })
  runNotifications(
    @CurrentUser() user: AuthUser,
    @Body() dto: BulkNotificationsDto,
  ): Promise<BulkRunResultDto> {
    return this.bulkOps.runNotifications(user, dto);
  }

  @Post("delegations")
  @WriteGuard("bulk-ops", { scope: "authenticated" })
  @ApiOperation({
    summary: "委派批量取消",
    description:
      "仅取消待接收状态、且当前用户为发起人（或管理员）的委派单；逐项校验，失败项带原因。预览模式不落库。",
  })
  @ApiOkResponse({ type: BulkRunResultDto })
  runDelegations(
    @CurrentUser() user: AuthUser,
    @Body() dto: BulkDelegationsDto,
  ): Promise<BulkRunResultDto> {
    return this.bulkOps.runDelegations(user, dto);
  }
}
