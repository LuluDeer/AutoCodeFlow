import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  ORCHESTRATION_GRAPH_STATUSES,
  type OrchestrationGraphStatus,
} from "../entities/orchestration-graph.entity";
import {
  JOIN_POLICIES,
  ORCHESTRATION_NODE_TYPES,
  type JoinPolicy,
  type OrchestrationNodeType,
} from "../entities/orchestration-node.entity";
import type { OrchestrationNodeRunState } from "../entities/orchestration-node-run.entity";
import type { OrchestrationRunState } from "../entities/orchestration-run.entity";
import {
  TRACE_SPAN_KINDS,
  type TraceSpanKind,
} from "../entities/orchestration-trace-span.entity";
import { WAITING_ON_KINDS, type WaitingOnKind } from "../waiting-on.util";

/**
 * P4-A · 编排模块全部请求 / 响应 DTO（集中一文件，便于 service / controller 共享签名）。
 *
 * 值域校验用 `@IsIn([...CONST])` 指向实体的 `as const` 元组：TS 侧仍是字符串
 * 联合类型（可直接写 `"agent_run"` 字面量），Swagger 侧用 `enum` 暴露闭集。
 */

// ── 请求 DTO ──────────────────────────────────────────────────────────────

export class CreateOrchestrationGraphDto {
  @ApiProperty({ description: "图名称", maxLength: 128 })
  @IsString()
  @MaxLength(128)
  name: string;

  @ApiProperty({ description: "图版本（只增不改，>=1）", minimum: 1 })
  @IsInt()
  @Min(1)
  version: number;

  @ApiProperty({ format: "uuid", description: "归属员工 ID" })
  @IsUUID()
  ownerEmployeeId: string;

  @ApiProperty({
    description: "去重键（单图唯一，重复 POST 返回既有行）",
    maxLength: 256,
  })
  @IsString()
  @MaxLength(256)
  dedupeKey: string;

  @ApiPropertyOptional({ description: "图规格（JSON 对象）" })
  @IsOptional()
  @IsObject()
  spec?: Record<string, unknown>;

  @ApiPropertyOptional({ description: "图输入 Schema（JSON 对象）" })
  @IsOptional()
  @IsObject()
  inputSchema?: Record<string, unknown>;

  @ApiPropertyOptional({ description: "创建人 user id（系统写入可省略）" })
  @IsOptional()
  @IsInt()
  createdBy?: number;
}

export class CreateOrchestrationNodeDto {
  @ApiProperty({ description: "图内节点键（单图唯一）", maxLength: 64 })
  @IsString()
  @MaxLength(64)
  nodeKey: string;

  @ApiProperty({
    description: "节点类型（七类闭集）",
    enum: [...ORCHESTRATION_NODE_TYPES],
  })
  @IsIn([...ORCHESTRATION_NODE_TYPES])
  nodeType: OrchestrationNodeType;

  @ApiPropertyOptional({
    description:
      "汇合策略：全部 / 任一 / 主脑裁决（仅员工节点 / 汇合裁决可非空）",
    enum: [...JOIN_POLICIES],
  })
  @IsOptional()
  @IsIn([...JOIN_POLICIES])
  joinPolicy?: JoinPolicy;

