import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

/** 心跳老化判定阈值边界（秒），默认 90s 对齐执行器 30s×3 判死窗口。 */
export const EXECUTOR_CAPACITY_MIN_STALE_SEC = 15;
export const EXECUTOR_CAPACITY_MAX_STALE_SEC = 3600;
export const EXECUTOR_CAPACITY_DEFAULT_STALE_SEC = 90;

/** 并发过载水位百分比边界（%）。 */
export const EXECUTOR_CAPACITY_MIN_OVERLOAD_PCT = 50;
export const EXECUTOR_CAPACITY_MAX_OVERLOAD_PCT = 100;
export const EXECUTOR_CAPACITY_DEFAULT_OVERLOAD_PCT = 80;

/** 高水位预警百分比边界（%）。 */
export const EXECUTOR_CAPACITY_MIN_HIGH_WATERMARK_PCT = 30;
export const EXECUTOR_CAPACITY_MAX_HIGH_WATERMARK_PCT = 99;
export const EXECUTOR_CAPACITY_DEFAULT_HIGH_WATERMARK_PCT = 65;

/** 集群容量与 SPOF 综合健康等级。 */
export const EXECUTOR_CLUSTER_HEALTH_LEVELS = [
  "healthy",
  "degraded",
  "critical",
] as const;
export type ExecutorClusterHealthLevel =
  (typeof EXECUTOR_CLUSTER_HEALTH_LEVELS)[number];

/** 单节点活性状态。 */
export const EXECUTOR_LIVENESS_STATES = [
  "online",
  "stale_heartbeat",
  "offline",
] as const;
export type ExecutorLivenessState = (typeof EXECUTOR_LIVENESS_STATES)[number];

/** 单节点容量水位状态。 */
export const EXECUTOR_WATERMARK_STATES = [
  "normal",
  "elevated",
  "overloaded",
  "saturated",
  "stale",
  "offline",
] as const;
export type ExecutorWatermarkState = (typeof EXECUTOR_WATERMARK_STATES)[number];

/** 任务与执行器的绑定/路由形态。 */
export const SPOF_BINDING_TYPES = [
  "pinned_executor_id",
  "pinned_app_name",
  "routing_pool",
] as const;
export type SpofBindingType = (typeof SPOF_BINDING_TYPES)[number];

/** SPOF 风险归因受控短码。 */
export const SPOF_RISK_REASONS = [
  "pinned_node_missing",
  "pinned_node_offline",
  "pinned_node_stale",
  "pinned_node_overloaded",
  "app_name_no_target",
  "pool_no_online_nodes",
  "pool_all_nodes_stale",
  "pool_all_nodes_overloaded",
  "single_node_pin",
  "single_node_pool",
] as const;
export type SpofRiskReason = (typeof SPOF_RISK_REASONS)[number];

/** SPOF 风险严重度。 */
export const SPOF_SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type SpofSeverity = (typeof SPOF_SEVERITIES)[number];

/** 再均衡候选节点的匹配等级。 */
export const REBALANCE_MATCH_QUALITIES = [
  "exact_match",
  "group_match",
  "runtime_fallback",
] as const;
export type RebalanceMatchQuality = (typeof REBALANCE_MATCH_QUALITIES)[number];

/** 并行只读聚合分段短码（单段查询异常时记入 degradedSections）。 */
export const EXECUTOR_CAPACITY_SECTIONS = {
  executors: "executors",
  tasks: "tasks",
} as const;

function parseOptionalBoolean(value: unknown): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  return value;
}

