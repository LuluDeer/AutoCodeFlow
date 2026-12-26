/* ALLOW: A2A 任务服务构造器 9 参：任务/回调/审计/网关等既有模块的仓储注入，聚合成 options 对象属独立 DI 重构。 */
import { randomUUID } from "crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  isUniqueViolation,
  uniqueConstraintName,
} from "../../common/utils/pg-unique-violation.util";
import { AgentEventStreamService } from "../agent/runtime/agent-event-stream.service";
import { AgentSessionService } from "../agent/runtime/agent-session.service";
import { EmployeeDeskService } from "../employee/employee-desk.service";
import { WorkItemService } from "../employee/objects/work-item.service";
import { canTransitionWorkItem } from "../employee/objects/work-item-state-machine";
import type { WorkItemState } from "../employee/objects/entities/work-item.entity";
import { UsersService } from "../users/users.service";
import { A2A_LIMITS, A2A_POLL_PREFIX } from "./a2a.constants";
import {
  deriveDedupeKey,
  fingerprintA2aCreate,
  isStorableIdempotencyKey,
  normalizeIdempotencyKey,
} from "./a2a-idempotency.util";
import { deriveA2aState, type A2aStateView } from "./a2a-state.util";
import { A2aEmployeeAccessService } from "./a2a-employee-access.service";
import { A2aCallbackService } from "./a2a-callback.service";
import type { A2aPrincipal } from "./a2a-auth.util";
import { loopGuardError } from "../loop-guard/loop-guard.errors";
import { loopGuardSenderOfPrincipal } from "../loop-guard/loop-guard.util";
import { LoopGuardService } from "../loop-guard/loop-guard.service";
import { A2aTask } from "./entities/a2a-task.entity";
import type {
  A2aCancelTaskRequestDto,
  A2aCancelTaskResponseDto,
  A2aCreateTaskRequestDto,
  A2aCreateTaskResponseDto,
  A2aTaskStatusResponseDto,
} from "./dto/a2a-task.dto";

/** 结构化输入进指令文本时的截断长度（超出部分只留在验收条件里）。 */
const INPUTS_INSTRUCTION_MAX = 2000;

/** 会话标题上限（对齐 `EmployeeDeskStartSessionRequestDto.title` 的 120）。 */
const TITLE_MAX = 120;

/**
 * A2A 入站委派服务（R38 · P0-1）：受理 → 句柄 → 查状态 → 取消。
 *
 * ## 红线：这里没有第二套派发 / 重试 / 审计引擎（ADR-050）
 *
 * | 需要的能力 | 复用的既有实现 |
 * |---|---|
 * | 派一件活 | `EmployeeDeskService.startSession`（员工/版本/授权/配额/clone/线程/入队/审计全在里面） |
 * | 任务状态机 | `work_item` 的冻结状态机 + `WorkItemService.transition` 的条件写 |
 * | 取消 | `AgentEventStreamService.requestAbort`（人面取消按钮走同一个函数） |
 * | 触发谱系 | `correlation_id`（ADR-048）：一次外部委派 = 一条新谱系起点 |
 * | 执行事实 | `agent_session` / `agent_thread`（本模块只读） |
 *
 * 本模块新增的**只有** `a2a_task` 这张映射表与状态派生：没有后台 worker、没有
 * 重试循环、没有新的审计表。
 *
 * ## 幂等为什么是两个唯一索引各管一段
 *
 * 受理一次委派要落两行：`work_item`（业务事实）与 `a2a_task`（对外句柄）。刻意
 * **不用分布式事务**，而是让两个既有的唯一索引各自吸收并发：
 *   1. `work_item` 先建，`(employee_id, dedupe_key)` 上 `uq_work_item_employee_dedupe`
 *      让同键并发只留一行（既有服务已实现 23505 后回读胜者）；
 *   2. `a2a_task` 再插，`(caller_api_key_id, idempotency_key)` 上
 *      `uq_a2a_task_caller_idempotency` 让同键并发只留一行。
 * 因为两处的键都**只由幂等键派生**（不含请求体），第 2 步的输家读到的正是赢家那行，
 * 不会留下孤儿工作项；请求体不同则由指纹判定 409（§5.5 `IDEMPOTENCY_CONFLICT`）。
 */
@Injectable()
export class A2aTaskService {
  private readonly logger = new Logger(A2aTaskService.name);

  constructor(
    @InjectRepository(A2aTask)
    private readonly tasks: Repository<A2aTask>,
    private readonly access: A2aEmployeeAccessService,
    private readonly workItems: WorkItemService,
    private readonly desk: EmployeeDeskService,
    private readonly stream: AgentEventStreamService,
    private readonly agentSessions: AgentSessionService,
    @Optional() private readonly users?: UsersService,
    @Optional() private readonly callback?: A2aCallbackService,
    @Optional() private readonly loopGuard?: LoopGuardService | null,
  ) {}

