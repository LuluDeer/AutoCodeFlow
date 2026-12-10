import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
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
import { EmployeeGrantRequestService } from "./employee-grant-request.service";
import {
  EmployeeGrantRequestApproveResponseDto,
  EmployeeGrantRequestBatchDecisionDto,
  EmployeeGrantRequestBatchResultDto,
  EmployeeGrantRequestDecisionDto,
  EmployeeGrantRequestListDto,
  EmployeeGrantRequestListQueryDto,
  EmployeeGrantRequestRejectResponseDto,
  EmployeeGrantRequestSummaryDto,
} from "./dto/employee-grant-request.dto";

/**
 * R347 切片 A：员工授权申请管理员面（契约 §2.1 A-3）。
 *
 * 路由前缀 `/api/employee-grant-requests`（全局前缀 `api`）。类级
 * `JwtAuthGuard` + 全部端点 `@Roles(UserRole.ADMIN)`：申请队列与审批是管理员
 * 写面；业务用户只走 `/api/employee-desk/*`。
 */
@ApiTags("EmployeeGrantRequest")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("employee-grant-requests")
export class EmployeeGrantRequestController {
  constructor(private readonly requests: EmployeeGrantRequestService) {}

  @Get()
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "员工授权申请队列（status 过滤，requestedAt 倒序）",
  })
  @ApiOkResponse({ type: EmployeeGrantRequestListDto })
  list(@Query() query: EmployeeGrantRequestListQueryDto) {
    return this.requests.listAdmin({
      status: query.status,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get("summary")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "待审批申请数（员工列表页角标）" })
  @ApiOkResponse({ type: EmployeeGrantRequestSummaryDto })
  summary() {
    return this.requests.summary();
  }

  @Post("batch-approve")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({ summary: "批量批准授权申请（逐条独立事务，可部分成功）" })
  @ApiOkResponse({ type: EmployeeGrantRequestBatchResultDto })
  batchApprove(
    @Body() dto: EmployeeGrantRequestBatchDecisionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.requests.approveMany(dto.ids, dto, user);
  }

  @Post("batch-reject")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({ summary: "批量拒绝授权申请（逐条独立事务，可部分成功）" })
  @ApiOkResponse({ type: EmployeeGrantRequestBatchResultDto })
  batchReject(
    @Body() dto: EmployeeGrantRequestBatchDecisionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.requests.rejectMany(dto.ids, dto, user);
  }

  @Post(":id/approve")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({ summary: "批准授权申请（幂等复用既有 active grant）" })
  @ApiOkResponse({ type: EmployeeGrantRequestApproveResponseDto })
  approve(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: EmployeeGrantRequestDecisionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.requests.approve(id, dto, user);
  }

  @Post(":id/reject")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({ summary: "拒绝授权申请（仅 pending 可拒）" })
  @ApiOkResponse({ type: EmployeeGrantRequestRejectResponseDto })
  reject(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: EmployeeGrantRequestDecisionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.requests.reject(id, dto, user);
  }
}
