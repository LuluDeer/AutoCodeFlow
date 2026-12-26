import { Controller, Get, Param, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type {
  ApiKeyUser,
  AuthUser,
} from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  PresenceActiveSessionDto,
  PresenceEmployeeDetailResponseDto,
  PresenceEmployeeDutySummaryDto,
  PresenceEmployeeItemDto,
  PresenceExecutorSummaryDto,
  PresenceOverviewResponseDto,
  PresencePersonalNodeDto,
} from "./dto/presence.dto";
import { PresenceService } from "./presence.service";

/**
 * W44-9（r78 G10）：员工 / 会话 / 节点在场与运行状态只读接口 —— `/api/presence`。
 *
 * 严格只读（零写操作，不挂 `@WriteGuard`）：
 * - `GET /api/presence/overview`：工作台在场概览（执行器池 + 个人节点 + 数字员工 + 活跃会话）；
 * - `GET /api/presence/employees/:id`：单个数字员工实时在场与繁忙度详情（按 grant/ADMIN 收窄，无权同形 404）。
 */
@ApiTags("Presence")
@ApiBearerAuth()
@ApiExtraModels(
  PresencePersonalNodeDto,
  PresenceExecutorSummaryDto,
  PresenceEmployeeItemDto,
  PresenceActiveSessionDto,
  PresenceEmployeeDutySummaryDto,
  PresenceOverviewResponseDto,
  PresenceEmployeeDetailResponseDto,
)
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("presence")
export class PresenceController {
  constructor(private readonly presenceService: PresenceService) {}

  @Get("overview")
  @ApiOperation({
    summary: "获取统一工作台在场与运行状态概览",
    description:
      "聚合执行器池存活/繁忙计数、个人节点在线状态（沿用 90s 心跳阈值）、当前用户有授权（或 ADMIN 全部）的数字员工在场状态、以及当前用户运行中或待审批的会话摘要（最多 20 条）。辅助表异常时降级返回并标记 degraded=true。",
  })
  @ApiOkResponse({
    type: PresenceOverviewResponseDto,
    description: "实时工作台在场概览",
  })
  getOverview(
    @CurrentUser() viewer?: AuthUser | ApiKeyUser | null,
  ): Promise<PresenceOverviewResponseDto> {
    return this.presenceService.getOverview(viewer);
  }

  @Get("employees/:id")
  @ApiOperation({
    summary: "获取单个数字员工实时在场与繁忙度详情",
    description:
      "返回单个数字员工的实时在场状态、活跃/运行中会话数、待审批与待人工裁决计数、值守巡检摘要、绑定节点在线详情及可见活跃会话列表。普通用户仅限已发布且持有效授权的员工，无权与不存在同形返回 404 EMPLOYEE_NOT_FOUND。",
  })
  @ApiOkResponse({
    type: PresenceEmployeeDetailResponseDto,
    description: "单个数字员工在场与繁忙度详情",
  })
  @ApiNotFoundResponse({
    description:
      "EMPLOYEE_NOT_FOUND：员工不存在或当前用户无访问授权（同形 404）",
  })
  getEmployeeDetail(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() viewer?: AuthUser | ApiKeyUser | null,
  ): Promise<PresenceEmployeeDetailResponseDto> {
    return this.presenceService.getEmployeeDetail(id, viewer);
  }
}