  /**
   * 受理一次委派（`POST /api/a2a/tasks`）。
   *
   * 顺序刻意固定为「规范化 → 幂等读 → 建工作项 → 插句柄 → 派发」：幂等读在任何
   * 副作用之前，重放请求一个字节都不写。
   */
  async create(
    dto: A2aCreateTaskRequestDto,
    principal: A2aPrincipal,
  ): Promise<A2aCreateTaskResponseDto> {
    const idempotencyKey = this.requireIdempotencyKey(dto.idempotencyKey);
    this.assertInputsSize(dto.inputs);
    const employeeId = await this.access.resolveTarget(
      dto.target ?? {},
      principal.userId,
    );
    const objective = dto.objective.trim();
    const fingerprint = fingerprintA2aCreate({
      employeeId,
      objective,
      inputs: dto.inputs ?? null,
      slaMs: dto.slaMs ?? null,
    });

    const replay = await this.findReplay(
      principal,
      idempotencyKey,
      fingerprint,
    );
    if (replay) return this.toCreateResponse(replay, true);

    // W17-3：A2A 回环防护 —— sender=调用方主体，receiver=目标 employeeId。
    // 放在幂等重放判定之后：重放不消耗窗口计数，也不被回环拒绝。
    if (this.loopGuard) {
      const guardConfig = await this.loopGuard.getConfig();
      const verdict = await this.loopGuard.checkAndHit({
        sender: loopGuardSenderOfPrincipal(principal),
        receiver: employeeId,
        scope: "a2a",
        windowMs: guardConfig.windowMs,
        maxTurns: guardConfig.maxTurns,
        cooldownMs: guardConfig.cooldownMs,
      });
      if (!verdict.allowed) {
        throw loopGuardError("LOOP_GUARD_SUPPRESSED", {
          reason: verdict.reason ?? "window",
          retryAfterMs: guardConfig.cooldownMs,
        });
      }
    }

    const slaAt = this.slaAtOf(dto.slaMs);
    const dedupeKey = deriveDedupeKey(principal.apiKeyId, idempotencyKey);
    const workItem = await this.workItems.create({
      employeeId,
      source: "peer",
      objectType: "internal",
      externalRef: `a2a:${principal.apiKeyId}:${dedupeKey.slice(4, 36)}`,
      dedupeKey,
      acceptanceCriteria: {
        protocol: "a2a/v1",
        objective,
        inputs: dto.inputs ?? null,
        callerKeyPrefix: principal.keyPrefix,
      },
      slaAt: slaAt ? slaAt.toISOString() : null,
    });

    const handle = await this.insertHandle({
      principal,
      idempotencyKey,
      fingerprint,
      employeeId,
      workItemId: workItem.row.id,
      slaAt,
      title: truncate(objective, TITLE_MAX),
    });
    if (handle.replayed) return this.toCreateResponse(handle.row, true);

    if (dto.callbackUrl) {
      await this.registerCallback(handle.row.id, dto, principal);
    }

    await this.dispatch(handle.row, objective, dto.inputs ?? null, principal);
    const fresh = await this.requireHandle(handle.row.id, principal);
    return this.toCreateResponse(fresh, false);
  }

  /** 按句柄查状态（`GET /api/a2a/tasks/:id`，O(1) 读，不触发任何写）。 */
  async get(
    taskId: string,
    principal: A2aPrincipal,
  ): Promise<A2aTaskStatusResponseDto> {
    const row = await this.requireHandle(taskId, principal);
    return this.toStatusResponse(row);
  }

  /**
   * 取消（`POST /api/a2a/tasks/:id/cancel`）。
   *
   * 「取消」复用既有的会话中止（`requestAbort`：条件写 aborted + Redis 广播 + 事件），
   * 随后**在状态机允许时**把工作项转 `cancelled`。已知不对称（见下 `cancelWorkItem`）：
   * 冻结状态机不允许 `running → cancelled`，此时对外状态仍由会话的 `aborted` 派生为
   * `cancelled`，内部工作项保持 `running` —— 不改状态机、不伪造终态。
   */
  async cancel(
    taskId: string,
    dto: A2aCancelTaskRequestDto,
    principal: A2aPrincipal,
  ): Promise<A2aCancelTaskResponseDto> {
    const row = await this.requireHandle(taskId, principal);
    const before = await this.deriveView(row);
    if (before.terminal) {
      return {
        taskId: row.id,
        state: before.state,
        cancelled: false,
        updatedAt: row.updatedAt.toISOString(),
      };
    }
    const actor = `a2a:${principal.keyPrefix}`;
    if (row.agentSessionId) {
      const viewer = await this.requireAuthUser(principal.userId);
      await this.stream.requestAbort(row.agentSessionId, actor, viewer);
    }
    await this.cancelWorkItem(row, dto.reason ?? null);
    const fresh = await this.requireHandle(row.id, principal);
    const after = await this.deriveView(fresh);
    if (after.terminal) {
      this.callback?.reportTaskEvent(fresh.id, after.state);
    }
    return {
      taskId: fresh.id,
      state: after.state,
      cancelled: true,
      updatedAt: fresh.updatedAt.toISOString(),
    };
  }

