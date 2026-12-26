import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Put,
  Query,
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
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  EmployeeInputSchemaResponseDto,
  GetEmployeeInputSchemaQueryDto,
  UpdateEmployeeInputSchemaDto,
} from "./dto/employee-input-schema.dto";
import { EmployeeInputSchemaService } from "./employee-input-schema.service";

/**
 * W47-5（UX-F5）：数字员工结构化启动参数 Schema 读面控制器。
 *
 * `GET /api/employees/:employeeId/input-schema`：
 *  - 管理员与拥有有效 `employee_grant` 的普通用户均可读取，供工作台启动前渲染结构化表单；
 *  - 写面独立拆至 `EmployeeInputSchemaAdminController`（类级 `@Roles(UserRole.ADMIN)`），
 *    读/写边界与管理面角色门控清晰分离。
 */
@ApiTags("Employee Input Schema")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("employees/:employeeId/input-schema")
export class EmployeeInputSchemaController {
  constructor(
    private readonly inputSchemaService: EmployeeInputSchemaService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      "读取数字员工最新/指定版本的结构化启动参数 Schema（前端工作台据此渲染启动表单）",
  })
  @ApiParam({
    name: "employeeId",
    description: "数字员工 ID（UUID）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: EmployeeInputSchemaResponseDto,
    description:
      "命中的版本信息与结构化启动表单 Schema（未配置时 inputSchema 为 null）",
  })
  @ApiNotFoundResponse({
    description: "员工不存在、无访问授权或指定版本不存在",
  })
  getInputSchema(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Query() query: GetEmployeeInputSchemaQueryDto,
    @CurrentUser() viewer: AuthUser,
  ): Promise<EmployeeInputSchemaResponseDto> {
    return this.inputSchemaService.getInputSchema(employeeId, viewer, {
      versionId: query?.versionId,
    });
  }
}

/**
 * W47-5（UX-F5）：数字员工结构化启动参数 Schema 管理写面控制器。
 *
 * 类级 `@Roles(UserRole.ADMIN)`（不叠加 `@WriteGuard`），严守「`@Roles` 不与 `@WriteGuard` 共存」
 * 且自动满足 `write-guard-coverage.spec.ts` 管理面写端点的角色校验。
 */
@ApiTags("Employee Input Schema")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller("employees/:employeeId/input-schema")
export class EmployeeInputSchemaAdminController {
  constructor(
    private readonly inputSchemaService: EmployeeInputSchemaService,
  ) {}

  @Put()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "保存或清空数字员工最新/指定版本的结构化启动参数 Schema（仅管理员）",
  })
  @ApiParam({
    name: "employeeId",
    description: "数字员工 ID（UUID）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: EmployeeInputSchemaResponseDto,
    description: "保存后的版本信息与结构化启动表单 Schema",
  })
  @ApiBadRequestResponse({
    description: "inputSchema 字段结构、选项枚举、默认值或正则规则非法",
  })
  @ApiNotFoundResponse({
    description: "员工或目标版本不存在",
  })
  updateInputSchema(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Body() dto: UpdateEmployeeInputSchemaDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<EmployeeInputSchemaResponseDto> {
    return this.inputSchemaService.updateInputSchema(employeeId, dto, actor);
  }
}
