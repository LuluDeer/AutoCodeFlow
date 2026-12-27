/**
 * 交互式流量隔离通道（Traffic Lanes Bulkhead）与实时在途请求挂起诊断领域类型。
 *
 * 零 DB 迁移设计：
 * - 三级优先级通道（control / interactive / background_data）全部驻留内存信号量；
 * - 有界在途请求注册表（默认上限 500 条），仅记录脱敏后的路由模板、耗时与请求标识，
 *   绝不留存请求体、查询参数密钥、Cookie 或鉴权令牌；
 * - 有界环形缓冲区（默认保留最近 20 条）记录脱敏挂起诊断快照，支持管理员随时抓取复盘。
 */

export const TRAFFIC_LANES = [
  "control",
  "interactive",
  "background_data",
] as const;
export type TrafficLane = (typeof TRAFFIC_LANES)[number];

export const TRAFFIC_LANE_HEADER = "X-ACF-Traffic-Lane";
export const RETRY_AFTER_HEADER = "Retry-After";

export const DEFAULT_INTERACTIVE_CAP = 64;
export const DEFAULT_BACKGROUND_DATA_CAP = 16;
export const DEFAULT_RETRY_AFTER_SECONDS = 2;
export const DEFAULT_MAX_INFLIGHT_TRACKED = 500;
export const DEFAULT_SLOW_REQUEST_THRESHOLD_MS = 2000;
export const DEFAULT_DIAGNOSTIC_SNAPSHOT_RING_SIZE = 20;
export const DEFAULT_SNAPSHOT_TOP_INFLIGHT = 50;
export const DEFAULT_SNAPSHOT_REASON_MAX_LENGTH = 200;
export const DEFAULT_INFLIGHT_QUERY_LIMIT = 200;
export const MAX_INFLIGHT_QUERY_LIMIT = 500;
export const MAX_ROUTE_PATTERN_LENGTH = 160;
export const MAX_IDENTIFIER_LENGTH = 64;

export interface TrafficLaneServiceOptions {
  /** interactive 通道最大并发上限（默认 64）。 */
  interactiveCap?: number;
  /** background_data 通道严格并发上限（默认 16，饱和时 429 + Retry-After 削峰）。 */
  backgroundDataCap?: number;
  /** 触发 429 削峰时返回的 Retry-After 秒数（默认 2）。 */
  retryAfterSeconds?: number;
  /** 在途请求注册表最大容量（默认 500，超出不无限增长）。 */
  maxTrackedInFlight?: number;
  /** 慢请求判定阈值（毫秒，默认 2000ms）。 */
  slowRequestThresholdMs?: number;
  /** 诊断快照环形缓冲容量（默认 20）。 */
  snapshotRingSize?: number;
  /** 确定性时钟注入（单测用）。 */
  clock?: () => Date;
  /** 进程内存读取器（单测用）。 */
  memoryUsage?: () => NodeJS.MemoryUsage;
  /** 进程运行时长读取器（单测用）。 */
  uptimeSec?: () => number;
}

export interface TrafficLaneStats {
  lane: TrafficLane;
  /** 当前活跃并发数。 */
  inFlight: number;
  /** 通道并发上限；control 通道为保留无界通道（null）。 */
  cap: number | null;
  /** 是否为高优保留通道（control = true）。 */
  reserved: boolean;
  /** 当前利用率百分比（0..100+；无界通道恒为 0）。 */
  utilizationPct: number;
  /** 统计窗口内峰值并发数。 */
  peakInFlight: number;
  /** 累计放行请求总数。 */
  totalAdmitted: number;
  /** 累计饱和削峰（429）拒绝总数。 */
  totalShed: number;
  /** 累计正常完成总数。 */
  totalCompleted: number;
  /** 累计异常结束总数。 */
  totalErrored: number;
  /** 当前是否处于饱和削峰状态。 */
  sheddingActive: boolean;
}

export interface TrafficLaneStatusResponse {
  capturedAt: string;
  windowStartedAt: string;
  lanes: TrafficLaneStats[];
  totalInFlight: number;
  trackedInFlight: number;
  maxTrackedInFlight: number;
  droppedTrackingCount: number;
  slowRequestThresholdMs: number;
  slowInFlightCount: number;
  totalAdmitted: number;
  totalShed: number;
  recentSnapshotsCount: number;
  snapshotRingCapacity: number;
  lastSnapshotAt: string | null;
}

export interface InFlightRequestEntry {
  reqId: string;
  lane: TrafficLane;
  method: string;
  routePattern: string;
  startedAt: string;
  elapsedMs: number;
  userId: string | null;
  isSlow: boolean;
}

export interface InFlightRequestsQueryOptions {
  minElapsedMs?: number;
  lane?: TrafficLane;
  limit?: number;
}

export interface InFlightRequestsResponse {
  capturedAt: string;
  minElapsedMs: number;
  slowThresholdMs: number;
  totalInFlight: number;
  slowCount: number;
  filteredCount: number;
  maxTracked: number;
  items: InFlightRequestEntry[];
}

export interface TrafficSnapshotMemory {
  heapUsedMb: number;
  heapTotalMb: number;
  rssMb: number;
  externalMb: number;
}

export interface TrafficSnapshotEventLoopSummary {
  status: string;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  stallCount: number;
  recentStallCount: number;
}

export interface TrafficDiagnosticSnapshot {
  id: string;
  capturedAt: string;
  reason: string;
  triggeredByUserId: string | null;
  uptimeSec: number;
  pid: number;
  nodeVersion: string;
  memory: TrafficSnapshotMemory;
  eventLoop: TrafficSnapshotEventLoopSummary | null;
  lanes: TrafficLaneStats[];
  totalInFlight: number;
  slowInFlightCount: number;
  slowThresholdMs: number;
  topInFlight: InFlightRequestEntry[];
}

export interface TrafficSnapshotsListResponse {
  capturedAt: string;
  capacity: number;
  count: number;
  items: TrafficDiagnosticSnapshot[];
}

export interface TrafficLaneAcquireResult {
  admitted: boolean;
  lane: TrafficLane;
  retryAfterSeconds: number;
  activeInFlight: number;
  cap: number | null;
}

export interface TrackInFlightStartInput {
  reqId?: string;
  lane: TrafficLane;
  method: string;
  routePattern: string;
  userId?: string | number | null;
  startedAtMs?: number;
}

export interface TrackInFlightStartResult {
  reqId: string;
  tracked: boolean;
}

export interface AdmitAndTrackInput {
  reqId?: string;
  lane: TrafficLane;
  method: string;
  routePattern: string;
  userId?: string | number | null;
}

export interface AdmitAndTrackShedResult {
  admitted: false;
  lane: TrafficLane;
  retryAfterSeconds: number;
  activeInFlight: number;
  cap: number | null;
}

export interface AdmitAndTrackAdmittedResult {
  admitted: true;
  lane: TrafficLane;
  reqId: string;
  tracked: boolean;
  activeInFlight: number;
  cap: number | null;
  /** 幂等清理函数：释放信号量并从在途表移除，重复调用安全无副作用。 */
  finish: (errored?: boolean) => void;
}

export type AdmitAndTrackResult =
  AdmitAndTrackShedResult | AdmitAndTrackAdmittedResult;
