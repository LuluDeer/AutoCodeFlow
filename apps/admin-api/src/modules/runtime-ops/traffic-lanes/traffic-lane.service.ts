import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { randomUUID } from "node:crypto";
import { EventLoopWatchdogService } from "../event-loop-watchdog.service";
import {
  DEFAULT_BACKGROUND_DATA_CAP,
  DEFAULT_DIAGNOSTIC_SNAPSHOT_RING_SIZE,
  DEFAULT_INFLIGHT_QUERY_LIMIT,
  DEFAULT_INTERACTIVE_CAP,
  DEFAULT_MAX_INFLIGHT_TRACKED,
  DEFAULT_RETRY_AFTER_SECONDS,
  DEFAULT_SLOW_REQUEST_THRESHOLD_MS,
  DEFAULT_SNAPSHOT_TOP_INFLIGHT,
  MAX_INFLIGHT_QUERY_LIMIT,
  TRAFFIC_LANES,
  type AdmitAndTrackInput,
  type AdmitAndTrackResult,
  type InFlightRequestEntry,
  type InFlightRequestsQueryOptions,
  type InFlightRequestsResponse,
  type TrackInFlightStartInput,
  type TrackInFlightStartResult,
  type TrafficDiagnosticSnapshot,
  type TrafficLane,
  type TrafficLaneAcquireResult,
  type TrafficLaneServiceOptions,
  type TrafficLaneStats,
  type TrafficLaneStatusResponse,
  type TrafficSnapshotEventLoopSummary,
  type TrafficSnapshotMemory,
  type TrafficSnapshotsListResponse,
} from "./traffic-lane.types";
import {
  classifyTrafficLane,
  normalizeHttpMethod,
  renderTrafficLanePrometheusMetrics,
  sanitizeIdentifier,
  sanitizeRoutePattern,
  sanitizeSnapshotReason,
} from "./traffic-lane.util";

interface LaneCounterState {
  inFlight: number;
  peakInFlight: number;
  totalAdmitted: number;
  totalShed: number;
  totalCompleted: number;
  totalErrored: number;
}

interface InternalInFlightRecord {
  reqId: string;
  lane: TrafficLane;
  method: string;
  routePattern: string;
  startedAtMs: number;
  startedAt: string;
  userId: string | null;
}

const BYTES_PER_MB = 1024 * 1024;

function round2(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round(value * 100) / 100;
}

function parseBoundedInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const parsed =
    typeof raw === "number" ? raw : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed)) return fallback;
  const truncated = Math.trunc(parsed);
  if (truncated < min) return min;
  if (truncated > max) return max;
  return truncated;
}

function createEmptyCounterState(): LaneCounterState {
  return {
    inFlight: 0,
    peakInFlight: 0,
    totalAdmitted: 0,
    totalShed: 0,
    totalCompleted: 0,
    totalErrored: 0,
  };
}

function cloneSnapshot(
  snapshot: TrafficDiagnosticSnapshot,
): TrafficDiagnosticSnapshot {
  return {
    ...snapshot,
    memory: { ...snapshot.memory },
    eventLoop: snapshot.eventLoop ? { ...snapshot.eventLoop } : null,
    lanes: snapshot.lanes.map((lane) => ({ ...lane })),
    topInFlight: snapshot.topInFlight.map((entry) => ({ ...entry })),
  };
}

/**
 * 交互式流量隔离通道舱壁（Bulkhead）与实时在途请求挂起诊断服务（零 DB 迁移）。
 *
 * 核心能力：
 * 1. 三级通道并发隔离：
 *    - `control`：保留无界通道（`/auth`, `/health`, `/approvals`, `/approval-center`, `/kill-switch`, `/runtime-ops`），永不削峰；
 *    - `interactive`：高配额交互通道（默认 64），保障工作台/对话/规划/网关低延迟；
 *    - `background_data`：严格硬顶后台数据通道（默认 16），饱和时立即返回 `429 + Retry-After` 削峰，
 *      防止报表/审计/导出等重查询拖垮交互与控制面。
 * 2. 有界在途请求注册表（默认上限 500 条）：仅留存脱敏 `reqId`, `lane`, `method`,
 *    `routePattern`, `startedAt`, `elapsedMs`, `userId`，绝不记录请求体、查询密钥或令牌。
 * 3. 有界挂起诊断快照环形缓冲区（默认保留最近 20 条）与 Prometheus 文本指标导出辅助函数。
 */