function trimOptionalString(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** `GET /api/executors/capacity/health` 查询参数 DTO。 */
export class ExecutorCapacityHealthQueryDto {
  @ApiPropertyOptional({
    description:
      "心跳老化判定阈值（秒，范围 15–3600，默认 90，对齐 30s×3 判死窗口）",
    minimum: EXECUTOR_CAPACITY_MIN_STALE_SEC,
    maximum: EXECUTOR_CAPACITY_MAX_STALE_SEC,
    default: EXECUTOR_CAPACITY_DEFAULT_STALE_SEC,
    type: Number,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(EXECUTOR_CAPACITY_MIN_STALE_SEC)
  @Max(EXECUTOR_CAPACITY_MAX_STALE_SEC)
  staleHeartbeatSec?: number;

  @ApiPropertyOptional({
    description: "并发槽位过载水位百分比阈值（%，范围 50–100，默认 80）",
    minimum: EXECUTOR_CAPACITY_MIN_OVERLOAD_PCT,
    maximum: EXECUTOR_CAPACITY_MAX_OVERLOAD_PCT,
    default: EXECUTOR_CAPACITY_DEFAULT_OVERLOAD_PCT,
    type: Number,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(EXECUTOR_CAPACITY_MIN_OVERLOAD_PCT)
  @Max(EXECUTOR_CAPACITY_MAX_OVERLOAD_PCT)
  overloadThresholdPct?: number;

  @ApiPropertyOptional({
    description: "并发槽位高水位预警百分比阈值（%，范围 30–99，默认 65）",
    minimum: EXECUTOR_CAPACITY_MIN_HIGH_WATERMARK_PCT,
    maximum: EXECUTOR_CAPACITY_MAX_HIGH_WATERMARK_PCT,
    default: EXECUTOR_CAPACITY_DEFAULT_HIGH_WATERMARK_PCT,
    type: Number,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(EXECUTOR_CAPACITY_MIN_HIGH_WATERMARK_PCT)
  @Max(EXECUTOR_CAPACITY_MAX_HIGH_WATERMARK_PCT)
  highWatermarkPct?: number;

  @ApiPropertyOptional({
    description: "可选按执行器分组名筛选诊断视图（留空则评估全集群）",
    maxLength: 120,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => trimOptionalString(value))
  @IsString()
  @MaxLength(120)
  groupName?: string;

  @ApiPropertyOptional({
    description:
      "是否将 paused 状态任务纳入 SPOF 扫描（默认 false，仅扫描 active）",
    default: false,
    type: Boolean,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => parseOptionalBoolean(value))
  @IsBoolean()
  includePausedTasks?: boolean;
}

/** 本次诊断生效的阈值与过滤条件回显。 */
export class ExecutorCapacityThresholdsDto {
  @ApiProperty({ description: "生效的心跳老化阈值（秒）" })
  @IsInt()
  @Min(EXECUTOR_CAPACITY_MIN_STALE_SEC)
  staleHeartbeatSec: number;

  @ApiProperty({
    description: "心跳老化提前预警阈值（秒，默认 staleHeartbeatSec×60%）",
  })
  @IsInt()
  @Min(1)
  agingWarnSec: number;

  @ApiProperty({ description: "生效的高水位预警阈值（%）" })
  @IsInt()
  @Min(1)
  @Max(100)
  highWatermarkPct: number;

  @ApiProperty({ description: "生效的过载水位阈值（%）" })
  @IsInt()
  @Min(1)
  @Max(100)
  overloadThresholdPct: number;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "本次诊断限定的分组名；null 表示全集群",
  })
  @IsOptional()
  @IsString()
  groupName: string | null;

  @ApiProperty({ description: "是否纳入 paused 状态任务扫描" })
  @IsBoolean()
  includePausedTasks: boolean;
}

/** 执行器集群容量水位与 SPOF 汇总指标。 */
export class ExecutorCapacitySummaryDto {
  @ApiProperty({ description: "执行器节点总数" })
  @IsInt()
  @Min(0)
  totalNodes: number;

  @ApiProperty({ description: "状态标记为 online 的节点数（含心跳老化节点）" })
  @IsInt()
  @Min(0)
  onlineNodes: number;

  @ApiProperty({ description: "心跳新鲜且未过载的健康在线节点数" })
  @IsInt()
  @Min(0)
  healthyOnlineNodes: number;

  @ApiProperty({
    description: "标记 online 但心跳老化或已出现漏报的疑似失联节点数",
  })
  @IsInt()
  @Min(0)
  staleHeartbeatNodes: number;

  @ApiProperty({ description: "离线节点数" })
  @IsInt()
  @Min(0)
  offlineNodes: number;

  @ApiProperty({ description: "处于过载或饱和水位的在线节点数" })
  @IsInt()
  @Min(0)
  overloadedNodes: number;

  @ApiProperty({ description: "并发槽位已打满或资源达临界饱和的在线节点数" })
  @IsInt()
  @Min(0)
  saturatedNodes: number;

  @ApiProperty({
    description:
      "在线节点已占用并发槽位总数（runningTaskCount + broadcastReservedCount）",
  })
  @IsInt()
  @Min(0)
  totalOccupiedSlots: number;

  @ApiProperty({ description: "已设置并发上限的在线节点总槽位容量" })
  @IsInt()
  @Min(0)
  totalCapacitySlots: number;

  @ApiProperty({
    description: "未设置并发上限（maxConcurrentTasks=null）的在线节点数",
  })
  @IsInt()
  @Min(0)
  unlimitedCapacityNodes: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description:
      "有界在线节点的集群并发槽位水位（%，保留 1 位小数；无有界在线节点时为 null）",
  })
  @IsOptional()
  @IsNumber()
  clusterUtilizationPct: number | null;

  @ApiProperty({ description: "本次纳入 SPOF 风险扫描的非删除任务数" })
  @IsInt()
  @Min(0)
  scannedTasks: number;

  @ApiProperty({ description: "识别出的 SPOF 风险任务总数" })
  @IsInt()
  @Min(0)
  spofTaskCount: number;

  @ApiProperty({
    description: "critical 级 SPOF 任务数（目标缺失/离线/无在线候选）",
  })
  @IsInt()
  @Min(0)
  criticalSpofCount: number;

  @ApiProperty({
    description: "high 级 SPOF 任务数（目标心跳老化或过载/饱和）",
  })
  @IsInt()
  @Min(0)
  highSpofCount: number;

  @ApiProperty({
    description: "medium 级 SPOF 任务数（无故障转移备节点的单点绑定/单节点池）",
  })
  @IsInt()
  @Min(0)
  mediumSpofCount: number;

  @ApiProperty({
    description: "low 级 SPOF 任务数（低优先手动/API 单节点钉定）",
  })
  @IsInt()
  @Min(0)
  lowSpofCount: number;

  @ApiProperty({ description: "当前可承接再均衡迁移的健康低负载节点数" })
  @IsInt()
  @Min(0)
  rebalanceTargetCount: number;
}

/** 单个执行器节点的活性与并发水位明细。 */
export class ExecutorNodeCapacityDto {
  @ApiProperty({ format: "uuid", description: "执行器 UUID" })
  @IsString()
  executorId: string;

  @ApiProperty({ description: "执行器应用名" })
  @IsString()
  appName: string;

  @ApiProperty({ description: "执行器地址" })
  @IsString()
  address: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "所属逻辑分组名",
  })
  @IsOptional()
  @IsString()
  groupName: string | null;

  @ApiProperty({ description: "执行器类型（python / node / universal）" })
  @IsString()
  type: string;

  @ApiProperty({ enum: ["push", "pull"], description: "派发模式" })
  @IsIn(["push", "pull"])
  dispatchMode: "push" | "pull";

  @ApiProperty({ enum: ["online", "offline"], description: "DB 记录状态" })
  @IsIn(["online", "offline"])
  status: "online" | "offline";

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "离线原因（manual / stale_timeout / null）",
  })
  @IsOptional()
  @IsString()
  offlineReason: string | null;

  @ApiProperty({
    enum: [...EXECUTOR_LIVENESS_STATES],
    description: "活性诊断态（online / stale_heartbeat / offline）",
  })
  @IsIn(EXECUTOR_LIVENESS_STATES)
  livenessState: ExecutorLivenessState;

  @ApiProperty({
    enum: [...EXECUTOR_WATERMARK_STATES],
    description: "并发与资源水位态",
  })
  @IsIn(EXECUTOR_WATERMARK_STATES)
  watermarkState: ExecutorWatermarkState;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "最近一次心跳时间（ISO 8601）",
  })
  @IsOptional()
  @IsISO8601()
  lastHeartbeat: string | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "距最近一次心跳经过的秒数；无心跳记录为 null",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  heartbeatAgeSec: number | null;

  @ApiProperty({ description: "是否处于心跳老化预警态或已超时" })
  @IsBoolean()
  heartbeatAgingWarning: boolean;

  @ApiProperty({ description: "连续被 stale sweep 判超时的轮数" })
  @IsInt()
  @Min(0)
  consecutiveHeartbeatMisses: number;

  @ApiProperty({
    description: "DB 记录的 runningTaskCount（含 pull 预留槽位）",
  })
  @IsInt()
  @Min(0)
  runningTaskCount: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "pull 长轮询已预留但未认领槽位数",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  reservedSlots: number | null;

  @ApiProperty({ description: "广播派发独立占坑数" })
  @IsInt()
  @Min(0)
  broadcastReservedCount: number;

  @ApiProperty({
    description:
      "派发容量闸门口径占用槽位数（runningTaskCount + broadcastReservedCount）",
  })
  @IsInt()
  @Min(0)
  occupiedSlots: number;

  @ApiProperty({ description: "扣除 pull 预留后的实际运行任务数" })
  @IsInt()
  @Min(0)
  actualRunningTasks: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "最大并发任务上限；null 表示不限",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxConcurrentTasks: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "剩余可用并发槽位；maxConcurrentTasks 为 null 时为 null",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  availableSlots: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "并发槽位利用率（%，保留 1 位小数；无上限时为 null）",
  })
  @IsOptional()
  @IsNumber()
  slotUtilizationPct: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "CPU 利用率（%）",
  })
  @IsOptional()
  @IsNumber()
  cpuUsage: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "内存利用率（%）",
  })
  @IsOptional()
  @IsNumber()
  memUsage: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "磁盘利用率（%）",
  })
  @IsOptional()
  @IsNumber()
  diskUsage: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "网络延迟（ms）",
  })
  @IsOptional()
  @IsNumber()
  networkLatency: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "执行器上报的回调死信积压数",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  deadLetterCount: number | null;

  @ApiProperty({
    description: "综合负载评分（与派发选优公式同源，越小越空闲）",
  })
  @IsNumber()
  loadScore: number;

  @ApiProperty({ type: [String], description: "声明的运行时能力列表" })
  @IsArray()
  @IsString({ each: true })
  capabilities: string[];

  @ApiProperty({ type: [String], description: "节点路由标签列表" })
  @IsArray()
  @IsString({ each: true })
  tags: string[];

  @ApiProperty({ description: "按 executorId 钉定到该节点的扫描任务数" })
  @IsInt()
  @Min(0)
  pinnedTaskCount: number;

  @ApiProperty({
    description: "按 executorAppName 精确绑定到该节点应用名的扫描任务数",
  })
  @IsInt()
  @Min(0)
  appNameBoundTaskCount: number;

  @ApiProperty({ description: "该节点当前是否过载或饱和" })
  @IsBoolean()
  isOverloaded: boolean;

  @ApiProperty({ description: "该节点当前是否具备健康低负载再均衡承接资格" })
  @IsBoolean()
  isHealthyCandidate: boolean;
}

