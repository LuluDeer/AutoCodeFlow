/**
 * P4-D · 节点传输层的内部契约（服务入参/出参，不挂 HTTP）。
 *
 * 与 `dispatch/orchestration-dispatch.port.ts` 的关系：那边是**端口**
 * （dispatch worker 消费 queued 节点后的执行出口），这边是端口**实现一侧**的
 * 完成/失败回写契约。两者都不改状态机——状态迁移仍由 `NodeRuntimeService`
 * 的既有语义约束，本切片只补「条件写终态 + 检查点 + span + 预算/租约收口」。
 */

/** reconcile 的入参：会话侧能给出的事实只有 sessionId 与原因。 */
export interface AgentNodeReconcileInput {
  /** `agent_run.id`；会话侧按 session_id 反查得到。 */
  agentRunId: string;
  /** 显式会话 id（缺省回落到 `agent_run.session_id`）。 */
  sessionId?: string | null;
  /** 归因（日志与 checkpoint payload 用，不参与判定）。 */
  reason: string;
  /**
   * 调用方持有的 fencing token。**缺省 = 从 active 租约读**（钩子路径没有 token，
   * 它来自会话终态而非外部写入者）；显式传值时必须与 active 租约一致，否则
   * 409 `ORCH_CHECKPOINT_FENCED` 且零写入。
   */
  fencingToken?: string | number | bigint | null;
  now?: Date;
}

/** reconcile 的结论。`idempotent` = 本次没有产生任何新的持久化副作用。 */
export type AgentNodeReconcileAction =
  | "noop_not_bound"
  | "noop_session_running"
  | "await_approval"
  | "succeeded"
  | "failed"
  | "idempotent_terminal"
  /** script/sop：执行行仍在途 ⇒ 节点保持 running。 */
  | "noop_task_running"
  /** script/sop：节点还没有 taskId 锚点（裸 running，交给 dispatch/对账下一拍）。 */
  | "noop_task_anchor_missing";

export interface AgentNodeReconcileResult {
  action: AgentNodeReconcileAction;
  agentRunId: string;
  nodeRunId: string | null;
  sessionId: string | null;
  /** 命中终态写时推进到的 checkpoint seq；未推进为 null。 */
  checkpointSeq: number | null;
  nodeState: string | null;
  /** 本次是否**赢得**终态条件写（false = 让位/幂等重入）。 */
  won: boolean;
  budgetOp: "settle" | "release" | null;
  leaseReleased: boolean;
}

/** `failTransport`：传输层自身的失败（建会话失败 / 会话行消失 / 克隆节点未支持）。 */
export interface FailTransportInput {
  nodeRunId: string;
  attempt: number;
  fencingToken?: string | number | bigint | null;
  /**
   * `agent_run.error_code` 的内部稳定值（`varchar(64)`，**不进**错误码 catalog）：
   * `TRANSPORT_SETUP_FAILED` / `AGENT_SESSION_FAILED` / `AGENT_BUDGET_EXCEEDED` /
   * `AGENT_SESSION_ABORTED`。HTTP 面不新增任何错误码。
   */
  errorCode: string;
  reason?: string;
  now?: Date;
}

/**
 * script/sop：按 `task_executions` 终态收敛节点（T2）。
 *
 * 与 `AgentNodeReconcileInput` 同一赢家判据（active 租约 + 可选 fencing token），
 * 差别只在事实源：那边读会话状态，这边读该节点本次 attempt 的最新执行行。
 */
export interface TaskExecutionReconcileInput {
  nodeRunId: string;
  attempt: number;
  /** 显式 token 必须与 active 租约一致，否则 409 `ORCH_CHECKPOINT_FENCED` 零写入。 */
  fencingToken?: string | number | bigint | null;
  /** 归因（日志与 checkpoint payload 用，不参与判定）。 */
  reason: string;
  now?: Date;
}

export interface AgentNodeFinalizeResult {
  nodeRunId: string;
  agentRunId: string | null;
  nodeState: string;
  checkpointSeq: number | null;
  won: boolean;
  budgetOp: "settle" | "release" | null;
  leaseReleased: boolean;
}

export interface NodeReconcileSweepOptions {
  /** 单轮扫描上限（测试可注入；仍受硬上限约束）。 */
  limit?: number;
  /**
   * 「已 running 但 agent_run 仍未绑定会话」的宽限：低于它不判死，
   * 避免与正在进行的 dispatch 抢同一节点。
   */
  graceMs?: number;
}

export interface NodeReconcileSweepResult {
  scanned: number;
  reconciled: Array<{ nodeRunId: string; action: AgentNodeReconcileAction }>;
  failed: Array<{ nodeRunId: string; reason: string }>;
  /** 本轮成功续租的租约 id。 */
  renewed: string[];
  /** 宽限内跳过（等下一拍）的节点数。 */
  skipped: number;
}
