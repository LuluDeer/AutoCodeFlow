import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import {
  DEFAULT_DIAGNOSTIC_SNAPSHOT_RING_SIZE,
  DEFAULT_INFLIGHT_QUERY_LIMIT,
  DEFAULT_SNAPSHOT_REASON_MAX_LENGTH,
  MAX_INFLIGHT_QUERY_LIMIT,
  TRAFFIC_LANES,
  type TrafficLane,
} from "../traffic-lane.types";

// ─── Request DTOs ───────────────────────────────────────────────────────────

export class InFlightRequestsQueryDto {
  @ApiPropertyOptional({
    description: "仅返回已耗时不少于该毫秒数的在途请求（默认 0，展示全部）",
    default: 0,
    minimum: 0,
    maximum: 86_400_000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(86_400_000)
  minElapsedMs?: number;

  @ApiPropertyOptional({
    enum: [...TRAFFIC_LANES],
    description:
      "按流量隔离通道过滤（可选：control | interactive | background_data）",
  })
  @IsOptional()
  @IsIn(TRAFFIC_LANES)
  lane?: TrafficLane;

  @ApiPropertyOptional({
    description: "最多返回的在途请求条数（默认 200，上限 500）",
    default: DEFAULT_INFLIGHT_QUERY_LIMIT,
    minimum: 1,
    maximum: MAX_INFLIGHT_QUERY_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_INFLIGHT_QUERY_LIMIT)
  limit?: number;
}

export class ListTrafficSnapshotsQueryDto {
  @ApiPropertyOptional({
    description: "返回最近抓取的挂起诊断快照数量（默认 20，最大 20）",
    default: DEFAULT_DIAGNOSTIC_SNAPSHOT_RING_SIZE,
    minimum: 1,
    maximum: DEFAULT_DIAGNOSTIC_SNAPSHOT_RING_SIZE,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(DEFAULT_DIAGNOSTIC_SNAPSHOT_RING_SIZE)
  limit?: number;
}

export class CaptureTrafficSnapshotDto {
  @ApiPropertyOptional({
    description:
      "抓取挂起诊断快照的原因说明（服务端自动脱敏并截断至 200 字符，默认 manual）",
    example: "manual_ops_triage",
    maxLength: DEFAULT_SNAPSHOT_REASON_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(DEFAULT_SNAPSHOT_REASON_MAX_LENGTH)
  reason?: string;
}

// ─── Response DTOs ──────────────────────────────────────────────────────────

export class TrafficLaneStatsDto {
  @ApiProperty({ enum: [...TRAFFIC_LANES] })
  lane: TrafficLane;

  @ApiProperty({ description: "当前活跃在途并发数" })
  inFlight: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "并发硬顶上限（control 保留通道为 null 表示无界）",
  })
  cap: number | null;

  @ApiProperty({ description: "是否为控制面高优保留通道" })
  reserved: boolean;

  @ApiProperty({ description: "当前并发利用率百分比（无界通道恒为 0）" })
  utilizationPct: number;

  @ApiProperty({ description: "窗口期内观测到的峰值并发数" })
  peakInFlight: number;

  @ApiProperty({ description: "累计准入请求总数" })
  totalAdmitted: number;

  @ApiProperty({ description: "累计因通道饱和被 429 削峰拒绝的请求总数" })
  totalShed: number;

  @ApiProperty({ description: "累计正常结束请求数" })
  totalCompleted: number;

  @ApiProperty({ description: "累计异常结束请求数" })
  totalErrored: number;

  @ApiProperty({ description: "当前是否已触顶处于削峰状态" })
  sheddingActive: boolean;
}

export class TrafficLaneStatusResponseDto {
  @ApiProperty({ description: "快照采集时间（ISO-8601）" })
  capturedAt: string;

  @ApiProperty({ description: "当前统计窗口起始时间（ISO-8601）" })
  windowStartedAt: string;

  @ApiProperty({ type: [TrafficLaneStatsDto] })
  lanes: TrafficLaneStatsDto[];

  @ApiProperty({ description: "全部通道当前活跃并发总数" })
  totalInFlight: number;

  @ApiProperty({ description: "当前登记在有界在途表中的请求数" })
  trackedInFlight: number;

  @ApiProperty({ description: "有界在途表最大容量（默认 500）" })
  maxTrackedInFlight: number;

  @ApiProperty({ description: "超出在途表上限时跳过的跟踪计数" })
  droppedTrackingCount: number;

  @ApiProperty({ description: "慢请求判定阈值（毫秒，默认 2000）" })
  slowRequestThresholdMs: number;

  @ApiProperty({ description: "当前已超过慢请求阈值的在途请求数量" })
  slowInFlightCount: number;

  @ApiProperty({ description: "全部通道累计放行请求总数" })
  totalAdmitted: number;

  @ApiProperty({ description: "全部通道累计 429 削峰总数" })
  totalShed: number;

  @ApiProperty({ description: "环形缓冲区内已保存的诊断快照条数" })
  recentSnapshotsCount: number;

  @ApiProperty({ description: "环形缓冲区容量上限（默认 20）" })
  snapshotRingCapacity: number;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "最近一次抓取诊断快照的时间（ISO-8601）",
  })
  lastSnapshotAt: string | null;
}

export class InFlightRequestEntryDto {
  @ApiProperty({ description: "请求关联 ID（脱敏）" })
  reqId: string;

  @ApiProperty({ enum: [...TRAFFIC_LANES] })
  lane: TrafficLane;

  @ApiProperty({ description: "HTTP 方法" })
  method: string;

  @ApiProperty({
    description: "脱敏路由模板（绝不含查询参数、请求体或密钥）",
  })
  routePattern: string;

  @ApiProperty({ description: "请求开始时间（ISO-8601）" })
  startedAt: string;

  @ApiProperty({ description: "当前已耗时（毫秒）" })
  elapsedMs: number;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "脱敏操作者用户 ID（未登录或匿名请求为 null）",
  })
  userId: string | null;

  @ApiProperty({ description: "是否超过慢请求阈值（> 2000ms）" })
  isSlow: boolean;
}

export class InFlightRequestsResponseDto {
  @ApiProperty({ description: "查询采集时间（ISO-8601）" })
  capturedAt: string;

