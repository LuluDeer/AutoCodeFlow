/**
 * ADR-055：`dispatch_to_my_node` 执行体——员工会话派活到本人 personal 执行器。
 *
 * 治理链（全部复用既有面，本文件只做归属收窄，不新造策略）：
 *  1. 工具面：仅 `employee_chat` 白名单（tool-registry），write tier +
 *     `approvalRequired` 逐工具人工闸；能力键 `node.dispatch` 必须在员工
 *     有效能力集（E∩G）内，employee_chat 门禁求值 deny/ask 在执行体之前。
 *  2. 身份：会话 id 来自执行器注入 ctx（模型不可控）；会话必须是
 *     `employee_chat` 且 `createdBy = user:<id>`，派活主体就是该用户。
 *  3. 任务归属：任务 `ownerUserId` 必须等于会话用户；无主/他人任务拒绝
 *     （不借员工会话触发他人任务，授权只收窄）。
 *  4. 节点归属：任务必须已 pin 到执行器，且该执行器关联的节点是会话用户
 *     本人的 personal 节点（非 orphaned/revoked）；未 pin / pin 到 shared /
 *     pin 到他人节点一律拒绝——本工具不做 fleet 调度、不改 pin。
 *  5. 派发：走 `TaskService.trigger` 既有路径，D-11 前置闸
 *     （assertPinnedNodeOwner，403 + `node.dispatch.denied` 审计）在其内部
 *     再验一次；触发上下文带 agentSessionId，执行行落
 *     `task_executions.agentSessionId` 列，产物经 execution 回流会话读面。
 *
 * 参数纪律：只接受 taskId / params；executorId / nodeId / userId 等控制面
 * 参数一律硬拒绝（目的地由服务端按归属推导，仿 notify.send）。
 */

import type { AgentToolSpec } from "./tool-registry";

/**
 * 工具规格（ADR-055）。放在执行体文件而非 tool-registry.ts 内联：
 * 注册表已顶 size-caps 基线，规格与执行体同文件也便于对照治理语义。
 * 仅 employee_chat 白名单可见；逐工具人工闸不随全局写策略放宽。
 */
export const DISPATCH_TO_MY_NODE_SPEC: AgentToolSpec = {
  name: "dispatch_to_my_node",
  description:
    "Dispatch one of the current user's own tasks to their personal " +
    "executor node. The task must belong to the session user and already " +
    "be pinned to that user's personal node; executor, node and user are " +
    "derived server-side and are NOT accepted as parameters. Returns the " +
    "execution, whose artifacts flow back to this session.",
  parameters: {
    type: "object",
    properties: {
      taskId: {
        type: "string",
        format: "uuid",
        description: "Task ID (must be owned by the session user)",
      },
      params: {
        type: "object",
        description: "Optional runtime parameters (AUTOFLOW_<KEY> injected)",
      },
    },
    required: ["taskId"],
    additionalProperties: false,
  },
  tier: "write",
  effectBound: "call",
  resourceKind: "task",
  resourceIdParam: "taskId",
  approvalRequired: true,
};

export interface DispatchSessionSnapshot {
  kind: string;
  createdBy: string | null;
}

export interface DispatchTaskSnapshot {
  id: string;
  ownerUserId: number | null;
  executorId: string | null;
}

export interface DispatchNodeSnapshot {
  id: string;
  ownerUserId: number | null;
  executorId: string | null;
  capabilityProfile: string;
  status: string;
}

export interface DispatchToMyNodeDeps {
  loadSession(sessionId: string): Promise<DispatchSessionSnapshot | null>;
  loadTask(taskId: string): Promise<DispatchTaskSnapshot>;
  listMyNodes(userId: number): Promise<DispatchNodeSnapshot[]>;
  trigger(
    taskId: string,
    params: Record<string, unknown> | undefined,
    userId: number,
    sessionId: string,
  ): Promise<unknown>;
}

const ALLOWED_KEYS = ["taskId", "params"];
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `user:<数字 id>` → id；其余形态（username/裸值/空）一律 null（fail-closed）。 */
export function parseEmployeeChatUserId(
  createdBy: string | null | undefined,
): number | null {
  if (typeof createdBy !== "string") return null;
  const match = /^user:(\d+)$/.exec(createdBy.trim());
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export async function dispatchToMyNode(
  args: Record<string, unknown>,
  sessionId: string | undefined,
  deps: DispatchToMyNodeDeps,
): Promise<unknown> {
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("dispatch_to_my_node: 参数必须是对象");
  }
  const rejected = Object.keys(args).filter((k) => !ALLOWED_KEYS.includes(k));
  if (rejected.length > 0) {
    throw new Error(
      `dispatch_to_my_node: 不允许的参数 ${rejected.join(", ")}` +
        "（执行器/节点/用户由服务端按会话归属推导，工具不接受控制参数）",
    );
  }
  const taskId = typeof args.taskId === "string" ? args.taskId.trim() : "";
  if (!UUID_PATTERN.test(taskId)) {
    throw new Error("dispatch_to_my_node: taskId 必须是任务 UUID");
  }
  const params =
    args.params === undefined
      ? undefined
      : args.params !== null &&
          typeof args.params === "object" &&
          !Array.isArray(args.params)
        ? (args.params as Record<string, unknown>)
        : null;
  if (params === null) {
    throw new Error("dispatch_to_my_node: params 必须是对象");
  }
  if (!sessionId) {
    throw new Error("dispatch_to_my_node: 缺少会话上下文，未派发");
  }
  const session = await deps.loadSession(sessionId);
  if (!session || session.kind !== "employee_chat") {
    throw new Error(
      "dispatch_to_my_node: 仅 employee_chat 员工会话可用，未派发",
    );
  }
  const userId = parseEmployeeChatUserId(session.createdBy);
  if (userId === null) {
    throw new Error(
      "dispatch_to_my_node: 会话主体不是可解析的业务用户，未派发",
    );
  }
  const task = await deps.loadTask(taskId);
  if (task.ownerUserId === null || Number(task.ownerUserId) !== userId) {
    throw new Error(
      "dispatch_to_my_node: 任务不属于当前用户，拒绝派发（授权只收窄）",
    );
  }
  if (!task.executorId || !UUID_PATTERN.test(task.executorId)) {
    throw new Error(
      "dispatch_to_my_node: 任务未钉定执行器；请先把任务 pin 到你的 personal 执行器",
    );
  }
  const nodes = await deps.listMyNodes(userId);
  const node = nodes.find(
    (n) =>
      n.executorId === task.executorId &&
      n.capabilityProfile === "personal" &&
      n.ownerUserId !== null &&
      Number(n.ownerUserId) === userId &&
      n.status !== "orphaned" &&
      n.status !== "revoked",
  );
  if (!node) {
    throw new Error(
      "dispatch_to_my_node: 任务钉定的执行器不是你的 personal 节点，拒绝派发",
    );
  }
  const execution = await deps.trigger(taskId, params, userId, sessionId);
  return { ok: true, nodeId: node.id, execution };
}