@Injectable()
export class TrafficLaneService {
  private readonly logger = new Logger(TrafficLaneService.name);
  private readonly laneCaps: Readonly<Record<TrafficLane, number | null>>;
  private readonly retryAfterSeconds: number;
  private readonly maxTrackedInFlight: number;
  private readonly slowRequestThresholdMs: number;
  private readonly snapshotRingSize: number;
  private readonly clock: () => Date;
  private readonly readMemoryUsage: () => NodeJS.MemoryUsage;
  private readonly readUptimeSec: () => number;

  private readonly windowStartedAt: string;
  private readonly counters: Record<TrafficLane, LaneCounterState> = {
    control: createEmptyCounterState(),
    interactive: createEmptyCounterState(),
    background_data: createEmptyCounterState(),
  };
  private readonly inFlightRegistry = new Map<string, InternalInFlightRecord>();
  private droppedTrackingCount = 0;
  private readonly snapshotRing: TrafficDiagnosticSnapshot[] = [];

  constructor(
    @Optional() private readonly configService?: ConfigService | null,
    @Optional()
    private readonly eventLoopWatchdog?: EventLoopWatchdogService | null,
    @Optional() options?: TrafficLaneServiceOptions,
  ) {
    const interactiveCap = parseBoundedInt(
      options?.interactiveCap ??
        this.readConfigValue("TRAFFIC_LANE_INTERACTIVE_CAP"),
      DEFAULT_INTERACTIVE_CAP,
      1,
      4096,
    );
    const backgroundDataCap = parseBoundedInt(
      options?.backgroundDataCap ??
        this.readConfigValue("TRAFFIC_LANE_BACKGROUND_CAP"),
      DEFAULT_BACKGROUND_DATA_CAP,
      1,
      1024,
    );
    this.laneCaps = {
      control: null,
      interactive: interactiveCap,
      background_data: backgroundDataCap,
    };
    this.retryAfterSeconds = parseBoundedInt(
      options?.retryAfterSeconds ??
        this.readConfigValue("TRAFFIC_LANE_RETRY_AFTER_SEC"),
      DEFAULT_RETRY_AFTER_SECONDS,
      1,
      60,
    );
    this.maxTrackedInFlight = parseBoundedInt(
      options?.maxTrackedInFlight ??
        this.readConfigValue("TRAFFIC_LANE_MAX_INFLIGHT_TRACKED"),
      DEFAULT_MAX_INFLIGHT_TRACKED,
      1,
      5000,
    );
    this.slowRequestThresholdMs = parseBoundedInt(
      options?.slowRequestThresholdMs ??
        this.readConfigValue("TRAFFIC_LANE_SLOW_THRESHOLD_MS"),
      DEFAULT_SLOW_REQUEST_THRESHOLD_MS,
      100,
      120_000,
    );
    this.snapshotRingSize = parseBoundedInt(
      options?.snapshotRingSize ??
        this.readConfigValue("TRAFFIC_LANE_SNAPSHOT_RING_SIZE"),
      DEFAULT_DIAGNOSTIC_SNAPSHOT_RING_SIZE,
      1,
      100,
    );
    this.clock = options?.clock ?? (() => new Date());
    this.readMemoryUsage =
      options?.memoryUsage ?? (() => process.memoryUsage());
    this.readUptimeSec = options?.uptimeSec ?? (() => process.uptime());
    this.windowStartedAt = this.clock().toISOString();
  }

  /** 将请求路由归类为 control / interactive / background_data。 */
  classify(method: string, path: string): TrafficLane {
    return classifyTrafficLane(method, path);
  }