  @ApiPropertyOptional({ description: "节点配置（JSON 对象）" })
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  @ApiPropertyOptional({ description: "节点 SLA（毫秒，>0）", minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  slaMs?: number;

  @ApiPropertyOptional({
    description: "最大尝试次数（1..5，默认 1）",
    minimum: 1,
    maximum: 5,
    default: 1,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5)
  maxAttempts?: number;
}

export class CreateOrchestrationEdgeDto {
  @ApiProperty({ format: "uuid", description: "上游节点 ID" })
  @IsUUID()
  fromNodeId: string;

  @ApiProperty({ format: "uuid", description: "下游节点 ID" })
  @IsUUID()
  toNodeId: string;

  @ApiPropertyOptional({
    description: "分支键（同 graph/from/to 下唯一）",
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  branchKey?: string;

  @ApiPropertyOptional({ description: "条件表达式（JSON 对象）" })
  @IsOptional()
  @IsObject()
  condition?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: "上下游字段交接映射（JSON 对象：目标字段 -> 上游结果点路径）",
  })
  @IsOptional()
  @IsObject()
  inputMapping?: Record<string, unknown>;
}

export class StartOrchestrationRunDto {
  /**
   * 兼容别名：主路由 `POST /orchestration-graphs/:id/runs` 从路径取 graphId；
   * 任务书 §4.1 的 `POST /runs` 走 body。两者共用同一 service.startRun。
   */
  @ApiProperty({
    format: "uuid",
    required: false,
    description: "图 ID（POST /runs 兼容别名用；主路由走路径参数）",
  })
  @IsOptional()
  @IsUUID()
  graphId?: string;

  @ApiProperty({ description: "锁定的图版本（>=1）", minimum: 1 })
  @IsInt()
  @Min(1)
  graphVersion: number;

  @ApiProperty({ format: "uuid", description: "根工作项 ID" })
  @IsUUID()
  rootWorkItemId: string;

  @ApiProperty({
    description: "启动幂等键（重复 POST 返回既有 run）",
    maxLength: 256,
  })
  @IsString()
  @MaxLength(256)
  idempotencyKey: string;

  @ApiPropertyOptional({
    description: "跨 run trace ID（入口未传时由服务生成）",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  traceId?: string;

  @ApiPropertyOptional({ description: "上下文快照（JSON 对象）" })
  @IsOptional()
  @IsObject()
  contextSnapshot?: Record<string, unknown>;
}

/** `GET /orchestration-runs` 的查询参数：分页 + 可选 graphId 过滤。 */
export class ListOrchestrationRunsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    format: "uuid",
    description: "仅返回该图启动的 run",
  })
  @IsOptional()
  @IsUUID()
  graphId?: string;
}

/**
 * `POST /orchestration-runs/:id/node-runs` 的入参：为**非根**节点建实例。
 *
 * 只描述「建行」需要的字段。agent_run / 租约 / 预算预留不在建行时派生（由
 * claim / start 负责），故此处没有 workItemId / grantSnapshot / fencingToken。
 */
export class CreateOrchestrationNodeRunDto {
  @ApiProperty({
    description: "图内节点键（必须是该 run 锁定图的节点；跨图的键一律 404）",
    maxLength: 64,
  })
  @IsString()
  @MaxLength(64)
  nodeKey: string;

  @ApiPropertyOptional({
    description: "尝试序号（默认 1；不得超过节点定义的 maxAttempts）",
    minimum: 1,
    maximum: 5,
    default: 1,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5)
  attempt?: number;

  @ApiPropertyOptional({
    format: "uuid",
    description: "预分配执行员工；NULL = 由 claim/start 决定",
  })
  @IsOptional()
  @IsUUID()
  assignedEmployeeId?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "预分配执行分身；NULL = 不绑分身",
  })
  @IsOptional()
  @IsUUID()
  assignedCloneId?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description:
      "预算分配 ID（仅作引用落列；start 时校验 reserved>0，建行不预留）",
  })
  @IsOptional()
  @IsUUID()
  budgetAllocationId?: string;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    description: "节点输入快照（JSON 对象，原样落 jsonb，服务不解释）",
  })
  @IsOptional()
  @IsObject()
  inputSnapshot?: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      "节点实例幂等键（单 run 内唯一；缺省 `${runId}:${nodeId}:${attempt}`）",
    maxLength: 256,
  })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  idempotencyKey?: string;
}

// ── 响应 DTO ──────────────────────────────────────────────────────────────

export class OrchestrationNodeDto {
  @ApiProperty({ format: "uuid", description: "节点 ID" }) id: string;

  @ApiProperty({ format: "uuid", description: "所属图 ID" }) graphId: string;

  @ApiProperty({ description: "图内节点键" }) nodeKey: string;

  @ApiProperty({ description: "节点类型", enum: [...ORCHESTRATION_NODE_TYPES] })
  nodeType: OrchestrationNodeType;

  @ApiPropertyOptional({
    description: "join 策略；NULL = 非 join 节点",
    enum: [...JOIN_POLICIES],
    nullable: true,
  })
  joinPolicy: JoinPolicy | null;

  @ApiProperty({ description: "节点配置" }) config: Record<string, unknown>;

  @ApiPropertyOptional({
    description: "节点 SLA（毫秒）；NULL = 未设置",
    nullable: true,
  })
  slaMs: number | null;

  @ApiProperty({ description: "最大尝试次数" }) maxAttempts: number;

  @ApiProperty({ type: Date, description: "创建时间" }) createdAt: Date;
}

export class OrchestrationEdgeDto {
  @ApiProperty({ format: "uuid", description: "边 ID" }) id: string;

