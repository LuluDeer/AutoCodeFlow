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

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeActivityReplayService } from "./activity-replay.service";
import {
  ActivityReplayExportDossierDto,
  ActivityReplayExportDto,
  ActivityReplayQueryDto,
  ActivityReplayTimelineDto,
} from "./dto/activity-replay.dto";

/**
 * Digital Employee Cross-Entity Activity Audit Replay Timeline API.
 *
 * Auth matrix compliance:
 * - Class-level `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN, UserRole.USER)`.
 * - Non-ADMIN `USER` callers are enforced fail-closed against active
 *   `employee_grant` inside `EmployeeActivityReplayService`.
 * - Never combines `@Roles` with `@WriteGuard`.
 */
@ApiTags("Employee Activity Replay")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("employees/:employeeId/activity-replay")
export class EmployeeActivityReplayController {
  constructor(private readonly service: EmployeeActivityReplayService) {}

  @Get()
  @ApiOperation({
    summary: "获取数字员工跨实体活动审计回放时间线（6 泳道脱敏胶片流）",
    description:
      "按时间窗口与泳道子集（trigger | session | tool | approval | memory | audit）合并归档员工全链路活动帧，支持 ISO 时间戳键集分页、单泳道缺表 fail-open 降级与全字段凭据脱敏。",
  })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiOkResponse({ type: ActivityReplayTimelineDto })
  @ApiBadRequestResponse({
    description:
      "ACTIVITY_REPLAY_INVALID_RANGE | ACTIVITY_REPLAY_INVALID_LANE | ACTIVITY_REPLAY_INVALID_CURSOR",
  })
  @ApiNotFoundResponse({
    description: "ACTIVITY_REPLAY_EMPLOYEE_NOT_FOUND",
  })
  @ApiForbiddenResponse({
    description: "ACTIVITY_REPLAY_EMPLOYEE_FORBIDDEN",
  })
  getActivityReplay(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Query() query: ActivityReplayQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<ActivityReplayTimelineDto> {
    return this.service.getActivityReplay(employeeId, query, user);
  }

  @Post("export")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "导出脱敏取证回放切片档案（SHA-256 校验 + 仅元数据审计留痕）",
    description:
      "生成确定性、经 sanitizeSecrets 脱敏并附 SHA-256 摘要的 Markdown 或 JSON 取证档案，同时写入不含明文正文的 employee.activity_replay.export 审计日志。",
  })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiOkResponse({ type: ActivityReplayExportDossierDto })
  @ApiBadRequestResponse({
    description: "ACTIVITY_REPLAY_INVALID_RANGE | ACTIVITY_REPLAY_INVALID_LANE",
  })
  @ApiNotFoundResponse({
    description: "ACTIVITY_REPLAY_EMPLOYEE_NOT_FOUND",
  })
  @ApiForbiddenResponse({
    description: "ACTIVITY_REPLAY_EMPLOYEE_FORBIDDEN",
  })
  exportActivityReplay(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Body() dto: ActivityReplayExportDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<ActivityReplayExportDossierDto> {
    return this.service.exportActivityReplay(employeeId, dto, user);
  }
}