  /**
   * 尝试获取指定通道的并发信号量槽位。
   * - `control` 通道为保留无界通道，恒放行；
   * - `interactive` / `background_data` 触及上限时立即拒绝并累计 `totalShed`。
   */
  tryAcquire(lane: TrafficLane): TrafficLaneAcquireResult {
    const state = this.counters[lane];
    const cap = this.laneCaps[lane];

    if (cap !== null && state.inFlight >= cap) {
      state.totalShed += 1;
      return {
        admitted: false,
        lane,
        retryAfterSeconds: this.retryAfterSeconds,
        activeInFlight: state.inFlight,
        cap,
      };
    }

    state.inFlight += 1;
    state.totalAdmitted += 1;
    if (state.inFlight > state.peakInFlight) {
      state.peakInFlight = state.inFlight;
    }

    return {
      admitted: true,
      lane,
      retryAfterSeconds: 0,
      activeInFlight: state.inFlight,
      cap,
    };
  }

  /** 释放已获取的通道并发槽位（带下界保护，防止负计数）。 */
  release(lane: TrafficLane, errored = false): void {
    const state = this.counters[lane];
    if (state.inFlight > 0) {
      state.inFlight -= 1;
    }
    if (errored) {
      state.totalErrored += 1;
    } else {
      state.totalCompleted += 1;
    }
  }

  /**
   * 登记在途请求元数据（严格有界：最多 500 条；所有字段均经脱敏）。
   */
  trackStart(input: TrackInFlightStartInput): TrackInFlightStartResult {
    const safeReqIdCandidate = sanitizeIdentifier(input.reqId);
    const reqId =
      safeReqIdCandidate && safeReqIdCandidate !== "[REDACTED]"
        ? safeReqIdCandidate
        : `req-${randomUUID()}`;

    if (
      !this.inFlightRegistry.has(reqId) &&
      this.inFlightRegistry.size >= this.maxTrackedInFlight
    ) {
      this.droppedTrackingCount += 1;
      return { reqId, tracked: false };
    }

    const nowDate = this.clock();
    const startedAtMs =
      typeof input.startedAtMs === "number" &&
      Number.isFinite(input.startedAtMs) &&
      input.startedAtMs >= 0
        ? Math.trunc(input.startedAtMs)
        : nowDate.getTime();

    const record: InternalInFlightRecord = {
      reqId,
      lane: input.lane,
      method: normalizeHttpMethod(input.method),
      routePattern: sanitizeRoutePattern(input.routePattern),
      startedAtMs,
      startedAt: new Date(startedAtMs).toISOString(),
      userId: sanitizeIdentifier(input.userId),
    };

    this.inFlightRegistry.set(reqId, record);
    return { reqId, tracked: true };
  }

  /** 从在途请求表中移除指定请求（幂等，重复调用返回 false）。 */
  trackEnd(reqId: string): boolean {
    return this.inFlightRegistry.delete(reqId);
  }

  /**
   * 原子准入 + 在途跟踪，返回幂等 `finish(errored?)` 清理回调（供拦截器调用）。
   */
  admitAndTrack(input: AdmitAndTrackInput): AdmitAndTrackResult {
    const acquired = this.tryAcquire(input.lane);
    if (!acquired.admitted) {
      return {
        admitted: false,
        lane: input.lane,
        retryAfterSeconds: acquired.retryAfterSeconds,
        activeInFlight: acquired.activeInFlight,
        cap: acquired.cap,
      };
    }

    const tracked = this.trackStart({
      reqId: input.reqId,
      lane: input.lane,
      method: input.method,
      routePattern: input.routePattern,
      userId: input.userId,
    });

    let finished = false;
    const finish = (errored = false): void => {
      if (finished) return;
      finished = true;
      if (tracked.tracked) {
        this.trackEnd(tracked.reqId);
      }
      this.release(input.lane, errored);
    };

    return {
      admitted: true,
      lane: input.lane,
      reqId: tracked.reqId,
      tracked: tracked.tracked,
      activeInFlight: acquired.activeInFlight,
      cap: acquired.cap,
      finish,
    };
  }

