import { Controller, Get, Param, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import { Roles } from "../../../common/decorators/roles.decorator";
import { ParseIntShapePipe } from "../../../common/pipes/parse-int-shape.pipe";
import { UserRole } from "../entities/user.entity";
import { OffboardingReportService } from "./offboarding-report.service";
import { OffboardingReportListDto } from "./dto/offboarding-report.dto";

/**
 * R40-S11：离职交接报告读面（ADMIN-only）。
 *
 * 独立控制器以避免改 `UsersController` 的既有构造函数/依赖装配；路由
 * `GET /users/:id/offboarding-reports` 两段式，与 `GET /users/:id` 单段
 * 不冲突。写端点（POST `:id/offboard`）仍在 `UsersController`，鉴权口径一致。
 */
@ApiTags("Users")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("users")
export class OffboardingController {
  constructor(private readonly reportService: OffboardingReportService) {}

  @Get(":id/offboarding-reports")
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiOkResponse({ type: OffboardingReportListDto })
  @ApiOperation({
    summary: "查询某用户最近的离职资产回收交接报告（最近 20 条，倒序）",
  })
  async listReports(
    @Param("id", ParseIntShapePipe) id: number,
  ): Promise<OffboardingReportListDto> {
    const items = await this.reportService.listForUser(id);
    return { items: items.map((row) => this.reportService.toDto(row)) };
  }
}
