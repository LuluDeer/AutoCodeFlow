import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Put,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  EmployeeEnvBindingListDto,
  EmployeeEnvBindingViewDto,
  RemoveEmployeeEnvBindingResultDto,
  UpsertEmployeeEnvBindingBodyDto,
} from "./dto/employee-env-binding.dto";
import { EmployeeEnvBindingsService } from "./employee-env-bindings.service";

/**
 * W44-16（r78 G8）：数字员工受控环境变量与凭据引用绑定 HTTP 面。
 *
 * 鉴权口径与 `EmployeeBudgetController` / `EmployeeLeaseController` /
 * `EmployeeAppointmentController` 一致：类级 `JwtAuthGuard` + `RolesGuard` +
 * `@Roles(UserRole.ADMIN)`（不与 `@WriteGuard` 共存，符合 `write-guard-coverage.spec.ts`
 * 角色门控不冗余规则；同时服务层仍做 ADMIN / 员工管理者纵深防御校验）。
 */
@ApiTags("EmployeeEnvBindings")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller("employees/:employeeId/env-bindings")
export class EmployeeEnvBindingsController {
  constructor(private readonly envBindings: EmployeeEnvBindingsService) {}

  @Get()
  @ApiOperation({
    summary:
      "列出数字员工的受控环境变量与凭据引用绑定（安全读面，绝不返回明文凭据）",
  })
  @ApiParam({
    name: "employeeId",
    format: "uuid",
    description: "数字员工 ID",
  })
  @ApiOkResponse({ type: EmployeeEnvBindingListDto })
  @ApiNotFoundResponse({ description: "EMPLOYEE_NOT_FOUND：员工不存在" })
  list(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeEnvBindingListDto> {
    return this.envBindings.listForEmployee(employeeId, user);
  }

  @Put(":envKey")
  @ApiOperation({
    summary: "新增或更新数字员工的受控环境变量 / 凭据引用绑定",
  })
  @ApiParam({
    name: "employeeId",
    format: "uuid",
    description: "数字员工 ID",
  })
  @ApiParam({
    name: "envKey",
    description:
      "环境变量键名（匹配 ^[A-Z][A-Z0-9_]{1,63}$，禁止覆盖危险系统与平台保留变量）",
    example: "ERP_API_BASE_URL",
  })
  @ApiOkResponse({ type: EmployeeEnvBindingViewDto })
  @ApiBadRequestResponse({
    description:
      "VALIDATION_FAILED：键名非法、命中禁止系统变量或 plain_config 含疑似密钥",
  })
  @ApiNotFoundResponse({ description: "EMPLOYEE_NOT_FOUND：员工不存在" })
  @ApiUnprocessableEntityResponse({
    description:
      "RELATED_RESOURCE_NOT_FOUND：引用的用户凭据不存在、已撤销、已过期或刷新失败",
  })
  upsert(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Param("envKey") envKey: string,
    @Body() body: UpsertEmployeeEnvBindingBodyDto,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeEnvBindingViewDto> {
    return this.envBindings.upsertBinding(
      employeeId,
      {
        envKey,
        valueKind: body.valueKind,
        plainValue: body.plainValue,
        credentialId: body.credentialId,
        description: body.description,
        enabled: body.enabled,
      },
      user,
    );
  }

  @Delete(":envKey")
  @ApiOperation({
    summary: "删除数字员工的受控环境变量 / 凭据引用绑定",
  })
  @ApiParam({
    name: "employeeId",
    format: "uuid",
    description: "数字员工 ID",
  })
  @ApiParam({
    name: "envKey",
    description: "环境变量键名",
    example: "ERP_API_BASE_URL",
  })
  @ApiOkResponse({ type: RemoveEmployeeEnvBindingResultDto })
  @ApiBadRequestResponse({ description: "VALIDATION_FAILED：envKey 格式非法" })
  @ApiNotFoundResponse({
    description: "EMPLOYEE_NOT_FOUND 或目标环境变量绑定不存在",
  })
  remove(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Param("envKey") envKey: string,
    @CurrentUser() user: AuthUser,
  ): Promise<RemoveEmployeeEnvBindingResultDto> {
    return this.envBindings.removeBinding(employeeId, envKey, user);
  }
}
