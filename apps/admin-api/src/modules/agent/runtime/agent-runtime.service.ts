import { Injectable, Logger } from "@nestjs/common";
import { createHash } from "node:crypto";
import {
  AiService,
  type MultimodalMessage,
  type ToolCall,
} from "../../ai/ai.service";
import { applyManualCompactionToSteps } from "../compaction-preview/compaction-preview.planner";
import { AgentSessionService, redactForStorage } from "./agent-session.service";
// Wave 33 · C10：入站内容护栏（纯函数 + 端口；未装配即放行，行为不变）。
import { screenInboundText } from "../../guardrails/inbound-screen";
import { screenFinalReplyOutbound } from "./agent-outbound-guardrail.helper";
import {
  applyRebuildExtensions,
  checkKillSwitchGate,
  checkWallClockReserve,
  createEmptyRuntimeExtensionPorts,
  ensureWaitingForAskUser,
  fireRuntimeHookSafe,
  fireStopHookIfTerminal,
  isSuccessfulAskUserResult,
  maybeAutoCompactContext,
  resolveSessionModelOverride,
  runBudgetGracefulFinalize,
  type RuntimeExtensionPorts,
} from "./agent-runtime-extensions.helper";
import type { RunOptions } from "./agent-job-options";
export type { RunOptions } from "./agent-job-options";
import { AgentBudgetService, DEFAULT_BUDGET } from "./agent-budget.service";
// S7-G1：prompt 指纹复用**同一份** `canonicalJson`（审批键/args 摘要也在用它）——
// 第二份规范化会让「重算对不上」，而在这套判据里「对不上」= 输入变了（假归因）。
import {
  canonicalJson,
  type AgentApprovalsService,
} from "./agent-approvals.service";
import {
  estimateTextTokens,
  nextContextFoldStreak,
  planContextWindow,
  type ContextWindowOptions,
} from "./agent-context";
// R288-C：private 记忆上下文直接从 memory 模块导入；不要在 agent-context.ts
// 里 re-export —— 后者被 scripts/agent-context-token-audit.mjs 用 Node 原生
// TS import() 加载，无扩展名的相对 re-export 会触发 ERR_MODULE_NOT_FOUND。
import { withPrivateMemoryContext } from "../../memory/private-memory-context";
import {
  buildAutoResumeStepContent,
  buildLlmFailureStepContent,
  createLlmAttemptBox,
  describeLlmErrorKind,
  isRetryableLlmError,
  normalizeRetryPolicy,
  withLlmRetry,
  type LlmAttemptBox,
  type LlmRetryOptions,
} from "./agent-llm-retry";
// W40-6：步骤成本 / 提示版本的写入口径（纯口径 + 占位常量，无 DI 依赖）。
import {
  AGENT_STEP_PROMPT_VERSION_UNVERSIONED,
  type AgentStepCostResolver,
} from "./agent-step-meta";
import { recordRuntime } from "../../metrics/runtime-metrics-entry";
import {
  AGENT_TERMINAL_STATUSES,
  type AgentSession,
} from "../entities/agent-session.entity";
import type { AgentStep } from "../entities/agent-step.entity";
import type {
  AgentToolCall,
  AgentToolTier,
} from "../entities/agent-tool-call.entity";
// W39-5：轮末工作区变更回写口（只收端口；实现见 deliverables/workspace-changes.turn-hook.ts）。
import type { TurnWorkspaceChangesPort } from "../deliverables/workspace-changes.turn-hook";
import { shapeToolResultForModel } from "../tools/tool-result-shaping";
// Wave 33 · 员工可见性：待办摘要（纯渲染 + 端口；端口未装配即零注入，行为不变）。
import { withWorkItemDigest } from "../tools/work-item-tools";
// W4-6 / W5-5：上下文守卫（分级修剪 / 脱敏定界 / 防循环 / 超时 / 重复 advisory），纯函数链。
import {
  pruneForModel,
  sanitizeToolResultText,
  ToolGuardHooks,
} from "../context-guard";
import type { ToolTier } from "../context-guard";
import type { ReplayDeclaration } from "../tools/tool-call-context";
// N8：steer inbox 只以注入口进入热路径——缺席时 drain 不调用，主链逐字不变。
import type { StepBoundary } from "./steer-inbox";
import type { SteerInboxService } from "./steer-inbox.service";
// N11：plan 身份的闸门只收紧；非 plan 会话走同一数组引用，主链逐字不变。
import { narrowPlanTools } from "./plan-agent-gate";
// W1-S2：实时协作（提示词按 kind / 流式 LLM / 死循环守卫），逻辑在 collaborator。
import {
  resolveSystemContent,
  invokeLlm,
  resolveRoute,
  observeAndRemind,
  injectRemoteSteers,
  bindSessionAbort,
  type RealtimePorts,
} from "./agent-runtime-realtime.collaborator";
import type { AgentEventStreamService } from "./agent-event-stream.service";
import { offloadHistoricalImages } from "../../ai/modality-sanitizer/image-offload.util";
import {
  planLengthContinuation,
  stitchContinuedReply,
} from "./length-recovery.util";
import { evaluateUnattendedWrapUp } from "./unattended-wrapup-guard.util";
import type { AgentDoomLoopGuard } from "./agent-doom-loop.guard";
import {
  convergePreLoopFailure,
  describePreLoopFailure,
} from "./agent-preloop-failure";
import { replayApprovedToolCalls as replayApprovedToolCallsFromLedger } from "./agent-approved-replay.collaborator";
import type { DeferredSettleOutbox } from "./deferred-settle-outbox.service";
import type { AuditService } from "../../audit/audit.service";

/**
 * W9-4：护栏实际脱敏 / 阻断时写入 append-only 审计表的统一动作名。
 * 只记元数据信号，绝不记原文 / excerpt / output / 工具结果内容。
 */
const GUARDRAIL_REDACTION_AUDIT_ACTION = "guardrail.tool_result_redacted";
const GUARDRAIL_AUDIT_RESOURCE = "guardrail_policy";
/** detail 白名单字段的长度与条目上限（审计行保持有界）。 */
const GUARDRAIL_AUDIT_TOOL_NAME_MAX_CHARS = 64;
const GUARDRAIL_AUDIT_LABEL_MAX_CHARS = 64;
const GUARDRAIL_AUDIT_MAX_LABELS = 5;

/**
 * 重放进上下文时单条工具结果的上限（字符）。
 *
 * 与执行体的 TOOL_RESULT_MAX_CHARS（2000）同量级：重建上下文可能一次补多条，
 * 逐条 2000 已足够模型判断「上一步看到了什么」，再大就是拿上下文窗口换
 * 完整性——需要全文时走 agent_tool_calls.resultJson 人工回读。
 */
const TOOL_RESULT_REPLAY_MAX_CHARS = 2000;

/** LLM 重试的观测点（scheduled / recovered / exhausted / fatal / deadline / resume_queued）。 */
const LLM_RETRY_METRIC = "autoflow_agent_llm_retry_total";
/** 决策 B 前置数据：重试睡眠的**毫秒累加**（不是次数）。 */
const LLM_RETRY_SLEEP_METRIC = "autoflow_agent_llm_retry_sleep_ms_total";

/**
 * N6（R6-b / DA §4.2）：**注定失败**的上下文收敛计数。
 *
 * 与 `autoflow_agent_budget_exceeded_total` 同属 Agent 预算面的「防事故」观测：
 * 预算项回答「有多少次差点失控」，本项回答「有多少次请求在发出去之前就被判定
 * 必然 400」。两者都不会自动恢复，运维动作分别是「调预算」与「清历史/换大窗口」。
 */
const AGENT_CONTEXT_UNRECOVERABLE_METRIC =
  "autoflow_agent_context_unrecoverable_total";

/**
 * S2-A2（R5/R18）：**折叠连续不收敛**的收敛计数。
 *
 * 与 `autoflow_agent_context_unrecoverable_total` 是一对**互补**信号，不是同一个
 * 指标的两个名字（R18 明确要求二者不得互相吞掉）：
 *   · `unrecoverable` = 折**不动**（`foldedMessages === 0`），本轮注定 400；
 *   · `not_converging` = 折了但**没收敛**（`foldedMessages > 0` 且折完仍超窗），
 *     连续 ≥2 轮即收敛为终态。
 * 分诊动作也不同：前者看窗口/历史总量，后者看「保留段为什么这么胖」
 * （minRecentMessages 下限、单条超大工具结果、摘要预留不够）。
 * 无标签：价值在「有没有发生」与时间序列，维度拆分会让 series 爆炸
 * （同 `autoflow_agent_context_unrecoverable_total` 的既有理由）。
 */
const AGENT_CONTEXT_NOT_CONVERGING_METRIC =
  "autoflow_agent_context_not_converging_total";

/**
 * S2-A2：连续「折了但不收敛」多少轮后收敛为终态（登记册 §1.2 的判据是 **2**）。
 *
 * 为什么是 2 而不是 1：折叠是**零调用纯函数**，一次的判据只是「这一轮折完还
 * 超窗」——而下一轮只要有几条旧消息滑出保留段，就可能重新收敛。1 次即判死等于
 * 把「估算抖动」变成会话终止；2 次的要求是「连续两轮都救不回来」，此时
 * 「下一轮自己会好」的概率已经在数据面被否证（每轮只追加消息，历史只会更长）。
 *
 * 为什么不做成开关（切片 §6.A2 曾建议「默认只记账本、观察后再开」）：本实现
 * 的判据是**折完仍超窗**，而不是「估算略超窗口」——打开 N6 会误杀「maxTokens
 * 保守于真窗口」的会话（那正是 N6 默认关的理由），而本判据在 `tokensAfter`
 * 上量的是**折叠实际效果**：折了还没下来的会话，下一轮只会更差。误杀风险由
 * 「≥2 轮 + 判据只看折叠后」共同收敛，不需要再叠一层开关。
 */
export const CONTEXT_FOLD_STREAK_LIMIT = 2;

/**
 * 审批单状态**读失败**的计数（静默降级轮）。
 *
 * 与 `autoflow_agent_event_append_failed_total` 同一姿态：fail-open 是纪律
 * （审批读不到绝不能放开一个未批准的调用），但「这条 fail-open 发生过」必须是
 * 一条可查询、可告警的信号——否则它只活在代码注释里，运维永远看不见。
 *
 * **无标签**，理由写在下面的 `recordApprovalStatusReadFailure`：唯一写点就一个
 * catch，可拆的维度只有无界的错误文本。
 */
const APPROVAL_STATUS_READ_FAILED_METRIC =
  "autoflow_agent_approval_status_read_failed_total";

/**
 * 记一次「审批单状态读失败」——**旁路里的旁路**，绝不向外抛。
 *
 * 为什么自己再包一层 try：调用方已经在 catch 里，`recordRuntime` 虽然只是纯内存
 * 自增（正常不抛），但「计数器出问题把恢复流程搞崩」这种事不能靠对上游的信任来
 * 避免：一旦抛出，「审批读不到」（本可继续恢复）就升级成「恢复崩溃」（会话直接
 * failed）。计数失败的正确影响面是**零**。
 *
 * 为什么标签是空的（收敛举证，不是「先用了再说」）：
 *   · 写点唯一（`loadApprovalStatuses` 的 catch），没有第二个生产者；
 *   · 能想到的维度只有错误文本（超时/池耗尽/连接被关），那是**无界字符串**——
 *     进 label 就是 OBS3-02 已经修过一次的基数事故（当时 `tool` 直接取模型给的
 *     名字），而且 help 里也没法穷举取值；
 *   · 编一个单值标签（`scope="replay"`）更坏：那是在假装有维度，看板会以为
 *     「还有别的 scope 没画」。将来真要按维度拆，先有**闭集**（像
 *     `AGENT_EVENT_KINDS` 那样被类型/守卫围死）再加。
 */
function recordApprovalStatusReadFailure(): void {
  try {
    recordRuntime(APPROVAL_STATUS_READ_FAILED_METRIC, {});
  } catch {
    // 计数失败不影响任何用户可见行为（no-op by design）
  }
}

/**
 * `loadApprovalStatuses` 的结果：状态映射 + 「这张映射为什么可能是空的」。
 *
 * ## 为什么必须带 `readFailed`，而不是只给一张 Map
 *
 * 空 Map 有两种**完全相反**的成因，而对模型来说它们的正确回应不一样：
 *   · `readFailed = false` ⇒ 我们**知道**没有可用的审批状态（服务未装配 /
 *     还没生成审批单 / 审批单不在本会话）——「仍待审批」是已知结论；
 *   · `readFailed = true` ⇒ 我们**不知道**它现在是 granted / denied / consumed
 *     还是真 pending。把它渲染成「仍在等待审批、批准后会恢复」是一个**猜测**，
 *     而猜错的方向恰好是最坏的：真相是 granted 时，模型读到「还要等」⇒ 它不会
 *     去重提 ⇒ 那个已批准的动作永不执行，会话就那么卡着（且此前**连一条 warn
 *     都没有**，运维完全看不到）。
 *
 * `readFailed` 是**会话级**事实（一次 `listForSession` 覆盖本会话全部待审批行），
 * 因此渲染侧按「整批未知」处理，而不是逐行猜。
 */
interface ApprovalStatusLookup {
  statuses: Map<string, { status: string; decidedBy: string | null }>;
  readFailed: boolean;
}

/**
 * 折叠摘要的账本指纹（sha256-hex）。
 *
 * 为什么账本不存摘要全文：摘要上限 `digestMaxChars`（4k 字符），而账本每会话
 * 最多 100 行——存全文等于给会话行挂一份几十万字符的副本。hash 足够回答
 * 「两次折叠是不是同一份摘要」「这份摘要是否被重算过」（同输入可由
 * `planContextWindow` 逐字重算），排查需要正文时按 steps 重算即可。
 */
function digestHash(digest: string): string {
  return createHash("sha256").update(digest, "utf8").digest("hex");
}

/**
 * S7-G1 / A4：prompt 指纹的算法标识（**写进事件 payload**，见下）。
 *
 * 必须落版本号：指纹是「同一份输入 ⇒ 同一串」的承诺，而规范化口径（键排序、
 * undefined 剔除、深度钳位）将来可能变。带上算法标识，重算时才知道该用哪一版，
 * 否则一次口径调整会让**全部历史指纹**变成不可解释的随机串。
 */
export const PROMPT_FINGERPRINT_ALGO = "canonical-json+sha256:v1";

/**
 * S7-G1 / A4：**本轮真正发给 provider 的 payload 的指纹**。
 *
 * ## 这条事件为什么是「当时看到什么」的唯一直接答案
 * 会话里其它表能回答「模型说了什么」（steps）、「工具做了什么」（tool_calls），
 * 但答不了「模型**输入**是什么」：`rebuildMessages` 每次从**当前行**重拼上下文，
 * 而 `agent_tool_calls.status` 是就地更新的——事后重拼出来的 prompt 与当初发的
 * 那一份**可能不同**（甚至一定不同：那几行的 status 已经变了）。指纹在调用**之前**
 * 落库，钉住的是「这一刻的输入」，与之后任何行的变化无关。
 *
 * ## 为什么不存全文
 * 一轮 prompt 含 system + 全部历史 + 工具结果，几 MB 量级；且含用户数据与可能
 * 的凭据样式串。事件表是**长期保留**的审计面，存全文等于给每个会话挂一份上下文
 * 副本（`agent_steps` 已经是那份副本了）。摘要足够回答「两次调用是不是同一份
 * 输入」「这份输入与那次事故对应吗」，需要正文时按会话翻 steps。
 *
 * ## 怎么用同一份输入重算出同一指纹（**可复现性契约**）
 *   1. 取「本轮实际发送的请求对象」：`{ messages, tools }`——就是传给
 *      `aiService.chatMultimodal` 的那个对象，`messages` 来自
 *      `planContextWindow(...).messages`，`tools` 是本轮的工具 schema 数组；
 *   2. 用 `canonicalJson`（`agent-approvals.service.ts` 里那份**唯一**的规范化：
 *      递归按键名排序、剔除 `undefined`、深度钳位）序列化 `{messages, tools}`；
 *   3. `sha256(utf8)` 取 hex，前面加 `sha256:`。
 * 即 `computePromptFingerprint({ messages, tools })` 逐字重算。要点：
 *   · **同一个函数、同一份 canonicalJson**——两份规范化一旦漂移，重算就对不上，
 *     而「对不上」在这套判据里等于「输入变了」，会把排查引向错误方向；
 *   · 输入必须是**那一刻**的 messages 快照：事后用当前 DB 行重拼出的 messages
 *     不保证相同（就地更新），那种「重算不出来」是**预期**，正是指纹存在的理由；
 *   · 不参与哈希的运行时参数（model、temperature、max_tokens、重试次数）由
 *     provider 路由决定，要溯源读路由配置 + step 上的 provider/model 字段。
 */
