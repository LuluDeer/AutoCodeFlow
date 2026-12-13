import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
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
import { UserRole } from "../users/entities/user.entity";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { EmployeeCloneService } from "./employee-clone.service";
import {
  CreateEmployeeCloneDto,
  EmployeeCloneResponseDto,
  UpdateEmployeeCloneAutonomyDto,
  toEmployeeCloneDto,
} from "./dto/employee-clone.dto";

/**
 * P1 S1 · 分身管理（ADMIN）——任务书 §3.1 的 5 个接口。
 *
 * 路由分两个前缀（`/api/employees/:employeeId/clones` 与
 * `/api/employee-clones/:id/*`），故类级 `@Controller()` 留空、方法级写全路径；
 * 与 `artifacts.controller.ts` / `memory.controller.ts` 的同款用法一致。
 *
 * 鉴权：类级 `JwtAuthGuard` + 类级 `@Roles(UserRole.ADMIN)`——分身管理是
 * 管理员写面；业务人员的会话入口仍走既有 `/api/employee-desk/*`（不改路径/
 * 请求体/响应形状，旧客户端零改动）。
 */
@ApiTags("EmployeeClone")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller()
export class EmployeeCloneController {
  constructor(private readonly clones: EmployeeCloneService) {}

  @Get("employees/:employeeId/clones")
  @ApiOperation({ summary: "某员工的分身列表（owner / 状态 / 最近活跃）" })
  @ApiOkResponse({ type: [EmployeeCloneResponseDto] })
  async list(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
  ): Promise<EmployeeCloneResponseDto[]> {
    const rows = await this.clones.list(employeeId);
    return rows.map((row) => toEmployeeCloneDto(row, row.owner));
  }

  @Post("employees/:employeeId/clones")
  @ApiOperation({ summary: "为业务人员创建分身（幂等，已存在返回现有行）" })
  @ApiCreatedResponse({ type: EmployeeCloneResponseDto })
  async create(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Body() dto: CreateEmployeeCloneDto,
  ): Promise<EmployeeCloneResponseDto> {
    const clone = await this.clones.create(employeeId, dto.userId);
    return toEmployeeCloneDto(clone);
  }

  @Patch("employee-clones/:id/autonomy")
  @ApiOperation({ summary: "调整分身自主权（只能更紧）" })
  @ApiOkResponse({ type: EmployeeCloneResponseDto })
  async updateAutonomy(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateEmployeeCloneAutonomyDto,
  ): Promise<EmployeeCloneResponseDto> {
    return this.clones.updateAutonomy(id, dto.rules);
  }

  @Post("employee-clones/:id/pause")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "暂停分身（停止接新工作）" })
  @ApiOkResponse({ type: EmployeeCloneResponseDto })
  async pause(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<EmployeeCloneResponseDto> {
    return this.clones.pause(id);
  }

  @Post("employee-clones/:id/resume")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "恢复分身" })
  @ApiOkResponse({ type: EmployeeCloneResponseDto })
  async resume(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<EmployeeCloneResponseDto> {
    return this.clones.resume(id);
  }
}
