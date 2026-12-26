import { Controller, Get, Param, Post, Query, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { Roles } from "../../../common/decorators/roles.decorator";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeAppointmentService } from "./employee-appointment.service";
import {
  EmployeeAppointmentListDto,
  EmployeeReactivateResultDto,
  ListAppointmentsQueryDto,
} from "./dto/employee-appointment.dto";

/**
 * W43-A：员工人事生命周期面（`/api/employees/:id/appointments` 时间线只读 +
 * `/api/employees/:id/reactivate` 复职写面）。
 *
 * 鉴权口径与 EmployeeOffboardingController 一致：类级 JwtAuthGuard，两个端点
 * 都按 ADMIN 收口——时间线暴露的是人事事件，复职是写操作，普通成员均不需要。
 */
@ApiTags("Employee")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("employees")
export class EmployeeAppointmentController {
  constructor(private readonly appointments: EmployeeAppointmentService) {}

  @Get(":id/appointments")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "员工任免/异动时间线（按生效时刻倒序）" })
  @ApiOkResponse({ type: EmployeeAppointmentListDto })
  @ApiNotFoundResponse({ description: "EMPLOYEE_NOT_FOUND：员工不存在" })
  listAppointments(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: ListAppointmentsQueryDto,
  ): Promise<EmployeeAppointmentListDto> {
    return this.appointments.listAppointments(id, query.limit);
  }

  @Post(":id/reactivate")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "复职：archived 员工条件复活为 draft（不自动恢复触发器/章程/授权/旧委派）",
  })
  @ApiOkResponse({ type: EmployeeReactivateResultDto })
  @ApiNotFoundResponse({ description: "EMPLOYEE_NOT_FOUND：员工不存在" })
  reactivate(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeReactivateResultDto> {
    return this.appointments.reactivate(id, user);
  }
}
