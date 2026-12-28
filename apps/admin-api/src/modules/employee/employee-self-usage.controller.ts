import { Controller, Get, Param, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { EmployeeSelfUsageResponseDto } from "./dto/employee-self-usage.dto";
import { EmployeeSelfUsageService } from "./employee-self-usage.service";

/**
 * 员工本人 / 主管的「我的用量」读面：`GET /api/employees/:id/usage/self`。
 *
 * 与既有的成本 / 用量 ADMIN 端点（`/employee-cost-events`、
 * `/employee-cost-events/summary`、`/employees/:id/usage`）刻意分开：
 * 那三条仍是 ADMIN-only 运营读面，本端点只回**当前用户与这个员工之间**的三个数字，
 * 不降级也不复用它们的 @Roles。鉴权口径与 employee.controller.ts 一致（类级
 * JwtAuthGuard + @Roles，不自造 guard）。
 *
 * 为什么单独一个 controller 而不是往 employee.controller.ts 加方法：那个文件的
 * 构造器被既有单测按位置实例化，往里加依赖会连带改别人的测试文件；本切片自洽。
 */
@ApiTags("Employee")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("employees")
export class EmployeeSelfUsageController {
  constructor(private readonly selfUsage: EmployeeSelfUsageService) {}

  @Get(":id/usage/self")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "我的用量（今日已用 / 本月已用 / 剩余额度，单位 RU）：本人被授权的员工可读，ADMIN 可读任意",
  })
  @ApiOkResponse({ type: EmployeeSelfUsageResponseDto })
  @ApiNotFoundResponse({ description: "EMPLOYEE_NOT_FOUND：员工不存在" })
  @ApiForbiddenResponse({
    description:
      "EMPLOYEE_GRANT_MISSING：当前用户对该员工没有 active 且未过期的授权（ADMIN 不受此限）",
  })
  async getSelfUsage(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeSelfUsageResponseDto> {
    return this.selfUsage.getSelfUsage(id, user);
  }
}
