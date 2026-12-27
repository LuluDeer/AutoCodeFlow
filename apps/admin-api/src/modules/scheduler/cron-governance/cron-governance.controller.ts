import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { CronGovernanceService } from "./cron-governance.service";
import {
  FleetClashReportResponseDto,
  FleetClashesQueryDto,
  SimulateCronGovernanceDto,
  SimulateCronGovernanceResponseDto,
} from "./dto/cron-governance.dto";

/**
 * Cron 执行治理（确定性错峰 staggerMs、单自动化 activeHours 活跃窗口、集群整点惊群模拟）HTTP 面。
 *
 * 路由（挂全局前缀 `/api`）：
 * - `POST /api/scheduler/cron-governance/simulate`
 * - `GET  /api/scheduler/cron-governance/fleet-clashes`
 *
 * 零数据库迁移、纯计算 + 参数化只读 SQL；鉴权统一使用 `@UseGuards(JwtAuthGuard)`
 * 与 `@Roles(UserRole.ADMIN, UserRole.USER)`（不叠挂 `@WriteGuard`）。
 */
@ApiTags("Scheduler Cron Governance")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("scheduler/cron-governance")
export class CronGovernanceController {
  constructor(private readonly cronGovernanceService: CronGovernanceService) {}

  @Post("simulate")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "推演 Cron 确定性错峰与 activeHours 活跃窗口下的未来触发时刻",
    description:
      "基于 `uint32(sha256(jobId)) % staggerMs` 计算跨副本一致的确定性错峰偏移，" +
      "并结合支持跨午夜（如 22:00→06:00）与夏令时的 `activeHours` 窗口，" +
      "输出未来 1..20 次（默认 6 次）原始落点、错峰偏移、跳过计数与实际触发时间戳。",
  })
  @ApiOkResponse({
    type: SimulateCronGovernanceResponseDto,
    description: "推演结果（含确定性错峰偏移与逐次触发详情）",
  })
  @ApiBadRequestResponse({
    description:
      "Cron 表达式、IANA 时区、activeHours HH:MM 格式或参数区间不合法",
  })
  @ApiUnauthorizedResponse({
    description: "未登录或令牌无效",
  })
  simulate(
    @Body() dto: SimulateCronGovernanceDto,
  ): SimulateCronGovernanceResponseDto {
    return this.cronGovernanceService.simulate(dto);
  }

  @Get("fleet-clashes")
  @ApiOperation({
    summary: "扫描全集群启用态 Cron 的整点/半点惊群峰值与错峰削峰建议",
    description:
      "以只读参数化 SQL 扫描当前用户可见的启用态 `tasks` 与 `personal_automations`（缺表自动空集降级），" +
      "识别分钟 :00 / :30 等高并发聚集簇，计算应用确定性 staggerMs 前后的峰值并发变化与逐任务建议。",
  })
  @ApiOkResponse({
    type: FleetClashReportResponseDto,
    description: "集群 Cron 碰撞与错峰削峰建议报告",
  })
  @ApiBadRequestResponse({
    description: "windowHours 超出 1..168 范围",
  })
  @ApiUnauthorizedResponse({
    description: "未登录或令牌无效",
  })
  getFleetClashes(
    @Query() query: FleetClashesQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<FleetClashReportResponseDto> {
    return this.cronGovernanceService.getFleetClashes(user, query);
  }
}
