import type { NodeStartHandle } from "./dto/dispatch.dto";

/**
 * P4 · 节点传输层端口（dispatch worker 消费 queued 节点后的执行出口）。
 *
 * 本切片只负责「扫描 queued → 调 NodeRuntimeService.start 落事实行」；
 * 真实执行器接线（创建 employee_run session/thread + 入队 AgentEventStream 等）
 * 由后续切片实现本端口并在 `OrchestrationModule` 注册 `ORCH_NODE_TRANSPORT`
 * provider。端口默认缺席（`@Optional()` 注入为 null），此时 dispatch 仍会完成
 * start 落库，只是不调用外部传输。
 *
 * 终态回写由独立 completion/reconciler 负责：dispatch worker **不会**在调用
 * 端口后自行 `complete` 或改节点终态；端口异常只记入结果 `failed`。
 */
export const ORCH_NODE_TRANSPORT = Symbol("ORCH_NODE_TRANSPORT");

/** 端口入参：start 成功句柄 + 候选行带出的节点/运行上下文。 */
export interface OrchestrationDispatchAgentNodeInput {
  nodeRunId: string;
  runId: string;
  nodeId: string;
  attempt: number;
  agentRunId: string;
  workItemId: string;
  employeeId: string;
  cloneId: string | null;
  ownerUserId: number | null;
  budgetAllocationId: string | null;
  traceId: string | null;
  inputSnapshot: Record<string, unknown>;
  lease: {
    leaseId: string;
    fencingToken: number;
  };
  correlationId?: string | null;
}

export interface OrchestrationNodeTransportPort {
  /**
   * 把已启动的节点交给真实执行器/传输层。
   *
   * 调用时机：`NodeRuntimeService.start` 成功提交之后（`node_run` 已 running、
   * `agent_run`/`node.start` span 已落库）。抛错由 dispatch 记入 `failed`，
   * **不会**改写节点终态——留待下一轮传输层重试或对账收敛。
   */
  dispatchAgentNode(input: OrchestrationDispatchAgentNodeInput): Promise<void>;
}

/** 从 start 句柄与候选行组装端口入参（dispatch service 与单测共用）。 */
export function buildDispatchAgentNodeInput(
  handle: NodeStartHandle,
  context: {
    nodeId: string;
    ownerUserId: number | null;
    budgetAllocationId: string | null;
  },
): OrchestrationDispatchAgentNodeInput {
  return {
    nodeRunId: handle.nodeRunId,
    runId: handle.runId,
    nodeId: context.nodeId,
    attempt: handle.attempt,
    agentRunId: handle.agentRunId,
    workItemId: handle.workItemId,
    employeeId: handle.employeeId,
    cloneId: handle.cloneId,
    ownerUserId: context.ownerUserId,
    budgetAllocationId: context.budgetAllocationId,
    traceId: handle.traceId,
    inputSnapshot: handle.inputSnapshot,
    lease: {
      leaseId: handle.leaseId,
      fencingToken: handle.fencingToken,
    },
    correlationId: handle.correlationId,
  };
}
