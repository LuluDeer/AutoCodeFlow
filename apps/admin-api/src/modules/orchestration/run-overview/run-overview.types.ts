/**
 * W43-D（X-21）「一次 run 一张图」聚合读面：分段降级信封与各分段投影类型。
 *
 * 纯类型文件（无 DI、无运行时逻辑），service / controller / DTO 共享签名。
 * 各分段独立降级：某段数据源缺失或查询失败时，该段返回 `degraded` 信封，
 * 其它段照常返回；只有 run 本体不存在才整体 404。
 */

/** 分段状态：`ok` 取数成功；`degraded` 数据源缺失 / 查询失败，`data` 为 null。 */
export type OverviewSegmentStatus = "ok" | "degraded";

/** agent_run 本体投影（脱敏后只出标量列）。 */
export interface RunOverviewRunSummary {
  id: string;
  nodeRunId: string | null;
  workItemId: string | null;
  employeeId: string | null;
  cloneId: string | null;
  sessionId: string | null;
  threadId: string | null;
  attempt: number;
  state: string;
  errorCode: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string | null;
}

/** 关联会话摘要（session-query 同款投影子集：id / 标题 / 状态 / 类型 / 时间）。 */
export interface RunOverviewSessionSummary {
  id: string;
  title: string | null;
  status: string;
  kind: string;
  createdAt: string | null;
  finishedAt: string | null;
}

/** 工具调用计数：总量 + 按状态 / 按分级分组。 */
export interface RunOverviewToolCallSummary {
  total: number;
  byStatus: Record<string, number>;
  byTier: Record<string, number>;
}

/** 工作项摘要（run.workItemId 为主行，executed_by_run_id 反查到的为旁行）。 */
export interface RunOverviewWorkItemSummary {
  id: string;
  state: string;
  source: string;
  priority: number;
  employeeId: string | null;
  cloneId: string | null;
  primary: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

/** 产物（agent_turn_deliverables）摘要。 */
export interface RunOverviewArtifactSummary {
  id: string;
  path: string;
  display: string | null;
  source: string;
  added: number;
  deleted: number;
  binary: boolean;
  turnSeq: number;
  createdAt: string | null;
}

/** 成本摘要（agent_steps 按会话聚合；成本为微美元整数串，避免 JSON 精度丢失）。 */
export interface RunOverviewCostSummary {
  stepCount: number;
  tokensIn: number;
  tokensOut: number;
  costMicroUsd: string | null;
  pricedStepCount: number;
  unpricedStepCount: number;
}

/** 单段降级信封。`reason` 为受控短码（见 service 常量），不回传自由错误文本。 */
export interface OverviewSegment<T> {
  status: OverviewSegmentStatus;
  reason: string | null;
  data: T | null;
}

/** 聚合响应：run 本体 + 五个独立降级分段。 */
export interface RunOverviewResponse {
  run: RunOverviewRunSummary;
  session: OverviewSegment<RunOverviewSessionSummary>;
  toolCalls: OverviewSegment<RunOverviewToolCallSummary>;
  workItems: OverviewSegment<RunOverviewWorkItemSummary[]>;
  artifacts: OverviewSegment<RunOverviewArtifactSummary[]>;
  cost: OverviewSegment<RunOverviewCostSummary>;
}
