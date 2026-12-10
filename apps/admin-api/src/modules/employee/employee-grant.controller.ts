import {
  Controller,
  Get,
  Patch,
  Post,
  Body,
  Param,
  UseGuards,
} from "@nestjs/common";
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiOkResponse,
  ApiCreatedResponse,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { EmployeeGrantService } from "./employee-grant.service";
import {
  BatchCreateEmployeeGrantDto,
  BatchCreateEmployeeGrantResponseDto,
  BatchRevokeEmployeeGrantDto,
  BatchRevokeEmployeeGrantResponseDto,
  CreateEmployeeGrantDto,
  EmployeeGrantResponseDto,
  toEmployeeGrantDto,
  UpdateEmployeeGrantQuotaDto,
} from "./dto/employee-grant.dto";

/**
 * 切片 2（R283-A）：数字员工授权管理面。路由前缀 /api/employees（全局前缀 `api`）。
 *
 * 鉴权口径：类级 `JwtAuthGuard` + 全部端点 `@Roles(UserRole.ADMIN)`——授权
 * 涉及「谁能代表员工做事」，属管理员写面；读列表也仅 ADMIN（与员工管理写面一致）。
 */
@ApiTags("Employee")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("employees")
export class EmployeeGrantController {
  constructor(private readonly grantService: EmployeeGrantService) {}

  @Get(":id/grants")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "某员工的授权列表（新建在前）" })
  @ApiOkResponse({ type: [EmployeeGrantResponseDto] })
  async list(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<EmployeeGrantResponseDto[]> {
    const grants = await this.grantService.list(id);
    return grants.map((grant) => toEmployeeGrantDto(grant));
  }

  @Post(":id/grants")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "创建员工授权（收窄校验由 DB 触发器执行）" })
  @ApiCreatedResponse({ type: EmployeeGrantResponseDto })
  async create(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: CreateEmployeeGrantDto,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeGrantResponseDto> {
    return toEmployeeGrantDto(await this.grantService.create(id, dto, user));
  }

  @Post(":id/grants/batch")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "批量发放员工授权（幂等跳过已有 active 授权）" })
  @ApiCreatedResponse({ type: BatchCreateEmployeeGrantResponseDto })
  async batchCreate(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: BatchCreateEmployeeGrantDto,
    @CurrentUser() user: AuthUser,
  ): Promise<BatchCreateEmployeeGrantResponseDto> {
    return this.grantService.batchCreate(id, dto, user);
  }

  @Post(":id/grants/batch-revoke")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "批量撤销员工授权（幂等跳过无 active 授权的用户）" })
  @ApiCreatedResponse({ type: BatchRevokeEmployeeGrantResponseDto })
  async batchRevoke(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: BatchRevokeEmployeeGrantDto,
    @CurrentUser() user: AuthUser,
  ): Promise<BatchRevokeEmployeeGrantResponseDto> {
    return this.grantService.batchRevoke(id, dto, user);
  }

  @Patch(":id/grants/:grantId/quota")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "调整已发授权配额（省略不变 / null 清规则）" })
  @ApiOkResponse({ type: EmployeeGrantResponseDto })
  async updateQuota(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("grantId", ParseUuidShapePipe) grantId: string,
    @Body() dto: UpdateEmployeeGrantQuotaDto,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeGrantResponseDto> {
    return toEmployeeGrantDto(
      await this.grantService.updateQuota(id, grantId, dto, user),
    );
  }

  @Post(":id/grants/:grantId/revoke")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "撤销员工授权（条件写，仅 active 可撤销）" })
  @ApiCreatedResponse({ type: EmployeeGrantResponseDto })
  async revoke(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("grantId", ParseUuidShapePipe) grantId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeGrantResponseDto> {
    return toEmployeeGrantDto(
      await this.grantService.revoke(id, grantId, user),
    );
  }
}
