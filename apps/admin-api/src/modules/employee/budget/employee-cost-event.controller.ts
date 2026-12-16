import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import {
  EmployeeCostEventListDto,
  EmployeeCostEventListQueryDto,
  EmployeeCostEventSummaryDto,
  EmployeeCostEventSummaryQueryDto,
} from "./dto/employee-cost-event.dto";
import { EmployeeCostEventService } from "./employee-cost-event.service";

/**
 * P3-C · 决策 D-39「先做成本可见」：成本事件**只读**报表 HTTP 面（ADMIN-only）。
 *
 * 与 `WorkItemBudgetAutomationController`（写面 reserve/settle）刻意分成两个文件：
 * 路由鉴权矩阵按 controller 文件分级，读写面一个文件会让「只读」这条边界在
 * 矩阵里说不清；本控制器**没有任何写路由**，全部 GET。
 *
 * 鉴权口径与 `EmployeeBudgetController` 一致：类级 `JwtAuthGuard` +
 * `@Roles(UserRole.ADMIN)`，不挂 `@WriteGuard`（只读面无需写声明）。
 *
 * 错误口径：查询参数非法一律 400 `VALIDATION_FAILED`（时间窗解析在服务层抛
 * `AppError`，DTO 层由全局 ValidationPipe 抛），不新增错误码、不加新响应头。
 */
@ApiTags("EmployeeCostEvents")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("employee-cost-events")
export class EmployeeCostEventController {
  constructor(private readonly costEvents: EmployeeCostEventService) {}

  @Get()
  @ApiOperation({
    summary:
      "成本事件列表（scope / scopeId / workItemId / 时间窗 / 分页，只读）",
  })
  @ApiBadRequestResponse({
    description:
      "参数非法（VALIDATION_FAILED）：scope 非法、id 不是 UUID 形状、时间窗不可解析 / 起始晚于结束 / 跨度超过 366 天、分页越界",
  })
  @ApiOkResponse({ type: EmployeeCostEventListDto })
  list(
    @Query() query: EmployeeCostEventListQueryDto,
  ): Promise<EmployeeCostEventListDto> {
    return this.costEvents.list(query);
  }

  @Get("summary")
  @ApiOperation({
    summary:
      "成本事件汇总（总额 / 条数 / 按 scope / 按天，同一过滤条件下 SQL 聚合）",
  })
  @ApiBadRequestResponse({
    description:
      "参数非法（VALIDATION_FAILED）：过滤参数非法（与列表同一套时间窗口径）",
  })
  @ApiOkResponse({ type: EmployeeCostEventSummaryDto })
  summary(
    @Query() query: EmployeeCostEventSummaryQueryDto,
  ): Promise<EmployeeCostEventSummaryDto> {
    return this.costEvents.summary(query);
  }
}