  @ApiProperty({ format: "uuid", description: "所属图 ID" }) graphId: string;

  @ApiProperty({ format: "uuid", description: "上游节点 ID" })
  fromNodeId: string;

  @ApiProperty({ format: "uuid", description: "下游节点 ID" }) toNodeId: string;

  @ApiPropertyOptional({
    description: "分支键；NULL = 默认分支",
    nullable: true,
  })
  branchKey: string | null;

  @ApiProperty({ description: "条件表达式" }) condition: Record<
    string,
    unknown
  >;

  @ApiPropertyOptional({
    description: "上下游字段交接映射（JSON 对象）",
    nullable: true,
  })
  inputMapping?: Record<string, unknown> | null;

  @ApiProperty({ type: Date, description: "创建时间" }) createdAt: Date;
}

export class OrchestrationGraphDto {
  @ApiProperty({ format: "uuid", description: "图 ID" }) id: string;

  @ApiProperty({ description: "图名称" }) name: string;

  @ApiProperty({ description: "图版本" }) version: number;

  @ApiProperty({ format: "uuid", description: "归属员工 ID" })
  ownerEmployeeId: string;

  @ApiProperty({ description: "图规格" }) spec: Record<string, unknown>;

  @ApiPropertyOptional({
    description: "图输入 Schema（JSON 对象）",
    nullable: true,
  })
  inputSchema?: Record<string, unknown> | null;

  @ApiProperty({
    description: "图状态",
    enum: [...ORCHESTRATION_GRAPH_STATUSES],
  })
  status: OrchestrationGraphStatus;

  @ApiProperty({ description: "去重键" }) dedupeKey: string;

  @ApiProperty({ type: Date, description: "创建时间" }) createdAt: Date;

  @ApiProperty({ type: Date, description: "更新时间" }) updatedAt: Date;

  @ApiPropertyOptional({
    type: () => [OrchestrationNodeDto],
    description: "节点定义（GET 详情时带出）",
  })
  nodes?: OrchestrationNodeDto[];

  @ApiPropertyOptional({
    type: () => [OrchestrationEdgeDto],
    description: "边定义（GET 详情时带出）",
  })
  edges?: OrchestrationEdgeDto[];
}

export class OrchestrationNodeRunDto {
  @ApiProperty({ format: "uuid", description: "节点实例 ID" }) id: string;

  @ApiProperty({ format: "uuid", description: "所属 run ID" }) runId: string;

  @ApiProperty({ format: "uuid", description: "节点定义 ID" }) nodeId: string;

  @ApiProperty({ description: "节点实例状态（无 pending；created = 待执行）" })
  state: OrchestrationNodeRunState;

  @ApiProperty({ description: "尝试序号（>=1）" }) attempt: number;

  @ApiPropertyOptional({
    description: "join 策略；NULL = 非 join 节点",
    enum: [...JOIN_POLICIES],
    nullable: true,
  })
  joinPolicy: JoinPolicy | null;

  @ApiPropertyOptional({
    format: "uuid",
    description: "当前执行员工；NULL = 未分配",
    nullable: true,
  })
  assignedEmployeeId: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    description: "当前执行分身；NULL = 未分配",
    nullable: true,
  })
  assignedCloneId: string | null;

  @ApiPropertyOptional({
    description: "当前 owner user id；NULL = 未分配",
    nullable: true,
  })
  ownerUserId: number | null;

  @ApiProperty({ description: "输入快照" }) inputSnapshot: Record<
    string,
    unknown
  >;

  @ApiPropertyOptional({
    description: "节点结果；NULL = 尚无结果",
    nullable: true,
  })
  result: Record<string, unknown> | null;

  @ApiProperty({ description: "已提交检查点序号" }) checkpointSeq: number;

  @ApiPropertyOptional({
    format: "uuid",
    description: "预算分配 ID；NULL = 未预留",
    nullable: true,
  })
  budgetAllocationId: string | null;

  @ApiProperty({ description: "节点幂等键" }) dedupeKey: string;

  @ApiPropertyOptional({
    type: Date,
    description: "SLA 截止时刻；NULL = 未设置",
    nullable: true,
  })
  slaAt: Date | null;

  @ApiPropertyOptional({
    type: Date,
    description: "开始时刻；NULL = 未开始",
    nullable: true,
  })
  startedAt: Date | null;

  @ApiPropertyOptional({
    type: Date,
    description: "结束时刻；NULL = 未结束",
    nullable: true,
  })
  finishedAt: Date | null;
}

