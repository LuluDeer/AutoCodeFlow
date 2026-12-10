import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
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
import { EmployeeService } from "./employee.service";
import { EmployeeVersionService } from "./employee-version.service";
import { EmployeeUsageService } from "./employee-usage.service";
import {
  CreateEmployeeDto,
  UpdateEmployeeDto,
  CreateEmployeeVersionDto,
  UpdateEmployeeVersionDto,
  ListEmployeesQueryDto,
} from "./dto/employee.dto";
import {
  EmployeeResponseDto,
  EmployeeDetailResponseDto,
  EmployeeVersionResponseDto,
  EmployeePageDto,
  toEmployeeDto,
  toEmployeeDetailDto,
  toEmployeeListItemDto,
  toVersionDto,
} from "./dto/employee-response.dto";
import {
  EmployeeUsageQueryDto,
  EmployeeUsageResponseDto,
} from "./dto/employee-usage.dto";

/**
 * 切片 A：数字员工管理面。路由前缀 /api/employees（全局前缀 `api`）。
 *
 * 鉴权口径与 application.controller.ts 一致：类级 JwtAuthGuard；写面端点
 * `@Roles(UserRole.ADMIN)`；读面任意已认证用户。不自造 guard。
 */
@ApiTags("Employee")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("employees")
export class EmployeeController {
  constructor(
    private readonly employeeService: EmployeeService,
    private readonly versionService: EmployeeVersionService,
    private readonly usageService: EmployeeUsageService,
  ) {}

  @Get()
  @ApiOperation({
    summary: "获取员工列表（projectId / status / page / pageSize）",
  })
  @ApiOkResponse({ type: EmployeePageDto })
  async findAll(@Query() query: ListEmployeesQueryDto) {
    const result = await this.employeeService.findAll({
      projectId: query.projectId,
      status: query.status,
      page: query.page,
      pageSize: query.pageSize,
    });
    return {
      data: result.data.map(toEmployeeListItemDto),
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
    };
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "创建员工" })
  @ApiCreatedResponse({ type: EmployeeResponseDto })
  async create(
    @Body() dto: CreateEmployeeDto,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeResponseDto> {
    return toEmployeeDto(await this.employeeService.create(dto, user));
  }

  @Get(":id")
  @ApiOperation({ summary: "获取员工详情（含当前版本快照）" })
  @ApiOkResponse({ type: EmployeeDetailResponseDto })
  async findById(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<EmployeeDetailResponseDto> {
    const employee = await this.employeeService.findById(id);
    let currentVersion = null;
    if (employee.currentVersionId) {
      currentVersion = await this.versionService.findVersion(
        id,
        employee.currentVersionId,
      );
    }
    return toEmployeeDetailDto(employee, currentVersion);
  }

  @Get(":id/usage")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "获取员工使用情况（会话数 / 使用人数 / 决策分布 / 最近会话）",
  })
  @ApiOkResponse({ type: EmployeeUsageResponseDto })
  async getUsage(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: EmployeeUsageQueryDto,
  ): Promise<EmployeeUsageResponseDto> {
    return this.usageService.getUsage(id, { limit: query.limit });
  }

  @Patch(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "改名 / 改岗位 / 换头像" })
  @ApiOkResponse({ type: EmployeeResponseDto })
  async update(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateEmployeeDto,
  ): Promise<EmployeeResponseDto> {
    return toEmployeeDto(await this.employeeService.update(id, dto));
  }

  @Post(":id/archive")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "归档员工" })
  @ApiCreatedResponse({ type: EmployeeResponseDto })
  async archive(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeResponseDto> {
    return toEmployeeDto(await this.employeeService.archive(id, user));
  }

  @Get(":id/versions")
  @ApiOperation({ summary: "版本列表（版本号倒序）" })
  @ApiOkResponse({ type: [EmployeeVersionResponseDto] })
  async listVersions(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<EmployeeVersionResponseDto[]> {
    const versions = await this.versionService.listVersions(id);
    return versions.map(toVersionDto);
  }

  @Post(":id/versions")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "创建草稿版本（version 自动 +1）" })
  @ApiCreatedResponse({ type: EmployeeVersionResponseDto })
  async createVersion(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: CreateEmployeeVersionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeVersionResponseDto> {
    return toVersionDto(await this.versionService.createDraft(id, dto, user));
  }

  @Get(":id/versions/:vid")
  @ApiOperation({ summary: "版本详情" })
  @ApiOkResponse({ type: EmployeeVersionResponseDto })
  async findVersion(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("vid", ParseUuidShapePipe) vid: string,
  ): Promise<EmployeeVersionResponseDto> {
    return toVersionDto(await this.versionService.findVersion(id, vid));
  }

  @Patch(":id/versions/:vid")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "更新草稿版本（仅 draft 可改）" })
  @ApiOkResponse({ type: EmployeeVersionResponseDto })
  async updateVersion(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("vid", ParseUuidShapePipe) vid: string,
    @Body() dto: UpdateEmployeeVersionDto,
  ): Promise<EmployeeVersionResponseDto> {
    return toVersionDto(await this.versionService.updateDraft(id, vid, dto));
  }

  @Post(":id/versions/:vid/publish")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "发布版本" })
  @ApiCreatedResponse({ type: EmployeeVersionResponseDto })
  async publishVersion(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("vid", ParseUuidShapePipe) vid: string,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeVersionResponseDto> {
    return toVersionDto(await this.versionService.publish(id, vid, user));
  }
}
