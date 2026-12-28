import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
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
  EmployeePreflightRequestDto,
  EmployeePreflightResponseDto,
} from "./dto/employee-preflight.dto";
import { EmployeePreflightService } from "./employee-preflight.service";

/**
 * FEAT-EMPLOYEE-PLAYGROUND：数字员工发布前体检与策略预演 HTTP 控制器。
 *
 * - 路由：`POST /api/employees/:employeeId/preflight`；
 * - 鉴权：类级 `JwtAuthGuard` + `RolesGuard` + `@Roles(UserRole.ADMIN)`（不叠加 `@WriteGuard`，
 *   与 `write-guard-coverage.spec.ts` / `route-authz-matrix.spec.ts` 角色门控口径保持一致）；
 * - 语义：严格只读、零副作用，不落库、不入队、不泄露任何凭据明文。
 */
@ApiTags("EmployeePreflight")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller("employees/:employeeId/preflight")
export class EmployeePreflightController {
  constructor(private readonly preflightService: EmployeePreflightService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "执行数字员工发布前体检与策略预演（严格只读、零副作用）",
    description:
      "一次性评估版本配置完整度、结构化入参 input_schema 校验、核心工具权限决策矩阵、环境变量与凭据健康状态（绝不回传明文）及最严沙箱交集策略快照，并生成安全 Prompt 预览。",
  })
  @ApiParam({
    name: "employeeId",
    format: "uuid",
    description: "数字员工 ID（UUID）",
  })
  @ApiOkResponse({
    type: EmployeePreflightResponseDto,
    description: "发布前体检完整报告（含就绪度结论、0..100 评分与五维明细）",
  })
  @ApiBadRequestResponse({
    description:
      "请求参数格式不合法（如非 UUID 的 versionId / projectId 或超长 samplePrompt）",
  })
  @ApiForbiddenResponse({
    description: "仅管理员（ADMIN）可执行数字员工发布前体检",
  })
  @ApiNotFoundResponse({
    description: "EMPLOYEE_NOT_FOUND 或 EMPLOYEE_VERSION_NOT_FOUND",
  })
  runPreflight(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Body() dto: EmployeePreflightRequestDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<EmployeePreflightResponseDto> {
    return this.preflightService.runPreflight(employeeId, dto ?? {}, actor);
  }
}
