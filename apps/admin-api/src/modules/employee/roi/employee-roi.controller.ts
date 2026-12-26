import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import { UserRole } from "../../users/entities/user.entity";
import {
  EmployeeRoiScorecardDto,
  EmployeeRoiScorecardQueryDto,
} from "./dto/employee-roi.dto";
import { EmployeeRoiService } from "./employee-roi.service";

/**
 * INNOV-16：企业数字员工效能与投资回报（ROI）记分卡管理端点（ADMIN-only，纯只读、零迁移）。
 *
 * 路由（挂全局前缀 `/api`）：`GET /api/employees/analytics/roi-scorecard?days=30`
 *
 * 装配提示：建议在 `AppModule.imports` 中置于 `EmployeeModule` 之前，确保静态路由
 * `employees/analytics/*` 优先于参数路由 `employees/:id/*` 注册。
 */
@ApiTags("Employee")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller("employees/analytics")
export class EmployeeRoiController {
  constructor(private readonly roiService: EmployeeRoiService) {}

  @Get("roi-scorecard")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "获取企业数字员工效能与 ROI 记分卡（ADMIN）",
    description:
      "基于近 N 天（默认 30，1..90）的数字员工名册、会话执行结果、交付物产出、人工审批介入、AI 用量台账与模型价目表，" +
      "只读聚合并评定 S / A / B / needs_tuning 效能档位、估算节省工时与单交付物成本，输出中英文双语调优建议。",
  })
  @ApiBadRequestResponse({
    description: "查询参数校验失败（days 需为 1..90 整数）",
  })
  @ApiForbiddenResponse({
    description: "仅 ADMIN 可访问企业数字员工 ROI 记分卡",
  })
  @ApiOkResponse({ type: EmployeeRoiScorecardDto })
  async getRoiScorecard(
    @Query() query: EmployeeRoiScorecardQueryDto,
  ): Promise<EmployeeRoiScorecardDto> {
    return this.roiService.getScorecard(query?.days);
  }
}