  // ── 内部步骤 ─────────────────────────────────────────────────────────

  private requireIdempotencyKey(raw: string): string {
    const key = normalizeIdempotencyKey(raw);
    if (
      !key ||
      !isStorableIdempotencyKey(key, A2A_LIMITS.idempotencyKeyMaxLength)
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `idempotencyKey 必须是 1..${A2A_LIMITS.idempotencyKeyMaxLength} 字符且不含控制字符`,
      });
    }
    return key;
  }

  /** `inputs` 大小闸：外部系统塞整份文件进来会撑爆上下文与日志。 */
  private assertInputsSize(inputs?: Record<string, unknown>): void {
    if (!inputs) return;
    const size = Buffer.byteLength(JSON.stringify(inputs), "utf8");
    if (size > A2A_LIMITS.inputsMaxBytes) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `inputs 序列化后 ${size} 字节，超过上限 ${A2A_LIMITS.inputsMaxBytes}`,
      });
    }
  }

  private slaAtOf(slaMs?: number): Date | null {
    if (slaMs === undefined || slaMs === null) return null;
    return new Date(Date.now() + slaMs);
  }

  /**
   * 幂等读：命中同键。
   *
   * 指纹不同 ⇒ 409（明确的协议语义，不是 400：请求本身合法，只是与既有键冲突）。
   */
  private async findReplay(
    principal: A2aPrincipal,
    idempotencyKey: string,
    fingerprint: string,
  ): Promise<A2aTask | null> {
    const existing = await this.tasks.findOne({
      where: {
        callerApiKeyId: principal.apiKeyId,
        idempotencyKey,
      },
    });
    if (!existing) return null;
    if (existing.requestFingerprint !== fingerprint) {
      throw new AppError(ErrorCode.A2A_IDEMPOTENCY_CONFLICT, {
        taskId: existing.id,
      });
    }
    return existing;
  }

  /** 插句柄行；并发同键由唯一索引仲裁后回读胜者。 */
  private async insertHandle(input: {
    principal: A2aPrincipal;
    idempotencyKey: string;
    fingerprint: string;
    employeeId: string;
    workItemId: string;
    slaAt: Date | null;
    title: string;
  }): Promise<{ row: A2aTask; replayed: boolean }> {
    const row = this.tasks.create({
      id: randomUUID(),
      callerApiKeyId: input.principal.apiKeyId,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: input.fingerprint,
      employeeId: input.employeeId,
      workItemId: input.workItemId,
      correlationId: randomUUID(),
      title: input.title,
      slaAt: input.slaAt,
    });
    try {
      // adr-026-exempt: 新建句柄行（内存实体尚未落库，没有既存状态可被覆盖）；
      // 并发同键由 uq_a2a_task_calleridempotency 唯一索引仲裁，冲突即回读胜者。
      return { row: await this.tasks.save(row), replayed: false };
    } catch (err: unknown) {
      if (
        isUniqueViolation(err) &&
        (uniqueConstraintName(err) === null ||
          uniqueConstraintName(err) === "uq_a2a_task_caller_idempotency")
      ) {
        const winner = await this.tasks.findOne({
          where: {
            callerApiKeyId: input.principal.apiKeyId,
            idempotencyKey: input.idempotencyKey,
          },
        });
        if (winner) return { row: winner, replayed: true };
      }
      throw err;
    }
  }

  /**
   * 任务创建时登记出站回调（best-effort：登记失败只 warn，不阻断受理主流程）。
   */
  private async registerCallback(
    taskId: string,
    dto: A2aCreateTaskRequestDto,
    principal: A2aPrincipal,
  ): Promise<void> {
    if (!this.callback || !dto.callbackUrl) return;
    try {
      await this.callback.registerForTask({
        taskId,
        callbackUrl: dto.callbackUrl,
        secret: dto.callbackSecret,
        createdByApiKeyId: principal.apiKeyId,
        createdByUserId: principal.userId,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `a2a callback registration skipped for task ${taskId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * 派发：复用员工工位会话（含授权/配额/线程/入队/审计）。
   *
   * 失败处置：写 `failure_code`（派生状态即变 `failed`），并在状态机允许时把工作项
   * 转 `cancelled`（`created → cancelled` 合法），然后把**原始错误**抛给调用方——
   * 这样外部拿到的是可区分的业务码（403/429/503），而不是一个含糊的 500。
   */
  private async dispatch(
    row: A2aTask,
    objective: string,
    inputs: Record<string, unknown> | null,
    principal: A2aPrincipal,
  ): Promise<void> {
    const viewer = await this.requireAuthUser(principal.userId);
    try {
      const started = await this.desk.startSession(
        row.employeeId,
        {
          prompt: buildInstruction(objective, inputs, principal.keyPrefix),
          title: row.title ?? truncate(objective, TITLE_MAX),
        },
        viewer,
      );
      await this.tasks.update(row.id, {
        agentSessionId: started.sessionId,
        agentThreadId: started.threadId || null,
      });
      await this.tryTransition(row.workItemId, "assigned");
    } catch (err: unknown) {
      const code = errorCodeOf(err);
      this.logger.warn(
        `a2a dispatch failed for task ${row.id}: ${code} ` +
          (err instanceof Error ? err.message : String(err)),
      );
      await this.tasks.update(row.id, {
        failureCode: `dispatch_failed:${code}`,
      });
      await this.tryTransition(row.workItemId, "cancelled");
      this.callback?.reportTaskEvent(row.id, "failed");
      throw err;
    }
  }

  /**
   * 取消工作项（只在状态机允许时写）。
   *
   * 为什么要判：`work_item` 是**冻结契约**（`running → cancelled` 非法），本模块
   * 无权放宽它。会话已 aborted 时对外状态照样派生成 `cancelled`，内部行保持
   * `running` 并在句柄上留下取消痕迹（审计可追）。这是刻意选择的不对称：
   * 「对外语义正确」优先于「内部状态好看」，且不新增第二套终态定义。
   */
  private async cancelWorkItem(
    row: A2aTask,
    reason: string | null,
  ): Promise<void> {
    const current = await this.currentWorkItemState(row.workItemId);
    if (!current) return;
    if (!canTransitionWorkItem(current, "cancelled")) return;
    try {
      await this.workItems.transition(row.workItemId, {
        to: "cancelled",
        reason: reason ?? "A2A 调用方取消",
      });
    } catch (err: unknown) {
      // 并发下別人先迁走了：取消幂等，不把 409 抛给外部。
      this.logger.warn(
        `a2a cancel work item ${row.workItemId} skipped: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /** 状态迁移的 best-effort 包装（非法迁移/并发都只记 warn，不影响主流程）。 */
  private async tryTransition(
    workItemId: string,
    to: WorkItemState,
  ): Promise<void> {
    const current = await this.currentWorkItemState(workItemId);
    if (!current || !canTransitionWorkItem(current, to)) return;
    try {
      await this.workItems.transition(workItemId, { to });
    } catch (err: unknown) {
      this.logger.warn(
        `a2a transition ${workItemId} -> ${to} skipped: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  private async currentWorkItemState(
    workItemId: string,
  ): Promise<WorkItemState | null> {
    try {
      const workItem = await this.workItems.getEntity(workItemId);
      return workItem.state;
    } catch (err: unknown) {
      this.logger.warn(
        `a2a work item ${workItemId} unreadable: ` +
          (err instanceof Error ? err.message : String(err)),
      );
      return null;
    }
  }

  /** 读句柄并校验归属：不存在与不属于当前调用方**同码**（不留枚举口）。 */
  private async requireHandle(
    taskId: string,
    principal: A2aPrincipal,
  ): Promise<A2aTask> {
    const row = await this.tasks.findOne({ where: { id: taskId } });
    if (!row || row.callerApiKeyId !== principal.apiKeyId) {
      throw new AppError(ErrorCode.A2A_TASK_NOT_FOUND, { taskId });
    }
    return row;
  }

  /** 句柄 → 对外状态（读 `work_item` + `agent_session` 两个既有事实）。 */
  private async deriveView(row: A2aTask): Promise<A2aStateView> {
    const workItemState =
      (await this.currentWorkItemState(row.workItemId)) ?? "created";
    const session = row.agentSessionId
      ? await this.agentSessions.findById(row.agentSessionId)
      : null;
    return deriveA2aState({
      workItemState,
      sessionStatus: session?.status ?? null,
      failureCode: row.failureCode,
    });
  }

  private async toCreateResponse(
    row: A2aTask,
    deduplicated: boolean,
  ): Promise<A2aCreateTaskResponseDto> {
    const view = await this.deriveView(row);
    return {
      taskId: row.id,
      state: view.state,
      stateReason: view.stateReason,
      pollUrl: `${A2A_POLL_PREFIX}/${row.id}`,
      cancelUrl: `${A2A_POLL_PREFIX}/${row.id}/cancel`,
      createdAt: row.createdAt.toISOString(),
      deduplicated,
    };
  }

  private async toStatusResponse(
    row: A2aTask,
  ): Promise<A2aTaskStatusResponseDto> {
    const view = await this.deriveView(row);
    const session = row.agentSessionId
      ? await this.agentSessions.findById(row.agentSessionId)
      : null;
    return {
      taskId: row.id,
      state: view.state,
      stateReason: view.stateReason,
      terminal: view.terminal,
      slaAt: row.slaAt ? row.slaAt.toISOString() : null,
      escalatedTo: null,
      outputs: view.terminal ? collectOutputs(session) : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      internal: {
        workItemId: row.workItemId,
        agentSessionId: row.agentSessionId,
        agentThreadId: row.agentThreadId,
        correlationId: row.correlationId,
      },
    };
  }

  /**
   * 取 API Key 属主作为「人面主体」。
   *
   * `authenticate` 已经在认证时校验过属主活性（R32-A4），这里再读一次是为了拿到
   * `AuthUser` 外壳——工位 session 的授权链、克隆与线程创建都按 `user.id` 记账。
   * 读不到/已停用 ⇒ 401（fail-closed），不降级成匿名。
   */
  private async requireAuthUser(userId: number): Promise<AuthUser> {
    const user = this.users ? await this.users.findByIdOrNull(userId) : null;
    if (!user || !user.isActive) {
      throw new AppError(ErrorCode.API_KEY_INVALID);
    }
    return {
      id: user.id,
      username: user.username,
      email: user.email,
      role: user.role,
      isActive: user.isActive,
    };
  }
}

/**
 * 拼会话首条指令：objective 在前（它就是「要干的活」），结构化输入在后。
 *
 * 输入进指令的理由：agent 只能看到对话上下文，看不到工作项的验收条件字段；
 * 不给它输入等于让它猜。截断的理由：卡片/会话都是上下文预算的一部分，
 * 完整输入仍留在 `work_item.acceptance_criteria` 里可查。
 */
export function buildInstruction(
  objective: string,
  inputs: Record<string, unknown> | null,
  callerKeyPrefix: string,
): string {
  const header = `${objective}\n\n（本任务由 A2A 外部调用方 ${callerKeyPrefix} 派发）`;
  if (!inputs || Object.keys(inputs).length === 0) return header;
  const json = JSON.stringify(inputs, null, 2);
  const body =
    json.length <= INPUTS_INSTRUCTION_MAX
      ? json
      : `${json.slice(0, INPUTS_INSTRUCTION_MAX)}\n…（已截断，完整输入在工作项验收条件里）`;
  return `${header}\n\n结构化输入：\n${body}`;
}

/**
 * 终态时把会话输出带回给外部。
 *
 * 只暴露 `summary` + `resultJson`：步骤级细节（`agent_steps` / 工具调用）属内部
 * 审计面，不在对外协议承诺里。
 */
function collectOutputs(
  session: {
    summary: string | null;
    resultJson: Record<string, unknown> | null;
  } | null,
): Record<string, unknown> | null {
  if (!session) return null;
  const out: Record<string, unknown> = {};
  if (session.summary) out.summary = session.summary;
  if (session.resultJson) out.result = session.resultJson;
  return Object.keys(out).length === 0 ? null : out;
}

/**
 * 取错误的稳定业务码（`AppError.errorCode`）。
 *
 * 为什么不用 `instanceof AppError`：错误可能跨模块边界/不同 realm 传递，且
 * `AppError` 构造时会改写原型链（见 `app-error.ts` 头注）。用「有 errorCode 字段
 * 就是业务码」这条鸭子判定，既覆盖 AppError，也不会把一个非 AppError 的失败
 * 谎报成某个业务码——取不到就回落 `UNKNOWN`，不猜。
 */
function errorCodeOf(err: unknown): string {
  if (!err || typeof err !== "object") return "UNKNOWN";
  const code = (err as { errorCode?: unknown }).errorCode;
  return typeof code === "string" && code.length > 0 ? code : "UNKNOWN";
}

function truncate(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`;
}
