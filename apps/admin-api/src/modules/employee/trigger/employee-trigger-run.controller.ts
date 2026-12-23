import { Controller, Get, Param, Query, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  TriggerRunListQueryDto,
  TriggerRunListResponseDto,
  TriggerRunItemDto,
} from "../dto/employee-trigger-run.dto";
import { EmployeeTriggerRunService } from "./employee-trigger-run.service";

/**
 * R40-S2：值守运行记录只读 API（ADMIN-only，与既有 `employees/:id/triggers`
 * 读面同口径）。
 *
 * 类级 `@Controller()` 留空、方法级写全路径（同 WorkItemController 先例）：
 * 两条路由分属 `/employees/...` 与 `/employee-trigger-runs/...` 两个前缀。
 * 全部为 GET 只读，不加 `@WriteGuard`；不新增任何写端点。
 */
@ApiTags("EmployeeTriggerRun")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller()
export class EmployeeTriggerRunController {
  constructor(private readonly runs: EmployeeTriggerRunService) {}

  @Get("employees/:employeeId/triggers/:triggerId/runs")
  @ApiOperation({
    summary: "触发器值守运行记录列表（分页 + 状态筛选，按开始时间倒序）",
  })
  @ApiOkResponse({ type: TriggerRunListResponseDto })
  @ApiNotFoundResponse({
    description: "EMPLOYEE_NOT_FOUND / EMPLOYEE_TRIGGER_NOT_FOUND",
  })
  list(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Param("triggerId", ParseUuidShapePipe) triggerId: string,
    @Query() query: TriggerRunListQueryDto,
  ): Promise<TriggerRunListResponseDto> {
    return this.runs.listRuns(employeeId, triggerId, {
      page: query.page,
      pageSize: query.pageSize,
      status: query.status,
    });
  }

  @Get("employee-trigger-runs/:id")
  @ApiOperation({ summary: "触发运行记录单条详情" })
  @ApiOkResponse({ type: TriggerRunItemDto })
  @ApiNotFoundResponse({ description: "TRIGGER_RUN_NOT_FOUND" })
  get(@Param("id", ParseUuidShapePipe) id: string): Promise<TriggerRunItemDto> {
    return this.runs.getRun(id);
  }
}
