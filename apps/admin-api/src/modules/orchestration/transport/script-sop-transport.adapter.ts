import { Injectable, Logger } from "@nestjs/common";
import { DataSource } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { CreateTaskDto } from "../../task/dto/create-task.dto";
import { TaskStatus, TaskTriggerType } from "../../task/entities/task.entity";
import { TaskService } from "../../task/task.service";
import { rowsOf } from "../join/orchestration-shared.util";
import type { OrchestrationDispatchAgentNodeInput } from "../dispatch/orchestration-dispatch.port";
import { AgentNodeCompletionService } from "./agent-node-completion.service";
import {
  IN_FLIGHT_EXECUTION_STATUSES,
  ORCH_TASK_ERROR_CODES,
  SELECT_INFLIGHT_ORCH_EXECUTION_SQL,
  SELECT_NODE_RUN_TASK_VIEW_SQL,
  SELECT_TASK_BY_NAME_SQL,
  SELECT_TASK_FOR_TRIGGER_SQL,
  WRITE_AGENT_RUN_TASK_ANCHOR_SQL,
  WRITE_NODE_RUN_TASK_ANCHOR_SQL,
  buildOrchestrationExecutionParams,
  buildOrchestrationTriggerContext,
  pickTaskConfig,
  resolveOrchestrationTaskName,
  resolveTaskAnchor,
} from "./script-sop-support.util";

/** 节点路由信息（由端口分流查询带出，避免本适配器再查一次节点定义）。 */
export interface OrchestrationNodeRoute {
  nodeType: string;
  config: Record<string, unknown> | null;
  nodeKey: string | null;
}

interface NodeRunView {
  id: string;
  runId: string;
  nodeId: string;
  state: string;
  attempt: number | string;
  ownerUserId: number | string | null;
  inputSnapshot: Record<string, unknown> | null;
}

interface TaskView {
  id: string;
  name: string;
  status: string;
  ownerUserId: number | string | null;
  executorId: string | null;
  params: Record<string, unknown> | null;
  runtime: string | null;
  entrypoint: string | null;
  timeout: number | null;
  maxRetry: number | null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text === "" ? null : text;
}

/** 节点 config 里的 taskId 也要过形状校验：脏 uuid 直接查库会 22P02 裸 500。 */
function uuidOf(value: unknown): string | null {
  const text = asText(value);
  if (!text) return null;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    text,
  )
    ? text
    : "";
}

function errorCodeOf(err: unknown): string | null {
  const code = (err as { errorCode?: unknown } | null)?.errorCode;
  return typeof code === "string" && code.trim() !== "" ? code.trim() : null;
}

/**
 * P4-D · T2：`script` / `sop` 节点的 Task 传输。
 *
 * ## 只做「接线 + 幂等」，不做「执行」
 * 执行器、超时、重试、执行审计全部走既有 Task 链路（ADR-050 §5）。本适配器
 * 只负责：**解析/创建 Task → 写锚点 → 判在途 → 触发一次执行**，然后立刻返回。
 *
 * ## 幂等（同一 `(nodeRunId, attempt)` 只允许 1 Task + 1 在途执行）
 * 三层判据，任一命中即零新增：
 *   ① 锚点 `input_snapshot.taskId`（node_run 优先，agent_run 次之）已存在 ⇒ 不再 create；
 *   ② 节点 `config.taskId` 声明的任务 ⇒ 复用既有定义（编排可以指向人工建好的任务）；
 *   ③ 同 `(taskId, nodeRunId, attempt)` 已有 pending/running/waiting 执行 ⇒ 不再触发。
 * 锚点写回是加性 JSON 键（`||`），重复执行等价。
 *
 * ## 主体（D-11 fail-closed）
 * Task 的`ownerUserId` 取 `node_run.owner_user_id`。owner 为空而节点又钉了
 * personal executor 时，`TaskService.trigger` 内部的 `assertPinnedNodeOwner`
 * 会 403 并写 `node.dispatch.denied` 审计——这是**预期**的 fail-closed：本切片
 * 没有主体模型，绝不能让无主任务代行个人节点的权限。此时节点归 failed
 * （不是 skipped：节点已经 running，没有「等下一拍」这个选项）。
 */
@Injectable()
export class ScriptSopTransportAdapter {
  private readonly logger = new Logger(ScriptSopTransportAdapter.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly tasks: TaskService,
    private readonly completion: AgentNodeCompletionService,
  ) {}

