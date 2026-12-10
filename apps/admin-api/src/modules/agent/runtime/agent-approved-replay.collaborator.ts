/**
 * TOOLS-02：已批准但尚未执行的工具调用的**确定性重放**。
 *
 * 从 `agent-runtime.service.ts` 下沉到 collaborator（该文件在 size-caps 棘轮
 * 基线顶格；本次 pre-loop 兜底新增代码前必须先腾出空间，见基线 why 的待办）。
 * 行为逐字保持：调用顺序、失败收敛、参数事实源（`agent_steps.toolCallsJson`
 * 而不是脱敏台账 `argsJson`）全部不变。
 */
import type { Logger } from "@nestjs/common";
import type { ToolCall } from "../../ai/ai.service";
import type { AgentSession } from "../entities/agent-session.entity";
import type { AgentToolCall } from "../entities/agent-tool-call.entity";
import type { AgentApprovalsService } from "./agent-approvals.service";
import type { AgentSessionService } from "./agent-session.service";
import type {
  AgentToolExecutor,
  ToolCallSettleSignal,
} from "./agent-runtime.service";

/** 重放所需的最小端口集（runtime 只传它实际拥有的依赖）。 */
export interface ApprovedReplayPorts {
  sessionService: Pick<
    AgentSessionService,
    "listToolCalls" | "listSteps" | "updateToolCallByToolCallId"
  >;
  approvals: Pick<AgentApprovalsService, "listForSession">;
  toolExecutor: Pick<AgentToolExecutor, "execute">;
  logger: Pick<Logger, "warn">;
  /**
   * r270：consume 成功后兜底收敛写也失败时的补偿口。
   *
   * 由 runtime 装配点绑定 `AgentRuntimeService.settleAfterConsumeWriteFailure`
   * 注入——与 `executeToolCallGuarded` **复用同一段实现**（有界重试、条件 UPDATE、
   * 幂等、失败吞错）；这里不复制 SQL，也不改 `execute` 的返回形状。
   * 缺省即 fail-open：只 warn 留痕（生产装配点恒注入）。
   */
  settleAfterConsumeWriteFailure?: (
    sessionId: string,
    call: ToolCall,
    signal: ToolCallSettleSignal,
  ) => Promise<void>;

  /**
   * r272：settle 已发出后**先**在这里落一条持久标记（Redis outbox），
   * 再做上面的有界补偿。长 outage / 进程崩溃时补偿全失败也不丢
   * 「我们知道终局写失败」这一事实，下一轮 session sweep 据此收敛。
   *
   * 由 runtime 装配点绑定 `DeferredSettleOutbox.enqueue`（best-effort：
   * Redis 不可达返回 false / 不抛）；缺省 fail-open 只 warn，自身异常
   * 同样吞掉——绝不改变 `replayApprovedToolCalls` 的计数或模型可见 content。
   */
  enqueueDeferredSettle?: (
    sessionId: string,
    toolCallId: string,
    signal: ToolCallSettleSignal,
  ) => Promise<boolean | void>;
}

/**
 * 重放取参的配对键：`(stepId, toolCallId)`。
 *
 * 必须**两者都对上**才算命中。只按 toolCallId 不够：模型在一个 assistant 步里
 * 并行发起两个同名调用（`get_execution` ×2）是常见形态，而 `agent_tool_calls`
 * 的同一 session 内 toolCallId 由模型给出、历史数据里还可能重复 ⇒ 单键会让
 * 两次重放拿到同一行参数。`stepId` 为 NULL（迁移前的存量行）时用空串占位：
 * 那类行与任何真实 step 都不会配对，按「取不到原文」处理（不猜）。
 */
function replayKey(
  stepId: string | null | undefined,
  toolCallId: string | null | undefined,
): string {
  return `${stepId ?? ""}::${toolCallId ?? ""}`;
}

/**
 * `agent_steps.toolCallsJson` → `(stepId, toolCallId)` 索引（重放入参的事实源）。
 *
 * 值 `null` = **不唯一**（同一步里出现两条同 id 的调用，只可能是脏数据或
 * 事件重放重写）——此时按「取不到」处理，绝不随便挑一条当原文。
 */
