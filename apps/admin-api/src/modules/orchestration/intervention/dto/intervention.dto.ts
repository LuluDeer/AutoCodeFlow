import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength } from "class-validator";

/** ADR-053 · 人工干预的统一入参/出参；鉴权主体只从 JWT 上下文进入 service。 */

export interface InterventionActor {
  userId: number;
  role: string;
  employeeId?: string | null;
  username?: string;
}

export interface InterventionInput {
  runId?: string;
  nodeRunId?: string;
  reason: string;
  idempotencyKey: string;
  actor: InterventionActor;
  expectedFencingToken?: string | number | null;
  toEmployeeId?: string;
  toCloneId?: string | null;
  /**
   * 超出人工重跑配额时的**显式理由**（P1-1）。
   *
   * 与 `reason` 分开：`reason` 是每次干预都要留痕的通用说明；`rationale` 只在
   * 「这一跑超出了节点 `max_attempts` 给人工的额度」时才被要求，用来区分
   * 「按配额正常重跑」与「人主动放开额度」。配额内可省略，服务端不会要求。
   */
  rationale?: string | null;
}

/**
 * 重跑记账事实（P1-1）：人工重跑次数与自动 attempt 计数**分开回传**，
 * 调用方不必再从 `attempt` 一列里猜「这是第几次人的重跑 / 第几次自动重跑」。
 */
export interface RetryHandleFacts {
  /** 人工重跑次数（本次动作之后的值）。 */
  humanRetries: number;
  /** 自动 attempt 计数（含首次运行，本次动作之后的值）。 */
  autoAttempts: number;
  /** 节点的自动尝试预算（`orchestration_node.max_attempts`）。 */
  maxAttempts: number;
  /** 稳定判据：allowed / allowed_with_rationale / human_retry_rationale_required。 */
  reason: string;
  /** 自动重跑退避（毫秒）；人工重跑恒 0（人点的立即生效）。 */
  delayMs: number;
  /** 本次是否需要显式理由（被拒时为 true，提示补理由后重提）。 */
  requiresRationale: boolean;
  /** 自动预算是否已耗尽（死信判据）。 */
  autoExhausted: boolean;
}

/**
 * 整 run 干预（暂停 / 回收）的入参。
 *
 * 刻意不带 `nodeRunId`：run 级动作的语义是「这个 run 下所有在途节点」，带上
 * 单节点 id 只会让人误以为可以只动一个（那是节点级路由的事）。
 */
export interface RunInterventionInput {
  runId: string;
  reason: string;
  idempotencyKey: string;
  actor: InterventionActor;
}

/** 整 run resume 的入参：沿用节点级 resume 的 `expectedFencingToken` 校验口径。 */
export interface RunResumeInput extends RunInterventionInput {
  expectedFencingToken?: string | number | null;
}

/**
 * 整 run 干预的结果：`nodeRunId` 恒为 null（干预行落 run 维度），逐节点副作用
 * 以数组回传，方便调用方核对「到底停了/取消了哪些」而不是只看一个 200。
 */
export interface RunInterventionHandle {
  id: string;
  runId: string;
  nodeRunId: null;
  action: "pause" | "resume" | "cancel";
  beforeState: string;
  afterState: string;
  actorUserId: number;
  actorEmployeeId: string | null;
  reason: string;
  idempotencyKey: string;
  spanId: string;
  fencingToken: null;
  idempotent: boolean;
  /** pause：本次被条件写为 blocked 的节点实例（已在 blocked 的不重复计入）。 */
  pausedNodeRunIds: string[];
  /** cancel：本次被条件写为 cancelled 的节点实例。 */
  cancelledNodeRunIds: string[];
  /** cancel：同事务被置 cancelled 的 agent_run 行 id。 */
  cancelledAgentRuns: string[];
  /** cancel：成功释放的预算预留金额（十进制字符串，按行记）。 */
  releasedRu: string[];
  /** pause / cancel：本次释放的 resource_lease 行 id。 */
  releasedLeaseIds: string[];
  /** cancel：run 已是终态时只补干预行，不重复释放（幂等信号）。 */
  idempotentRunCancel?: boolean;
  /** resume：本次被恢复为 queued 的节点实例（每个节点另有一条节点级审计）。 */
  resumedNodeRunIds?: string[];
}

/** run 级批量 resume 的逐节点结果（与节点级 resume 响应字段对齐）。 */
export interface RunResumeNodeHandle {
  nodeRunId: string;
  nodeId: string;
  interventionId: string;
  spanId: string;
  idempotencyKey: string;
  beforeState: string;
  afterState: string;
  attempt: number;
  fencingToken: string | null;
  fencingRotated: boolean;
  budgetAllocationId: string | null;
  branches: { resumed: string[]; skipped: string[] };
}