/** 按执行器分组聚合的容量与 SPOF 摘要。 */
export class ExecutorGroupCapacitySummaryDto {
  @ApiProperty({ description: "分组名（未分组节点归为 ungrouped）" })
  @IsString()
  groupName: string;

  @ApiProperty({ description: "分组内节点总数" })
  @IsInt()
  @Min(0)
  totalNodes: number;

  @ApiProperty({ description: "分组内状态为 online 的节点数" })
  @IsInt()
  @Min(0)
  onlineNodes: number;

  @ApiProperty({ description: "分组内健康低负载在线节点数" })
  @IsInt()
  @Min(0)
  healthyOnlineNodes: number;

  @ApiProperty({ description: "分组内心跳老化节点数" })
  @IsInt()
  @Min(0)
  staleHeartbeatNodes: number;

  @ApiProperty({ description: "分组内离线节点数" })
  @IsInt()
  @Min(0)
  offlineNodes: number;

  @ApiProperty({ description: "分组内过载或饱和节点数" })
  @IsInt()
  @Min(0)
  overloadedNodes: number;

  @ApiProperty({ description: "分组内在线节点占用槽位总数" })
  @IsInt()
  @Min(0)
  totalOccupiedSlots: number;

  @ApiProperty({ description: "分组内有界在线节点总槽位容量" })
  @IsInt()
  @Min(0)
  totalCapacitySlots: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "分组并发水位（%）；无有界在线节点时为 null",
  })
  @IsOptional()
  @IsNumber()
  utilizationPct: number | null;

  @ApiProperty({ description: "涉及该分组的 SPOF 任务数" })
  @IsInt()
  @Min(0)
  spofTaskCount: number;

  @ApiProperty({
    description: "该分组是否退化为单节点/无冗余分组（onlineNodes <= 1）",
  })
  @IsBoolean()
  isSingleNodeGroup: boolean;
}