export function computePromptFingerprint(input: {
  messages: MultimodalMessage[];
  tools?: unknown[] | null;
}): string {
  return `sha256:${digestHash(
    canonicalJson({
      messages: input.messages,
      tools: input.tools ?? null,
    }),
  )}`;
}

/**
 * S7-G1 / A4：`prompt_fingerprint` 事件的 payload（**不参与哈希**）。
 *
 * 只有计数与指纹：`messageCount`/`roleCounts` 回答「历史有多长、都是什么角色」
 * （配合 steps 能定位折叠发生在哪一轮），`totalChars`/`estimatedTokens` 回答
 * 「是否接近窗口上限」，`toolCount` 回答「工具 schema 也参与了这轮请求」。
 * 正文/参数/结果一律不落（见 `computePromptFingerprint` 的理由）。
 */
export function buildPromptFingerprintPayload(input: {
  messages: MultimodalMessage[];
  tools?: unknown[] | null;
}): Record<string, unknown> {
  const roleCounts: Record<string, number> = {};
  let totalChars = 0;
  for (const m of input.messages) {
    roleCounts[m.role] = (roleCounts[m.role] ?? 0) + 1;
    totalChars +=
      typeof m.content === "string"
        ? m.content.length
        : // 多模态：只统计文本片段（图片本体不计入字符数，否则数字会被媒体体积主导）
          (m.content ?? [])
            .map((part) =>
              part && typeof part === "object" && "text" in part
                ? String((part as { text?: unknown }).text ?? "").length
                : 0,
            )
            .reduce((a, b) => a + b, 0);
  }
  const tools = input.tools ?? null;
  return {
    algo: PROMPT_FINGERPRINT_ALGO,
    fingerprint: computePromptFingerprint({ messages: input.messages, tools }),
    messageCount: input.messages.length,
    roleCounts,
    totalChars,
    estimatedTokens: estimateTextTokens(
      // 只用于「是否接近窗口」的粗判，口径与折叠规划同源（同一函数）
      input.messages
        .map((m) => (typeof m.content === "string" ? m.content : ""))
        .join("\n"),
    ),
    toolCount: Array.isArray(tools) ? tools.length : 0,
    // 工具 schema 也是「模型看到什么」的一部分（工具描述会改变行为），单独给指纹，
    // 便于把「换了一版工具描述」与「历史变了」区分开——两者对排查的指向完全不同。
    toolsFingerprint:
      Array.isArray(tools) && tools.length > 0
        ? `sha256:${digestHash(canonicalJson(tools))}`
        : null,
  };
}

/**
 * LLM 瞬态耗尽的自动续跑参数（GAP-3 服务端半边）。
 *
 * · 延迟 60s：给 provider 恢复留窗口（比单次退避 8s 长、比墙钟小一个量级）。
 * · 墙钟剩余 < 5min 不续：续跑注定被预算闸门判死，白排一个 job。
 * · 每会话只自动补一次（`autoResumeCount` 条件写，见 claimAutoResume）：
 *   provider 长时间挂时反复排 delayed job = 重试风暴换皮；第二次耗尽如实
 *   failed 交人工/上层。
 */
const RESUME_LLM_DELAY_MS = 60_000;
const RESUME_LLM_MIN_WALL_CLOCK_LEFT_MS = 5 * 60_000;

/**
 * 自动续跑期间会话的挂起原因（`waiting_input.waitingFor`）。
 *
 * 为什么是 waiting_input 而不是先落 failed 再重开：failed 是终态，`run()`
 * 对终态短路、`markRunning` 的 CAS 也排除终态——「落 failed + 排 delayed
 * job」的写法会让 job 回来时**静默什么都不做**（这正是本半成品首版的缺陷）。
 * 挂起是真正可恢复的非终态，且让运维在列表里看到「在等 60s 重试」而不是
 * 「已失败」。
 */
export const AUTO_RESUME_WAITING_FOR = "auto_resume";

/**
 * 同一批**只读**工具调用的并行上限（agent 推理质量轮 / langgraph 参考）。
 *
 * 模型一次给出多个 tool_calls 时，只读调用彼此无依赖（查两次 get_execution、
 * 并行看 task + executor），串行执行把延迟相加。这里对「整批都是只读」的
 * 情况做有界并行（4 路），任何一批里出现 write/dangerous 就退回严格串行——
 * 写操作的顺序与审批语义不能因为并行而改变。
 *
 * 只读没有副作用，边界闸门的速率计数在并发下最多短暂超出 4 次（读请求，
 * 且下一次调用即被限流），代价远小于把 4 个读串成一条链。
 */
const READ_TOOL_CONCURRENCY = 4;

/**
 * 上下文窗口里为**输出**预留的 token（第 6 轮审计 P2）。
 *
 * 模型的最大输出（max_tokens）与 prompt 共享同一上下文窗口；不预留会让
 * 「prompt 刚好达上限」的请求在生成阶段被 provider 以 400 拒绝，整会话 failed。
 * 2000 与多数路由的 max_tokens 同量级，且远小于 24k 窗口。
 */
const AGENT_OUTPUT_RESERVE_TOKENS = 2000;

/**
 * 一批工具调用里「没有执行」的两种情况与回给模型的应答文本。
 *
 * 为什么必须回一条（而不是静默跳过）：OpenAI 兼容协议要求每个 tool_call
 * 都有 tool 应答，缺一条上游直接 400；而「这批里剩下的没执行」是模型在
 * 恢复后必须知道的事实——否则它会在 resume 时以为那几次也做过了。
 */
const NOT_EXECUTED_TEXT: Record<
  "approval" | "ask_user" | "wall_clock",
  string
> = {
  approval:
    "【未执行】本次调用未执行：同一批调用里前一个工具调用已进入人工审批，" +
    "会话已挂起等待处置（已提交的审批单批准后会自动恢复）。" +
    "如需执行本调用，请在恢复后重新提交。",
  ask_user:
    "【未执行】本次调用未执行：同一批调用里已通过 ask_user 向用户发起提问，" +
    "会话已挂起等待用户提交回答（用户提交后会自动恢复）。" +
    "如需执行本调用，请在收到用户回答后重新提交。",
  wall_clock:
    "【未执行】本次调用未执行：会话墙钟预算（wallClockMs）已到期，" +
    "平台不再发起新的工具调用（避免在注定失败的会话里继续产生副作用）。" +
    "如需继续，请新建会话或调大预算后重新指派。",
};

/**
 * P2：Agent 推理循环（设计文档 02 §4）。
 *
 * 这是「Agent 是进程，不是函数」的落地处：多轮 tool-calling，直到模型不再
 * 要求调工具（给出结论）或触达闸门。
 *
 * ## 可重入是硬要求
 * `run()` 可能被中断在任何一步之后：
 *   · `waiting_input` 挂起（等审批 / 等澄清）后 resume；
 *   · admin-api 重启。
 * 因此**每次进入循环都从 DB 重建 messages**（listSteps），而不是依赖内存
 * 里的数组。这也是 steps 必须全量落库的原因。
 *
 * ## 为什么闸门在循环开头而不是末尾
 * 若在末尾判定，最后一轮已经产生了副作用（可能已经调了工具、改了生产配置），
 * 闸门就形同虚设。开头判定保证「超限即不再发起新的推理与工具调用」。
 *
 * ## 演进（P2 只做骨架时的口径，供对照）
 * P2 只做**循环骨架 + 预算 + 持久化**（`availableTools` 返回空数组，终态即
 * 「模型给出文本结论」），工具集在 P3 接。推理质量轮（2026-10）在此基础上
 * 补三件**只影响「怎么用好同一份预算」、不动闸门与状态机**的事：
 *   · 上下文窗口折叠（`agent-context.ts`，请求侧纯计算，2 §4.3）；
 *   · LLM 分类重试（`agent-llm-retry.ts`，含墙钟截止）；
 *   · 同批调用的挂起语义（一个调用等审批 ⇒ 同批剩余不执行）。
 * 三者的共同纪律：**闸门与终态语义一字不改**——闸门错了是安全事故，
 * 而这三件错了是"会话更容易失败/更贵"，风险量级不同，不能混在一次改动里。
 */

/** 一次循环运行的结果。 */
export interface RunOutcome {
  /**
   * waiting_input = 因需人工审批而暂停（审批单已落库、会话已挂起）。
   * 它不是终态：grant 之后走 resume 继续。
   * running = 本次 run 未执行——会话已被另一个 worker 领走（CAS 输家让位，
   * 或定时扫描撞上在跑会话）。调用方如实记录即可，绝不能当失败处理。
   */
  status:
    | "succeeded"
    | "failed"
    | "budget_exceeded"
    | "aborted"
    | "waiting_input"
    | "running";
  steps: number;
  reason?: string;
}

/** 提供给循环的工具（P3 接入真实实现）。 */
export interface AgentToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** 分级——P3 的边界闸门据此判定是否需审批。 */
  tier: "read" | "write" | "dangerous";
}

/**
 * r269：consume 成功后**兜底收敛写也失败**时，由 `AgentToolExecutor.execute`
 * 回给上层的进程内窄回执。它不是 DB 列 / DTO / API 字段，只供
 * `executeToolCallGuarded` 在 DB 短暂恢复后做幂等条件收敛。
 *
 * 四个「回填」字段的存在理由：既有 `updateToolCallByToolCallId` 会无条件写
 * `argsJson: patch.args ?? null` 与 `durationMs: patch.durationMs ?? 0`，不带回
 * 就会把 in_flight 行里已有的脱敏参数/真实耗时冲成 NULL/0——那是新的审计损伤。
 */
export interface ToolCallSettleSignal {
  /** = consumedOneTimeApprovalKey（一次性审批单键，不可回退）。 */
  approvalKey: string;
  toolName: string;
  tier: AgentToolTier;
  args: Record<string, unknown> | null;
  /** 与模型可见 `content` 同源：`${safe}；${hint}`。 */
  errorMessage: string;
  durationMs: number;
}

/**
 * 工具执行器接口（P3 实现）。
 *
 * 为什么现在就用接口而不是直接留 TODO：循环与工具是**两个独立变化的维度**
 * ——循环关心「怎么多轮、怎么记账、怎么收口」，工具关心「能做什么、边界在哪」。
 * 用接口切开后，P3 实现边界闸门时不需要改动循环逻辑，也就不会把 P2 已
 * 验证过的可重入/预算语义重新搅乱。
 */
export interface AgentToolExecutor {
  /** 本次会话可用的工具（受 kind 白名单 + scope 约束）。 */
  availableTools(session: AgentSession): Promise<AgentToolDefinition[]>;
  /**
   * 执行一次工具调用并返回给模型的观察结果。
   *
   * `needsApproval` = 本次调用需人工审批且审批单已落库、会话已挂起。运行时
   * 收到它必须**停止本轮循环**（不再调 LLM），否则「会话已 waiting_input」
   * 与「循环仍在跑」并存，resume 会放进第二个 worker。
   */
  execute(
    session: AgentSession,
    call: ToolCall,
    stepId: string | null,
    /**
     * R63：只能**声明意图**；身份由实现侧入口按真实入参重建，声明不参与写入判定。
     */
    declaration?: ReplayDeclaration,
  ): Promise<{
    content: string;
    truncated: boolean;
    needsApproval?: boolean;
    isError?: boolean;
    /** r269：可选的内部补偿信号；不对外（模型 / run / batch）暴露。 */
    settle?: ToolCallSettleSignal;
  }>;
}

type Batch = {
  content: string;
  truncated: boolean;
  needsApproval?: boolean;
  isError?: boolean;
};

@Injectable()
export class AgentRuntimeService {
  private readonly logger = new Logger(AgentRuntimeService.name);

  /** P3 会注入真实实现；P2 保持 null（无工具，纯文本推理）。 */
  private toolExecutor: AgentToolExecutor | null = null;

  /**
   * 审批单读取口（TOOLS-02；同 setToolExecutor 的注入式装配——runtime 只
   * 需要「按会话查审批状态」，不依赖审批服务的写入面）。
   *
   * 为什么重放文案需要它：grant 之后会话被恢复，`rebuildMessages` 必须
   * 告诉模型「已批准，请立即以相同参数重提」。此前它对所有
   * awaiting_approval 行一律说「请勿重复提交」——而执行只可能发生在重提时，
   * 服从提示的模型会让已批准的动作永不执行、会话却正常收敛为 succeeded。
   */
  approvals: Pick<AgentApprovalsService, "listForSession"> | null = null;

  /**
   * 重试钩子的注入点（生产留空 = 真实时钟 + 真实 sleep）。
   *
   * 为什么做成可写字段而不是构造参数：退避是「只在故障时才走到」的分支，
   * 单测必须能把 1s/2s 的等待钉成 0ms 并逐次断言判据（见 spec）；而它是
   * 运行时的**可观测细节**，不是依赖——走 DI 会给 5 处构造点都加参数，
   * 换不来任何装配收益。同 `setToolExecutor` 的既有做法。
   */
  llmRetryOptions: LlmRetryOptions = {};

  /**
   * 上下文窗口覆盖（不传则每次 run 从配置解析 `agent.context.*`）。
   *
   * 与预算是**两种不同语义**：预算是会话快照（审计要能回答"当时允许多少"），
   * 窗口是运行时调优（模型换代后现场调小即可，不该追溯性影响在跑的会话）。
   */
  contextWindow: Partial<ContextWindowOptions> | null = null;

  /**
   * LLM 瞬态耗尽的自动续跑出队口（GAP-3 服务端半边；可注入，生产由
   * AgentModule 装配为 agent-jobs 的 delayed add，单测注入 jest.fn）。
   *
   * 为什么是可写字段而不是构造注入：直接 @InjectQueue 会把 BullMQ 拖进
   * 全部既有单测的装配面；而 runtime 关心的只是「给我一个能延迟入队的
   * 通道」，与具体队列实现无关——同 setToolExecutor 的注入式装配。
   *
   * 返回入队结果（false = 队列不可用/入队失败），调用方据此决定是否
   * 降级为普通 failed。
   */
  enqueueLlmResume:
    ((sessionId: string, delayMs: number) => Promise<boolean>) | null = null;

  /**
   * W40-6 / X-23：模型步成本的查价口（生产由 AgentModule.onModuleInit 装配）。
   *
   * 为什么是**可写字段**而不是构造参数（同 `enqueueLlmResume` / `setToolExecutor`）：
   * 它只在写模型步时用一次，且必须允许缺席——缺席即 `costMicroUsd = NULL`
   * （读面「未记录」），既有单测的 3 参构造与没有价目表的进程都逐字不变。
   *
   * 契约：**永不抛出**、无单价返回 `null`（见 `AgentStepCostResolver`）。
   */
  stepCostResolver: AgentStepCostResolver | null = null;

  constructor(
    private readonly sessionService: AgentSessionService,
    private readonly budgetService: AgentBudgetService,
    private readonly aiService: AiService,
  ) {
    this.guardHooks = new ToolGuardHooks(this.sessionService);
  }

  /**
   * R44-W8：内容护栏端口（可选注入，fail-open）。
   *
   * 只取 `evaluateText` 一法：生产由 AgentModule 经 ModuleRef 惰性解析
   * GuardrailsService 注入；缺席 / 异常一律回退原文，不改变既有 tool result
   * 回灌语义。block 命中时也不阻断主链（以说明性文本告知模型并记日志），
   * 因为工具结果已经真实执行——阻断的是「回灌给模型的不可信内容」，不是工具本身。
   */
  private guardrails: {
    evaluateText: (
      direction: "input" | "output",
      text: string,
    ) => Promise<{
      action: string;
      blocked: boolean;
      output: string;
      hits: ReadonlyArray<{
        policyId?: string;
        policyName: string;
        ruleLabel: string;
      }>;
    }>;
  } | null = null;

