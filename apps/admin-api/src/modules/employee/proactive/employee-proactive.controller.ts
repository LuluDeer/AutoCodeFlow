import {
  Body,
  Controller,
  Get,
  Param,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  EmployeeProactiveMuteDto,
  EmployeeProactiveMuteUpdateDto,
  EmployeeProactiveReportListDto,
  EmployeeProactiveReportQueryDto,
} from "./dto/employee-proactive.dto";
import { EmployeeProactiveReportService } from "./employee-proactive-report.service";

/**
 * 员工主动汇报的**用户视角**读写面（Phase 3 最小主动闭环）。
 *
 * 路由前缀 `/api/employee-proactive`，与 `/employee-desk` 分开的理由同其先例：
 * `employees/:id` 的 `@Get(":id")` 会把同前缀的子路径吞掉。
 *
 * 三个端点全部只作用在**当前登录用户**上：静音开关按员工 × 用户一格，汇报记录
 * 只返回本人的行。鉴权沿用类级 `JwtAuthGuard` + `@Roles(ADMIN, USER)`，不自造
 * guard（与 `employee-desk.controller.ts` 同口径）。
 */
@ApiTags("EmployeeProactive")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("employee-proactive")
export class EmployeeProactiveController {
  constructor(private readonly reports: EmployeeProactiveReportService) {}

  @Get(":employeeId/mute")
  @ApiOperation({ summary: "查询我对该员工的主动汇报静音开关" })
  @ApiOkResponse({ type: EmployeeProactiveMuteDto })
  getMute(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeProactiveMuteDto> {
    return this.reports.getMute(user, employeeId);
  }

  @Put(":employeeId/mute")
  @ApiOperation({ summary: "设置我对该员工的主动汇报静音开关（幂等）" })
  @ApiOkResponse({ type: EmployeeProactiveMuteDto })
  setMute(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Body() body: EmployeeProactiveMuteUpdateDto,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeProactiveMuteDto> {
    return this.reports.setMute(user, employeeId, body.muted);
  }

  @Get(":employeeId/reports")
  @ApiOperation({ summary: "我的该员工主动汇报记录（含被抑制的记录）" })
  @ApiOkResponse({ type: EmployeeProactiveReportListDto })
  listReports(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Query() query: EmployeeProactiveReportQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeProactiveReportListDto> {
    return this.reports.listReports(user, employeeId, {
      page: query.page,
      pageSize: query.pageSize,
      status: query.status,
    });
  }
}