/** 推荐的健康低负载再均衡目标节点。 */
export class ExecutorRebalanceTargetDto {
  @ApiProperty({ format: "uuid", description: "推荐目标执行器 UUID" })
  @IsString()
  executorId: string;

  @ApiProperty({ description: "推荐目标执行器应用名" })
  @IsString()
  appName: string;

  @ApiProperty({ description: "推荐目标执行器地址" })
  @IsString()
  address: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "目标执行器所属分组",
  })
  @IsOptional()
  @IsString()
  groupName: string | null;

  @ApiProperty({ enum: ["push", "pull"], description: "派发模式" })
  @IsIn(["push", "pull"])
  dispatchMode: "push" | "pull";

  @ApiProperty({ description: "当前已占用槽位数" })
  @IsInt()
  @Min(0)
  occupiedSlots: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "最大并发槽位；null 表示不限",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxConcurrentTasks: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "当前剩余可用槽位数",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  availableSlots: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "当前并发槽位利用率（%）",
  })
  @IsOptional()
  @IsNumber()
  slotUtilizationPct: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "CPU 利用率（%）",
  })
  @IsOptional()
  @IsNumber()
  cpuUsage: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "内存利用率（%）",
  })
  @IsOptional()
  @IsNumber()
  memUsage: number | null;

  @ApiProperty({ description: "综合负载分（越小越优先）" })
  @IsNumber()
  loadScore: number;

  @ApiProperty({
    enum: [...EXECUTOR_WATERMARK_STATES],
    description: "目标节点当前水位态",
  })
  @IsIn(EXECUTOR_WATERMARK_STATES)
  watermarkState: ExecutorWatermarkState;

  @ApiProperty({ type: [String], description: "目标节点运行时能力列表" })
  @IsArray()
  @IsString({ each: true })
  capabilities: string[];

  @ApiProperty({ type: [String], description: "目标节点路由标签列表" })
  @IsArray()
  @IsString({ each: true })
  tags: string[];

  @ApiProperty({
    enum: [...REBALANCE_MATCH_QUALITIES],
    description: "匹配等级（exact_match / group_match / runtime_fallback）",
  })
  @IsIn(REBALANCE_MATCH_QUALITIES)
  matchQuality: RebalanceMatchQuality;

  @ApiProperty({ description: "推荐理由说明" })
  @IsString()
  reason: string;
}

