import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import { ConfigDriftService } from "./config-drift.service";
import {
  CompareConfigDriftDto,
  ConfigDriftCompareResponseDto,
  ConfigDriftReportDto,
} from "./dto/config-drift.dto";

/**
 * Control-Plane Config Drift & Multi-Replica / Executor Skew Auditor API.
 *
 * Auth matrix invariants:
 * - Class-level `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN)` on ALL routes.
 * - NEVER combines `@Roles` with `@WriteGuard`.
 * - Static routes only (`GET /health/config-drift/report`,
 *   `POST /health/config-drift/compare`).
 * - Strictly zero raw secrets, DB passwords, JWT/API keys, or unredacted URLs.
 */
@ApiTags("Health Check")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("health/config-drift")
export class ConfigDriftController {
  constructor(private readonly service: ConfigDriftService) {}

  @Get("report")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "获取控制面配置漂移与多副本/执行器偏移实时审计报告（仅管理员）",
    description:
      "跨 6 个运维维度（执行器协议与版本偏移、数据库迁移台账一致性、MCP 服务健康与 Schema 漂移、Cron Leader 与队列/死信积压、安全基线布尔姿态、规范化配置形态 SHA-256 指纹）执行只读 fail-open 审计，绝不返回任何原始密钥、密码或令牌。",
  })
  @ApiOkResponse({ type: ConfigDriftReportDto })
  @ApiForbiddenResponse({ description: "仅 ADMIN 可访问" })
  getReport(): Promise<ConfigDriftReportDto> {
    return this.service.getLiveReport();
  }

  @Post("compare")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "对比两份配置漂移快照（或将基线快照与线上实时状态对比，仅管理员）",
    description:
      "支持直接传入已保存的 GET /api/health/config-drift/report 响应 JSON 或 snapshot 对象；省略 current 时自动采集当前线上控制面实时快照并与 baseline 对比，输出新增/消除/变化的漂移项、配置形态差异、漂移分与优先级修复清单。",
  })
  @ApiOkResponse({ type: ConfigDriftCompareResponseDto })
  @ApiBadRequestResponse({ description: "VALIDATION_FAILED" })
  @ApiForbiddenResponse({ description: "仅 ADMIN 可访问" })
  compare(
    @Body() dto: CompareConfigDriftDto,
  ): Promise<ConfigDriftCompareResponseDto> {
    return this.service.compareSnapshots(dto);
  }
}