  async dispatchTaskNode(
    input: OrchestrationDispatchAgentNodeInput,
    node: OrchestrationNodeRoute,
  ): Promise<void> {
    const nodeRun = await this.loadNodeRun(input.nodeRunId);
    if (!nodeRun) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_FOUND, {
        nodeRunId: input.nodeRunId,
      });
    }
    if (nodeRun.state !== "running") {
      // 已终态/blocked：没有可接的载体，零写入（对账面不会看到它）。
      return;
    }
    const attempt = Number(nodeRun.attempt);
    if (Number.isInteger(attempt) && attempt !== input.attempt) {
      // 句柄是旧 attempt 的：新 attempt 的载体由它自己的 dispatch 负责。
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId: input.nodeRunId,
        attempt,
        requestedAttempt: input.attempt,
        reason: "attempt_mismatch",
      });
    }

    const config = isObject(node.config) ? node.config : {};
    const ownerUserId = this.ownerOf(input, nodeRun);
    const configTaskId = uuidOf(config.taskId);
    if (configTaskId === "") {
      await this.failClosed(input, "orchestration_task_id_invalid", {
        taskId: config.taskId,
      });
    }
    const declaredTaskId =
      resolveTaskAnchor(nodeRun.inputSnapshot) ??
      resolveTaskAnchor(input.inputSnapshot) ??
      configTaskId;

    let task = declaredTaskId ? await this.loadTask(declaredTaskId) : null;
    if (declaredTaskId && !task) {
      // 声明的任务不存在：绝不静默改为「新建一个」——那会让编排跑在一个
      // 与图定义无关的任务上。fail-closed 收敛节点。
      await this.failClosed(input, "orchestration_task_missing", {
        taskId: declaredTaskId,
      });
    }
    if (!task) {
      task = await this.createTask(input, node, config, ownerUserId);
    }

    await this.writeAnchor(input, task.id);

    if (await this.hasInFlightExecution(task.id, input)) {
      this.logger.log(
        `Orchestration script node already has an in-flight execution: ` +
          `nodeRun=${input.nodeRunId} attempt=${input.attempt} task=${task.id}`,
      );
      return;
    }

    await this.trigger(input, task, config, ownerUserId);
  }

  // ── 内部 ────────────────────────────────────────────────────────────────

  private ownerOf(
    input: OrchestrationDispatchAgentNodeInput,
    nodeRun: NodeRunView,
  ): number | null {
    const raw = input.ownerUserId ?? nodeRun.ownerUserId;
    if (raw === null || raw === undefined) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  }

  /** 主体形状与既有内部调用一致：没有 owner 就不伪造主体（审计/闸门按无主体旁路）。 */
  private userOf(ownerUserId: number | null): { id: number } | null {
    return ownerUserId === null ? null : { id: ownerUserId };
  }

  private async createTask(
    input: OrchestrationDispatchAgentNodeInput,
    node: OrchestrationNodeRoute,
    config: Record<string, unknown>,
    ownerUserId: number | null,
  ): Promise<TaskView> {
    const picked = pickTaskConfig(config);
    const name = resolveOrchestrationTaskName(
      config,
      node.nodeKey,
      input.nodeRunId,
    );
    const dto = {
      name,
      description:
        asText(picked.description) ??
        `编排节点 ${node.nodeKey ?? input.nodeId} 的脚本任务`,
      triggerType: TaskTriggerType.MANUAL,
      status: TaskStatus.PAUSED,
      ...picked,
    };
    let createdId: string | null = null;
    try {
      const created = await this.tasks.create(
        dto as unknown as CreateTaskDto,
        this.userOf(ownerUserId),
      );
      createdId = created?.id ?? null;
    } catch (err: unknown) {
      // 崩溃残留/并发两路 create：任务名全局唯一 ⇒ 按名字自愈复用同一行，
      // 而不是把节点判死（真正的配置错误在下面重新抛出）。
      const reused = await this.loadTaskByName(name);
      if (reused) {
        this.logger.warn(
          `Orchestration script task re-created hint: reuse existing task ` +
            `${reused.id} by name (nodeRun=${input.nodeRunId}) — ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
        return reused;
      }
      await this.convergeFailed(input, "orchestration_task_create_failed");
      throw err;
    }
    const task = createdId ? await this.loadTask(createdId) : null;
    if (!task) {
      await this.failClosed(input, "orchestration_task_create_failed", {
        name,
      });
    }
    return task as TaskView;
  }

  /** 锚点写回（node_run 跨 attempt 保留，agent_run 记录本 attempt 的载体）。 */
  private async writeAnchor(
    input: OrchestrationDispatchAgentNodeInput,
    taskId: string,
  ): Promise<void> {
    try {
      await this.dataSource.query(WRITE_NODE_RUN_TASK_ANCHOR_SQL, [
        input.nodeRunId,
        taskId,
      ]);
      await this.dataSource.query(WRITE_AGENT_RUN_TASK_ANCHOR_SQL, [
        input.agentRunId,
        taskId,
        input.nodeRunId,
        input.attempt,
      ]);
    } catch (err: unknown) {
      // 锚点写不进去 ⇒ 对账面找不到执行行 ⇒ 节点会永久 running。fail-closed。
      await this.convergeFailed(input, "orchestration_task_anchor_failed");
      throw err;
    }
  }

  private async hasInFlightExecution(
    taskId: string,
    input: OrchestrationDispatchAgentNodeInput,
  ): Promise<boolean> {
    const row = rowsOf<{ id: string }>(
      await this.dataSource.query(SELECT_INFLIGHT_ORCH_EXECUTION_SQL, [
        taskId,
        IN_FLIGHT_EXECUTION_STATUSES,
        input.nodeRunId,
        String(input.attempt),
      ]),
    )[0];
    return Boolean(row);
  }

  private async trigger(
    input: OrchestrationDispatchAgentNodeInput,
    task: TaskView,
    config: Record<string, unknown>,
    ownerUserId: number | null,
  ): Promise<void> {
    const nodeParams = isObject(config.params)
      ? config.params
      : isObject(input.inputSnapshot?.params)
        ? (input.inputSnapshot.params as Record<string, unknown>)
        : {};
    const params = buildOrchestrationExecutionParams(
      task.params,
      nodeParams,
      input,
    );
    try {
      await this.tasks.trigger(
        task.id,
        { params },
        this.userOf(ownerUserId),
        // triggerType 保持既有 "manual"：ADR-048 的来源列是 triggerContext，
        // 不是 task_trigger_type_enum（后者加值要动迁移）。
        undefined,
        buildOrchestrationTriggerContext(input.nodeRunId, input.traceId),
      );
    } catch (err: unknown) {
      await this.convergeFailed(input, this.reasonFor(err));
      throw err;
    }
    this.logger.log(
      `Orchestration script node dispatched: nodeRun=${input.nodeRunId} ` +
        `attempt=${input.attempt} task=${task.id}`,
    );
  }

  /** 失败归因（写进 node_run.result.reason 与 agent_run.error_code）。 */
  private reasonFor(err: unknown): string {
    switch (errorCodeOf(err)) {
      case "PERSONAL_NODE_TASK_FORBIDDEN":
        return "personal_node_task_forbidden";
      case "TASK_OPERATE_SCOPE_OWNER":
        return "task_owner_mismatch";
      case "TASK_BLOCK_STRATEGY_REJECTED":
        return "task_block_strategy_rejected";
      case "TASK_NOT_FOUND":
        return "orchestration_task_missing";
      default:
        return "orchestration_task_trigger_failed";
    }
  }

  private async loadNodeRun(nodeRunId: string): Promise<NodeRunView | null> {
    const row = rowsOf<NodeRunView>(
      await this.dataSource.query(SELECT_NODE_RUN_TASK_VIEW_SQL, [nodeRunId]),
    )[0];
    return row ?? null;
  }

  private async loadTask(taskId: string): Promise<TaskView | null> {
    const row = rowsOf<TaskView>(
      await this.dataSource.query(SELECT_TASK_FOR_TRIGGER_SQL, [taskId]),
    )[0];
    return row ?? null;
  }

  private async loadTaskByName(name: string): Promise<TaskView | null> {
    const row = rowsOf<TaskView>(
      await this.dataSource.query(SELECT_TASK_BY_NAME_SQL, [name]),
    )[0];
    return row ?? null;
  }

  /** 只收敛不抛：收敛失败交给 reconciler（与 agent 路径同款，见 T1 实现）。 */
  private async convergeFailed(
    input: OrchestrationDispatchAgentNodeInput,
    reason: string,
  ): Promise<void> {
    try {
      await this.completion.failTransport({
        nodeRunId: input.nodeRunId,
        attempt: input.attempt,
        fencingToken: input.lease?.fencingToken ?? null,
        errorCode: ORCH_TASK_ERROR_CODES.taskSetupFailed,
        reason,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Orchestration script node fail-closed converge failed (reconciler will retry): ` +
          `nodeRun=${input.nodeRunId} reason=${reason} — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** 先收敛再抛：dispatch 侧据此记一条 failed，节点不会停在 running。 */
  private async failClosed(
    input: OrchestrationDispatchAgentNodeInput,
    reason: string,
    extra: Record<string, unknown> = {},
  ): Promise<never> {
    await this.convergeFailed(input, reason);
    throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
      nodeRunId: input.nodeRunId,
      attempt: input.attempt,
      reason,
      ...extra,
    });
  }
}