/** SPOF 任务当前绑定的单节点快照。 */
export class ExecutorSpofBoundNodeDto {
  @ApiProperty({ format: "uuid", description: "绑定执行器 UUID" })
  @IsString()
  executorId: string;

  @ApiProperty({ description: "绑定执行器应用名" })
  @IsString()
  appName: string;

  @ApiProperty({ description: "绑定执行器地址" })
  @IsString()
  address: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "所属分组",
  })
  @IsOptional()
  @IsString()
  groupName: string | null;

  @ApiProperty({
    enum: [...EXECUTOR_LIVENESS_STATES],
    description: "节点活性态",
  })
  @IsIn(EXECUTOR_LIVENESS_STATES)
  livenessState: ExecutorLivenessState;

  @ApiProperty({
    enum: [...EXECUTOR_WATERMARK_STATES],
    description: "节点水位态",
  })
  @IsIn(EXECUTOR_WATERMARK_STATES)
  watermarkState: ExecutorWatermarkState;

  @ApiProperty({ description: "已占用槽位数" })
  @IsInt()
  @Min(0)
  occupiedSlots: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "最大并发槽位",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxConcurrentTasks: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "并发槽位利用率（%）",
  })
  @IsOptional()
  @IsNumber()
  slotUtilizationPct: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "心跳距今秒数",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  heartbeatAgeSec: number | null;
}

/** 存在单点故障（SPOF）或派发阻断风险的任务明细。 */
export class ExecutorSpofTaskRiskDto {
  @ApiProperty({ format: "uuid", description: "任务 UUID" })
  @IsString()
  taskId: string;

  @ApiProperty({ description: "任务名称" })
  @IsString()
  taskName: string;

  @ApiProperty({ description: "任务状态（active / paused）" })
  @IsString()
  taskStatus: string;

  @ApiProperty({ description: "触发类型（cron / fixed_rate / api / manual）" })
  @IsString()
  triggerType: string;

  @ApiProperty({ description: "运行环境（python / node / shell）" })
  @IsString()
  runtime: string;

  @ApiProperty({ description: "任务优先级（low / normal / high / critical）" })
  @IsString()
  priority: string;

  @ApiProperty({ description: "执行模式（single / broadcast / shard）" })
  @IsString()
  executeMode: string;

  @ApiProperty({
    enum: [...SPOF_BINDING_TYPES],
    description: "绑定/路由形态",
  })
  @IsIn(SPOF_BINDING_TYPES)
  bindingType: SpofBindingType;

  @ApiProperty({
    enum: [...SPOF_SEVERITIES],
    description: "风险严重度（critical / high / medium / low）",
  })
  @IsIn(SPOF_SEVERITIES)
  severity: SpofSeverity;