async function indexOriginalToolCalls(
  sessionService: ApprovedReplayPorts["sessionService"],
  sessionId: string,
): Promise<Map<string, ToolCall | null>> {
  const index = new Map<string, ToolCall | null>();
  const steps = await sessionService.listSteps(sessionId);
  for (const s of steps) {
    if (!Array.isArray(s.toolCallsJson)) continue;
    for (const raw of s.toolCallsJson as ToolCall[]) {
      if (typeof raw?.id !== "string") continue;
      const key = replayKey(s.id, raw.id);
      index.set(key, index.has(key) ? null : raw);
    }
  }
  return index;
}

/**
 * 已批准但**原始参数不可复原** ⇒ 台账行收敛为 `error`：不执行、不新建审批单。
 *
 * 收敛而不是 throw：一条不可重放的行不该拦住同批其它候选，也不该让整轮
 * run 失败（会话主流程与别的已批准调用无关）。
 */
async function convergeUnreplayable(
  ports: ApprovedReplayPorts,
  sessionId: string,
  row: AgentToolCall,
): Promise<void> {
  const toolCallId = row.toolCallId as string;
  ports.logger.warn(
    `Agent approved-call replay skipped — original arguments unrecoverable: ` +
      `session=${sessionId} tool=${row.toolName} toolCallId=${toolCallId}`,
  );
  try {
    await ports.sessionService.updateToolCallByToolCallId(
      sessionId,
      toolCallId,
      {
        toolName: row.toolName,
        tier: row.tier ?? "write",
        status: "error",
        errorMessage:
          "已批准，但原始调用参数不可复原（agent_steps 里没有该 tool_call 的原文），" +
          "未执行；请让模型重新发起该调用（将以原始参数重新走审批）。",
      },
    );
  } catch (err: unknown) {
    ports.logger.warn(
      `Agent approved-call ledger convergence failed: session=${sessionId} ` +
        `toolCallId=${toolCallId} — ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * 重放「已批准但还没执行」的工具调用（TOOLS-02）。
 *
 * 为什么需要：审批闭环里副作用只在**模型重提**时发生，而模型是否服从
 * 提示并不可靠。把「批准 = 执行许可」变成运行时的确定性动作，才是
 * 「管理员批准后自动恢复并执行本次调用」这句承诺的兑现。
 *
 * 安全边界：
 *   · 只处理 approval 状态为 granted 的行（denied/consumed/pending 不动）；
 *   · 执行体内部的原子 consume 保证一张批准单只放行一次——并发双 worker
 *     由 markRunning 的 CAS 挡在更外层；
 *   · 就地更新原台账行（同 toolCallId），满足 GAP-5 唯一索引与「一次调用
 *     一行台账」；
 *   · 执行体自身把失败收敛为结果；这里再兜一层 try/catch，单个调用异常
 *     不影响其余调用与会话主流程（失败会落成 error 行，模型下一轮能看到）。
 *
 * ## 入参的事实源是 `agent_steps.toolCallsJson`，**不是**台账 `argsJson`
 *
 * 这条纪律优先于本函数的其它细节，改这里之前先读完（audit correctness #1，
 * P1 / 参数含脚本或凭据时 P0）：
 *
 *   · `agent_tool_calls.argsJson` 是**脱敏 + 截断**后的副本——落库前过了
 *     `sanitizeArgs`（凭据键 → `[REDACTED]`、32+ hex → `[REDACTED_HEX]`、
 *     字符串切 4000 字）。按它重建 `function.arguments` 有两条独立后果：
 *       ① 审批键由**原始**参数确定性派生（`buildKey` = sha256(tool|canonical args)），
 *          参数任一字节被改写 ⇒ 重放出另一个 key ⇒ 新建第二张 pending 单，
 *          原批准单永挂 `granted` 且 `consumedAt` 恒 NULL（四眼对账永久失真）；
 *       ② 人工批掉第二张单之后，**以截断/脱敏参数真正执行**——`glueSource`
 *          被切半截落库并被调度，是静默数据破坏（且不可恢复）。
 *   · ⇒ `argsJson` 在本模块里**只用于展示 / 审计 / 对账**，不得用于重建入参。
 *   · 真正的事实源是 assistant 步的 `toolCallsJson`：模型原始 tool_calls，
 *     写入点（本文件 `appendStep` 的 `toolCallsJson`）**不脱敏、不截断**，
 *     它本来就是「模型当初说了什么」的唯一存档。
 *
 * 取参规则：按 `(stepId, toolCallId)` **精确配对**（见 `replayKey`），两者都
 * 对上才命中。命中且 `arguments` 是字符串 ⇒ **原样透传**，不做 `JSON.parse`
 * 再 `stringify`（键序/空白漂移同样会改掉审批键）。
 *
 * ## 取不到原文时**不执行**，而不是退回脱敏副本
 *
 * steps 可能因保留期清理、历史数据缺失、或折叠步只剩摘要而没有这条调用。
 * 此时台账行收敛为 `error` 并写明原因，让模型重新发起该调用（它会带着原始
 * 参数重走审批）。绝不「拿另一份参数冒充」：那既以错误参数产生副作用，又
 * 污染审批对账。单条不可重放不 throw，同批其它候选照常处理。
 *
 * @returns 实际重放的调用数（0 = 没有待重放的已批准调用）。
 */
export async function replayApprovedToolCalls(
  ports: ApprovedReplayPorts,
  session: AgentSession,
): Promise<number> {
  const rows = await ports.sessionService.listToolCalls(session.id);
  const candidates = rows.filter(
    (r) => r.status === "awaiting_approval" && r.approvalId && r.toolCallId,
  );
  if (candidates.length === 0) return 0;
  const approvals = await ports.approvals.listForSession(session.id);
  const granted = new Set(
    approvals.filter((a) => a.status === "granted").map((a) => a.approvalKey),
  );
  const pending = candidates.filter((r) => granted.has(r.approvalId as string));
  if (pending.length === 0) return 0;
  // 只查一次 steps，之后是纯内存索引（重放发生在每次 run 的入口）。
  const originals = await indexOriginalToolCalls(
    ports.sessionService,
    session.id,
  );
  let replayed = 0;
  for (const row of pending) {
    const call = originals.get(replayKey(row.stepId, row.toolCallId));
    if (!call || typeof call.function?.arguments !== "string") {
      await convergeUnreplayable(ports, session.id, row);
      continue;
    }
    try {
      // R63：只声明意图；身份由 execute 入口按真实入参重建。
      const result = await ports.toolExecutor.execute(
        session,
        call,
        row.stepId,
        {
          replayDeclared: true,
        },
      );
      if (result.settle) {
        // r272：先落持久标记，再走有界补偿。
        //  · 标记落在独立故障域（Redis），补偿失败/进程崩溃仍留 trace；
        //  · 入列 best-effort：缺省只 warn，回调自身异常吞掉，都不改变
        //    replayed 计数，也不阻断同批其它调用。
        const enqueue = ports.enqueueDeferredSettle;
        if (enqueue) {
          try {
            await enqueue(session.id, row.toolCallId as string, result.settle);
          } catch (err: unknown) {
            ports.logger.warn(
              `Agent approved-call replay deferred-settle enqueue failed: ` +
                `session=${session.id} tool=${row.toolName} toolCallId=${row.toolCallId} — ` +
                `${err instanceof Error ? err.message : String(err)}`,
            );
          }
        } else {
          ports.logger.warn(
            `Agent approved-call replay dropped deferred-settle enqueue (no port): ` +
              `session=${session.id} tool=${row.toolName} toolCallId=${row.toolCallId}`,
          );
        }
        // r270：与 guarded 同源的 consume 后补偿——只在显式 settle 信号存在时触发，
        // 绝不靠「返回后查库发现仍是 in_flight」猜测（那会误伤「结果未知」护栏行）。
        const compensate = ports.settleAfterConsumeWriteFailure;
        if (compensate) {
          try {
            await compensate(session.id, call, result.settle);
          } catch (err: unknown) {
            ports.logger.warn(
              `Agent approved-call replay compensation failed: session=${session.id} ` +
                `tool=${row.toolName} toolCallId=${row.toolCallId} — ` +
                `${err instanceof Error ? err.message : String(err)}`,
            );
          }
        } else {
          ports.logger.warn(
            `Agent approved-call replay dropped settle (no compensation port): ` +
              `session=${session.id} tool=${row.toolName} toolCallId=${row.toolCallId}`,
          );
        }
      }
      replayed += 1;
    } catch (err: unknown) {
      ports.logger.warn(
        `Agent approved-call replay failed: session=${session.id} tool=${row.toolName} — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return replayed;
}
