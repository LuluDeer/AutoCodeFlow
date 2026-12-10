import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { EmployeeDeskService } from "./employee-desk.service";
import {
  EmployeeDeskListDto,
  EmployeeDeskListQueryDto,
  EmployeeDeskSessionListDto,
  EmployeeDeskSessionStartedDto,
  EmployeeDeskStartSessionRequestDto,
  EmployeeDeskSessionsQueryDto,
} from "./dto/employee-desk.dto";

/**
 * 员工工位 v1（切片 A）：使用者面向的「我的员工」入口。
 *
 * 路由前缀 `/api/employee-desk`（全局前缀 `api`）。不用 `/employees/desk` 是
 * 为避开 `EmployeeController` 的 `@Get(":id")` 路由吞噬（§2.2 说明）。
 *
 * 鉴权口径与 employee.controller.ts 一致：类级 JwtAuthGuard；`@Roles(ADMIN, USER)`；
 * 经 `@CurrentUser()` 注入当前用户。不自造 guard。
 */
@ApiTags("EmployeeDesk")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("employee-desk")
export class EmployeeDeskController {
  constructor(private readonly desk: EmployeeDeskService) {}

  @Get()
  @ApiOperation({ summary: "我的可用员工列表" })
  @ApiOkResponse({ type: EmployeeDeskListDto })
  listDesk(
    @Query() query: EmployeeDeskListQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.desk.listDesk(user, {
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Post(":employeeId/sessions")
  @ApiOperation({ summary: "以员工身份发起会话" })
  @ApiCreatedResponse({ type: EmployeeDeskSessionStartedDto })
  startSession(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Body() dto: EmployeeDeskStartSessionRequestDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.desk.startSession(employeeId, dto, user);
  }

  @Get(":employeeId/sessions")
  @ApiOperation({ summary: "我的该员工会话历史" })
  @ApiOkResponse({ type: EmployeeDeskSessionListDto })
  listHistory(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Query() query: EmployeeDeskSessionsQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.desk.listHistory(employeeId, user, {
      page: query.page,
      pageSize: query.pageSize,
    });
  }
}