  setGuardrails(
    guardrails: NonNullable<AgentRuntimeService["guardrails"]>,
  ): void {
    this.guardrails = guardrails;
  }

  /**
   * W9-4：护栏脱敏信号审计端口（可选注入，fail-open）。
   *
   * 与 `setGuardrails` 同风格的 setter 注入，保持既有 3 参构造器不变；
   * 生产由 AgentModule.onModuleInit 经 ModuleRef 惰性解析 AuditService 接线。
   * 缺席或抛错一律只 warn，绝不改变回灌给模型的文本或主链结果。
   */
  private auditPort: Pick<AuditService, "log"> | null = null;

  setAuditPort(port: Pick<AuditService, "log">): void {
    this.auditPort = port;
  }

  /** P3 装配点：注入工具执行器。 */
  setToolExecutor(executor: AgentToolExecutor): void {
    this.toolExecutor = executor;
  }

  /** TOOLS-02 装配点：注入审批单读取口（生产由 AgentModule 装配）。 */
  setApprovals(approvals: Pick<AgentApprovalsService, "listForSession">): void {
    this.approvals = approvals;
  }

  /**
   * r272：settle 持久标记的入列口。可写字段 + setter（刻意不改构造函数——
   * 既有构造点不该为一个故障时才走的分支加参数）；缺席即 fail-open：
   * 跳过入列、补偿照常，退化为 r270 行为。
   */
  private deferredSettleOutbox: DeferredSettleOutbox | null = null;

  setDeferredSettleOutbox(outbox: DeferredSettleOutbox): void {
    this.deferredSettleOutbox = outbox;
  }

  /**
   * N8 装配点：注入 steer inbox（生产由 AgentModule 装配）。
   *
   * 只取 drain 一法：runtime 不碰 park（写入只在 waiting_input 的 controller），
   * 也不碰持久化——缺席即 fail-open，既有 run 循环行为逐字不变。
   */
  private steerInbox: Pick<SteerInboxService, "drain"> | null = null;

  setSteerInbox(inbox: Pick<SteerInboxService, "drain">): void {
    this.steerInbox = inbox;
  }

  /** W39-5 装配点：轮末工作区变更回写口（可选端口，缺席即跳过；实现侧永不抛，故此处不 try）。 */
  private workspaceChanges: TurnWorkspaceChangesPort | null = null;

  setWorkspaceChangesPort(port: TurnWorkspaceChangesPort): void {
    this.workspaceChanges = port;
  }

  /**
   * W1-S2 装配点：两个端口**各自**注入（缺席即对应能力 fail-open）。
   * 这里不再合成一个「两者都在才在场」的 RealtimePorts —— 那样缺 stream
   * 会连带关掉 doom-loop 守卫，属于 fail-open 扩散。
   */
  private eventStream: AgentEventStreamService | null = null;
  private doomGuard: AgentDoomLoopGuard | null = null;
  /** W5-5：超时幂等认领 + 重复 advisory 的薄钩子（纯函数链，台账经结构化端口写入）。 */
  private readonly guardHooks: ToolGuardHooks;
  setEventStream(s: AgentEventStreamService): void {
    this.eventStream = s;
  }
  setDoomLoopGuard(g: AgentDoomLoopGuard): void {
    this.doomGuard = g;
  }

  /** Wave 44–47：运行期扩展端口（Kill-Switch / 压缩 / 目标准入 / Hooks / 会话模型偏好）。 */
  private readonly extPorts: RuntimeExtensionPorts =
    createEmptyRuntimeExtensionPorts();

  setKillSwitch(ks: RuntimeExtensionPorts["killSwitch"]): void {
    this.extPorts.killSwitch = ks;
  }
  setCompactionService(c: RuntimeExtensionPorts["compaction"]): void {
    this.extPorts.compaction = c;
  }
  setSessionGoalChecker(
    checker: RuntimeExtensionPorts["sessionGoalChecker"],
  ): void {
    this.extPorts.sessionGoalChecker = checker;
  }
  setLifecycleHooks(hooks: RuntimeExtensionPorts["lifecycleHooks"]): void {
    this.extPorts.lifecycleHooks = hooks;
  }
  set sessionModelResolver(fn: RuntimeExtensionPorts["sessionModelResolver"]) {
    this.extPorts.sessionModelResolver = fn;
  }
  setEmployeeEnvSummaryResolver(
    resolver: RuntimeExtensionPorts["employeeEnvSummaryResolver"],
  ): void {
    this.extPorts.employeeEnvSummaryResolver = resolver ?? null;
  }
  /** 仅 LLM 流式调用使用：它必须有 stream；guard 单独走 `this.doomGuard`。 */
  private get realtimePorts(): RealtimePorts | null {
    return this.eventStream ? { stream: this.eventStream } : null;
  }

  /**
   * 跨副本 cancel 的即时刹车点（在每轮 LLM / 工具执行前调用）。
   *
   * `subscribeAbort` 生成的 AbortSignal 同时覆盖本地 requestAbort 与 relay
   * abort；DB 状态复查仍是第一道闸，但那道闸只在「下一轮」生效——长 LLM 调用
   * 或一批工具执行途中收到的 cancel 必须靠本信号当场停住，不能等下一轮重读。
   */
  private async stopOnAbort(
    sessionId: string,
    signal: AbortSignal,
    steps: number,
  ): Promise<RunOutcome | null> {
    if (!signal.aborted) return null;
    await this.sessionService
      .finish(sessionId, "aborted", {
        errorMessage: "已被人工中止（abort 信号在本轮被消费）",
        cancelReason: "user_cancel",
      })
      .catch((): undefined => undefined);
    return { status: "aborted", steps };
  }

  /**
   * 运行（或恢复）一个会话，直到终态。
   *
   * 幂等性：已是终态的会话直接返回——重复入队（resume 与定时扫描撞车）
   * 不会重复执行。
   */
  async run(sessionId: string, options: RunOptions = {}): Promise<RunOutcome> {
    const session = await this.sessionService.requireById(sessionId);

    // 已是终态 → 不重复运行（幂等）
    if (
      session.status === "succeeded" ||
      session.status === "failed" ||
      session.status === "aborted" ||
      session.status === "budget_exceeded" ||
      // running = 另一个 worker 正在跑（重复 resume 入队 / 定时扫描撞车）。
      // 直接让位：进入循环就是双 LLM 调用 + 工具副作用双份。
      session.status === "running"
    ) {
      this.logger.debug(`run(${sessionId}) skipped — status=${session.status}`);
      return { status: session.status, steps: session.totalSteps };
    }

    // 首次运行置 startedAt；resume 不重置（否则墙钟预算可被无限续命）。
    // CAS 赢家才获得执行凭据：输掉 = 两个 worker 近似同时通过上面的终态
    // 检查（B-8 窗口），对方已把会话置 running——本 job 必须立即让位，
    // 否则「状态说在跑、实际两个循环」的窗口就是真实的双跑（GAP-1）。
    // RT-3：自动续跑的唤醒必须带「我在等什么」，由 CAS 一并校验。裸
    // sessionId 唤醒会在 60s 窗口内接管已转到「等人工审批」的会话，把
    // waiting_input 翻成 running——审批门在模型眼里退化成一次拒绝。
    const claimed = await this.sessionService.markRunning(sessionId, options);
    if (!claimed) {
      this.logger.warn(
        `run(${sessionId}) lost the markRunning race — another worker owns it`,
      );
      const current = await this.sessionService.requireById(sessionId);
      // pending/终态以外的漂移形态如实回传；pending（刚创建尚未置态）按
      // 让位处理——置态是对方的事，本 job 不再碰状态机。
      return {
        status: current.status,
        steps: current.totalSteps,
      } as RunOutcome;
    }

    const outcome = await this.runClaimed(sessionId, session);
    await fireStopHookIfTerminal(this.extPorts, sessionId, outcome, (w) =>
      this.logger.warn(w),
    );
    return outcome;
  }