/**
 * P1-4 · 单个等待节点（`GET /orchestration-runs/:id` 的 `waitingNodes[]` 元素）。
 * 只读派生，**不落库**；等待类型与 `waiting-on.util.ts` 的 `WAITING_KINDS` 同一份闭集。
 */
export class OrchestrationWaitingNodeDto {
  @ApiProperty({ format: "uuid", description: "等待节点实例 ID" })
  nodeRunId: string;

  @ApiProperty({ format: "uuid", description: "等待节点定义 ID" })
  nodeId: string;

  @ApiProperty({
    description:
      "等待类型：approval=等审批；human_decision=等人工裁决；slave_node=等从节点/执行器；budget=等预算；sla=已过 SLA 等升级",
    enum: [...WAITING_ON_KINDS],
  })
  waitingOnKind: WaitingOnKind;

  @ApiPropertyOptional({
    type: Date,
    nullable: true,
    description: "本次等待的可见起点；未知 ⇒ null（不编造）",
  })
  since: Date | null;

  @ApiPropertyOptional({
    type: Date,
    nullable: true,
    description: "节点 SLA 截止时刻（原样读 sla_at）；缺失 ⇒ null",
  })
  slaAt: Date | null;

  @ApiProperty({
    description:
      "是否已过 SLA：严格 now > slaAt（与 sweepSlaBreaches 的 sla_at < now 同边界；相等不算逾期）",
  })
  overdue: boolean;
}

/**
 * P1-4 · run 级等待摘要（`GET /orchestration-runs/:id` 的 `waitingOn`）。
 * 等于 `waitingNodes` 里最该被看到的那个节点 + 等待节点总数；无等待 / run 终态 ⇒ null。
 */
export class OrchestrationRunWaitingOnDto {
  @ApiProperty({ format: "uuid", description: "主等待节点实例 ID" })
  nodeRunId: string;

  @ApiProperty({ format: "uuid", description: "主等待节点定义 ID" })
  nodeId: string;

  @ApiProperty({
    description: "主等待节点的等待类型（闭集同 waitingNodes[].waitingOnKind）",
    enum: [...WAITING_ON_KINDS],
  })
  waitingOnKind: WaitingOnKind;

  @ApiPropertyOptional({
    type: Date,
    nullable: true,
    description: "主等待节点本次等待的可见起点；未知 ⇒ null",
  })
  since: Date | null;

  @ApiPropertyOptional({
    type: Date,
    nullable: true,
    description: "主等待节点的 SLA 截止时刻；缺失 ⇒ null",
  })
  slaAt: Date | null;

  @ApiProperty({ description: "主等待节点是否已过 SLA（口径同上）" })
  overdue: boolean;

  @ApiProperty({ description: "waitingNodes 的节点总数（含主等待节点）" })
  waitingNodeCount: number;
}

export class OrchestrationRunDto {
  @ApiProperty({ format: "uuid", description: "run ID" }) id: string;

  @ApiProperty({ format: "uuid", description: "图 ID" }) graphId: string;

  @ApiProperty({ description: "锁定的图版本" }) graphVersion: number;

  @ApiProperty({ format: "uuid", description: "根工作项 ID" })
  rootWorkItemId: string;

  @ApiProperty({ description: "跨 run trace ID" }) traceId: string;

  @ApiProperty({ description: "run 状态" }) state: OrchestrationRunState;

  @ApiProperty({ description: "启动幂等键" }) idempotencyKey: string;

  @ApiProperty({ description: "上下文快照" }) contextSnapshot: Record<
    string,
    unknown
  >;

  @ApiPropertyOptional({
    type: Date,
    description: "开始时刻；NULL = 未开始",
    nullable: true,
  })
  startedAt: Date | null;

  @ApiPropertyOptional({
    type: Date,
    description: "结束时刻；NULL = 未结束",
    nullable: true,
  })
  finishedAt: Date | null;

  @ApiProperty({ type: Date, description: "创建时间" }) createdAt: Date;

  @ApiPropertyOptional({
    type: () => [OrchestrationNodeRunDto],
    description: "全部节点实例（GET 详情时带出）",
  })
  nodeRuns?: OrchestrationNodeRunDto[];

  @ApiPropertyOptional({
    type: () => OrchestrationRunWaitingOnDto,
    nullable: true,
    description:
      "P1-4：run 级等待摘要（只读派生，不改 state；无等待节点 / run 已终态 ⇒ null）",
  })
  waitingOn?: OrchestrationRunWaitingOnDto | null;