  /** 返回三条通道的实时并发状态统计。 */
  getLaneStats(): TrafficLaneStats[] {
    return TRAFFIC_LANES.map((lane) => {
      const state = this.counters[lane];
      const cap = this.laneCaps[lane];
      const utilizationPct =
        cap !== null && cap > 0 ? round2((state.inFlight / cap) * 100) : 0;
      return {
        lane,
        inFlight: state.inFlight,
        cap,
        reserved: lane === "control",
        utilizationPct,
        peakInFlight: state.peakInFlight,
        totalAdmitted: state.totalAdmitted,
        totalShed: state.totalShed,
        totalCompleted: state.totalCompleted,
        totalErrored: state.totalErrored,
        sheddingActive: cap !== null && state.inFlight >= cap,
      };
    });
  }

  /** 返回全局流量通道健康与饱和概览（GET /runtime-ops/traffic-lanes/status）。 */
  getStatus(): TrafficLaneStatusResponse {
    const now = this.clock();
    const nowMs = now.getTime();
    const lanes = this.getLaneStats();

    let totalInFlight = 0;
    let totalAdmitted = 0;
    let totalShed = 0;
    for (const lane of lanes) {
      totalInFlight += lane.inFlight;
      totalAdmitted += lane.totalAdmitted;
      totalShed += lane.totalShed;
    }

    let slowInFlightCount = 0;
    for (const record of this.inFlightRegistry.values()) {
      const elapsedMs = Math.max(0, nowMs - record.startedAtMs);
      if (elapsedMs > this.slowRequestThresholdMs) {
        slowInFlightCount += 1;
      }
    }

    const lastSnapshot =
      this.snapshotRing.length > 0
        ? this.snapshotRing[this.snapshotRing.length - 1]
        : null;

    return {
      capturedAt: now.toISOString(),
      windowStartedAt: this.windowStartedAt,
      lanes,
      totalInFlight,
      trackedInFlight: this.inFlightRegistry.size,
      maxTrackedInFlight: this.maxTrackedInFlight,
      droppedTrackingCount: this.droppedTrackingCount,
      slowRequestThresholdMs: this.slowRequestThresholdMs,
      slowInFlightCount,
      totalAdmitted,
      totalShed,
      recentSnapshotsCount: this.snapshotRing.length,
      snapshotRingCapacity: this.snapshotRingSize,
      lastSnapshotAt: lastSnapshot ? lastSnapshot.capturedAt : null,
    };
  }

  /**
   * 查询当前在途请求清单（按耗时降序即最慢/最早在前排列），并返回慢请求总数（> 2000ms）。
   */
  getInFlight(
    options: InFlightRequestsQueryOptions = {},
  ): InFlightRequestsResponse {
    const now = this.clock();
    const nowMs = now.getTime();
    const minElapsedMs = parseBoundedInt(
      options.minElapsedMs,
      0,
      0,
      86_400_000,
    );
    const limit = parseBoundedInt(
      options.limit,
      DEFAULT_INFLIGHT_QUERY_LIMIT,
      1,
      MAX_INFLIGHT_QUERY_LIMIT,
    );
    const laneFilter = options.lane;

    const scoped: Array<{ entry: InFlightRequestEntry; startedAtMs: number }> =
      [];
    let slowCount = 0;

    for (const record of this.inFlightRegistry.values()) {
      if (laneFilter && record.lane !== laneFilter) continue;
      const elapsedMs = Math.max(0, nowMs - record.startedAtMs);
      const isSlow = elapsedMs > this.slowRequestThresholdMs;
      if (isSlow) {
        slowCount += 1;
      }
      scoped.push({
        startedAtMs: record.startedAtMs,
        entry: {
          reqId: record.reqId,
          lane: record.lane,
          method: record.method,
          routePattern: record.routePattern,
          startedAt: record.startedAt,
          elapsedMs,
          userId: record.userId,
          isSlow,
        },
      });
    }

    const filtered = scoped.filter(
      (item) => item.entry.elapsedMs >= minElapsedMs,
    );

    filtered.sort((a, b) => {
      if (b.entry.elapsedMs !== a.entry.elapsedMs) {
        return b.entry.elapsedMs - a.entry.elapsedMs;
      }
      if (a.startedAtMs !== b.startedAtMs) {
        return a.startedAtMs - b.startedAtMs;
      }
      return a.entry.reqId.localeCompare(b.entry.reqId);
    });

    return {
      capturedAt: now.toISOString(),
      minElapsedMs,
      slowThresholdMs: this.slowRequestThresholdMs,
      totalInFlight: scoped.length,
      slowCount,
      filteredCount: filtered.length,
      maxTracked: this.maxTrackedInFlight,
      items: filtered.slice(0, limit).map((item) => item.entry),
    };
  }