  @ApiProperty({
    enum: [...SPOF_RISK_REASONS],
    description: "风险归因短码",
  })
  @IsIn(SPOF_RISK_REASONS)
  riskReason: SpofRiskReason;

  @ApiProperty({ description: "面向运维的简明风险描述" })
  @IsString()
  riskSummary: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "任务显式钉定的 executorId",
  })
  @IsOptional()
  @IsString()
  executorId: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "任务点名绑定的 executorAppName",
  })
  @IsOptional()
  @IsString()
  executorAppName: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "任务路由分组 executorGroup",
  })
  @IsOptional()
  @IsString()
  executorGroup: string | null;

  @ApiProperty({
    type: [String],
    description: "任务要求的执行器必需标签 executorTags",
  })
  @IsArray()
  @IsString({ each: true })
  executorTags: string[];

  @ApiProperty({ description: "当前可命中该任务的在线节点数（含老化/过载）" })
  @IsInt()
  @Min(0)
  onlineMatchingNodes: number;

  @ApiProperty({ description: "当前可命中该任务的健康低负载在线节点数" })
  @IsInt()
  @Min(0)
  healthyMatchingNodes: number;

  @ApiPropertyOptional({
    type: ExecutorSpofBoundNodeDto,
    nullable: true,
    description: "若绑定到唯一节点，则附带该节点实时状态快照",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ExecutorSpofBoundNodeDto)
  boundNode: ExecutorSpofBoundNodeDto | null;

  @ApiProperty({
    type: [ExecutorRebalanceTargetDto],
    description: "为该高危任务推荐的健康低负载再均衡目标节点（至多 3 台）",
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ExecutorRebalanceTargetDto)
  recommendedTargets: ExecutorRebalanceTargetDto[];
}

/** `GET /api/executors/capacity/health` 响应体 DTO。 */
export class ExecutorCapacityHealthResponseDto {
  @ApiProperty({
    format: "date-time",
    description: "诊断快照生成时间（ISO 8601）",
  })
  @IsISO8601()
  generatedAt: string;

  @ApiProperty({
    minimum: 0,
    maximum: 100,
    description: "集群容量与高可用健康分（0–100）",
  })
  @IsInt()
  @Min(0)
  @Max(100)
  healthScore: number;

  @ApiProperty({
    enum: [...EXECUTOR_CLUSTER_HEALTH_LEVELS],
    description: "集群健康等级（healthy / degraded / critical）",
  })
  @IsIn(EXECUTOR_CLUSTER_HEALTH_LEVELS)
  healthLevel: ExecutorClusterHealthLevel;

  @ApiProperty({
    type: ExecutorCapacityThresholdsDto,
    description: "生效诊断阈值与范围",
  })
  @ValidateNested()
  @Type(() => ExecutorCapacityThresholdsDto)
  thresholds: ExecutorCapacityThresholdsDto;

  @ApiProperty({
    type: ExecutorCapacitySummaryDto,
    description: "集群汇总指标",
  })
  @ValidateNested()
  @Type(() => ExecutorCapacitySummaryDto)
  summary: ExecutorCapacitySummaryDto;

  @ApiProperty({
    type: [ExecutorGroupCapacitySummaryDto],
    description: "按执行器分组聚合的容量与 SPOF 视图",
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ExecutorGroupCapacitySummaryDto)
  groupSummaries: ExecutorGroupCapacitySummaryDto[];

  @ApiProperty({
    type: [ExecutorNodeCapacityDto],
    description: "执行器节点活性与并发水位清单（高风险/高负载节点优先排序）",
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ExecutorNodeCapacityDto)
  nodes: ExecutorNodeCapacityDto[];

  @ApiProperty({
    type: [ExecutorSpofTaskRiskDto],
    description: "存在 SPOF 或派发阻断风险的任务清单（按严重度与优先级降序）",
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ExecutorSpofTaskRiskDto)
  spofTasks: ExecutorSpofTaskRiskDto[];

  @ApiProperty({
    type: [ExecutorRebalanceTargetDto],
    description: "集群内健康低负载再均衡候选节点池（按负载分升序，至多 10 台）",
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ExecutorRebalanceTargetDto)
  rebalanceTargets: ExecutorRebalanceTargetDto[];

  @ApiProperty({
    type: [String],
    description: "发生只读查询降级的分段短码列表；正常为空数组",
  })
  @IsArray()
  @IsString({ each: true })
  degradedSections: string[];
}