  @ApiPropertyOptional({
    type: () => [OrchestrationWaitingNodeDto],
    description:
      "P1-4：当前在等待的节点（只读派生；无等待 ⇒ []，只含 waitingOnKind 非 null 的节点）",
  })
  waitingNodes?: OrchestrationWaitingNodeDto[];
}

export class OrchestrationTraceSpanDto {
  @ApiProperty({ format: "uuid", description: "span ID" }) id: string;

  @ApiProperty({ description: "跨 run trace ID" }) traceId: string;

  @ApiProperty({ description: "span ID（trace 内唯一）" }) spanId: string;

  @ApiPropertyOptional({
    description: "父 span ID；NULL = 根 span",
    nullable: true,
  })
  parentSpanId: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    description: "关联 run ID",
    nullable: true,
  })
  runId: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    description: "关联节点实例 ID",
    nullable: true,
  })
  nodeRunId: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    description: "关联 agent_run ID",
    nullable: true,
  })
  agentRunId: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    description: "关联会话 ID",
    nullable: true,
  })
  sessionId: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    description: "关联工作项 ID",
    nullable: true,
  })
  workItemId: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    description: "关联员工 ID",
    nullable: true,
  })
  employeeId: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    description: "关联分身 ID",
    nullable: true,
  })
  cloneId: string | null;

  @ApiPropertyOptional({
    description: "责任主体 user id（语义不变）",
    nullable: true,
  })
  principalId: number | null;

  @ApiPropertyOptional({ description: "主脑版本", nullable: true })
  brainVersion: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    description: "经理员工 ID",
    nullable: true,
  })
  managerEmployeeId: string | null;

  @ApiPropertyOptional({ description: "人类 owner user id", nullable: true })
  humanOwnerUserId: number | null;

  @ApiProperty({ description: "span 类型", enum: [...TRACE_SPAN_KINDS] })
  kind: TraceSpanKind;

  @ApiProperty({ description: "脱敏结构化载荷" }) payload: Record<
    string,
    unknown
  >;

  @ApiPropertyOptional({
    format: "uuid",
    description: "ADR-048 执行谱系 correlation id",
    nullable: true,
  })
  correlationId: string | null;

  @ApiProperty({ type: Date, description: "开始时刻" }) startedAt: Date;

  @ApiPropertyOptional({
    type: Date,
    description: "结束时刻；NULL = 进行中",
    nullable: true,
  })
  endedAt: Date | null;
}

/** `GET /orchestration-graphs` 列表行（只暴露列表所需列，不带 nodes/edges）。 */
export class OrchestrationGraphListItemDto {
  @ApiProperty({ format: "uuid" }) id: string;

  @ApiProperty() name: string;

  @ApiProperty() version: number;

  @ApiProperty({
    description: "图状态",
    enum: [...ORCHESTRATION_GRAPH_STATUSES],
  })
  status: OrchestrationGraphStatus;

  @ApiProperty() dedupeKey: string;

  @ApiProperty({ type: Date }) createdAt: Date;

  @ApiProperty({ type: Date }) updatedAt: Date;
}

/** `GET /orchestration-runs` 列表行；`status` 投影自 DDL 的 `state` 列。 */
export class OrchestrationRunListItemDto {
  @ApiProperty({ format: "uuid" }) id: string;

  @ApiProperty({ format: "uuid" }) graphId: string;

  @ApiProperty({ description: "run 状态（投影自 state 列）" })
  status: OrchestrationRunState;

  @ApiProperty() traceId: string;

  @ApiProperty({ type: Date }) createdAt: Date;
}

/** 图列表信封：裸四键（data/total/page/pageSize），与现有 paginate 六键区分。 */
export class OrchestrationGraphPageDto {
  @ApiProperty({ type: [OrchestrationGraphListItemDto] })
  data: OrchestrationGraphListItemDto[];

  @ApiProperty() total: number;

  @ApiProperty() page: number;

  @ApiProperty() pageSize: number;
}

/** run 列表信封：裸四键（data/total/page/pageSize）。 */
export class OrchestrationRunPageDto {
  @ApiProperty({ type: [OrchestrationRunListItemDto] })
  data: OrchestrationRunListItemDto[];

  @ApiProperty() total: number;

  @ApiProperty() page: number;

  @ApiProperty() pageSize: number;
}