  /**
   * 抓取一份脱敏挂起/慢请求诊断快照并写入固定容量（默认 20）环形缓冲区。
   * 绝不含请求体、查询密钥、Cookie 或鉴权令牌。
   */
  captureDiagnosticsSnapshot(
    reason?: string,
    triggeredByUserId?: string | number | null,
  ): TrafficDiagnosticSnapshot {
    const now = this.clock();
    const lanes = this.getLaneStats();
    const inFlightView = this.getInFlight({
      minElapsedMs: 0,
      limit: DEFAULT_SNAPSHOT_TOP_INFLIGHT,
    });
    const totalInFlight = lanes.reduce((sum, lane) => sum + lane.inFlight, 0);

    const snapshot: TrafficDiagnosticSnapshot = {
      id: randomUUID(),
      capturedAt: now.toISOString(),
      reason: sanitizeSnapshotReason(reason),
      triggeredByUserId: sanitizeIdentifier(triggeredByUserId),
      uptimeSec: round2(this.readUptimeSec()),
      pid: process.pid,
      nodeVersion: process.version,
      memory: this.captureMemorySnapshot(),
      eventLoop: this.captureEventLoopSummary(),
      lanes,
      totalInFlight,
      slowInFlightCount: inFlightView.slowCount,
      slowThresholdMs: this.slowRequestThresholdMs,
      topInFlight: inFlightView.items,
    };

    this.snapshotRing.push(snapshot);
    while (this.snapshotRing.length > this.snapshotRingSize) {
      this.snapshotRing.shift();
    }

    return cloneSnapshot(snapshot);
  }

  /** 返回环形缓冲区中的诊断快照（按时间倒序，最新在前）。 */
  getDiagnosticSnapshots(limit?: number): TrafficSnapshotsListResponse {
    const now = this.clock();
    const resolvedLimit = parseBoundedInt(
      limit,
      this.snapshotRingSize,
      1,
      this.snapshotRingSize,
    );
    const items = this.snapshotRing
      .slice(-resolvedLimit)
      .reverse()
      .map((snapshot) => cloneSnapshot(snapshot));

    return {
      capturedAt: now.toISOString(),
      capacity: this.snapshotRingSize,
      count: items.length,
      items,
    };
  }

  /** 渲染 Prometheus 0.0.4 文本指标（acf_traffic_lane_inflight & acf_traffic_lane_overflow_total）。 */
  renderPrometheusMetrics(): string {
    return renderTrafficLanePrometheusMetrics(this.getLaneStats());
  }

  private captureMemorySnapshot(): TrafficSnapshotMemory {
    const mem = this.readMemoryUsage();
    return {
      heapUsedMb: round2(mem.heapUsed / BYTES_PER_MB),
      heapTotalMb: round2(mem.heapTotal / BYTES_PER_MB),
      rssMb: round2(mem.rss / BYTES_PER_MB),
      externalMb: round2(mem.external / BYTES_PER_MB),
    };
  }

  private captureEventLoopSummary(): TrafficSnapshotEventLoopSummary | null {
    if (!this.eventLoopWatchdog) return null;
    try {
      const snap = this.eventLoopWatchdog.getSnapshot();
      return {
        status: snap.status,
        p95Ms: snap.p95Ms,
        p99Ms: snap.p99Ms,
        maxMs: snap.maxMs,
        stallCount: snap.stallCount,
        recentStallCount: snap.recentStallCount,
      };
    } catch (err) {
      this.logger.warn(
        `Failed to read EventLoopWatchdog snapshot: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private readConfigValue(key: string): unknown {
    if (!this.configService) return undefined;
    try {
      return this.configService.get<unknown>(key);
    } catch {
      return undefined;
    }
  }
}
