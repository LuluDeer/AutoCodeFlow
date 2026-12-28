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
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  CaptureTrafficSnapshotDto,
  InFlightRequestsQueryDto,
  InFlightRequestsResponseDto,
  ListTrafficSnapshotsQueryDto,
  TrafficDiagnosticSnapshotDto,
  TrafficLaneStatusResponseDto,
  TrafficSnapshotsListResponseDto,
} from "./dto/traffic-lanes.dto";
import { TrafficLaneService } from "./traffic-lane.service";

function extractActorUserId(user?: RequestUser): number | null {
  if (!user) return null;
  if ("id" in user && typeof user.id === "number") return user.id;
  if ("userId" in user && typeof user.userId === "number") return user.userId;
  return null;
}

/**
 * 流量隔离通道舱壁与实时在途请求挂起诊断 API（ADMIN 专属，零 DB 迁移）。
 *
 * 鉴权矩阵合规：
 * - 类级 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN)`；
 * - 绝不同时混用 `@Roles` 与 `@WriteGuard`；
 * - 全部采用静态路由（`/status`、`/inflight`、`/snapshots`、`/snapshot`）。
 */
@ApiTags("Runtime Ops")
@ApiBearerAuth("JWT")
@Controller("runtime-ops/traffic-lanes")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
export class TrafficLanesController {
  constructor(private readonly trafficLaneService: TrafficLaneService) {}

  @Get("status")
  @ApiOperation({
    summary: "获取流量隔离通道实时并发、利用率与削峰统计（仅管理员）",
    description:
      "返回 control / interactive / background_data 三条隔离通道的当前在途并发数、上限、利用率百分比、累计放行/429 削峰数与诊断快照缓冲条数。",
  })
  @ApiOkResponse({ type: TrafficLaneStatusResponseDto })
  @ApiForbiddenResponse({
    description: "仅管理员（ADMIN）可访问运行时流量通道状态",
  })
  getStatus(): TrafficLaneStatusResponseDto {
    return this.trafficLaneService.getStatus();
  }

  @Get("inflight")
  @ApiOperation({
    summary: "获取当前在途请求清单（最慢/最早优先，仅管理员）",
    description:
      "按已耗时降序返回当前有界在途表中的脱敏请求记录（不含请求体、查询密钥或令牌），并统计超过 2000ms 的慢请求数量。",
  })
  @ApiOkResponse({ type: InFlightRequestsResponseDto })
  @ApiForbiddenResponse({ description: "仅管理员（ADMIN）可查看在途请求列表" })
  getInFlight(
    @Query() query: InFlightRequestsQueryDto,
  ): InFlightRequestsResponseDto {
    return this.trafficLaneService.getInFlight({
      minElapsedMs: query?.minElapsedMs,
      lane: query?.lane,
      limit: query?.limit,
    });
  }

  @Get("snapshots")
  @ApiOperation({
    summary: "查看环形缓冲区中已抓取的挂起诊断快照列表（仅管理员）",
    description:
      "按时间倒序返回最近保留（最多 20 条）的脱敏挂起诊断快照，用于排障与事后复盘。",
  })
  @ApiOkResponse({ type: TrafficSnapshotsListResponseDto })
  @ApiForbiddenResponse({ description: "仅管理员（ADMIN）可查看诊断快照历史" })
  listSnapshots(
    @Query() query: ListTrafficSnapshotsQueryDto,
  ): TrafficSnapshotsListResponseDto {
    return this.trafficLaneService.getDiagnosticSnapshots(query?.limit);
  }

  @Post("snapshot")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "立即抓取一份脱敏在途挂起诊断快照并写入环形缓冲区（仅管理员）",
    description:
      "采集当前通道并发、事件循环摘要、堆内存以及最慢前 50 条脱敏在途请求快照并存入 20 条有界环形缓冲区（零密钥泄露）。",
  })
  @ApiOkResponse({ type: TrafficDiagnosticSnapshotDto })
  @ApiForbiddenResponse({ description: "仅管理员（ADMIN）可触发诊断快照抓取" })
  captureSnapshot(
    @Body() dto: CaptureTrafficSnapshotDto,
    @CurrentUser() user?: RequestUser,
  ): TrafficDiagnosticSnapshotDto {
    return this.trafficLaneService.captureDiagnosticsSnapshot(
      dto?.reason,
      extractActorUserId(user),
    );
  }
}
