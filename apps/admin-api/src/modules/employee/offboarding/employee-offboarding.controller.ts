import { Controller, Get, Param, UseGuards } from "@nestjs/common";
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
import { OffboardingChecklistDto } from "./dto/employee-offboarding.dto";
import { EmployeeOffboardingService } from "./employee-offboarding.service";

/**
 * 员工归档停机读面：`GET /api/employees/:id/offboarding-checklist`。
 *
 * 口径与 employee.controller.ts 一致：类级 JwtAuthGuard、写面才 ADMIN；本端点
 * 是**只读盘点**，但仍按 ADMIN 收口——它暴露的是「这个人身上还挂着多少条委派 /
 * 请示 / 租约」，属于运营视角，普通成员不需要看。
 *
 * 为什么单独一个 controller 而不是往 employee.controller.ts 加方法：那是别人
 * 正在改的文件（lead 收口），停机的读写面在本切片内自洽。
 */
@ApiTags("Employee")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("employees")
export class EmployeeOffboardingController {
  constructor(private readonly offboarding: EmployeeOffboardingService) {}

  @Get(":id/offboarding-checklist")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "员工归档停机盘点（只读：在办工作项 / 未收尾委派 / 未决请示 / 启用章程 / 有效租约）",
  })
  @ApiOkResponse({ type: OffboardingChecklistDto })
  @ApiNotFoundResponse({ description: "EMPLOYEE_NOT_FOUND：员工不存在" })
  async getChecklist(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<OffboardingChecklistDto> {
    return this.offboarding.checklist(id);
  }
}