  @ApiProperty({ description: "本次过滤的最小耗时下限（毫秒）" })
  minElapsedMs: number;

  @ApiProperty({ description: "慢请求判定阈值（毫秒）" })
  slowThresholdMs: number;

  @ApiProperty({ description: "当前过滤作用域内的在途请求总数" })
  totalInFlight: number;

  @ApiProperty({ description: "当前耗时超过 2000ms 的慢在途请求总数" })
  slowCount: number;

  @ApiProperty({ description: "满足 minElapsedMs 条件的请求总数（截断前）" })
  filteredCount: number;

  @ApiProperty({ description: "有界在途表最大容量" })
  maxTracked: number;

  @ApiProperty({
    type: [InFlightRequestEntryDto],
    description: "按耗时降序（最慢/最早在前）排列的脱敏在途请求列表",
  })
  items: InFlightRequestEntryDto[];
}

export class TrafficSnapshotMemoryDto {
  @ApiProperty()
  heapUsedMb: number;

  @ApiProperty()
  heapTotalMb: number;

  @ApiProperty()
  rssMb: number;

  @ApiProperty()
  externalMb: number;
}

export class TrafficSnapshotEventLoopSummaryDto {
  @ApiProperty()
  status: string;

  @ApiProperty()
  p95Ms: number;

  @ApiProperty()
  p99Ms: number;

  @ApiProperty()
  maxMs: number;

  @ApiProperty()
  stallCount: number;

  @ApiProperty()
  recentStallCount: number;
}

export class TrafficDiagnosticSnapshotDto {
  @ApiProperty({ description: "诊断快照唯一标识（UUID）" })
  id: string;

  @ApiProperty({ description: "快照采集时间（ISO-8601）" })
  capturedAt: string;

  @ApiProperty({ description: "脱敏后的快照触发原因" })
  reason: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "触发抓取的管理员用户 ID",
  })
  triggeredByUserId: string | null;

  @ApiProperty({ description: "Node 进程已运行时长（秒）" })
  uptimeSec: number;

  @ApiProperty({ description: "进程 PID" })
  pid: number;

  @ApiProperty({ description: "Node.js 运行时版本" })
  nodeVersion: string;

  @ApiProperty({ type: TrafficSnapshotMemoryDto })
  memory: TrafficSnapshotMemoryDto;

  @ApiProperty({
    type: TrafficSnapshotEventLoopSummaryDto,
    nullable: true,
    description: "事件循环看门狗实时摘要（未启用时为 null）",
  })
  eventLoop: TrafficSnapshotEventLoopSummaryDto | null;

  @ApiProperty({ type: [TrafficLaneStatsDto] })
  lanes: TrafficLaneStatsDto[];

  @ApiProperty({ description: "抓取时刻全部通道活跃并发总数" })
  totalInFlight: number;

  @ApiProperty({ description: "抓取时刻慢在途请求总数（> 2000ms）" })
  slowInFlightCount: number;

  @ApiProperty({ description: "慢请求阈值（毫秒）" })
  slowThresholdMs: number;

  @ApiProperty({
    type: [InFlightRequestEntryDto],
    description: "抓取时刻最慢的前 50 条脱敏在途请求快照",
  })
  topInFlight: InFlightRequestEntryDto[];
}

export class TrafficSnapshotsListResponseDto {
  @ApiProperty({ description: "查询时间（ISO-8601）" })
  capturedAt: string;

  @ApiProperty({ description: "环形缓冲区容量上限" })
  capacity: number;

  @ApiProperty({ description: "当前返回的快照数量" })
  count: number;

  @ApiProperty({
    type: [TrafficDiagnosticSnapshotDto],
    description: "按时间倒序（最新在前）排列的挂起诊断快照",
  })
  items: TrafficDiagnosticSnapshotDto[];
}