/**
 * run 级批量 resume 的响应：
 *   · 顶层保留既有节点级 resume 字段（action/beforeState/afterState/attempt/
 *     fencingToken/branches 等）兼容既有调用方与测试；
 *   · `id`/`spanId` 指向 run 维度审计行（`node_run_id=NULL`，幂等键为原始 key），
 *     逐节点干预行 id/span/派生幂等键在 `resumedNodes` 里；
 *   · `resumedNodeRunIds` 列出本次真正恢复的节点实例。
 */
export interface RunResumeHandle {
  id: string;
  runId: string;
  nodeRunId: null;
  action: "resume";
  beforeState: string;
  afterState: string;
  actorUserId: number;
  actorEmployeeId: string | null;
  fromEmployeeId: string | null;
  toEmployeeId: null;
  reason: string;
  idempotencyKey: string;
  spanId: string;
  fencingToken: string | null;
  attempt: number;
  /** P1-1：仅 retry 填充的重跑记账（人工重跑次数 / 自动 attempt 计数分列）。 */
  retry?: RetryHandleFacts;
  idempotent: boolean;
  branches: { resumed: string[]; skipped: string[] };
  resumedNodeRunIds: string[];
  resumedNodes: RunResumeNodeHandle[];
  runBeforeState: string;
  runAfterState: string;
}

export interface InterventionHandle {
  id: string;
  runId: string;
  nodeRunId: string;
  action: "pause" | "resume" | "retry" | "reassign" | "takeover" | "cancel";
  beforeState: string;
  afterState: string;
  actorUserId: number;
  actorEmployeeId: string | null;
  fromEmployeeId: string | null;
  toEmployeeId: string | null;
  reason: string;
  idempotencyKey: string;
  spanId: string;
  fencingToken: string | null;
  attempt: number;
  idempotent: boolean;
  /** resume：条件重算后的分支归属（resumed=待继续，skipped=已收敛不重复派发）。 */
  branches?: { resumed: string[]; skipped: string[] };
  /** cancel：本次真正被取消的 fork 子树节点（不含已有终态的行）。 */
  cancelledBranches?: string[];
  /** cancel / takeover：成功释放的预算预留金额（十进制字符串，按行记）。 */
  releasedRu?: string[];
  /** takeover：本次旁路释放的预算操作类型（release=预留已退）。 */
  budgetOp?: "release" | null;
  /** cancel：本次被条件写为 cancelled 的 agent_run 行 id。 */
  cancelledAgentRuns?: string[];
  /** cancel：本次释放的 resource_lease 行 id（按 holderRunId 查）。 */
  releasedLeaseIds?: string[];
  /** pause：本次被置 blocked 的节点实例（节点级 pause 恒为一个）。 */
  pausedNodeRunIds?: string[];
  /** resume：本次被恢复为 queued 的节点实例（节点级 resume 恒为一个）。 */
  resumedNodeRunIds?: string[];
}

export class InterventionBodyDto {
  @ApiPropertyOptional({
    description: "run id；节点路由可省略，由 nodeRunId 反查",
  })
  @IsOptional()
  @IsString()
  runId?: string;

  @ApiPropertyOptional({
    description: "节点实例 id；省略时取 run 内首个在途节点",
  })
  @IsOptional()
  @IsString()
  nodeRunId?: string;

  @ApiProperty({ description: "干预理由（必填，审计留痕）" })
  @IsString()
  @MaxLength(2000)
  reason: string;

  @ApiProperty({
    description: "同一键重复提交返回原干预行，不产生第二行副作用",
  })
  @IsString()
  @MaxLength(256)
  idempotencyKey: string;

  @ApiPropertyOptional({
    description: "旧 holder 的 fencing token（接管/重试/改派必填）",
  })
  @IsOptional()
  expectedFencingToken?: string;

  @ApiPropertyOptional({
    description:
      "超出人工重跑配额时的显式理由（P1-1）：未超配额可省略；超配额时缺失 ⇒ 409（human_retry_rationale_required）",
    maxLength: 2000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  rationale?: string;
}

export class ReassignBodyDto extends InterventionBodyDto {
  @ApiProperty({ description: "目标员工 id（不得跨级提权）" })
  @IsString()
  toEmployeeId: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  toCloneId?: string | null;
}

/** JWT 请求上下文的窄面；controller 不信任 body 传入的 actor。 */
export interface AuthenticatedRequest {
  user?: {
    id?: number;
    username?: string;
    employeeId?: string | null;
    role?: string;
  };
}

export function actorOf(req: AuthenticatedRequest): InterventionActor {
  const user = req?.user ?? {};
  return {
    userId: typeof user.id === "number" ? user.id : Number.NaN,
    role: typeof user.role === "string" ? user.role : "",
    employeeId: typeof user.employeeId === "string" ? user.employeeId : null,
    username: typeof user.username === "string" ? user.username : undefined,
  };
}

export function isActorUserId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
