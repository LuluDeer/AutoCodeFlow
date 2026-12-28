import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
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

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  CapabilityGapRadarReportDto,
  GapRadarQueryDto,
  PromoteGapMemoryDto,
  PromoteMemoryResultDto,
} from "./dto/gap-radar.dto";
import { CapabilityGapRadarService } from "./gap-radar.service";

/**
 * Employee Capability / Skill Gap Radar & Craft-to-Skill Promotion API.
 *
 * Auth matrix compliance:
 * - Class-level `@UseGuards(JwtAuthGuard)` + route-level strict `@Roles(...)`.
 * - Never combines `@Roles` with `@WriteGuard`.
 */
@ApiTags("Capability Gap Radar")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("capability-gap-radar")
export class CapabilityGapRadarController {
  constructor(private readonly service: CapabilityGapRadarService) {}

  @Get("employees/:employeeId")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "获取数字员工能力缺口雷达报告（4 信号确定性聚合）",
    description:
      "按 windowDays（1..90，默认 14）汇总工具与审批摩擦、高错误率/高延迟瓶颈、高复用经验记忆候选及整体健康分（0..100）。",
  })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiOkResponse({ type: CapabilityGapRadarReportDto })
  @ApiNotFoundResponse({
    description: "CAPABILITY_GAP_RADAR_EMPLOYEE_NOT_FOUND",
  })
  @ApiForbiddenResponse({
    description: "CAPABILITY_GAP_RADAR_EMPLOYEE_FORBIDDEN",
  })
  getEmployeeGapRadar(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Query() query: GapRadarQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<CapabilityGapRadarReportDto> {
    return this.service.getEmployeeGapRadar(employeeId, query.windowDays, user);
  }

  @Post("employees/:employeeId/promote-memory")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "将已验证的员工高复用经验记忆升格为声明式 SOP 草稿",
    description:
      "严格校验记忆归属与合规性并通过 sanitizeSecrets 脱敏；dryRun=true（默认）仅返回带 front-matter 的草稿预览，dryRun=false 时写入 sops 草稿并记审计。",
  })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiOkResponse({ type: PromoteMemoryResultDto })
  @ApiBadRequestResponse({
    description: "CAPABILITY_GAP_RADAR_MEMORY_NOT_ELIGIBLE",
  })
  @ApiForbiddenResponse({
    description: "CAPABILITY_GAP_RADAR_MEMORY_OWNERSHIP_MISMATCH",
  })
  @ApiNotFoundResponse({
    description:
      "CAPABILITY_GAP_RADAR_EMPLOYEE_NOT_FOUND | CAPABILITY_GAP_RADAR_MEMORY_NOT_FOUND",
  })
  promoteMemory(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Body() dto: PromoteGapMemoryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<PromoteMemoryResultDto> {
    return this.service.promoteMemoryToSopDraft(employeeId, dto, user);
  }
}
