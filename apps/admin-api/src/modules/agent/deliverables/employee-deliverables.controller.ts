import { Controller, Get, Param, Query } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  EmployeeDeliverablesPageDto,
  EmployeeDeliverablesQueryDto,
} from "./dto/employee-deliverables.dto";
import { AgentDeliverablesService } from "./deliverables.service";

/**
 * Wave 38（W38-2 / r74 P0-2）：员工产出读面 `GET /api/employees/:id/deliverables`。
 *
 * ## 为什么放在 `agent/deliverables` 而不是 `employee.controller.ts`
 *
 * 数据源是 `AgentDeliverablesService`（本切片自有服务，已由
 * `AgentDeliverablesModule` 注册进 `AppModule`）。若挂到 `EmployeeController`，
 * 就需要把该服务（以及 `EmployeeGrant` / `Employee` 仓储）再注册进
 * `EmployeeModule`——而 `employee.module.ts` 由 lead 收口、本切片不得修改。
 * 放在本模块 = **零装配改动**即可上线，也避免与员工管理面（写面 ADMIN-only）
 * 混在一个 controller 里。
 *
 * ## 鉴权口径（与 `employee.controller.ts` 上一轮的收窄同源，但更严）
 *
 * 类级 `@Roles(ADMIN, USER)`（全局 `JwtAuthGuard` + `RolesGuard` 随后强制）；
 * 非 ADMIN 的**数据归属**收窄在 service 层：只有对该员工持有**有效 grant** 的
 * 用户能读（`assertEmployeeReadable`），其余与「员工不存在」同形 404。
 * 刻意不退到「登录即可读全员」——上一轮刚把 `/employees` 的全员可读收窄成
 * 窄投影，产出面回的是具体文件路径，必须比名册更严。
 */
@ApiTags("Employee Deliverables")
@ApiBearerAuth()
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("employees")
export class EmployeeDeliverablesController {
  constructor(private readonly deliverables: AgentDeliverablesService) {}

  @Get(":id/deliverables")
  @ApiOperation({
    summary: "某员工过去 N 天交付了什么（按时间倒序；ADMIN 或有效授权持有者）",
  })
  @ApiOkResponse({
    type: EmployeeDeliverablesPageDto,
    description:
      "data + 同窗口真实总数 + 钳制后的 limit/offset/days；无产出时 data=[] 且 total=0",
  })
  @ApiNotFoundResponse({
    description:
      "EMPLOYEE_NOT_FOUND：员工不存在、或当前用户对该员工没有有效授权（两者同形）",
  })
  list(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: EmployeeDeliverablesQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeDeliverablesPageDto> {
    return this.deliverables.listForEmployee(
      id,
      { days: query.days, limit: query.limit, offset: query.offset },
      user,
    );
  }
}