  private async runClaimed(
    sessionId: string,
    session: AgentSession,
  ): Promise<RunOutcome> {
    // TOOLS-02：先重放已批准调用再重建消息（顺序与副作用语义见下方
    // prepareLoopContext）。pre-loop 的 DB 异常必须在这里收敛为 failed：
    // 异常若逃到 AgentProcessor 会被「不重抛」吞成永久 running。
    let messages: MultimodalMessage[];
    try {
      messages = await this.prepareLoopContext(sessionId);
    } catch (err: unknown) {
      return convergePreLoopFailure(
        this.sessionService,
        this.logger,
        sessionId,
        err,
      );
    }

    // ── 入站内容护栏（Wave 33 · C10）────────────────────────────────
    //
    // 用户这一轮的文本在**进模型之前**过一道内容判定，用的是与出站/上下文
    // 脱敏同一份 GuardrailsService 配置。位置刻意放在 pre-loop 之后：重放已
    // 批准调用也会产出 user 消息，护栏要看的是模型真正会读到的最后一条。
    //
    // 失败语义全部在 inbound-screen.ts：未接线 ⇒ 放行；求值异常 ⇒ fail-open
    // + degraded + warn（护栏不可用不该让所有会话停摆）；只有判定 block 才
    // 阻断。这里复用 convergePreLoopFailure，把"这一轮被拦"收敛成可判定的
    // failed 终态——直接 return 会留下一个僵尸 running 会话（30 分钟后被陈旧
    // 清扫写成"进程崩溃"，那是假原因）。
    const inboundUser = [...messages]
      .reverse()
      .find((message) => message.role === "user");
    if (inboundUser && typeof inboundUser.content === "string") {
      const inbound = await screenInboundText(inboundUser.content, {
        stage: "user_turn",
        sessionId,
        source: "agent.runtime.run",
      });
      if (inbound.blocked) {
        return convergePreLoopFailure(
          this.sessionService,
          this.logger,
          sessionId,
          new Error(inbound.reason),
        );
      }
    }

    // ── 待办摘要（Wave 33 · 员工可见性）──────────────────────────────
    //
    // 员工第一次能「不调工具就看到」自己名下被派的单子：最高 5 条，只放 id /
    // 标题 / state / dueAt / 来源。位置刻意落在入站护栏**之后**、循环之前：
    //   · 摘要正文由系统写入（不是用户这一轮说的话），不该被入站判定当成外部输入；
    //   · 循环里（steer / 工具轮）都以这份 messages 为基，注入一次即覆盖整轮 run；
    //   · 每次 run 都从 DB 重建 messages ⇒ 不会跨 run 重复叠加。
    //
    // 只注入标题不注入正文，是这一层刻意的取舍：handoffNote / expectedOutcome /
    // acceptanceCriteria 是别的员工或外部调用方写的自由文本，每轮无条件进上下文
    // 等于把一条没人请求过的注入面常驻在提示里。正文只走 get_work_item（模型显式
    // 给出 id 时才读），摘要负责让模型知道「有哪些单子、要不要去读哪一张」。
    //
    // 失败语义（fail-closed 到「与改造前逐字相同」）：端口未装配 / 会话解析不出员工
    // 主体 / 读口抛错 ⇒ withWorkItemDigest 返回空串，messages 一个字节都不改。
    // 摘要是一层便利，绝不允许它把会话跑挂；读口故障只 warn（与记忆上下文的
    // onError 同款纪律：观测失败不改变零注入结论）。
    const workItemDigest = await withWorkItemDigest(session, (message) =>
      this.logger.warn(message),
    );
    if (workItemDigest) {
      messages = [...messages, { role: "user", content: workItemDigest }];
    }

    // 跨副本 abort 消费：本地 requestAbort 与 relay abort 都走 subscribeAbort。
    // 订阅必须在循环开始前挂上，dispose 在 finally 成对释放。
    const abortBinding = bindSessionAbort(this.eventStream, sessionId);

    // 每次 run() 进入主循环前最多触发一次 SessionStart（compaction 触发 rebuildMessages 不再重放）。
    await fireRuntimeHookSafe(
      this.extPorts,
      "SessionStart",
      { sessionId: session.id, kind: session.kind },
      (w) => this.logger.warn(w),
    );

    // ── 循环 ────────────────────────────────────────────────────────
    //
    // 数据审计 #3：循环体里任何未预期异常（appendStep 重试耗尽、DB 抖动、
    // 度量/序列化意外）若逃出 run()，会被 AgentProcessor 的「不重抛」策略
    // 吞掉——没有终态、没有 worker，会话停在 running 直到 30 分钟后的陈旧
    // 清扫，且清扫写的 errorMessage 会误报「进程崩溃」。这里兜底收敛为
    // failed：这不是吞错，是把「运行时崩了」如实变成一个可判定终态。
    // 第 6 轮审计 P2：provider 上一轮的真实 prompt token（0 = 尚无实测）。
    // 折叠后清 0——折叠会缩小 prompt，旧实测值不再代表下一轮。
    let lastPromptTokens = 0;
    /**
     * A2（因果边）：本次 `run()` 里**最近一条** `step_appended` 事件的 `seq`。
     *
     * 它只表示一个事实：「这一轮 run 刚刚写下的那一步的事件 seq」。
     * `prompt_fingerprint` 的因果规则正是「指向上游那条 `step_appended`」——
     * 成立的前提是「本轮请求的输入步 = 本次 run 最后写下的那一步」（会话由单
     * worker 串行推进，见 `AgentSessionService.appendStep` 的注释）。
     *
     * 初始值 `null` 有一个具体且诚实的含义：**本次 run 还没有写过任何 step**
     * （新会话的第一轮；或 resume 之后的第一轮——那一轮的输入步是**上一次 run**
     * 写的，本 run 手里没有它的句柄）。此时因果边如实为 NULL，读侧会把它标成
     * `heuristic`；**不**回表按「最近一条 step_appended」补——那是按时间邻近猜，
     * 正是本列（迁移 1790000000093）要消灭的东西。缺口可数：每次 run 至多一条。
     */
    let lastStepEventSeq: number | null = null;
    let lengthContinuationsUsed = 0;
    let pendingContinuedText: string | null = null;
    let unattendedSoftNudgeSent = false;
    let unattendedSubstanceRetryUsed = false;
    let successfulToolCallCount = 0;
    try {
      for (;;) {
        // 闸门 1：预算（在循环**开头**——末尾判会让最后一轮副作用已发生）
        const fresh = await this.sessionService.requireById(sessionId);
        // RT-6：循环内复查状态。陈旧 running 清扫（或未来的人工 abort）可能
        // 在上一轮与这一轮之间把会话收敛为终态；此时继续推理会在一个
        // 「已 failed」的会话下继续产生副作用与 steps，而最后的 finish 因
        // 非终态谓词未命中只打一条 debug——状态与事实互相矛盾。
        if (
          (AGENT_TERMINAL_STATUSES as readonly string[]).includes(fresh.status)
        ) {
          this.logger.warn(
            `run(${sessionId}) converged externally mid-loop (${fresh.status}) — ` +
              `stopping before the next turn`,
          );
          return {
            status: fresh.status,
            steps: fresh.totalSteps,
          } as RunOutcome;
        }
        // RT-6 的 DB 复查只覆盖「上一轮之前」的 cancel；订阅信号覆盖本轮中途。
        const abortedAtBoundary = await this.stopOnAbort(
          sessionId,
          abortBinding.signal,
          fresh.totalSteps,
        );
        if (abortedAtBoundary) return abortedAtBoundary;
        const ksCheck = await checkKillSwitchGate(this.extPorts, fresh);
        if (ksCheck.blocked) {
          await this.sessionService.finish(sessionId, "aborted", {
            errorMessage: `紧急停机闸熔断（${ksCheck.scope ?? "global"}）：${ksCheck.reason ?? ""}`,
            cancelReason: "supervisor_cancel",
            cancelReasonDetail: ksCheck.reason ?? null,
          });
          return {
            status: "aborted",
            steps: fresh.totalSteps,
            reason: ksCheck.reason,
          };
        }
        const usage = await this.sessionService.getUsage(fresh);
        const verdict = this.budgetService.check(fresh.budgetJson, usage);
        const wallReserve = verdict.ok ? checkWallClockReserve(fresh) : null;
        if (!verdict.ok || wallReserve?.exceeded) {
          const exceedKind = !verdict.ok ? verdict.kind : "wall_clock";
          const exceedReason =
            (!verdict.ok ? verdict.message : wallReserve?.message) ??
            `预算触顶（${exceedKind}）`;
          const finalized = await runBudgetGracefulFinalize({
            ai: this.aiService,
            session: fresh,
            messages,
            exceedKind,
            exceedReason,
            onWarn: (msg) => this.logger.warn(msg),
          });
          await this.sessionService
            .appendStep(sessionId, {
              role: "assistant",
              content: finalized.summary,
              tokensIn: finalized.usage?.tokensIn ?? 0,
              tokensOut: finalized.usage?.tokensOut ?? 0,
              latencyMs: finalized.latencyMs,
              model: finalized.model,
              provider: finalized.provider,
              summary: `预算触顶收口（${exceedKind}/${finalized.source}）`,
            })
            .catch((): null => null);
          await this.sessionService.finish(sessionId, "budget_exceeded", {
            errorMessage: exceedReason,
            summary: finalized.summary,
          });
          return {
            status: "budget_exceeded",
            steps: usage.steps,
            reason: exceedReason,
          };
        }
        if (this.extPorts.sessionGoalChecker) {
          const admission = await this.extPorts.sessionGoalChecker(sessionId);
          if (!admission.admitted) {
            const waitMsg =
              admission.message ?? "会话目标当前不允许继续推进，等待人工确认";
            await this.sessionService
              .appendStep(sessionId, {
                role: "assistant",
                content: waitMsg,
                summary: `目标准入拦截（${admission.reason}）`,
              })
              .catch((): null => null);
            await this.sessionService.markWaiting(
              sessionId,
              `session_goal:${admission.reason}`,
            );
            return {
              status: "waiting_input",
              steps: usage.steps,
              reason: waitMsg,
            };
          }
        }

        // 自动上下文压缩必须在 drain steer 之前执行，避免 rebuildMessages 覆写丢失本轮用户干预消息。
        const window = this.resolveContextWindow();
        if (
          await maybeAutoCompactContext(
            this.extPorts,
            sessionId,
            Math.max(
              estimateTextTokens(JSON.stringify(messages)),
              lastPromptTokens,
            ),
            window.maxTokens,
          )
        ) {
          messages = await this.rebuildMessages(sessionId);
          lastPromptTokens = 0;
        }

        // ── N8：步边界 drain steer 意图，追加为下一轮 user 消息 ──────────
        // 落点纪律：预算闸门 + 终态复查 + 自动压缩重建之后、上下文折叠规划之前。
        //   · 终态/超预算轮次不 drain，不给已停止的会话制造新输入；
        //   · 注入的是 rebuildMessages 产出的 messages，审批重放语义（其尾部
        //     的 tool 应答）原样保留，steer 只追加在末尾；
        //   · 当前步序号取自本 run 的 DB 用量（usage.steps），每轮 LLM 前调一次；
        //   · provider 缺席 ⇒ 整段跳过（fail-open），主链逐字不变。
        if (this.steerInbox) {
          const drained: { intents: readonly { content: string }[] } =
            await this.steerInbox.drain(sessionId, usage.steps as StepBoundary);
          for (const intent of drained.intents)
            messages = [...messages, { role: "user", content: intent.content }];
        }
        // W1-S2：跨副本 steer 注入（写入侧已持久化 user 步）。
        messages = await injectRemoteSteers(
          sessionId,
          messages,
          this.eventStream,
        );

        // ── 推理 ──
        let tools = this.toolExecutor
          ? await this.toolExecutor.availableTools(fresh)
          : [];
        // N11：闸门只收紧——plan 会话里写 / destructive 不暴露给模型；
        // ask / allow 原样回原模式（审批链在 tool-executor 内，逐字不动）。
        tools = narrowPlanTools(fresh, tools);

        // 上下文窗口（设计文档 02 §4.3 的滑动窗口）：每轮都基于**完整**历史
        // 重新算一次折叠计划，而不是改写 messages 变量本身——这样崩溃重启/
        // 审批恢复/重复入队的每一次 run 都从同一份事实出发（可重入纪律）。
        // 工具 schema 也占窗口，且首次调用还没有 usage 可校准：把 schema
        // 估算 + 输出预留（max_tokens 同样占上下文）计入 reserved；有实测
        // prompt token 后不再重复加 schema（实测已包含它们）。
        const toolSchemaTokens =
          tools.length > 0 ? estimateTextTokens(JSON.stringify(tools)) : 0;
        const reservedTokens =
          AGENT_OUTPUT_RESERVE_TOKENS +
          (lastPromptTokens > 0 ? 0 : toolSchemaTokens);
        const plan = planContextWindow(messages, {
          ...window,
          measuredTokens: lastPromptTokens,
          reservedTokens,
        });
        if (plan.foldedMessages > 0) {
          // 折叠后 prompt 已变化：旧实测值不再适用，下一轮回到估算+预留。
          lastPromptTokens = 0;
          this.logger.debug(
            `Agent context folded: session=${sessionId} folded=${plan.foldedMessages} ` +
              `tokens≈${plan.tokensBefore}→${plan.tokensAfter}`,
          );
        }

        // W4-6：分级修剪再做一道字符预算收敛（tool/assistant 配对不变量由 pruneContext 保证）。
        const prunedMessages = pruneForModel(plan.messages);

        // ── S2-A2（R5/R18）：折叠**派生账本** + 连续不收敛熔断 ─────────────
        //
        // 两个真问题，都在这一段解决：
        //   ① 折叠此前**只有一条 debug 日志**：长会话反复折叠，没人知道是否
        //      收敛，也无法回答「第 N 轮模型看到什么」。现在每次「本轮超窗」
        //      都落一行派生账本（`agent_sessions.contextFoldLedger`，有界），
        //      含 tokensBefore/After、foldedMessages、可回读的 toolCallIds、
        //      digestHash——**只落派生**，不写 `AgentStep.summary`（那会改变
        //      `stepToMessages` 的重建语义 ⇒ 双重折叠），也不参与 rebuildMessages。
        //   ② `planContextWindow` 在「可折的都在最近段内 / 只剩一组」时返回
        //      unchanged（`start <= 0` 的 no-op 路径），此时 `tokensAfter >
        //      maxTokens` 却照原样发请求 ⇒ 400 ⇒ 会话作废。本段让这类轮次
        //      **可观测**（账本行 `foldedMessages: 0`），并对「折了也不收敛」
        //      做有限次熔断。
        //
        // 判据（纯函数 `nextContextFoldStreak`，登记册 §1.2 逐字）：
        //   `foldedMessages > 0 && tokensAfter > maxTokens` ⇒ streak + 1，
        //   否则清零；连续 ≥ CONTEXT_FOLD_STREAK_LIMIT 轮 ⇒ 收敛为终态。
        //
        // ## 与 N6 的区别（**不得互相吞掉**，R18）
        //   · N6（下一段）= 折叠**折不动**（`foldedMessages === 0`，判据要求
        //     `measured` 已越窗）⇒ 提前收敛为 `context_unrecoverable`；
        //   · 本段 = 折了但**不收敛**（`foldedMessages > 0` 且折完仍超窗）⇒
        //     连续 ≥2 次收敛为 `context_not_converging`。
        //   两个判据在 `foldedMessages` 上互斥，因此既不会双重收敛，也不会
        //   互相掩盖：把本段写成「`tokensAfter > maxTokens` 就收敛」会吞掉 N6
        //   的语义（折不动 ≠ 折了没用，运维动作不同）；反过来把 N6 放宽成
        //   「折了也拦」则会杀掉「折叠确实生效、下一轮还有救」的会话。
        //   顺序：本段在 N6 **之前**，因为账本必须先记下这一轮——无论它随后
        //   被哪条判据收掉；而两者互斥，所以谁先判都不会改变结论。
        //
        // ## 为什么账本写库、而不放进程内
        // `agent-context.ts` 头注逐字写着「不得读上一轮状态」（多副本 + 重启
        // 下进程内计数必然错误）。因此：判据是纯函数、输入来自库
        // （`fresh.contextFoldStreak`）、结果回库。本段只做编排，不持有状态。
        const prevStreak =
          Number.isFinite(fresh.contextFoldStreak) &&
          fresh.contextFoldStreak > 0
            ? Math.trunc(fresh.contextFoldStreak)
            : 0;
        // ## 误伤护栏：预留已经吃掉整个窗口时**不判**熔断
        // 判据是 `tokensAfter > maxTokens`，而 `tokensAfter` 含 `reservedTokens`
        // （输出预留 + 工具 schema）。当 `maxTokens ≤ reservedTokens` 时，折叠
        // 在数学上**不可能**把结果带到窗口内（光预留就超了），于是每一轮都会被
        // 记成「不收敛」⇒ 第 2 轮就把一个其实还能跑（真窗口更大）的会话杀掉。
        // 这正是 N6 默认关的那条风险（`maxTokens` 只是我们自己的保守折叠线），
        // 因此不能靠「配置写小了」触发终态：那种配置下只记账本、不累计。
        const foldJudged = window.maxTokens > reservedTokens;
        const nextStreak = foldJudged
          ? nextContextFoldStreak(prevStreak, plan, window.maxTokens)
          : 0;
        // 「本轮超窗」= 折叠被触发过（含折不动）。用它决定**要不要记账本**：
        // 没超窗的轮次什么都不发生，账本里出现它只是噪声。
        const overWindow =
          window.maxTokens > 0 && plan.tokensBefore > window.maxTokens;
        if (overWindow) {
          await this.sessionService.recordContextFold(sessionId, {
            streak: nextStreak,
            entry: {
              // 「第 N 轮」的 N：本轮将要追加的 assistant 步的 seq。
              turnSeq: usage.steps + 1,
              tokensBefore: plan.tokensBefore,
              tokensAfter: plan.tokensAfter,
              foldedMessages: plan.foldedMessages,
              foldedToolCallIds: [...plan.foldedToolCallIds],
              // 摘要全文可达 digestMaxChars（4k）：账本只存 hash。空串 = 本轮
              // 没生成摘要（折不动），与「摘要恰好为空」在语义上不冲突。
              digestHash: plan.digest
                ? digestHash(plan.digestContent ?? plan.digest)
                : "",
              maxTokens: window.maxTokens,
              streakAfter: nextStreak,
            },
          });
        } else if (prevStreak > 0) {
          // 本轮没超窗 = 折叠已不需要发生 ⇒ 连续性被打断，计数清零
          // （否则「第 1 轮折不动、第 9 轮折不动」会被累加成假趋势）。
          await this.sessionService.recordContextFold(sessionId, { streak: 0 });
        }

        if (nextStreak >= CONTEXT_FOLD_STREAK_LIMIT) {
          // 复用既有终态 `failed`（**零新状态枚举**）：运维/看板按
          // `errorMessage` 前缀 `context_not_converging` 识别，与会话列表的
          // 终态语义、`finish()` 的条件写、陈旧清扫保持同一套状态机。
          const reason =
            `context_not_converging: 连续 ${nextStreak} 轮折叠后仍超窗` +
            `（folded=${plan.foldedMessages}，tokensAfter≈${plan.tokensAfter} > ` +
            `窗口 ${window.maxTokens}；保留段本身已超预算，折叠无法收敛）`;
          recordRuntime(AGENT_CONTEXT_NOT_CONVERGING_METRIC, {});
          this.logger.warn(
            `Agent context fold not converging — converging to terminal: ` +
              `session=${sessionId} streak=${nextStreak} folded=${plan.foldedMessages} ` +
              `tokensAfter=${plan.tokensAfter} window=${window.maxTokens}`,
          );
          await this.sessionService.finish(sessionId, "failed", {
            errorMessage: reason,
            summary:
              "上下文折叠连续不收敛（每轮折完仍超窗），已收敛为 failed，未再调用 provider",
          });
          return { status: "failed", steps: usage.steps, reason };
        }

        // ── N6（R6-b / DA §4.2）：注定失败的调用**提前收敛**，不发 provider ──
        //
        // **默认关**（`agent.context.preemptUnrecoverable`，缺省 false）：开关关时
        // 本段整体跳过，行为与引入 N6 之前**逐字节一致**（照常调用 provider）。
        //
        // 为什么默认关（这是安全前提，不是保守）：判据把 `agent.context.maxTokens`
        // 当作窗口边界，而它只是**我们自己的保守折叠线**——默认 24k 保守于 32k 档
        // 模型的真实窗口。只有 `maxTokens ≤ 模型真实窗口` 时，「实测越 maxTokens ⇒
        // provider 必然 400」才严格成立；在 `maxTokens < 真窗口` 的会话上（如 128k
        // 模型配默认 24k），打开开关会把**本可跑完**的会话判 failed。风险不对称：
        // 多付一次调用的代价 << 误杀一个真实会话。模型窗口推导（S2-A3）落地、
        // 能把 `maxTokens` 钉到真实窗口之前，本开关不应打开。
        //
        // 开关打开时的判据（缺一不可，刻意保守；`maxTokens > 0` 只是配置退化防护）：
        //   ① `plan.foldedMessages === 0`——已经超窗，而折叠**没能**折掉任何东西
        //      （`planContextWindow` 在「可折的都在最近段内 / 只剩一组」时原样
        //      返回）。折叠哪怕折掉一条消息，prompt 就变了、这一轮还有救，绝不能拦。
        //   ② `measured > 0`——必须有 provider 上一轮自己数出来的实测值。
        //      **只有估算超标不算注定失败**：估算保守而实际装得下的会话会被误杀，
        //      那是比多发一次请求严重得多的回归（DA §4.2 的硬要求）。
        //   ③ `measured + reserved > maxTokens`——**实测本身**已越窗。这一条把
        //      「估算说超了」与「provider 数出来真的超了」分开：少了它，判据就
        //      退化成仅凭估算杀会话。
        //   ④ `plan.tokensBefore > maxTokens`（= `max(estimate, measured) + reserved`）
        //      ——登记册 §1.2 N6 的判据原形；被 ③ 蕴含，保留是为了让代码与判据
        //      逐字对应（将来 `plan` 口径变了，这一条会立刻失配而不是静默放宽）。
        //
        // 为什么这次调用**注定失败**（在 ③ 的前提 `maxTokens ≤ 真窗口` 下）：
        // 上一轮实测已经越窗，本轮又没折掉任何消息，而每轮只会追加 assistant/tool
        // 消息——本轮的 payload 只会比上一轮**更大**，provider 必然回 400；
        // `isRetryableLlmError` 对 4xx 判确定性失败，重发是逐字节相同的 payload，
        // 所以重试也只是再买一次同样的 400。
        //
        // 为什么短路的收益不只是省钱：
        //   · 省一次**付费**调用（400 也计费、也占延迟与 worker）；
        //   · 不给运维**假归因**：原本这条路径收敛为 failed +
        //     「LLM call failed: ... context length exceeded」，看起来像链路/密钥
        //     故障；带上 `context_unrecoverable` 才能一眼区分「该清历史/换大窗口」
        //     与「provider 真出故障」。
        //
        // 收敛方式：复用既有终态 `failed`（零新状态、零迁移），只加一个计数指标
        // （`autoflow_agent_context_unrecoverable_total`，开关关时恒 0）。
        const measured = lastPromptTokens;
        const measuredOverWindow =
          measured > 0 && measured + reservedTokens > window.maxTokens;
        if (
          window.preemptUnrecoverable === true &&
          window.maxTokens > 0 &&
          plan.foldedMessages === 0 &&
          measuredOverWindow &&
          plan.tokensBefore > window.maxTokens
        ) {
          const reason =
            `context_unrecoverable: 实测 prompt ${measured} + 预留 ${reservedTokens} ` +
            `> 窗口 ${window.maxTokens}，且折叠 0 条（重发必然 400）`;
          recordRuntime(AGENT_CONTEXT_UNRECOVERABLE_METRIC, {});
          this.logger.warn(
            `Agent context unrecoverable — converging without a provider call: ` +
              `session=${sessionId} measured=${measured} reserved=${reservedTokens} ` +
              `window=${window.maxTokens} tokensBefore=${plan.tokensBefore}`,
          );
          await this.sessionService.finish(sessionId, "failed", {
            errorMessage: reason,
            summary: "上下文不可恢复（已超窗且折叠无效），未再调用 provider",
          });
          return { status: "failed", steps: usage.steps, reason };
        }

        const deadlineAt = this.retryDeadline(fresh);
        let workingMessages = prunedMessages;
        const unattendedGuardEnabled =
          (fresh.contextJson as Record<string, unknown> | null)
            ?.enableUnattendedWrapUpGuard === true;
        if (unattendedGuardEnabled) {
          const maxSteps =
            (fresh.budgetJson as { maxSteps?: number } | null)?.maxSteps ??
            DEFAULT_BUDGET.maxSteps;
          const preStepDecision = evaluateUnattendedWrapUp({
            sessionKind: fresh.kind ?? "",
            currentStep: usage.steps,
            maxSteps,
            softNudgeAlreadySent: unattendedSoftNudgeSent,
            toolCallCount: usage.toolCalls,
            successfulToolCallCount,
            artifactCount: 0,
            candidateFinalReply: null,
            substanceRetryAlreadyUsed: unattendedSubstanceRetryUsed,
          });
          if (
            preStepDecision.action === "soft_wrapup_nudge" &&
            preStepDecision.nudgeMessage
          ) {
            unattendedSoftNudgeSent = true;
            messages = [
              ...messages,
              { role: "user", content: preStepDecision.nudgeMessage },
            ];
            workingMessages = [
              ...workingMessages,
              { role: "user", content: preStepDecision.nudgeMessage },
            ];
          }
        }
        const imageOffload = offloadHistoricalImages(workingMessages);
        const outboundMessages =
          imageOffload.offloadedCount > 0
            ? imageOffload.messages
            : workingMessages;

        const preferredProviderRef = await resolveSessionModelOverride(
          this.extPorts,
          sessionId,
          outboundMessages,
          tools.length > 0,
        );
        // 本轮实际发送给 provider 的请求体（提出来是因为 S7-G1 要在**调用之前**
        // 对同一份对象取指纹——内联在调用实参里就没法在调用前拿到它）。
        const request: Parameters<AiService["chatMultimodal"]>[0] = {
          // W38-4：token 台账的归属键（与 ai_usage_ledger."sessionId" 同口径）。
          // 只进记账上下文，不进出站请求体。
          sessionId,
          ...(preferredProviderRef ? { provider: preferredProviderRef } : {}),
          messages: outboundMessages,
          tools:
            tools.length > 0
              ? tools.map((t) => ({
                  type: "function" as const,
                  function: {
                    name: t.name,
                    description: t.description,
                    parameters: t.parameters,
                  },
                }))
              : undefined,
        };

        // ── S7-G1 / A4：provider 调用**之前**落 `prompt_fingerprint` ────────
        //
        // 顺序是本判据的全部：指纹必须在请求发出**之前**写。反过来（先调再记）
        // 有两个不可接受的后果：① 调用若抛异常/超时，指纹事件缺失——而「这次
        // 调用到底发了什么」恰恰是失败现场最需要的东西；② 记录发生在事后，
        // 「记录的是不是就是发出去的那一份」变成无法证明的假设。写在前面，
        // 事件序列自己就能证明「先有这样一份输入，然后才有这次调用」。
        //
        // 旁路（纪律 2）：这里**不**让事件写入失败打断主链——`tryAppendEvent`
        // 只 warn 并返回 null，紧接着的 provider 调用照常进行。理由与
        // `emitTerminalEvent` 同款：记账失败不能让交易失败；**代价**是可能丢掉
        // 一轮指纹（取证缺口），但绝不能让「事件表写不进去」变成「会话跑不动」。
        await this.sessionService
          .tryAppendEvent(sessionId, {
            kind: "prompt_fingerprint",
            // A2 因果：本轮请求的输入步 = 本次 run 最后写下的那一步（见
            // `lastStepEventSeq`）。`null` = 本次 run 还没写过 step（新会话第一轮 /
            // resume 后第一轮）或那条事件旁路丢失 —— 两种情形都**如实留 NULL**，
            // 绝不按「最近一条 step_appended」猜一个前驱。
            causedBySeq: lastStepEventSeq,
            payload: buildPromptFingerprintPayload({
              messages: request.messages,
              tools: request.tools ?? null,
            }),
          })
          // 第二道保险丝（同 emitTerminalEvent 的两道）：`tryAppendEvent` 的契约是
          // 「永不抛出」，但注入的实现/替身若违背契约，也不能让记账把会话弄死。
          .catch((): null => null);

        // cancel 可能在记账/折叠期间到达：付钱调 LLM 之前最后一道信号检查。
        const abortedBeforeLlm = await this.stopOnAbort(
          sessionId,
          abortBinding.signal,
          usage.steps,
        );
        if (abortedBeforeLlm) return abortedBeforeLlm;

        // C5：本次调用的重试观测盒子（失败时 catch 里据此写 attempt/kind）。
        // 每轮循环新建一份 ⇒ 与并发会话天然隔离，且不会把上一轮的成功次数带下来。
        const attemptBox = createLlmAttemptBox();
        let res: Awaited<ReturnType<AiService["chatMultimodal"]>>;
        const t0 = Date.now();
        try {
          // W1-S2：实时端口在场走流式 LLM（delta 直发 SSE），否则原路径。
          res = await invokeLlm(
            this.aiService,
            this.realtimePorts,
            request,
            sessionId,
            () => this.callLlmWithRetry(request, deadlineAt, attemptBox),
          );
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          // C5：失败事实带**受控前缀**（`[模型调用失败·attempt=a/b·kind=k] 原文`）。
          // 为什么不是另开一列：见 `agent-llm-retry.ts` 该段头注——零迁移，而读面
          // （详情/导出/桌面/管理面）本来就渲染 step 正文。attempt 缺席（流式路径
          // 不经过重试循环）就**不写**次数，绝不写 `1/1` 冒充策略只允许一次。
          const failureKind =
            attemptBox.info?.kind ?? describeLlmErrorKind(err);
          // 模型调用失败 → 记 step 后收敛（不是 budget_exceeded：预算没超，
          // 是链路坏了，两者的运维含义不同）。
          const failedStep = await this.sessionService.appendStep(sessionId, {
            role: "assistant",
            content: buildLlmFailureStepContent({
              attempt: attemptBox.info?.attempt ?? null,
              maxAttempts: attemptBox.info?.maxAttempts ?? null,
              kind: failureKind,
              detail: msg,
            }),
            latencyMs: Date.now() - t0,
          });
          // A2：这一条 step_appended 也会成为「下一个 prompt 的输入步」——若下面
          // 走自动续跑（waiting_input）后回到循环，下一轮指纹的因果就指向它。
          lastStepEventSeq = failedStep.eventSeq ?? null;
          // ── GAP-3 服务端半边：瞬态耗尽 ≠ 必失败 ──────────────────────
          // 重试耗尽的 502 抖动（预算还剩 20 分钟）与 401 密钥失效收敛为同一
          // 终态，运维含义完全不同——前者等一等就能好。参考 langgraph
          // errors.py：错误「类型」本身携带可续跑语义（GraphBubbleUp 不终局）。
          //
          // 判据三层（缺一不可）：
          //   ① 错误可重试（isRetryableLlmError：5xx/连接类，不含 401/400）；
          //   ② 墙钟还剩 > 5min（否则续跑注定被预算闸门判死，白排一个 job）；
          //   ③ 本会话尚未用掉自动续跑额度（DB 条件写，多副本下只有一个赢家）。
          //
          // 关键：续跑期间会话是 **waiting_input**（auto_resume），不是 failed。
          // failed 是终态——run() 会对它短路、markRunning 的 CAS 也排除它，
          // 于是 delayed job 回来时什么都不做（首版半成品正是踩在这里）。
          const freshAfterFail =
            await this.sessionService.requireById(sessionId);
          const deadline = this.retryDeadline(freshAfterFail);
          const wallClockLeft =
            deadline === null ? null : deadline - Date.now();
          // C5：这是本会话的第几次自动续跑（读的是**claim 之前**的值 ⇒ 排队的这次
          // 是 `已有的 + 1`）。不额外查一次库：`freshAfterFail` 刚读过。
          const autoResumeNumber =
            Number.isFinite(freshAfterFail.autoResumeCount) &&
            (freshAfterFail.autoResumeCount as number) > 0
              ? Math.trunc(freshAfterFail.autoResumeCount as number) + 1
              : 1;
          if (
            isRetryableLlmError(err) &&
            wallClockLeft !== null &&
            wallClockLeft > RESUME_LLM_MIN_WALL_CLOCK_LEFT_MS &&
            this.enqueueLlmResume !== null
          ) {
            const claimed = await this.sessionService
              .claimAutoResume(sessionId)
              .catch(() => false);
            if (claimed) {
              const enqueued = await this.enqueueLlmResume(
                sessionId,
                RESUME_LLM_DELAY_MS,
              ).catch(() => false);
              // 顺序：先入队、后挂起。反序时若入队失败，会话会永远停在
              // waiting_input 等一个不存在的 job；而这个 60s 的延迟远大于
              // 两条 DB 写的间隔，job 不可能抢在挂起之前开始跑。
              if (enqueued) {
                await this.sessionService.markWaiting(
                  sessionId,
                  AUTO_RESUME_WAITING_FOR,
                );
                // C5：把「我等下自己再试」写成一条**可见步骤**。此前这条判定在会话行
                // 上只剩一个 `auto_resume` 字符串——员工侧看不出「它在等 60 秒」，
                // 只看到会话突然停下。文案与错因同源（`agent-llm-retry.ts` 的
                // build/parse 是一对），客户端据此渲染「即将自动重试」徽标。
                // 旁路纪律：记账失败不得把**已经排好队**的续跑弄死（同 prompt_fingerprint）。
                await this.sessionService
                  .appendStep(sessionId, {
                    role: "assistant",
                    content: buildAutoResumeStepContent({
                      delayMs: RESUME_LLM_DELAY_MS,
                      retryNumber: autoResumeNumber,
                      previousKind: failureKind,
                    }),
                  })
                  .catch((): null => null);
                recordRuntime(LLM_RETRY_METRIC, { result: "resume_queued" });
                this.logger.warn(
                  `Agent LLM transient failure, auto-resume in ` +
                    `${Math.round(RESUME_LLM_DELAY_MS / 1000)}s: session=${sessionId} err=${msg}`,
                );
                return {
                  status: "waiting_input",
                  steps: usage.steps + 1,
                  reason: `transient, auto-resume queued: ${msg}`,
                };
              }
              // 入队失败：额度已消耗（不再重试入队），如实收敛为 failed。
              // 观测面要能区分「排过但没排上」与「根本没排」。
              await this.sessionService.finish(sessionId, "failed", {
                errorMessage: `LLM call failed (transient; auto-resume enqueue failed): ${msg}`,
              });
              recordRuntime(LLM_RETRY_METRIC, {
                result: "resume_enqueue_failed",
              });
              return {
                status: "failed",
                steps: usage.steps + 1,
                reason: `transient, auto-resume enqueue failed: ${msg}`,
              };
            }
          }
          await this.sessionService.finish(sessionId, "failed", {
            errorMessage: `LLM call failed: ${msg}`,
          });
          return { status: "failed", steps: usage.steps + 1, reason: msg };
        }

        const latencyMs = Date.now() - t0;

        // LLM 在途期间收到 cancel：不再落 assistant step、不再执行任何工具。
        const abortedAfterLlm = await this.stopOnAbort(
          sessionId,
          abortBinding.signal,
          usage.steps + 1,
        );
        if (abortedAfterLlm) return abortedAfterLlm;

        // provider/model 优先本次响应（避免二次解析漂移），mock 缺字段才回落。
        const route = await resolveRoute(res, () =>
          this.aiService.getActiveRoute(),
        );
        lastPromptTokens = res.usage.tokensIn;

        // W40-6：成本在**写入这一刻**按当次单价算（查价口缺席 / 无单价 ⇒ NULL，
        // 读面显示「未记录」）。绝不事后拿今天的价反算历史步骤：那会随每次调价
        // 集体跳变，把「改 prompt 之后质量掉了」污染成「单价变了」。
        const costMicroUsd =
          (await this.stepCostResolver?.({
            provider: route.provider,
            model: route.model,
            tokensIn: res.usage.tokensIn,
            tokensOut: res.usage.tokensOut,
          })) ?? null;
        const replyContent = await screenFinalReplyOutbound(res, fresh);
        const step = await this.sessionService.appendStep(sessionId, {
          role: "assistant",
          content: replyContent || null,
          toolCallsJson: res.toolCalls ?? null,
          tokensIn: res.usage.tokensIn,
          tokensOut: res.usage.tokensOut,
          latencyMs,
          provider: route.provider,
          model: route.model,
          costMicroUsd,
          // 仓内暂无 prompt 版本概念 ⇒ 记占位值（NULL 留给存量行，两者是不同事实，
          // 见 agent-step-meta.ts 的常量注释与后续接法）。
          promptVersion: AGENT_STEP_PROMPT_VERSION_UNVERSIONED,
        });

        // A2：记下这一步 `step_appended` 事件的 seq —— 它就是下一轮
        // `prompt_fingerprint` 的因果前驱（`eventSeq` 由 appendStep 从
        // tryAppendEvent 的返回值原样带出；事件写失败时是 null，因果留 NULL）。
        lastStepEventSeq = step.eventSeq ?? null;

        const effectiveReply =
          pendingContinuedText !== null &&
          (!res.toolCalls || res.toolCalls.length === 0)
            ? stitchContinuedReply(pendingContinuedText, replyContent)
            : replyContent;
        const rawMaxTokens = Number(
          (fresh.budgetJson as { maxTokens?: unknown } | null)?.maxTokens ??
            DEFAULT_BUDGET.maxTokens,
        );
        const usedTokensAfterTurn =
          usage.tokensIn +
          usage.tokensOut +
          (res.usage?.tokensIn ?? 0) +
          (res.usage?.tokensOut ?? 0);
        const remainingTokenBudget =
          Number.isFinite(rawMaxTokens) && rawMaxTokens > 0
            ? Math.max(0, rawMaxTokens - usedTokensAfterTurn)
            : null;
        const remainingWallClockMs =
          deadlineAt !== null ? Math.max(0, deadlineAt - Date.now()) : null;
        const lengthPlan = planLengthContinuation({
          finishReason: res.finishReason,
          replyContent: effectiveReply,
          tokensOut: res.usage?.tokensOut,
          rawToolCalls: res.toolCalls,
          continuationsUsed: lengthContinuationsUsed,
          remainingTokenBudget,
          remainingWallClockMs,
        });

        // 把 assistant 消息放进上下文（下一轮要能看到自己说了什么）。
        // 当 truncated_tool_call 触发并抑制工具执行时，必须省略截断且未执行的
        // tool_calls，否则下一轮消息历史会出现缺少 role:"tool" 响应的孤儿 tool_calls。
        messages = this.pushAssistant(
          messages,
          replyContent,
          lengthPlan.shouldContinue && lengthPlan.suppressToolExecution
            ? undefined
            : res.toolCalls,
        );

        if (lengthPlan.shouldContinue && lengthPlan.continuationPrompt) {
          lengthContinuationsUsed += 1;
          pendingContinuedText = lengthPlan.shouldStitchReply
            ? effectiveReply
            : null;
          messages = [
            ...messages,
            { role: "user", content: lengthPlan.continuationPrompt },
          ];
          continue;
        }
        pendingContinuedText = null;

        // ── 终态判定：模型不再要求调工具 = 给出结论 ──
        if (!res.toolCalls || res.toolCalls.length === 0) {
          if (unattendedGuardEnabled && effectiveReply.trim()) {
            const maxSteps =
              (fresh.budgetJson as { maxSteps?: number } | null)?.maxSteps ??
              DEFAULT_BUDGET.maxSteps;
            const wrapDecision = evaluateUnattendedWrapUp({
              sessionKind: fresh.kind ?? "",
              currentStep: usage.steps + 1,
              maxSteps,
              softNudgeAlreadySent: unattendedSoftNudgeSent,
              toolCallCount: usage.toolCalls,
              successfulToolCallCount,
              artifactCount: 0,
              candidateFinalReply: effectiveReply,
              substanceRetryAlreadyUsed: unattendedSubstanceRetryUsed,
            });
            if (
              wrapDecision.action === "substance_gate_retry" &&
              wrapDecision.nudgeMessage
            ) {
              unattendedSubstanceRetryUsed = true;
              messages = [
                ...messages,
                { role: "user", content: wrapDecision.nudgeMessage },
              ];
              continue;
            }
          }
          // A1（P1）：**空响应 ≠ 给出结论**。
          //
          // AiService 在路由不可用（未配置/disabled/missing_key/能力不符）时
          // 不抛异常，而是 `return emptyResponse()`（content=""、usage 全 0）。
          // 旧判定「无 toolCalls ⇒ 结论」把它读成成功：AI 一次都没跑过，却与
          // 「巡检后判定无事」在数据面完全同形（绿色成功、tokens 0）；而
          // succeeded + 空 summary 恰恰是**静默**路径——连通知都不会发。
          // 假成功比失败更难发现，因此这里收敛为 failed（failed 走 ERROR
          // 告警，errorMessage 进通知正文）。
          //
          // 判据只看 content（去空白后为空），不看 token——token 只用来区分
          // **可读的失败原因**：
          //   · token 全 0 ⇒ 路由不可用（请求根本没打到模型）；
          //   · token > 0 ⇒ 模型确实答了，只是答了空串（空响应）。
          // 「有 toolCalls 但 content 为空」是正常路径（模型直接发起调用），
          // 不进这里——那是下面工具执行分支的入口。
          if (!replyContent?.trim()) {
            const routeUnavailable =
              (res.usage?.tokensIn ?? 0) === 0 &&
              (res.usage?.tokensOut ?? 0) === 0;
            const reason = routeUnavailable
              ? "AI 路由不可用/未配置（模型未实际调用：content 为空且 tokens 为 0）"
              : "模型返回空响应（content 为空且未要求调用工具）";
            // warn 是可诊断性的抓手：会话详情页看到 failed 后，日志里能直接
            // 对上「哪一轮、什么原因」，不用再去猜路由配置。
            this.logger.warn(
              `Agent empty LLM response, failing session: session=${sessionId} ` +
                `step=${usage.steps + 1} ` +
                `tokens=${res.usage?.tokensIn ?? 0}/${res.usage?.tokensOut ?? 0} ` +
                `cause=${routeUnavailable ? "route_unavailable" : "empty_content"}`,
            );
            await this.sessionService.finish(sessionId, "failed", {
              errorMessage: reason,
            });
            return { status: "failed", steps: usage.steps + 1, reason };
          }
          // 写入点脱敏（`agent_sessions`）：模型最终结论正文此前**原样入库**。
          //
          // 为什么这一列比 `agent_steps.content` 更该脱敏：会话行**永不删除**
          // （保留期只清 steps / tool_calls / approvals / events），写进去就是
          // 永久留存；而且 `resultJson.conclusion` 会原样出现在执行详情与导出
          // API，`summary` 会进通知正文。三条外发路径，零条有替代副本。
          //
          // ⚠ **顺序：先脱敏，再截断**（`summarize` 自带 200 字设计上限）。
          // 两种顺序都有代价，但代价的性质不同：
          //   · 先截断再脱敏（错的那个）：第 200 字正好切在一个凭据**中间**时，
          //     剩下的半截凭据不再匹配任何规则（`sk-[A-Za-z0-9_-]{8,}` 不够 8 位、
          //     32+ hex 只剩 20 位）⇒ **打码漏掉尾部**，明文留在库里。这是泄密。
          //   · 先脱敏再截断（本实现）：打码会改变长度，于是 200 字窗口覆盖的
          //     原文范围随之变化（占位符通常更短 ⇒ 覆盖**更多**原文；也可能更
          //     长 ⇒ 覆盖更少）。这只会让"摘要取哪 200 字"这种**展示**结果略有
          //     不同，不产生明文。最坏情况是把占位符切一半成 `[REDA…`——难看，
          //     但不是凭据。
          // ⇒ 安全优先：宁可摘要的截断位置随打码浮动，也不让半截凭据落地。
          const conclusion = redactForStorage(effectiveReply);
          const summary = this.summarize(conclusion);
          await this.sessionService.finish(sessionId, "succeeded", {
            result: { conclusion },
            summary,
          });
          return { status: "succeeded", steps: usage.steps + 1 };
        }

        // 工具分级按**本次暴露给模型的定义**取，而不是猜：台账的 tier 决定
        // 保留期（write/dangerous ≥180 天、read 30 天），猜错等于把一次写操作
        // 的审计记录提前 150 天删掉。
        const tierByName = new Map(tools.map((t) => [t.name, t.tier]));
        const h = this.guardHooks;

        // W1-S2：整批 tool_calls 过死循环守卫。
        // 只依赖 doomGuard：即使 stream 未装配，守卫仍执行判定（不再被 realtimePorts 连带 fail-open）。
        messages = observeAndRemind(
          this.doomGuard,
          sessionId,
          messages,
          res.toolCalls,
        );

        // 工具执行前的 abort 检查（只读批/串行批的共同入口）。
        const abortedBeforeTools = await this.stopOnAbort(
          sessionId,
          abortBinding.signal,
          usage.steps + 1,
        );
        if (abortedBeforeTools) return abortedBeforeTools;

        // ── 工具执行（P3 接入；无 executor 时视为不可用）──
        if (!this.toolExecutor) {
          // P2 未装配工具集：模型要求调工具但我们做不了 → 如实告知并收敛，
          // 不静默忽略（静默会让模型以为调用成功了，然后在错误前提上继续推理）
          for (const call of res.toolCalls) {
            const toolName = call.function?.name ?? "unknown";
            await this.sessionService.recordToolCall({
              sessionId,
              stepId: step.id,
              toolCallId: call.id,
              toolName,
              tier: tierByName.get(toolName) ?? "read",
              status: "denied",
              errorMessage:
                "tool execution not available (P2: no toolset wired)",
            });
            messages = await this.pushGuardedToolResult(
              messages,
              call,
              "工具执行不可用：当前运行时未装配工具集。",
              sessionId,
            );
          }
          continue;
        }

        // 待审批 = 本轮的**出口**（实施轮 #14）。审批单已落库、会话已由
        // ToolExecutor 用 markWaiting 挂起到 waiting_input；若这里继续下一轮
        // 推理，就会在「状态说在等审批」的窗口里继续调 LLM、继续重提同一调用，
        // 而 B-8 的双跑守卫正是按状态判的（grant/resume 会放进第二个 job）。
        // 因此把本轮工具结果回灌后立即收束，让 waiting_input 与事实一致。
        //
        // 推理质量轮补的第二半：**同一批里后面的调用一律不执行**。
        // 模型可以一次给出多个 tool_calls（并行调用），此前是逐个照跑——
        // 于是「第 2 个调用需审批 → 会话挂起」之后，第 3 个写操作照样执行，
        // 而会话状态已经宣称"在等人工处置"。这是**挂起语义与副作用不一致**：
        // 管理员看到的是一次待审批，实际发生的是"审批之外的另一次写"。
        // 参考 langchain ToolCallLimitMiddleware 的 'end' 语义：限流/中断时
        // 未执行的调用必须各得一条说明性 tool 应答，而不是消失。
        //
        // 同一处还有第二道**批次内**的墙钟闸：预算闸门只在循环开头判，而一批
        // 调用每个最多 60s——十个调用就能跑过墙钟上限，把「35 分钟才死的会话」
        // 变成常态，期间还在持续产生副作用。因此每次执行前重判一次截止时间。
        // 只读批次的并行执行（见 READ_TOOL_CONCURRENCY）。判定「整批都是
        // read」才走并行；否则保持原严格串行循环（写操作顺序/审批语义不变）。
        const allReadOnly =
          res.toolCalls.length > 1 &&
          res.toolCalls.every(
            (c) => tierByName.get(c.function?.name ?? "unknown") === "read",
          ) &&
          !(deadlineAt !== null && Date.now() >= deadlineAt);
        let waitingForApproval = false;
        let waitingForAskUser = false;
        if (allReadOnly) {
          const results = await this.executeReadOnlyBatch(
            fresh,
            res.toolCalls,
            step.id,
            tierByName,
          );
          for (let i = 0; i < res.toolCalls.length; i += 1) {
            messages = await this.pushGuardedToolResult(
              messages,
              res.toolCalls[i],
              results[i].content,
              sessionId,
            );
            messages = h.advisory(
              sessionId,
              res.toolCalls[i],
              results[i],
              messages,
            );
            if (results[i].needsApproval) waitingForApproval = true;
            if (!results[i].isError && !results[i].needsApproval) {
              successfulToolCallCount += 1;
            }
            if (
              isSuccessfulAskUserResult(
                res.toolCalls[i].function?.name,
                results[i],
              )
            ) {
              waitingForAskUser = true;
            }
          }
        } else {
          for (const call of res.toolCalls) {
            const wallClockExpired =
              deadlineAt !== null && Date.now() >= deadlineAt;
            if (waitingForApproval || waitingForAskUser || wallClockExpired) {
              const toolName = call.function?.name ?? "unknown";
              const reason = waitingForApproval
                ? "approval"
                : waitingForAskUser
                  ? "ask_user"
                  : "wall_clock";
              // 记 denied：它确实没执行，且 denied 不计入速率预算（不会被
              // "等审批"这件与它无关的事拖累配额）。A3：这条口径由
              // AgentSessionService.recordToolCall 落地——denied 行只落审计、
              // 不累加 totalToolCalls，与 countPriorCalls 排除 denied 对齐。
              await this.sessionService.recordToolCall({
                sessionId,
                stepId: step.id,
                toolCallId: call.id,
                toolName,
                tier: tierByName.get(toolName) ?? "read",
                status: "denied",
                errorMessage: `skipped: ${reason}`,
              });
              messages = await this.pushGuardedToolResult(
                messages,
                call,
                NOT_EXECUTED_TEXT[reason],
                sessionId,
              );
              continue;
            }

            // 一批里的每个工具执行前都复查信号：长批次中途 cancel 立即停手。
            const abortedBeforeTool = await this.stopOnAbort(
              sessionId,
              abortBinding.signal,
              usage.steps + 1,
            );
            if (abortedBeforeTool) return abortedBeforeTool;

            const result = await this.executeToolCallGuarded(
              fresh,
              call,
              step.id,
              tierByName.get(call.function?.name ?? "unknown") ?? "read",
            );
            messages = await this.pushGuardedToolResult(
              messages,
              call,
              result.content,
              sessionId,
            );
            messages = h.advisory(sessionId, call, result, messages);

            if (result.needsApproval) waitingForApproval = true;
            if (!result.isError && !result.needsApproval) {
              successfulToolCallCount += 1;
            }
            if (isSuccessfulAskUserResult(call.function?.name, result)) {
              waitingForAskUser = true;
            }
          }
        }
        // W39-5：本轮工具已落库 ⇒ 回写本轮工作区变更（端口缺席即跳过，永不抛）。
        await this.workspaceChanges?.recordTurnChanges(sessionId, step);
        if (waitingForApproval) {
          this.logger.log(
            `Agent run paused for approval: session=${sessionId} steps=${usage.steps + 1}`,
          );
          return {
            status: "waiting_input",
            steps: usage.steps + 1,
            reason: "needs_approval",
          };
        }
        if (waitingForAskUser) {
          await ensureWaitingForAskUser(this.sessionService, sessionId);
          this.logger.log(
            `Agent run paused for ask_user: session=${sessionId} steps=${usage.steps + 1}`,
          );
          return {
            status: "waiting_input",
            steps: usage.steps + 1,
            reason: "ask_user",
          };
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Agent run aborted by unexpected error: session=${sessionId} — ${msg}`,
        err instanceof Error ? err.stack : undefined,
      );
      let steps = 0;
      try {
        steps = (await this.sessionService.requireById(sessionId)).totalSteps;
      } catch {
        // DB 不可用时拿不到步数——收敛本身优先
      }
      await this.sessionService
        .finish(sessionId, "failed", {
          errorMessage: `runtime error: ${describePreLoopFailure(err)}`,
        })
        .catch((): undefined => undefined);
      return { status: "failed", steps, reason: msg };
    } finally {
      abortBinding.dispose();
      this.doomGuard?.clear(sessionId);
    }
  }

  /**
   * pre-loop 的上下文准备：重放已批准调用 + 从 DB 重建消息。
   *
   * TOOLS-02 硬化：审批已批准但尚未执行的调用，由运行时**确定性地**重放
   * 一次（模型不重提也不会让已批准的动作空转）。必须发生在 rebuildMessages
   * 之前——重放会把台账行从 awaiting_approval 就地更新为 ok/error，重建时
   * 模型就能看到真实结果，而不是「等待审批」的旧文案。
   *
   * 这一段已经过 markRunning，但位于循环 try 之外：listSteps / listToolCalls
   * 等 DB 读取若在这里抛错，会一路逃到 AgentProcessor（它明确不重抛）——
   * 会话没有终态、没有 worker，只能等 30 分钟陈旧清扫。调用方的 try/catch
   * 因此必须把失败收敛为 failed，而不是让异常继续上抛。
   *
   * 单独成方法而不是内联在 run()：① 失败兜底需要一个明确的「pre-loop 只有
   * 这两件事」边界；② run() 在 size-caps 棘轮里已顶格，新增 try/catch 不能
   * 继续抬高它的函数体。
   */
  private async prepareLoopContext(
    sessionId: string,
  ): Promise<MultimodalMessage[]> {
    const replaySession = await this.sessionService.requireById(sessionId);
    const replayed = await this.replayApprovedToolCalls(replaySession);
    if (replayed > 0) {
      recordRuntime(LLM_RETRY_METRIC, { result: "approved_replay" });
      this.logger.log(
        `Agent approved tool call(s) replayed before loop: session=${sessionId} count=${replayed}`,
      );
    }
    return this.rebuildMessages(sessionId);
  }

  /**
   * 工具执行的兜底收敛（防僵尸会话）。
   *
   * ToolExecutorService 承诺「自身失败收敛为 result」，但它的**前置链**里有
   * 不受它控制的纯计算（审批键的 canonicalJson 递归等）——那类意外异常若
   * 逃到这里，run() 的调用方 AgentProcessor 刻意不重抛（防副作用双份），
   * 会话将永久停在 running：没有任何定时扫描会收走它，运营看板永久红一行。
   *
   * 因此在这里把意外异常收敛为**可判定的失败终态**（记 denied 台账 + tool
   * 应答 + finish(failed)）——与模块纪律「一切失败收敛为可判定终态」一致；
   * 这不是吞错，是把「崩溃」如实变成「该调用失败了、会话结束了」。
   */
  /** 重放已批准调用的薄接线（实现与纪律见 collaborator 头注）。 */
  private async replayApprovedToolCalls(
    session: AgentSession,
  ): Promise<number> {
    if (!this.toolExecutor || !this.approvals) return 0;
    // 变量形式传入：多出的 enqueueDeferredSettle 由 slice B 在 collaborator 消费；
    // 用变量而非字面量避免此处的多余属性检查（两切片可独立落地）。
    const ports = {
      sessionService: this.sessionService,
      approvals: this.approvals,
      toolExecutor: this.toolExecutor,
      logger: this.logger,
      settleAfterConsumeWriteFailure: (
        sid: string,
        toolCall: ToolCall,
        signal: ToolCallSettleSignal,
      ) => this.settleAfterConsumeWriteFailure(sid, toolCall, signal),
      enqueueDeferredSettle: (
        sid: string,
        tid: string,
        signal: ToolCallSettleSignal,
      ) =>
        this.deferredSettleOutbox?.enqueue(sid, tid, signal) ??
        Promise.resolve(false),
    };
    return replayApprovedToolCallsFromLedger(ports, session);
  }

  /**
   * 并行执行一整批**只读**工具调用（有界并发，结果保持原始调用顺序）。
   *
   * 前置条件由调用方保证：整批在暴露侧分类为 read tier 且墙钟未过期。
   * 只读调用无副作用，可安全并行；执行侧仍可能回 needsApproval（分类源不同），
   * 由调用方收束为 waiting_input；单行失败由 executeToolCallGuarded 收敛为说明性结果。
   */
  private async executeReadOnlyBatch(
    session: AgentSession,
    calls: ToolCall[],
    stepId: string | null,
    tierByName: Map<string, ToolTier>,
  ): Promise<Batch[]> {
    const results = new Array<Batch>(calls.length);
    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(READ_TOOL_CONCURRENCY, calls.length) },
      async () => {
        while (cursor < calls.length) {
          const idx = cursor;
          cursor += 1;
          const call = calls[idx];
          const tier =
            tierByName.get(call.function?.name ?? "unknown") ?? "read";
          results[idx] = await this.executeToolCallGuarded(
            session,
            call,
            stepId,
            tier,
          );
        }
      },
    );
    await Promise.all(workers);
    return results;
  }

  private async executeToolCallGuarded(
    session: AgentSession,
    call: ToolCall,
    stepId: string | null,
    tier: ToolTier,
  ): Promise<Batch> {
    const outcome = await this.guardHooks.runGuarded(
      session,
      call,
      stepId,
      tier,
      () => this.toolExecutor!.execute(session, call, stepId),
    );
    if (outcome.kind === "timeout") {
      return { content: outcome.content, truncated: false, isError: true };
    }
    if (outcome.kind === "error") {
      this.logger.error(
        `Agent tool call threw unexpectedly: session=${session.id} tool=${call.function?.name ?? "unknown"} — ${outcome.message}`,
      );
      return {
        content: `【调用失败】工具执行发生未预期异常：${outcome.message}。请改用其他手段或说明需要人工介入。`,
        truncated: false,
        isError: true,
      };
    }
    const result = outcome.value;
    // r269：只在显式信号存在时补偿——绝不能靠「返回后查库发现仍是 in_flight」
    // 来触发（那会误伤「结果未知」的重启护栏行，还每次多一次 DB 读）。
    if (result.settle) {
      // r272：先落持久标记再做有界重试——长 outage / 进程崩溃后由 sweep 收敛；
      // enqueue 内部已 try/catch，这里再吞一层，入列失败绝不阻断补偿。
      await this.deferredSettleOutbox
        ?.enqueue(session.id, call.id, result.settle)
        .catch(() => false);
      await this.settleAfterConsumeWriteFailure(
        session.id,
        call,
        result.settle,
      );
    }
    // 回执不外泄给 run()/executeReadOnlyBatch：对外形状逐字不变。
    const { settle: _drop, ...observation } = result;
    return observation;
  }

  /**
   * r269：consume 后兜底收敛写也失败时的**有界退避收敛**。
   *
   * 触发完全由 `settle` 信号门控（见调用点注释），因此「结果未知」的 in_flight
   * 护栏行永不被触碰。每次都是**条件 UPDATE**：expectedStatus=in_flight +
   * expectedApprovalId，已落 ok/error/denied/awaiting_approval 的行天然 0 行命中；
   * 命中后才复用既有指标/事件写入，0 行不产事件 ⇒ 幂等。
   */
  private async settleAfterConsumeWriteFailure(
    sessionId: string,
    call: ToolCall,
    signal: ToolCallSettleSignal,
  ): Promise<void> {
    const delaysMs = [0, 100, 300];
    for (let attempt = 0; attempt < delaysMs.length; attempt++) {
      if (delaysMs[attempt] > 0) {
        await new Promise<void>((resolve) =>
          setTimeout(resolve, delaysMs[attempt]),
        );
      }
      try {
        const converged = await this.sessionService.updateToolCallByToolCallId(
          sessionId,
          call.id,
          {
            toolName: signal.toolName,
            tier: signal.tier,
            args: signal.args,
            status: "error",
            errorMessage: signal.errorMessage,
            durationMs: signal.durationMs,
            expectedStatus: "in_flight",
            expectedApprovalId: signal.approvalKey,
            // 命中后不再读因果失败造成「假失败」；读侧按既有启发式配对。
            causedBySeq: null,
          },
        );
        if (converged) {
          this.logger.log(
            `Agent post-consume deferred convergence applied: session=${sessionId} ` +
              `tool=${signal.toolName} toolCallId=${call.id} ` +
              `approval=${signal.approvalKey} attempt=${attempt}`,
          );
        }
        // 命中与 0 行（已被 r266/r267 收敛或行已清理）都是终局：幂等 no-op。
        return;
      } catch (err: unknown) {
        this.logger.warn(
          `Agent post-consume deferred convergence attempt ${attempt} failed: ` +
            `session=${sessionId} tool=${signal.toolName} ` +
            `approval=${signal.approvalKey} — ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    // 三次都写不动：只留痕，不叠加异常、不改变 execute 的返回内容。
    this.logger.error(
      `Agent post-consume deferred convergence exhausted: session=${sessionId} ` +
        `tool=${signal.toolName} toolCallId=${call.id} ` +
        `approval=${signal.approvalKey}`,
    );
  }

  /**
   * 一次推理调用：**分类重试 + 指数退避 + 墙钟截止**（见 agent-llm-retry.ts）。
   *
   * 重试只在抛出时发生——此时还没有任何工具副作用，重发是安全的；协议错误
   * （模型返回了内容但不合法）不走这里，交由上层/protocol 校验处理。
   *
   * 为什么值得重试：真实 provider 偶发 502/连接重置，一次抖动不该让整个
   * ops_watch / incident 会话直接 failed（会话状态已持久化，重跑成本更高）。
   * 为什么只对一部分错误重试：401/400/422 是确定性失败，重发必然同样失败，
   * 只会把「配置错了」伪装成「偶发抖动」并白烧一次令牌。
   */
  private async callLlmWithRetry(
    request: Parameters<AiService["chatMultimodal"]>[0],
    deadlineAt: number | null,
    attemptBox?: LlmAttemptBox,
  ): ReturnType<AiService["chatMultimodal"]> {
    const injected = this.llmRetryOptions;
    let retried = false;
    // C5：策略上限取**归一化之后**的值（与 `withLlmRetry` 内部用的同一份），
    // 否则写进 step 的 `attempt=a/b` 的 b 会与真正允许的次数不一致。
    const maxAttempts = normalizeRetryPolicy(injected.policy).maxAttempts;

    const res = await withLlmRetry(
      () => this.aiService.chatMultimodal(request),
      {
        ...injected,
        deadlineAt,
        onRetry: (evt) => {
          retried = true;
          recordRuntime(LLM_RETRY_METRIC, { result: "scheduled" });
          // 决策 B 的前置数据：**这次重试要睡多久**。
          // `autoflow_agent_llm_retry_total` 只数次数、不数时长 ⇒ 「被 sleep 占住的
          // 槽位时间」此前无实测数据。这里按**毫秒累加**（不是次数）⇒
          // `rate(...[5m]) / 1000` = 平均有多少个执行槽在睡。
          // 旁路：计数自身抛错不得影响重试（与其它 recordRuntime 调用同款纪律）。
          try {
            recordRuntime(LLM_RETRY_SLEEP_METRIC, {}, evt.delayMs);
          } catch {
            // 计数失败不影响重试流程（旁路里的旁路）
          }
          this.logger.warn(
            `LLM call failed (attempt ${evt.attempt}/${evt.maxAttempts}), ` +
              `retrying in ${evt.delayMs}ms: ${
                evt.error instanceof Error
                  ? evt.error.message
                  : String(evt.error)
              }`,
          );
          injected.onRetry?.(evt);
        },
        onGiveUp: (info) => {
          // C5：把「试了几次 / 为什么放弃 / 哪一类失败」交给调用方（盒子）。
          // 不抛包装错误、不给错误对象挂属性——原始错误必须原样上抛（401/502 的
          // 原话是运维判读的第一手事实）。
          if (attemptBox) {
            attemptBox.info = {
              attempt: info.attempts,
              maxAttempts,
              giveUp: info.reason,
              kind: describeLlmErrorKind(info.error),
            };
          }
          recordRuntime(LLM_RETRY_METRIC, { result: info.reason });
          if (info.reason !== "fatal") {
            // fatal 的成因（密钥失效/参数错）由上层收敛为 failed 并落库，
            // 这里不重复记 —— 重试相关的「试过几次才放弃」才是本指标的语义。
            this.logger.warn(
              `LLM call gave up after ${info.attempts} attempt(s): ${info.reason}`,
            );
          }
          injected.onGiveUp?.(info);
        },
      },
    );
    if (retried) recordRuntime(LLM_RETRY_METRIC, { result: "recovered" });
    return res;
  }

  /**
   * 重试的墙钟截止（epoch ms；null = 不设）。
   *
   * 会话预算是硬闸门（`startedAt + wallClockMs`），而重试发生在两道闸门之间：
   * 若「睡完这一觉」预算已到期，重试注定被下一轮闸门判死——白等几秒还白烧
   * 一次调用。故把截止时间交给重试层，让它提前收手。
   */
  private retryDeadline(session: AgentSession): number | null {
    if (!session.startedAt) return null;
    const wallClockMs = Number(
      (session.budgetJson as { wallClockMs?: unknown } | null)?.wallClockMs ??
        DEFAULT_BUDGET.wallClockMs,
    );
    if (!Number.isFinite(wallClockMs) || wallClockMs <= 0) return null;
    return new Date(session.startedAt).getTime() + wallClockMs;
  }

  /** 上下文窗口策略：显式覆盖优先，否则读配置（每轮实时解析）。 */
  private resolveContextWindow(): Partial<ContextWindowOptions> {
    if (this.contextWindow) return this.contextWindow;
    return this.budgetService.resolveContextWindow();
  }

  // ── 上下文重建（可重入的关键）────────────────────────────────────

  /**
   * 从 DB 的 steps 重建 messages。
   *
   * 这是「会话可中断可恢复」的实现本身：不依赖任何进程内状态，
   * 因此 resume 与「重启后恢复」走的是同一条路径、同一份数据。
   *
   * ## 为什么必须补「工具应答」（实施轮 #14）
   *
   * 工具结果只活在运行时内存里（`pushToolResult`），`agent_steps` 里只有
   * assistant 步的 `toolCallsJson`；`agent_tool_calls` 才是结果的落点。
   * 于是重启/恢复重建出来的对话是「assistant 要求调工具 → 没有对应 tool
   * 消息 → 下一句」——OpenAI 兼容协议明确禁止（assistant 的每个 tool_call
   * 都必须有 tool 应答），上游直接 400，会话在 resume 后立刻 failed。
   * 审批闭环把 resume 变成了主路径（grant → 恢复 → 重放调用），这个缺口
   * 就从「偶发」变成「必然」。
   *
   * 修法：按 stepId + 工具名把 `agent_tool_calls` 的结果/失败原因补成 tool
   * 消息，紧跟在该 assistant 步之后。已存在 tool 步（历史数据/测试构造）的
   * toolCallId 不重复补。补出来的内容明确标注「重放」，避免模型把它当成
   * 新观察。
   */
  private async rebuildMessages(
    sessionId: string,
  ): Promise<MultimodalMessage[]> {
    const session = await this.sessionService.requireById(sessionId);
    const rawSteps = await this.sessionService.listSteps(sessionId);
    // W1-S2：系统提示词按会话 kind 分派（chi/orchestration identity），
    // 上下文仍作为「用户提供的数据」注入——判定体抽到 collaborator，避免本
    // 棘轮文件增长；缺省 kind/无上下文时逐字回落既有口径。
    // prettier-ignore
    const baseSystemContent = await withPrivateMemoryContext(session, resolveSystemContent(session));
    const { steps: extSteps, systemContent } = await applyRebuildExtensions(
      this.extPorts,
      session,
      rawSteps,
      baseSystemContent,
    );
    const steps = applyManualCompactionToSteps(session, extSteps);
    const messages: MultimodalMessage[] = [
      { role: "system", content: systemContent },
    ];

    const toolCalls = await this.sessionService.listToolCalls(sessionId);
    // TOOLS-02：先把「待审批行对应的审批单状态」取成一次查询的映射。
    // 只在真有待审批行时才查——正常路径（无审批）零额外查询。
    // `readFailed` 一并带下来：它决定渲染侧说「仍在等审批」还是「读不到」。
    const approvalLookup = await this.loadApprovalStatuses(toolCalls);
    const answeredIds = new Set(
      steps
        .filter((s) => s.role === "tool" && s.toolCallId)
        .map((s) => s.toolCallId as string),
    );
    // 按 tool_call id 建索引：一个 assistant 步可以带**多个同名**调用
    // （模型并行查两次 get_execution 是常见形态），只按 (stepId, toolName)
    // 匹配会让两次重放拿到**同一行**结果——模型因此认为"两次查询答案一样"，
    // 而实际上第二行记录从未被读。call id 是唯一能区分它们的键。
    const rowByCallId = new Map<string, AgentToolCall>();
    for (const row of toolCalls) {
      if (row.toolCallId) rowByCallId.set(row.toolCallId, row);
    }
    // 存量行（迁移前没有 toolCallId）按名字兜底时，一行只能用一次。
    const consumedRowIds = new Set<string>();

    for (const s of steps) {
      messages.push(...this.stepToMessages(s));
      // 折叠步只剩摘要（其 tool_calls 已不在消息里），不补应答
      if (s.role !== "assistant" || s.summary) continue;
      const calls = Array.isArray(s.toolCallsJson)
        ? (s.toolCallsJson as ToolCall[])
        : [];
      for (const call of calls) {
        if (!call?.id || answeredIds.has(call.id)) continue;
        const row = this.pickReplayRow(
          s,
          call,
          toolCalls,
          rowByCallId,
          consumedRowIds,
        );
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: this.replayedToolResult(
            row,
            approvalLookup.statuses,
            approvalLookup.readFailed,
          ),
        });
        answeredIds.add(call.id);
      }
    }
    return messages;
  }

  /**
   * 为一条待重放的 tool_call 找它的执行记录。
   *
   * 优先按 `toolCallId`（写入侧唯一的可靠关联）；找不到才退回
   * (stepId, 工具名)——那是 `toolCallId` 列存在之前的唯一依据，存量会话
   * 仍在库里，不能因为迁移就把它们判成「结果缺失」。
   */
  private pickReplayRow(
    step: AgentStep,
    call: ToolCall,
    rows: AgentToolCall[],
    rowByCallId: Map<string, AgentToolCall>,
    consumedRowIds: Set<string>,
  ): AgentToolCall | undefined {
    const direct = rowByCallId.get(call.id);
    if (direct) {
      consumedRowIds.add(direct.id);
      return direct;
    }
    const toolName = call.function?.name ?? "";
    const fallback = rows.find(
      (r) =>
        r.stepId === step.id &&
        r.toolName === toolName &&
        !consumedRowIds.has(r.id),
    );
    if (fallback) consumedRowIds.add(fallback.id);
    return fallback;
  }

  /**
   * 待审批行 → 审批单状态映射（TOOLS-02）。
   *
   * 只为 `awaiting_approval` 行查询，且一次会话一次查询（`listForSession`）；
   * 没有待审批行时零查询。审批服务未装配（单测/裁剪部署）时返回空映射，
   * 文案回落为「等待人工审批」——保守，不会误报「已批准」。
   *
   * ## 「服务未装配」与「读失败」是两件事，必须分开
   *
   * 未装配是**部署形态**（单测、裁剪部署），不是故障：文案保守、**不计数**。
   * 读失败（DB 抖动 / 超时 / 服务异常）才是故障：同样保守回落（**绝不**改成
   * 「已批准」——那会让模型执行一个未获批准的调用），但要
   *   ① 记一次计数 + 一条 warn（否则运维永远不知道这条降级发生过）；
   *   ② 把「读不到」如实告诉模型，且**不**承诺「批准后会恢复」——那是我们此刻
   *      没有依据的承诺（真相可能是已批准、已拒绝，也可能真的还在等）。
   * 两者混淆的代价不对称：把故障当部署形态 = 静默；把部署形态当故障 = 一张
   * 恒为 0 的噪声告警。所以判据只放在**真的抛了**的那个 catch 里。
   */
  private async loadApprovalStatuses(
    rows: AgentToolCall[],
  ): Promise<ApprovalStatusLookup> {
    const statuses = new Map<
      string,
      { status: string; decidedBy: string | null }
    >();
    const known = (): ApprovalStatusLookup => ({
      statuses,
      readFailed: false,
    });
    if (!this.approvals) return known();
    const keys = new Set(
      rows
        .filter((r) => r.status === "awaiting_approval" && r.approvalId)
        .map((r) => r.approvalId as string),
    );
    if (keys.size === 0) return known();
    const sessionId = rows[0]?.sessionId;
    if (!sessionId) return known();
    try {
      const list = await this.approvals.listForSession(sessionId);
      for (const a of list) {
        if (!keys.has(a.approvalKey)) continue;
        statuses.set(a.approvalKey, {
          status: a.status,
          decidedBy: a.decidedBy ?? null,
        });
      }
    } catch (err: unknown) {
      // 先计数、再 warn（同 autoflow_agent_event_append_failed_total 的顺序）：
      // warn 会随日志轮转消失，计数才是能算 rate、能配告警的那一份。
      recordApprovalStatusReadFailure();
      this.logger.warn(
        `Agent approval status read failed — replay text downgrades to "status unknown": ` +
          `session=${sessionId} pending=${keys.size} ` +
          `cause=${err instanceof Error ? err.message : String(err)}`,
      );
      // fail-open 的方向不变：读不到 ⇒ 不放开未批准的调用（保守），不阻断恢复。
      return { statuses, readFailed: true };
    }
    return known();
  }

  /**
   * 把一条工具调用记录渲染成「重放给模型的 tool 应答」。
   *
   * 只描述**已发生的事实**（成功摘要 / 被拒原因 / 仍待审批），不编造结果：
   * 模型据此决定下一步，编造会让它在错误前提上继续推理。
   */
  private replayedToolResult(
    row: AgentToolCall | undefined,
    approvalByKey: Map<
      string,
      { status: string; decidedBy: string | null }
    > = new Map(),
    /**
     * 本次重建上下文时审批单状态**没读到**（会话级事实，见 `ApprovalStatusLookup`）。
     * 默认 false = 历史调用点语义不变。
     */
    approvalStatusReadFailed = false,
  ): string {
    if (!row) {
      return "【工具结果缺失】该调用没有对应的执行记录（可能在上报前中断）——请重新观察现状后再决定下一步。";
    }
    if (row.status === "awaiting_approval") {
      const approval = row.approvalId
        ? approvalByKey.get(row.approvalId)
        : undefined;
      // ⚠ 这个分支是「读不到」与「真的在等」的分界点，必须排在兜底文案之前
      // （读失败时 `approvalByKey` 恒为空 Map，三条状态判断全不命中，本来就会
      // 落到最后的兜底；兜底句恰恰是那句**会撒谎**的话）。
      //
      // 为什么两者必须分开说：兜底文案承诺了「会话已挂起；批准后会恢复」，而
      // 读不到的时候我们**不知道**是否已批准——真相是 granted 时，模型读到
      // 「还在等」就不会重提，那个已批准的动作永不执行（会话卡住）。反过来把
      // 读不到说成「已批准」更坏：模型会立刻执行一个**未经批准**的调用，那是
      // 安全边界破口。唯一诚实的表述是「不知道」，并且给的下一步不能依赖审批
      // 结论（核实现状），也不能是「原地重提」（重提不改变审批结论）。
      if (approvalStatusReadFailed) {
        const ref = row.approvalId ? `审批单 ${row.approvalId}` : "该审批单";
        return (
          `【审批状态读不到】该调用在台账上仍记为「待审批」，但${ref}的当前状态本次没能读到` +
          `（读取失败：既不能当作已批准，也不能当作已拒绝）。` +
          `**不要原地重提**本次调用——重提不会改变审批结论，只会在闸门处再被拦一次；` +
          `请先用只读工具核实该对象的现状，并在结论里如实写明本次调用「审批状态未能确认、未执行」。`
        );
      }
      // TOOLS-02：重放文案必须与审批单的**真实状态**一致。#808 起对
      // awaiting_approval 一律说「请勿重复提交」，而执行只可能发生在模型
      // 重提时——grant 之后模型照做就等于「已批准但永不执行」，会话还会
      // 正常收敛为 succeeded（最坏形态：假成功）。
      if (approval?.status === "granted") {
        return (
          `【已获批准】审批单 ${row.approvalId} 已由 ${approval.decidedBy ?? "管理员"} 批准。` +
          `请**立即用完全相同的参数重新提交本次调用**以执行` +
          `（一张批准单只放行一次；执行后继续后续步骤，不要重复提交第二次）。`
        );
      }
      if (approval?.status === "denied") {
        return (
          `【已被拒绝】审批单 ${row.approvalId} 已被 ${approval.decidedBy ?? "管理员"} 拒绝。` +
          `不得重试同一调用：请改走其他手段核实，或把「需要人工执行」写进最终结论。`
        );
      }
      if (approval?.status === "consumed") {
        return (
          `【已执行】该调用已凭审批单 ${row.approvalId} 执行过一次；` +
          `请勿重复提交（一张批准单只放行一次），需要再次执行请在最终报告中说明。`
        );
      }
      // TTL sweep 把超时的单标成 expired，但台账行仍是 awaiting_approval：
      // 这里必须显式说「已过期 / 需重新发起」。落回下面的兜底句会承诺
      // 「批准后会恢复」，而这张单再也不会被批准——模型因此不会重提，
      // 也不会重新申请审批，会话恢复后只会带着错误前提继续推理。
      if (approval?.status === "expired") {
        return (
          `【审批已过期】审批单 ${row.approvalId} 已因超时过期，不再接受批准；本次调用未执行。` +
          `请重新发起该操作（会重新申请审批），不要原地重提本调用——重提不会改变过期结论。`
        );
      }
      return `【等待人工审批】${row.errorMessage ?? "该调用需人工审批"}（会话已挂起；批准后会恢复；批准前请勿重复提交）。`;
    }
    if (row.status === "in_flight") {
      // 第 6 轮审计 P1：崩溃窗口里的在途调用。**不能**说成「调用未成功」
      // （模型会直接重提）也不能说成「已完成」（副作用可能没发生）——
      // 唯一诚实的表述是「结果未知，先核实」。
      return (
        "【结果未知】该调用在进程中断前已发起，副作用可能已经发生。" +
        "请先用只读工具核实当前状态；确认未生效后再决定是否重新提交，" +
        "不要直接重提同一调用。"
      );
    }
    if (row.status === "ok") {
      // 第 6 轮审计 P2：截断结果落库形态是 `{truncated, sha256, preview(, full)}`，
      // 直接 JSON.stringify 再按**字符**切会把 JSON 从中间切断——模型收到的
      // 是一段非法 JSON 前缀（既丢尾部也丢结构）。分别处理：
      //   · 有 full（≤32KB 脱敏原文）→ 用与实时路径相同的首尾裁剪；
      //   · 只有 preview → 明确说「只有预览 + sha256」，不假装完整。
      const stored = (row.resultJson ?? null) as Record<string, unknown> | null;
      if (stored && stored.truncated === true) {
        if (typeof stored.full === "string") {
          const shaped = shapeToolResultForModel(
            stored.full,
            TOOL_RESULT_REPLAY_MAX_CHARS,
          );
          return `【工具结果（重放）】${shaped.content}`;
        }
        const preview =
          typeof stored.preview === "string" ? stored.preview : "";
        return (
          `【工具结果（重放·仅预览）】${preview}` +
          `\n（原结果超过 32KB 存储上限，仅保留预览与 sha256=${String(stored.sha256 ?? "n/a")}；` +
          `需要完整内容请按参数重新查询只读资源）`
        );
      }
      const body = stored ? JSON.stringify(stored) : "";
      const shaped = shapeToolResultForModel(
        body,
        TOOL_RESULT_REPLAY_MAX_CHARS,
      );
      return `【工具结果（重放）】${shaped.content}${
        row.resultTruncated ? "…（原结果已截断）" : ""
      }`;
    }
    // 第 6 轮审计 P2：同批里因「前面的调用在等审批 / 墙钟到期」而**没执行**
    // 的调用被落成 denied + `skipped: <reason>`；恢复时统一走下面的兜底文案
    // （【调用未成功】状态 denied），与实时文案【未执行】…语义相反——模型会
    // 以为真的失败了，而平台期望的动作正是「恢复后重新提交」。
    if (
      row.status === "denied" &&
      typeof row.errorMessage === "string" &&
      row.errorMessage.startsWith("skipped:")
    ) {
      if (row.errorMessage.includes("approval")) {
        return "【未执行】本次调用因同批前一个调用进入人工审批而跳过（会话已挂起）。如需执行本调用，请在恢复后重新提交。";
      }
      return "【未执行】本次调用因会话墙钟预算到期而跳过。如需继续，请新建会话或调大预算后重新指派。";
    }
    return `【调用未成功】状态 ${row.status}${row.errorMessage ? `：${row.errorMessage}` : ""}`;
  }

  private stepToMessages(step: AgentStep): MultimodalMessage[] {
    // 已折叠的步改用摘要（上下文窗口管理，设计文档 02 §4.3）
    if (step.summary && step.role !== "system") {
      return [
        {
          role: step.role === "tool" ? "user" : (step.role as "assistant"),
          content: `[阶段小结] ${step.summary}`,
        },
      ];
    }

    if (step.role === "tool") {
      return [
        {
          role: "tool",
          content: step.content ?? "",
          tool_call_id: step.toolCallId ?? undefined,
        },
      ];
    }

    if (step.role === "assistant") {
      return [
        {
          role: "assistant",
          content: step.content ?? "",
          tool_calls: (step.toolCallsJson as ToolCall[] | null) ?? undefined,
        },
      ];
    }

    return [{ role: step.role as "user", content: step.content ?? "" }];
  }

  private pushAssistant(
    messages: MultimodalMessage[],
    content: string,
    toolCalls?: ToolCall[],
  ): MultimodalMessage[] {
    return [
      ...messages,
      { role: "assistant", content: content ?? "", tool_calls: toolCalls },
    ];
  }

  /**
   * W9-4：护栏实际发生 redact / block 时记录一条脱敏信号审计。
   *
   * detail 严格白名单：toolName（截断 64）、action、policyLabels（去重后最多
   * 5 个）、hitCount（整数）、sessionId（可取得 run 上下文时）。**绝不记**
   * 原文 / excerpt / output / 工具结果内容。审计抛错只 warn（fail-open），
   * 由调用方 fire-and-forget 收口，不影响回灌文本。
   */
  private recordToolResultGuardrailAudit(
    decision: "redact" | "block",
    call: ToolCall,
    hits: ReadonlyArray<{
      policyId?: string;
      policyName: string;
      ruleLabel: string;
    }>,
    sessionId?: string,
  ): void {
    const port = this.auditPort;
    if (!port) return;
    try {
      const labels = Array.from(
        new Set(
          (hits ?? [])
            .map((h) => `${h.policyName}/${h.ruleLabel}`)
            .map((label) =>
              label.length > GUARDRAIL_AUDIT_LABEL_MAX_CHARS
                ? label.slice(0, GUARDRAIL_AUDIT_LABEL_MAX_CHARS)
                : label,
            )
            .filter((label) => label.length > 0),
        ),
      ).slice(0, GUARDRAIL_AUDIT_MAX_LABELS);
      const toolName = (call.function?.name ?? "unknown").slice(
        0,
        GUARDRAIL_AUDIT_TOOL_NAME_MAX_CHARS,
      );
      const detail: Record<string, unknown> = {
        toolName,
        action: decision,
        policyLabels: labels,
        hitCount: Math.trunc(hits?.length ?? 0),
      };
      if (typeof sessionId === "string" && sessionId.length > 0) {
        detail.sessionId = sessionId.slice(0, 128);
      }
      void Promise.resolve(
        port.log({
          action: GUARDRAIL_REDACTION_AUDIT_ACTION,
          resource: GUARDRAIL_AUDIT_RESOURCE,
          resourceId: hits?.[0]?.policyId || "runtime",
          detail,
        }),
      ).catch((err: unknown) => {
        this.logger.warn(
          `guardrail audit append failed (fail-open): ${err instanceof Error ? err.name : "unknown"}`,
        );
      });
    } catch (err: unknown) {
      this.logger.warn(
        `guardrail audit append failed (fail-open): ${err instanceof Error ? err.name : "unknown"}`,
      );
    }
  }

  /**
   * R44-W8 / W9-4：工具结果回灌前的护栏求值（方向 output = 工具结果下游入模型）。
   *
   * fail-open：端口缺席 / 抛错 / 无策略命中均返回 `sanitizeToolResultText` 的原结果；
   * redact ⇒ 用脱敏后的 `output` 再走既有不可信定界；
   * block ⇒ 不把原文回灌，替换为说明性 tool 应答（工具已真实执行，不能假装没执行）；
   * 实际 redact / block 时另记一条只含元数据的审计（fail-open）。
   */
  private async applyToolResultGuardrail(
    call: ToolCall,
    content: string,
    sessionId?: string,
  ): Promise<string> {
    const baseline = sanitizeToolResultText(content, call.function?.name);
    if (!this.guardrails) return baseline;
    try {
      const res = await this.guardrails.evaluateText("output", content);
      if (res.blocked || res.action === "block") {
        const labels = (res.hits ?? [])
          .map((h) => `${h.policyName}/${h.ruleLabel}`)
          .join(", ")
          .slice(0, 200);
        this.logger.warn(
          `guardrail blocked tool result: tool=${call.function?.name ?? "unknown"} hits=${labels || "policy"}`,
        );
        this.recordToolResultGuardrailAudit(
          "block",
          call,
          res.hits ?? [],
          sessionId,
        );
        return `工具结果被内容安全护栏阻断（策略命中：${labels || "安全策略"}），未回灌原始内容。`;
      }
      if (res.action === "redact" && res.output !== content) {
        this.recordToolResultGuardrailAudit(
          "redact",
          call,
          res.hits ?? [],
          sessionId,
        );
        return sanitizeToolResultText(res.output, call.function?.name);
      }
      return baseline;
    } catch (err: unknown) {
      this.logger.warn(
        `guardrail evaluate failed (fail-open): ${err instanceof Error ? err.message : String(err)}`,
      );
      return baseline;
    }
  }

  /** 在既有 tool 消息入队前套用护栏；语义与 pushToolResult 一致但异步。 */
  private async pushGuardedToolResult(
    messages: MultimodalMessage[],
    call: ToolCall,
    content: string,
    sessionId?: string,
  ): Promise<MultimodalMessage[]> {
    const safe = await this.applyToolResultGuardrail(call, content, sessionId);
    return [
      ...messages,
      { role: "tool", content: safe, tool_call_id: call.id },
    ];
  }

  // ── 辅助 ────────────────────────────────────────────────────────

  /**
   * 摘要：取结论首段，截断到 200 字符（通知渠道用）。
   *
   * **入参必须是已脱敏的结论**：调用方先 `redactForStorage` 再调本方法，
   * 顺序不可颠倒——反过来的话，第 200 字切在凭据中间时那半截凭据不再匹配
   * 任何规则，明文就会留在 `agent_sessions.summary` 里。200 字是**业务语义**
   * 上的展示上限，不是脱敏截断，两者不能互相顶替。
   */
  private summarize(content: string | null | undefined): string | null {
    if (!content) return null;
    const firstLine = content
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0)[0];
    if (!firstLine) return null;
    return firstLine.length > 200 ? `${firstLine.slice(0, 200)}…` : firstLine;
  }
}
