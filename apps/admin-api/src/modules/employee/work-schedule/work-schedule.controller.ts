import { Body, Controller, Get, Param, Put, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  EmployeeWorkScheduleResponseDto,
  toEmployeeWorkScheduleDto,
  UpsertEmployeeWorkScheduleDto,
} from "./dto/work-schedule.dto";
import { EmployeeWorkScheduleService } from "./work-schedule.service";

/**
 * Wave 21（w21-work-schedule）：数字员工工作时段窗 REST 面。
 *
 * 路由段：`/api/employees/:id/work-schedule`
 *  - GET  / → 当前配置（未配置返回 null，语义 = 默认全时允许）
 *  - PUT  / → 新建或更新（仅 ADMIN 可写）
 *
 * 权限：class 级 JwtAuthGuard + RolesGuard + Roles(ADMIN, USER)（读）；
 * PUT 的 handler 级 @Roles(ADMIN) 覆盖 class 级（getAllAndOverride 取 handler）。
 */
@ApiTags("Employee Work Schedule")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("employees/:id/work-schedule")
export class EmployeeWorkScheduleController {
  constructor(private readonly workSchedules: EmployeeWorkScheduleService) {}

  @Get()
  @ApiOperation({ summary: "读取员工工作时段窗（未配置 = 默认全时允许）" })
  @ApiOkResponse({ type: EmployeeWorkScheduleResponseDto })
  async get(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<EmployeeWorkScheduleResponseDto | null> {
    const row = await this.workSchedules.getByEmployee(id);
    return row ? toEmployeeWorkScheduleDto(row) : null;
  }

  @Put()
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "保存员工工作时段窗（仅 ADMIN）" })
  @ApiOkResponse({ type: EmployeeWorkScheduleResponseDto })
  @ApiBadRequestResponse({
    description: "WORK_SCHEDULE_INVALID：工作时段配置不合法",
  })
  @ApiNotFoundResponse({
    description: "WORK_SCHEDULE_EMPLOYEE_NOT_FOUND：员工不存在",
  })
  async upsert(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpsertEmployeeWorkScheduleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeWorkScheduleResponseDto> {
    const saved = await this.workSchedules.upsert(id, dto, user);
    return toEmployeeWorkScheduleDto(saved);
  }
}
