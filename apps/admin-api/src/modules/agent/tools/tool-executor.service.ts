import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { DOMAIN_EVENTS } from "../../../common/events/domain-events";
import type { AgentApprovalRequestedEventPayload } from "../../../common/events/domain-events";
import { DomainEventBus } from "../../../common/services/domain-event-bus.service";

import { createHash } from "node:crypto";
import type { AgentSession } from "../entities/agent-session.entity";
// W4-5/W59-A2：Plan 授权范围守卫 + 已批准单行内改参的生效参数解析（纯函数收口在 approval-center）。
import {
  checkApprovalPolicyBasis,
  evaluatePlanGrantGate,
  resolveApprovedCallArgs,
  resolveSopGetArgs,
} from "../../approval-center/approval-modified-args.util";
import {
  AgentSessionService,
  type RecordToolCallInput,
} from "../runtime/agent-session.service";
import { AgentNotifyService } from "../runtime/agent-notify.service";
import {
  AgentApprovalsService,
  computeApprovalArgsDigest,
  computeApprovalPolicyFingerprint,
  isSessionScopeEligible,
} from "../runtime/agent-approvals.service";
// Wave 60 · R16 净室：审批执行期连续复核（纯判定在 runtime，读行/调度在 util）。
import {
  describeApprovalRecheckFailure,
  type ApprovalRecheckResult,
  type ApprovalRecheckSnapshot,
} from "../runtime/approval-execution-recheck";
import {
  recheckApprovalExecutionNow,
  startApprovalExecutionWatch,
  type ApprovalRecheckTiming,
} from "./tool-executor.approval-recheck.util";
import { waitingForApproval } from "../runtime/agent-approval-waiting";
import {
  AgentBoundaryService,
  EXECUTABLE_SOURCE_KEYS,
} from "../boundary/agent-boundary.service";
import type { ToolPolicyGatePort } from "../boundary/tool-policy-gate.collaborator";
import {
  applyPreToolLifecycleHooks,
  buildPostToolHookContext,
  createEmptyToolExecutorExtensionPorts,
  firePostToolHookSafe,
  maybeSpillLargeToolObservation,
  tryConsumeDurableApprovalIfNeeded,
  type ToolExecutorExtensionPorts,
} from "./tool-executor.extensions.util";
import { SOP_CLARIFY_PORT, type SopClarifyPort } from "./sop-clarify.port";
import {
  ALL_AGENT_TOOL_SPECS,
  toolsForSessionKind,
  type AgentToolSpec,
} from "./tool-registry";
// Wave 33 · C01/C16：能力集 → 工具面的纯投影（含确定性排序与上限）。
import {
  MAX_PROJECTED_TOOLS,
  projectToolsForCapabilities,
  type CapabilityToolProjection,
} from "./tool-surface-projection";
import type {
  AgentToolDefinition,
  AgentToolExecutor,
  ToolCallSettleSignal,
} from "../runtime/agent-runtime.service";
import { AgentApiClient, type ApiCallResult } from "./agent-api.client";
// R99（ADR-031 步骤 4）：台账行的**纯构造器**（无副作用；只算「这一行长什么样」）。
import {
  awaitingRow,
  deniedRow,
  tierOf,
  type ToolCallRowIds,
} from "./tool-call-row.util";
// R63（ADR-031 步骤 2）：per-call 上下文与调用方的意图声明（零依赖模块）。
import { buildToolCallContext, replayDriftMessage } from "./tool-call-context";
import type { ReplayDeclaration } from "./tool-call-context";
// 第 6 轮审计 P2：裁剪口径抽到独立文件（打断 runtime↔executor 环），
// 这里保留 re-export 以维持既有 import 面（spec 直接从本文件取）。
// R172：只保留 re-export（本地绑定未被使用）；re-export 维持既有 import 面（spec 从本文件取）。
export { shapeToolResultForModel } from "./tool-result-shaping";
// S7-G1 第五阶段：脱敏实现抽到独立文件（**同一先例**，打断
// session↔executor 的 ESM 环），本文件保留同名 private 方法做薄转发。
// 用 namespace 而不是具名 import：方法名与函数名相同，`sanitize.sanitizeArgs`
// 能一眼看清「这里调的是共享实现，不是我自己的重载」。
import * as sanitize from "./agent-sanitize.util";
// R67：结果整形/终局载荷（纯计算段，注入 sanitizeResult/sha256/maxChars）。
import { finalizeToolResult } from "./tool-executor.result-finalize.util";
// R67：失败/超时出口的判断（写类超时 = 结果未知；不记熔断）。
import { finalizeToolFailure } from "./tool-executor.failure-finalize.util";
// R67（ADR-031 步骤 4/5）：入参归一/校验整段搬到独立纯函数模块；此处 re-export
// 维持既有 import 面（spec 与外部都直接从本文件取 repairToolArguments）。
// `previewEnvelope` 仍被本文件的 `buildArgsPreview` 使用 ⇒ 一并取回。
import {
  parseToolArguments,
  previewEnvelope,
} from "./tool-executor.arg-parse.util";
export {
  repairToolArguments,
  type RepairedToolArguments,
} from "./tool-executor.arg-parse.util";
import {
  createBoundaryOutcomeRecorder,
  type OutcomeRecorder,
} from "./tool-executor.outcome-recorder";
// R287-A（重试 slice A）：employee_run 副作用工具的统一求值门禁。只 import
// 窄口类型 + 纯决策包装，不新增构造器参数（ctorParams 已在 size baseline 顶格）。
import type { EmployeeRunEvaluator } from "../../employee/evaluation/employee-run-tool-evaluator";
// R288-A：ask→真审批 + 审计终态回填；executor 只保留薄调用，逻辑全在 evaluation 侧。
import { backfillEmployeeAuditOutcome } from "../../employee/evaluation/employee-run-ask-approval";
// v2 切片 D：employee_run / employee_chat 两条平行门禁的薄装配与分发在 evaluation 侧。
import { employeeSessionGate } from "../../employee/evaluation/employee-chat-gate";
// Wave 33 · C09：能力调用闸的纯函数入口（端口未装配 ⇒ 恒 allow，行为不变）。
import {
  applyToolPolicyGate,
  handleBoundaryCheckError,
  runCapabilityCallGate,
} from "./tool-executor.policy-gate.util";

/**
 * R38（2026-11-05，Lead 已裁定 I3 维持 fail-closed）：**消费失败提示**的纯函数。
 *
 * ## 为什么要抽出来
 * 这些句子是**用户唯一能看到的处置指引**：只说 "denied" 等于让用户卡住。
 * 抽成纯函数后可以**逐句断言**（多语言是否覆盖、是否含"重新申请"），
 * 而不用去驱动整条 tool-executor 的重型夹具。**它只拼字符串，不碰 CAS/状态机。**
 *
 * ## 文案要求（Lead 裁决配套）
 * · 两种失败都必须说清 **"本次未执行"**（用户最怕的是不知道到底跑没跑）；
 * · 必须给出**可操作**下一步：`policy_changed` ⇒ 按当前策略**重新发起审批**；
 *   `not_granted`/`missing` ⇒ 授权**已消耗**，**请重新申请审批**。
 */
export function buildConsumeDenialMessage(
  reason:
    | "policy_changed"
    | "not_granted"
    | "missing"
    | "execution_failed_after_consume",
  approvalKey: string,
): string {
  if (reason === "policy_changed") {
    return (
      `审批单 ${approvalKey} 的授权依据已失效：` +
      `批准时的策略指纹与当前生效的策略不一致（策略已收紧/变更，` +
      `或该单未记录指纹）。按 fail-closed 拒绝放行——本次调用未执行，` +
      `请按当前策略重新发起审批（不要重复提交同一调用）。`
    );
  }
  // not_granted / missing：授权已被用掉或在状态已变后不可用。
  // Lead 裁决：**不回退 granted**（回退＝在状态已变之后重放旧授权），正确路径是重新申请。
  if (reason === "execution_failed_after_consume") {
    return (
      `本次授权已消耗且工具执行失败（审批单 ${approvalKey}）——` +
      `不会自动回退为可用状态；如需重试，请重新申请审批后再执行（新申请会产生新的审批单）。`
    );
  }
  return (
    `审批单 ${approvalKey} 已被另一次调用使用` +
    `（一张批准单只放行一次）——本次调用未执行，` +
    `该授权已消耗，请重新申请审批后再执行（新申请会产生新的审批单）。`
  );
}

/**
 * P3：工具执行器（设计文档 03 §5 的执行侧）。
 *
 * ## 本服务是工具执行的唯一入口
 * 任何人要执行工具都必须经过 `execute()`，而它**强制先调边界闸门**。
 * 这是「没有工具能绕过闸门」的机制保证——不是靠约定，是靠只有这一条路径。
 *
 * ## 三道执行期纪律
 *   ① 超时：工具调用必须有上限（防某个端点卡死拖垮整个会话）；
 *   ② 结果截断：大结果只回首尾给模型（中间省略）。**持久化副本**：脱敏后的全文
 *      ≤ 32 KiB（`TOOL_RESULT_FULL_MAX_CHARS`）时一并存下（`full` 字段）；超限
 *      则只存 preview + sha256 + truncated 标记（不存全文，避免 DB 膨胀）。
 *      运行时**有**「回读完整结果」的工具（`get_tool_call_result`，按 toolCallId
 *      回读本会话内的那次调用），因此提示词里**可以**承诺可回读——早期对话摘要
 *      正是这么承诺的（见 `runtime/agent-context.ts`）；需要细节时模型应优先
 *      回读而不是按参数重新调用一次有副作用的工具（重跑 = 双份副作用）。
 *   ③ 脱敏：参数与**结果**落库前过脱敏（参数可能含模型从上下文抄来的凭据，
 *      结果里同样会有——例如 get_execution_logs 的日志行里带
 *      `AUTOFLOW_TOKEN=…` / `Bearer …`）。脱敏只作用于**持久化副本**，
 *      回给模型的 content 保持原样（见 execute 内的取舍注释）。
 */

/** 单次工具执行的超时。 */
export const TOOL_TIMEOUT_MS = 60_000;

/**
 * 超时错误（与普通执行错误区分）。
 *
 * 超时的语义不是「失败」而是「等待结束、底层仍在跑」——写/危险 tier 的
 * 超时必须按「结果未知」回给模型（见 execute 的 catch 分支）。用类型而非
 * 正则判据，避免 handler 自己的错误文案里恰好出现 "timed out" 被误判。
 */
export class ToolTimeoutError extends Error {
  constructor(
    readonly label: string,
    readonly timeoutMs: number,
  ) {
    super(`tool ${label} timed out after ${timeoutMs}ms`);
    this.name = "ToolTimeoutError";
  }
}

/**
 * 回给模型的观察结果长度上限。
 *
 * 为什么是 2000 字符：典型工具结果（一条执行记录、几行日志）远小于此；
 * 而 500 条任务的列表会远超。截断保住上下文窗口：模型拿到首尾 + 省略计数。
 * 持久化副本与之**分开**——落库的不是这个 2000 字符的裁剪文本，而是脱敏后的
 * 完整结果（≤ 32 KiB 时带 `full` 字段落库，见 `TOOL_RESULT_FULL_MAX_CHARS`），
 * 所以 `resultJson` 既可审计、可对账，也可在上限内回读全文。
 */
export const TOOL_RESULT_MAX_CHARS = 2000;

/**
 * 截断结果**脱敏原文**的入库上限（P4 `get_tool_call_result` 的数据源）。
 *
 * 注意「脱敏原文」不是「原始字节」：`sanitizeString` 对单个字符串另有 4000
 * 字符上限（凭据脱敏的同时防止单字段撑爆行），所以这里 32KB 约束的是**整个
 * JSON 文档**（多字段/数组仍可能超）。超过则只存 preview + sha256，工具如实
 * 告诉模型「只有预览」。32KB 是有意折中：覆盖绝大多数工具结果，又不让
 * agent_tool_calls 变成日志仓库（512KB 日志正文另有数据面）。
 */
export const TOOL_RESULT_FULL_MAX_CHARS = 32_768;

/**
 * 审批预览里**单个字符串值**的长度上限（S1-C3）。
 *
 * 超过就只留「字段名 + 长度 + 摘要」（`[omitted string len=N sha256=…]`），
 * 不再落原文——规格明写「**不落可执行脚本全文**，只落结构化字段名 + 长度 + 摘要」：
 * `sop_publish` 的正文、`update_task` 的 script 若整段落库，`agent_approvals`
 * 就悄悄变成了一份可执行的脚本文本仓库（审批表没有版本、没有访问控制分级，
 * 却会随导出接口一起流出去）。200 字符足够覆盖路径/ID/短标题这类「看名字就够」
 * 的值。
 *
 * **例外**：声明在 `AgentToolSpec.executableSourceFields` 里的字段，其
 * `EXECUTABLE_SOURCE_KEYS` 命中项走 `APPROVAL_PREVIEW_CODE_HEAD_CHARS`
 * （显示代码头部而不是只给摘要）——理由见那个常量的注释：摘要无法让审批人
 * 判断「这段代码要干什么」，而看不见就批 = 盲批任意代码。
 */
export const APPROVAL_PREVIEW_VALUE_MAX_CHARS = 200;

/**
 * **可执行代码源**字段的预览头部长（2026-11-02，S1-C1 出清轮）。
 *
 * ## 为什么这一类字段必须**破例**显示正文
 *
 * 上面的 `APPROVAL_PREVIEW_VALUE_MAX_CHARS` 让长值只剩「长度 + 摘要」。对
 * 路径/ID/标题没问题（看名字就够），但对**可执行代码**是致命的：
 * `create_task_from_template` 的 `overrides.glueSource` 与 `update_task` 的
 * `patch.glueSource` 都是任意脚本，缩成 16 位摘要之后，审批人看到的是一串
 * 自己无从核对的十六进制——他批的不是「这段代码」，而是「一个哈希」。那正是
 * S1-C3 想解决的「盲批」换了个位置重演：**零门变成「有人签字的零门」，更糟**
 * （责任被转移给了签字人）。摘要只能回答「还是不是同一段代码」，永远回答不了
 * 「这段代码要干什么」。
 *
 * ## 为什么**不**等于「落脚本全文」
 *
 * 只落**头部** `APPROVAL_PREVIEW_CODE_HEAD_CHARS` 个字符 + 长度 + 行数 + 摘要，
 * 仍受 2KB 信封总预算约束（超了照旧 `truncated:true`）。规格禁止的是让
 * `agent_approvals` 变成「脚本仓库」；而且同一调用的完整参数**本来就**逐字存在
 * `agent_tool_calls.argsJson`（脱敏后、无长度上限），审批单多存一段头部并不
 * 新增暴露面，却把「看得见」这件事补上了。头部足以认出 `#!/bin/bash` /
 * `import os` / `os.system(...)` 这类形态；尾部被省略时**明确标记**省略了多少
 * 字符，审批人知道「这不是全部」。
 */
export const APPROVAL_PREVIEW_CODE_HEAD_CHARS = 480;

/**
 * 审批预览的 UTF-8 字节上限（2KB）。超出即截断并置 `truncated:true` 标记
 * ——**不静默丢**（规格硬要求）：审批人必须看得出「你看的不是全部」。
 */
export const APPROVAL_PREVIEW_MAX_BYTES = 2048;

/**
 * 预览**信封**（`{"truncated":…,"omittedBytes":…,"args":…}`）的结构。
 *
 * 截断发生在 `args` 这段 JSON 文本上，而信封会把它**再转义一次**（`"` → `\"`）：
 * 转义只会变长（[`"`、控制字符]），因此「固定预留 N 字节」的做法在引号密集的
 * 载荷上会被顶破——实测 40 字段的 patch 就溢到 2081 > 2048。所以上限不是靠预留
 * 算出来的，而是**按真实信封长度二分**（见 `buildArgsPreview`）。
 */
@Injectable()
export class ToolExecutorService implements AgentToolExecutor {
  private readonly logger = new Logger(ToolExecutorService.name);

  /**
   * R44：**接缝字段** —— `execute` 只通过它记录熔断结果（默认委托给 `boundary`）。
   * 私有可写，测试可替换为 spy 以证明"接缝在必经路径上"。
   */
  private outcomeRecorder: OutcomeRecorder = createBoundaryOutcomeRecorder({
    recordOutcome: (sessionId, toolName, ok) =>
      this.boundary.recordOutcome(sessionId, toolName, ok),
  });

  /**
   * Wave 60 · R16 净室：审批执行期连续复核的调度参数（测试可替换，避免等真实时间）。
   *   · now：复核时刻（过期判定用），默认系统时钟；
   *   · intervalMs：长执行的周期复核间隔，默认 15s；<= 0 关闭周期复核
   *     （仍会做「进入副作用前复核一次」）。
   */
  approvalRecheckTiming: ApprovalRecheckTiming = {
    now: () => new Date(),
    intervalMs: 15_000,
  };

  constructor(
    private readonly boundary: AgentBoundaryService,
    private readonly sessions: AgentSessionService,
    private readonly api: AgentApiClient,
    private readonly notify: AgentNotifyService,
    // A1 审批闭环（实施轮 #12）：审批单落库与状态翻转。
    private readonly approvals: AgentApprovalsService,
    // ARCH-03：工具层只依赖 SOP_CLARIFY_PORT 端口（slug→id、澄清归属投影）。
    @Inject(SOP_CLARIFY_PORT)
    private readonly sops: SopClarifyPort,
    @Optional()
    private readonly eventBus?: DomainEventBus | null,
  ) {}

  /**
   * R287-A：employee_run 求值门禁的装配口（setter 而非 ctor——ctorParams 顶格 6）。
   *
   * 先例：`AgentRuntimeService.setToolExecutor` / `ToolBinderService.moduleRef`
   * 都在 onModuleInit 注入。缺席即 fail-closed：所有 employee_run 非只读工具
   * 在 boundary 通过之后被拒绝，绝不退化成「无门禁执行」。
   */
  private employeeEvaluator: EmployeeRunEvaluator | null = null;

  setEmployeeEvaluator(evaluator: EmployeeRunEvaluator): void {
    this.employeeEvaluator = evaluator;
  }

  /** Wave 44（W44-1）：工具权限规则 + 员工版本 approvalPolicy 运行时策略闸门装配口（setter，不增构造器参数）。 */
  private toolPolicyGate: ToolPolicyGatePort | null = null;

  setToolPolicyGate(gate: ToolPolicyGatePort | null): void {
    this.toolPolicyGate = gate;
  }

  /** Wave 45–47：生命周期 Hooks / 持久化审批 / 超长输出溢写扩展端口。 */
  private readonly extPorts: ToolExecutorExtensionPorts =
    createEmptyToolExecutorExtensionPorts();

  setLifecycleHooks(hooks: ToolExecutorExtensionPorts["lifecycleHooks"]): void {
    this.extPorts.lifecycleHooks = hooks;
  }

  setDurableApprovals(
    svc: ToolExecutorExtensionPorts["durableApprovals"],
  ): void {
    this.extPorts.durableApprovals = svc;
  }

  setSpillService(spill: ToolExecutorExtensionPorts["spillService"]): void {
    this.extPorts.spillService = spill;
  }

  /**
   * C16：下发给模型的工具数上限（缺省 `MAX_PROJECTED_TOOLS`，可注入）。
   *
   * 为什么是 setter 而不是构造器参数：与 `setEmployeeEvaluator` 同款理由
   * （ctorParams 已在 size baseline 顶格），且这里只需要一个标量。
   */
  private maxProjectedTools: number = MAX_PROJECTED_TOOLS;

  setMaxProjectedTools(limit: number): void {
    // 非法上限**直接抛**：静默退化成「无上限」正是这个上限存在的反面。
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error(
        `setMaxProjectedTools: 上限必须是正整数（收到 ${String(limit)}）`,
      );
    }
    this.maxProjectedTools = limit;
  }

  /** 本次会话可用的工具（白名单 ∩ 能力集投影后的定义，喂给 LLM）。 */
  async availableTools(session: AgentSession): Promise<AgentToolDefinition[]> {
    // 白名单、硬禁用、能力投影、排序与上限全在 specsForSession 里收口——这里只做
    // 「spec → 函数定义」的整形，保持「暴露面只有一个出口」。
    return this.specsForSession(session).map((s) => ({
      name: s.name,
      description: s.description,
      parameters: s.parameters,
      tier: s.tier,
    }));
  }

  /**
   * 执行一次工具调用。
   *
   * 流程：闸门 → 落库(denied/awaiting) → 执行 → 落库(ok/error) → 回观察结果。
   *
   * **被拒与待审批同样落库**（设计文档 03 §6）：前者是安全信号，后者是
   * 挂起恢复的锚点。
   */
  async execute(
    session: AgentSession,
    call: { id: string; function: { name: string; arguments: string } },
    stepId: string | null,
    declaration: ReplayDeclaration = {},
  ): Promise<{
    content: string;
    truncated: boolean;
    needsApproval?: boolean;
    /** r269：进程内窄回执，只有「consume 后兜底收敛写也失败」时才出现。 */
    settle?: ToolCallSettleSignal;
  }> {
    const toolName = call.function?.name ?? "unknown";
    // r269：嵌套 catch 要带回真实耗时；`started` 必须在外层 try 之前声明，
    // catch 才取得到它（正常路径在调用 API 前重新赋值，计时口径逐字不变）。
    let started = Date.now();
    let settle: ToolCallSettleSignal | undefined;

    // R99（ADR-031 步骤 4）：一次调用的**身份四元组**整条不变 ⇒ 只构造一次，
    // 供下文的纯行构造器（deniedRow / awaitingRow）复用（原先 8 处各写 9 个字段）。
    const rowIds: ToolCallRowIds = {
      sessionId: session.id,
      stepId,
      toolCallId: call.id,
      toolName,
    };
    // R63（ADR-031 步骤 2）：per-call 上下文在此**构造一次**（身份只取真实入参）。
    const ctx = buildToolCallContext(session.id, call.id, stepId, declaration);

    // ── R60：台账**写入目标**——唯一判据，贯穿 in_flight 与终局写入 ─────────
    // 判据是「台账里**有没有这个 toolCallId 的行**」（库里的**事实**），不是
    // 「调用方有没有说这是重放」（口头承诺）。此前是两处独立推导：终局 persist
    // 读 `opts.replayApproved`，in_flight 读 `verdict.approvedApprovalKey`
    // （从不读 replayApproved）。正常路径上两者恰好同真同假 ⇒ 测试一直绿；
    // 一旦模型用**新 toolCallId** 重提已批准调用（approvalKey 只由 session+
    // tool+args 决定 ⇒ 仍命中 granted）就出现「票在、行不在」⇒ 旧分支拿新 id
    // 更新一行不存在的记录（0 行，返回值没人看）⇒ 本次执行失去在途痕迹，
    // 且原行永久停在 awaiting_approval。详见 ADR-031 §1.3 与 R60 回执。
    const priorCall = await this.sessions.findToolCall(session.id, call.id);
    let ledgerRowExists = priorCall !== null;
    // 声明重放 vs 库里事实不一致 ⇒ 以事实为准并留痕（唯一的漂移信号）。
    if (ctx.replayDeclared && !ledgerRowExists) {
      this.logger.warn(replayDriftMessage(ctx, toolName));
    }
    // R288-A：终态回填用的**原始**参数（脱敏副本不能算审计哈希）。
    // 必须在 persist 闭包之前声明，避免解析失败路径在 TDZ 中读到 args。
    let rawArgsForAudit: Record<string, unknown> | null = null;
    // TDZ：persist 在畸形参数等早退分支也会被调用，而 existingApproval 在下方
    // findByKey 之后才初始化；用前置可写变量承载审批行 uuid（null = 尚无单）。
    let existingApprovalId: string | null = null;
    // C2：`stateChangedAt`（状态迁移时间戳）由 AgentSessionService 的写入口按
    // now() 兜底，所以 denied/awaiting_approval 等路径不必逐处传。下面**5 处**
    // （in_flight ×2 / timeout / error / ok 终局）显式传到**决定迁移的那一刻**：
    // 它们开合的是「副作用可能已发生」的窗口，是崩溃点判定与恢复文案的输入，
    // 时间点必须与调用方的因果链对齐，而不是等落库时才生成。
    const persist = async (input: RecordToolCallInput): Promise<void> => {
      if (!ledgerRowExists || !input.toolCallId) {
        await this.sessions.recordToolCall(input);
      } else {
        // 更新入口只选取状态/结果字段并使用与插入相同的缺省值；保留原行身份与审批键。
        const updated = await this.sessions.updateToolCallByToolCallId(
          session.id,
          input.toolCallId,
          input,
        );
        // 行已被清理 → 退回插入；0 行以外的写入错误照常抛出。
        if (!updated) await this.sessions.recordToolCall(input);
      }
      // R288-A：一次调用的终态（成功/失败/拒绝）回填对应 audit_action 行。
      // 放在 persist 里而不是每个 return 旁：一条写入路径覆盖所有终局，
      // awaiting/in_flight 由映射函数返回 null 自然跳过；best-effort 不影响主流程。
      await backfillEmployeeAuditOutcome({
        evaluator: this.employeeEvaluator,
        session,
        toolName,
        tier: String(input.tier),
        args: rawArgsForAudit,
        status: input.status,
        approvalId: existingApprovalId,
        logWarn: (msg) => this.logger.warn(msg),
      });
    };

    // 解析参数（R67：纯函数段已搬到 tool-executor.arg-parse.util.ts）——模型给的
    // 是 JSON 字符串，可能是畸形 JSON；先做保守修复，修不了才如实报错。
    const parsed = parseToolArguments(call.function?.arguments ?? "{}");
    if (!parsed.ok) {
      await persist({
        sessionId: session.id,
        stepId,
        toolCallId: call.id,
        toolName,
        tier: "read",
        status: "error",
        errorMessage: sanitize.sanitizeString(parsed.message ?? ""),
      });
      return { content: parsed.message, truncated: false };
    }
    let args: Record<string, unknown> | null = parsed.args;
    rawArgsForAudit = args;

    // W4-5：Plan 批准授权范围守卫——非 Plan 身份原样放行；Plan 模式按授权快照收口。
    const planGrantVerdict = evaluatePlanGrantGate(session, toolName, args);
    if (!planGrantVerdict.allowed) {
      await persist(
        deniedRow(
          rowIds,
          tierOf(toolName),
          this.sanitizeArgs(args),
          planGrantVerdict.message ?? "",
        ),
      );
      return {
        content: `【调用被拒绝】${planGrantVerdict.message ?? ""}`,
        truncated: false,
      };
    }

    // 该工具在本会话内的已调用次数（速率闸门的输入）
    const priorCalls = await this.countPriorCalls(session.id, toolName);

    // ── B-2：sop_get 的 sopId/slug 二选一，闸门只认 id ────────────────
    // slug 是名字不是 id，scope 白名单里是 SOP id——若闸门对「缺 id」放行，
    // 传 {slug} 就能读任意 SOP。在执行体入口先解析成 id 再走闸，保持闸门
    // 语义单一（有 id 且命中白名单）。slug 不存在时如实按调用失败回给模型。
    const sopResolved = await resolveSopGetArgs(this.sops, toolName, args);
    if (sopResolved.error !== undefined) {
      await persist({
        sessionId: session.id,
        stepId,
        toolCallId: call.id,
        toolName,
        tier: "read",
        args: this.sanitizeArgs(args),
        status: "error",
        errorMessage: sanitize.sanitizeString(sopResolved.error),
      });
      return {
        content: `【调用失败】${sopResolved.error}`,
        truncated: false,
      };
    }
    args = sopResolved.args;

    // ── 审批单消费（执行侧闭环 #14）：键确定性派生（会话+工具+参数同键）。
    // granted→通行证；denied→拒绝；consumed→一单只放行一次；pending→不重申请；
    // 无单时 approvedKey=null，闸门按既有策略自行返回 NEED_APPROVAL。
    const approvalKey = this.approvals.buildKey(session.id, toolName, args);
    const existingApproval = await this.approvals.findByKey(approvalKey);
    existingApprovalId = existingApproval?.id ?? null;

    // W59-A2：审批人批准时行内改参（modifiedArgs）→ 生效参数。仅 granted 态生效。
    const approvedArgs = await resolveApprovedCallArgs({
      approval: existingApproval,
      session,
      toolName,
      sops: this.sops,
    });
    if (approvedArgs.kind === "deny") {
      await persist(
        deniedRow(
          rowIds,
          tierOf(toolName),
          this.sanitizeArgs(existingApproval?.modifiedArgs ?? null),
          approvedArgs.message,
        ),
      );
      return {
        content: `【调用被拒绝】${approvedArgs.message}`,
        truncated: false,
      };
    }
    if (approvedArgs.kind === "apply") {
      args = approvedArgs.args;
      rawArgsForAudit = args;
    }

    // ── N3：当前策略指纹（授权所依据的政策快照的确定性摘要）────────────
    // 从**闸门自己用的那份求值**取值（boundary 的 resolve*），不另读配置——
    // 否则指纹会与闸门漂移：指纹说"没变"、闸门行为变了，比没有指纹更坏。
    // null = 读不到（求值抛错）⇒ 一切依赖它的判断都必须 fail-closed。
    const currentPolicyFingerprint = this.currentPolicyFingerprint();

    // ── S1-C2：会话级同参免审（白名单在审批服务里）。必须在 consumed 拒绝之前查：
    // 第二次同参调用命中的正是已被 consume 的一次性单；argsDigest 与申请时同一份
    // 规范化（computeApprovalArgsDigest）。只对白名单工具查，热路径不算多余 sha256。
    const sessionGrant = isSessionScopeEligible(toolName)
      ? await this.approvals.findActiveSessionGrant({
          sessionId: session.id,
          toolName,
          argsDigest: computeApprovalArgsDigest(args),
          policyFingerprint: currentPolicyFingerprint,
        })
      : null;

    if (existingApproval && existingApproval.status === "denied") {
      const why = `该调用已被人工拒绝（审批单 ${approvalKey}${
        existingApproval.decidedBy
          ? `，处置人 ${existingApproval.decidedBy}`
          : ""
      }）——不得重试同一调用，请改走其他手段或把结论写进最终报告。`;
      await persist(
        deniedRow(
          rowIds,
          tierOf(toolName),
          this.sanitizeArgs(args),
          why,
          approvalKey,
        ),
      );
      this.logger.warn(
        `Agent tool call blocked by approval state: session=${session.id} tool=${toolName} approval=${approvalKey} status=denied`,
      );
      return { content: `【调用被拒绝】${why}`, truncated: false };
    }

    if (
      existingApproval &&
      existingApproval.status === "consumed" &&
      !sessionGrant
    ) {
      const why =
        `该调用已凭审批单 ${approvalKey} 执行过一次；一张批准单只放行一次，` +
        `重复提交同一调用会被拒绝。若确需再次执行，请改用只读手段核实结果，` +
        `或在最终报告中说明需要人工再执行一次。`;
      await persist(
        deniedRow(
          rowIds,
          tierOf(toolName),
          this.sanitizeArgs(args),
          why,
          approvalKey,
        ),
      );
      this.logger.warn(
        `Agent tool call blocked by approval state: session=${session.id} tool=${toolName} approval=${approvalKey} status=consumed`,
      );
      return { content: `【调用被拒绝】${why}`, truncated: false };
    }

    // ── N3：已批准的一次性单必须能证明授权依据没变（无指纹/读不到/不相等三态 fail-closed）。
    if (existingApproval && existingApproval.status === "granted") {
      const rejection = checkApprovalPolicyBasis(
        existingApproval,
        currentPolicyFingerprint,
      );
      if (rejection) {
        await persist(
          deniedRow(
            rowIds,
            tierOf(toolName),
            this.sanitizeArgs(args),
            rejection,
            approvalKey,
          ),
        );
        this.logger.warn(
          `Agent approval blocked by policy fingerprint: session=${session.id} tool=${toolName} ` +
            `approval=${approvalKey} recorded=${existingApproval.policyFingerprint ?? "NULL"} ` +
            `current=${currentPolicyFingerprint ?? "UNREADABLE"} — fail-closed`,
        );
        return { content: `【调用被拒绝】${rejection}`, truncated: false };
      }
    }

    // 通行证优先级：**一次性单优先**（它必须被 consume 一次，保住"一次点头 =
    // 一次执行"），会话级授权只在一次性单不可用时接管（已 consumed / 尚不存在）。
    const onceApprovedKey =
      existingApproval?.status === "granted" ? approvalKey : null;
    const approvedKey = onceApprovedKey ?? sessionGrant?.approvalKey ?? null;
    // 会话级授权**不 consume**（可反复命中直到过期/策略变更）；用它时不能走
    // 领取分支，否则这张常驻授权会被一次调用吃掉。
    const approvedBySessionGrant =
      approvedKey !== null && approvedKey === sessionGrant?.approvalKey;

    // ── 能力调用闸（Wave 33 · C09）──────────────────────────────────
    //
    // 位置刻意在 boundary 闸门**之前**：能力策略回答"这个员工能不能用这个
    // 工具"，边界闸门管"当前会话状态允不允许这次调用"。前者不通过就不该再
    // 产生审批单、更不该消费掉一张已批准的单（那是"能力不允许却把票用掉"）。
    //
    // 端口未装配 ⇒ checkCapabilityCall 恒 allow ⇒ 行为逐字不变。闸内异常向
    // 外抛是刻意的：它读的是"有没有配置"而不是授权证据，与 boundary 的
    // "策略读不到即 fail-closed"不同源，装配处传 failOpenOnError: true。
    const capabilityDenied = await runCapabilityCallGate({
      session,
      toolName,
      args,
      rowIds,
      sanitizeArgs: (v) => this.sanitizeArgs(v),
      persist,
      logWarn: (msg) => this.logger.warn(msg),
    });
    if (capabilityDenied) return capabilityDenied;

    // ── 闸门（唯一入口）──
    // N3 纪律 ③：**策略读不到 ⇒ fail-closed**，必须是「显式拒绝 + 零副作用」而非
    // 异常逃出（否则上层拿到未捕获异常，或被 AgentProcessor 的「不重抛」吞掉）。
    // 判据：闸门抛错 ⇒ 当 DENY 处理（落 denied 行 + 回可识别文案）——宁可不放行。
    let verdict: ReturnType<AgentBoundaryService["check"]>;
    try {
      verdict = this.boundary.check(
        session,
        toolName,
        args,
        priorCalls,
        approvedKey,
      );
    } catch (err: unknown) {
      return handleBoundaryCheckError({
        session,
        toolName,
        args,
        rowIds,
        sanitizeArgs: (v) => this.sanitizeArgs(v),
        persist,
        logWarn: (msg) => this.logger.warn(msg),
        err,
      });
    }

    // Wave 44（W44-1）：工具权限规则表 + 员工版本 approvalPolicy 三态闸门（仅在硬边界未 DENY 时组合；绝不绕过硬边界）。
    verdict = await applyToolPolicyGate(this.toolPolicyGate, {
      session,
      toolName,
      args,
      boundaryVerdict: verdict,
      approvedApprovalKey: approvedKey,
    });
    // Wave 45（W45-4/W45-7）：先匹配持久化作用域审批（仅消费基础边界/策略的 NEED_APPROVAL），
    // 再跑 PreToolUse 单向收紧钩子（只透传人工审批重放键 approvedKey，绝不透传 durable:...）。
    const durableRes = await tryConsumeDurableApprovalIfNeeded(this.extPorts, {
      session,
      toolName,
      toolArgs: args,
      verdict,
      approvedKey,
      currentPolicyFingerprint,
    });
    verdict = durableRes.verdict;
    const approvedByDurableGrant = durableRes.durableApprovalId !== null;
    verdict = await applyPreToolLifecycleHooks(this.extPorts, {
      session,
      toolName,
      toolArgs: args,
      verdict,
      approvedApprovalKey: approvedKey,
      onWarn: (msg) => this.logger.warn(msg),
    });

    if (verdict.kind === "DENY") {
      await persist(
        deniedRow(
          rowIds,
          tierOf(toolName),
          this.sanitizeArgs(args),
          sanitize.sanitizeString(verdict.message),
        ),
      );
      // 回给模型的是**可理解的原因**，让它换路径而不是盲目重试
      return { content: `【调用被拒绝】${verdict.message}`, truncated: false };
    }

    if (verdict.kind === "NEED_APPROVAL") {
      // N3：**读不到当前策略指纹时不出具审批单**。
      //
      // 理由：审批单的全部价值是"人在这套策略下点了头"。若策略求值本身失败，
      // 我们既无法把指纹写进单据、日后也无法证明它，这张单从诞生起就注定
      // 在 consume 时被拒——与其让人白点一次并留下一条 pending 垃圾，不如
      // 当场 fail-closed 并把理由写给模型/运维。
      if (!currentPolicyFingerprint) {
        const why =
          `当前审批策略指纹不可读（配置缺失或解析失败）——按 fail-closed ` +
          `拒绝放行，且不予出具无法验证的审批单。请修复策略配置后重试。`;
        await persist(
          deniedRow(rowIds, verdict.spec.tier, this.sanitizeArgs(args), why),
        );
        return { content: `【调用被拒绝】${why}`, truncated: false };
      }
      const { spec, message } = verdict;
      const pending = awaitingRow(
        rowIds,
        spec.tier,
        this.sanitizeArgs(args),
        approvalKey,
        message,
      );
      await this.requestApproval(
        session,
        spec,
        message,
        approvalKey,
        args,
        currentPolicyFingerprint,
        () => persist(pending),
      );
      // A1 审批闭环（实施轮 #12 申请侧 / #14 执行侧）：审批单已落库
      // （agent_approvals）、会话已 markWaiting 挂起。`needsApproval` 让运行时
      // **停下本轮循环**——否则循环会在会话已显示 waiting_input 的情况下继续
      // 调 LLM、继续重提调用，出现「状态说在等审批、实际还在跑」的窗口
      // （B-8 的双跑守卫正是按状态判的）。
      return {
        content:
          `【需人工审批，已提交审批单】${verdict.message}` +
          `（审批单 ${approvalKey}）会话已挂起等待人工处置；` +
          `管理员批准后将自动恢复会话并执行本次调用，请勿重复提交同一工具调用。`,
        truncated: false,
        needsApproval: true,
      };
    }

    // ── 员工会话副作用工具统一门禁（employee_run=system / employee_chat=user）─
    // 端口装配与分支分发下沉到 evaluation 侧；本函数只绑定自己的委托。null = 继续执行体。
    const employeeGate = await employeeSessionGate({
      session,
      tier: verdict.spec.tier,
      toolName,
      args,
      rowIds,
      approvalKey,
      existingApproval,
      policyFingerprint: currentPolicyFingerprint,
      persist,
      evaluator: this.employeeEvaluator,
      approvalRequester: (reason, key, awaiting) =>
        this.requestApproval(
          session,
          verdict.spec,
          reason,
          key,
          args,
          currentPolicyFingerprint ?? "",
          awaiting,
        ),
      sanitizeArgs: (v) => this.sanitizeArgs(v),
      logWarn: (msg) => this.logger.warn(msg),
    });
    if (employeeGate) return employeeGate;

    // ── 执行 ──
    const spec = verdict.spec;

    // ── B-3：sop_reply_clarification 的归属校验 ──────────────────────
    // 该工具在注册表标 resourceKind=none（无资源 id 参数可验），但回复权 =
    // 修订权（sop_amended 会改写 SOP 工作副本并自主发 patch 版，绕过发布
    // 审批红线）。执行体入口补一道闸：只允许本会话处理的复核澄清，或澄清
    // 所属 SOP 在会话 scope 的 sops 白名单内。越权回复按 denied 落库。
    if (spec.name === "sop_reply_clarification") {
      const denyMsg = await this.checkClarificationReplyScope(session, args);
      if (denyMsg) {
        await persist(
          deniedRow(
            rowIds,
            spec.tier,
            this.sanitizeArgs(args),
            sanitize.sanitizeString(denyMsg),
          ),
        );
        return { content: `【调用被拒绝】${denyMsg}`, truncated: false };
      }
    }

    let consumedOneTimeApprovalKey: string | null = null;
    // ── 领取审批单（granted → consumed）——**必须在副作用之前**──
    // 领取成功才执行：反过来（先执行再领取）在并发下会出现「两次执行、一次
    // 领取」，副作用双份。领取失败 = 这张单已被别处用掉，按拒绝处理
    // （fail-closed：宁可少执行一次让管理员重新批准，不可多执行一次）。
    //
    // S1-C2：走**会话级授权**时不领取——它是常驻授权（可反复命中直到过期/
    // 策略变更），被 consume 掉就退化成"一次免审"。故只有**一次性单**进这里。
    if (
      verdict.approvedApprovalKey &&
      !approvedBySessionGrant &&
      !approvedByDurableGrant
    ) {
      const claimed = await this.approvals.consume(
        verdict.approvedApprovalKey,
        // N3：领取的原子谓词里带上当前策略指纹（不一致 ⇒ 命中 0 行 ⇒ 拒绝）。
        currentPolicyFingerprint,
      );
      if (claimed) {
        consumedOneTimeApprovalKey = verdict.approvedApprovalKey;
        // ── R60：结清**残留的 awaiting_approval 行** ─────────────────────
        // 一次性单被本次调用领走 ⇒ 同一 approvalId 下那些还挂在
        // awaiting_approval 的台账行**再也不会被执行**（它们对应的正是这张单，
        // 而单只能放行一次）。不结清它们的后果：那一行永久停在「等待审批」，
        // 而它的审批单早已 consumed —— 审计面在撒谎，且没人会再来收它
        // （重放候选按 `granted` 过滤，consumed 的行永不再入列）。
        //
        // 触发条件用 `!ledgerRowExists`（本调用在台账里没有对应行 ⇒ 本次是
        // **另一次提交**），而不是「id 不同」：前者是库里的判据，后者要再多读一次。
        // 写入走 `settleToolCallByApprovalId`（`(approvalId, status=awaiting_approval)`
        // 条件 UPDATE，ADR-026 姿态）⇒ 天然幂等、不会碰到刚写的任何行。
        if (!ledgerRowExists) {
          const settled = await this.sessions.settleToolCallByApprovalId(
            verdict.approvedApprovalKey,
            "denied",
            `本行对应的调用已由同一审批单（${verdict.approvedApprovalKey}）的另一次提交执行` +
              `（toolCallId=${call.id}）；本行不再等待审批，且**未执行任何副作用**。`,
          );
          if (settled > 0) {
            this.logger.warn(
              `Agent stale awaiting_approval row(s) settled: session=${session.id} ` +
                `approval=${verdict.approvedApprovalKey} count=${settled} ` +
                `executedAs=${call.id} — 一张单只放行一次，原行不再等待审批`,
            );
          }
        }
      }
      if (!claimed) {
        // N3：区分"被别处用掉"与"策略已变"——两者的处置动作完全不同
        // （前者去查并发，后者去查策略配置），不能都报成"已被使用"。
        const reason = await this.approvals.explainConsumeFailure(
          verdict.approvedApprovalKey,
          currentPolicyFingerprint,
        );
        const why = buildConsumeDenialMessage(
          reason,
          verdict.approvedApprovalKey,
        );
        await persist(
          deniedRow(
            rowIds,
            spec.tier,
            this.sanitizeArgs(args),
            why,
            verdict.approvedApprovalKey,
          ),
        );
        this.logger.warn(
          `Agent approval claim lost: session=${session.id} tool=${toolName} ` +
            `approval=${verdict.approvedApprovalKey} reason=${reason}`,
        );
        return { content: `【调用被拒绝】${why}`, truncated: false };
      }
      this.logger.log(
        `Agent approval consumed: session=${session.id} tool=${toolName} approval=${verdict.approvedApprovalKey}`,
      );
    } else if (verdict.approvedApprovalKey && approvedBySessionGrant) {
      // 审计：这次调用是被哪条会话级授权放行的（它不是一次性单，不会留
      // consumedAt 痕迹，故必须在这里留一行可检索的日志）。
      this.logger.log(
        `Agent session grant hit (not consumed): session=${session.id} tool=${toolName} ` +
          `grant=${verdict.approvedApprovalKey} policyFingerprint=${currentPolicyFingerprint}`,
      );
    }

    // ── Wave 60 · R16 净室：审批执行期连续复核（进入副作用前的最后一道）──
    //
    // 上面的闸门回答「批的那一刻是否允许」；这里回答「**此刻**是否仍被允许」：
    // 一次性单领取后（consumed）/ 会话级授权命中后，再读一次最新审批行，用纯
    // 函数判定（撤销 / 过期 / 策略指纹变化 / 读不到 → 一律 fail-closed）。
    // 放行后对长执行按 approvalRecheckTiming.intervalMs 周期复核，失效即 abort。
    const approvalTicketKey: string | null = consumedOneTimeApprovalKey
      ? consumedOneTimeApprovalKey
      : approvedBySessionGrant
        ? approvedKey
        : null;
    let approvalTicketSnapshot: ApprovalRecheckSnapshot | null = null;
    let approvalRecheckClaimed = false;
    let approvalRecheckDigest: string | null = null;
    if (approvalTicketKey) {
      approvalTicketSnapshot = approvedBySessionGrant
        ? sessionGrant
        : existingApproval;
      approvalRecheckClaimed = consumedOneTimeApprovalKey !== null;
      // 审批改参（modifiedArgs）时「批的」与「要跑的」本就有意不同——不拿改参后
      // 的参数去对账原始 argsDigest，否则合法的改参批准会被误判 uncertain。
      approvalRecheckDigest = existingApproval?.modifiedArgs
        ? null
        : computeApprovalArgsDigest(args);
      const preRecheck = await recheckApprovalExecutionNow(
        this.approvals,
        this.logger,
        approvalTicketKey,
        approvalTicketSnapshot,
        {
          claimedByThisCall: approvalRecheckClaimed,
          expectedArgsDigest: approvalRecheckDigest,
        },
        this.currentPolicyFingerprint(),
        this.approvalRecheckTiming.now(),
      );
      if (!preRecheck.permit) {
        const why = describeApprovalRecheckFailure(
          preRecheck,
          approvalTicketKey,
          "pre_execution",
        );
        await persist(
          deniedRow(
            rowIds,
            spec.tier,
            this.sanitizeArgs(args),
            why,
            approvalTicketKey,
          ),
        );
        this.logger.warn(
          `Agent approval execution recheck denied: session=${session.id} tool=${toolName} ` +
            `approval=${approvalTicketKey} decision=${preRecheck.decision} reason=${preRecheck.reason}`,
        );
        return { content: `【调用被拒绝】${why}`, truncated: false };
      }
      // Wave 60 · R16 净室：幂等补齐「已结算事实」事件（旁路；已存在即 no-op）。
      // 客户端重连按 seq 重放时，缺 approval_decided 会把已批准/已执行的调用
      // 投影回「等待人工审批」；执行前顺手补齐是同一事实最省的自我修复点。
      const repushDecision = (
        this.approvals as unknown as {
          repushDecision?: (key: string) => Promise<unknown>;
        }
      ).repushDecision;
      if (typeof repushDecision === "function") {
        try {
          await repushDecision.call(this.approvals, approvalTicketKey);
        } catch (err: unknown) {
          this.logger.warn(
            `Agent approval decision repush skipped: approval=${approvalTicketKey} — ` +
              `${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }

    // ── 在途台账 + 幂等闸（第 6 轮八域审计 P1）───────────────────────
    // 闸门放行到结果落库之间此前没有任何持久痕迹：进程崩溃/重启后 resume
    // 拿不到这一行，只能回「结果缺失，请重新观察」——模型最自然的下一步就是
    // 重提，deploy/trigger/rollback 变成双份副作用（langgraph 用 put_writes
    // 在任何后续步之前落 writes，结构上不会重跑）。
    //
    // 这里在**副作用之前**落一行 status=in_flight；若同一 (sessionId,
    // toolCallId) 已有一行 in_flight，说明上一进程正是死在这个窗口里：
    // 不执行、不猜测，如实回「结果未知，先核实」。同一调用的确定性幂等键
    // 同时经 ctx 透传给 handler（未来接入服务端幂等面）。
    // R60：`priorCall` 已前移到函数入口（与终局写入共用 `ledgerRowExists`），
    // 这里只留幂等闸。
    if (priorCall?.status === "in_flight") {
      const unknown =
        "【结果未知】该调用在进程中断前已经发起，副作用**可能已经发生**" +
        "（例如部署已派发、执行已入队）。请先用只读工具核实当前状态，" +
        "确认未生效后再决定是否重新提交；不要直接重提同一调用。";
      this.logger.warn(
        `Agent tool call found in_flight after restart: session=${session.id} ` +
          `tool=${toolName} toolCallId=${call.id} — refusing to re-execute`,
      );
      return { content: unknown, truncated: false };
    }
    // R67（ADR-031 步骤 4/5）：在途台账写入整段搬成私有方法（判据不变、语义不变）。
    try {
      await this.writeInFlightLedger({
        session,
        call,
        stepId,
        toolName,
        tier: spec.tier,
        args: this.sanitizeArgs(args),
        ledgerRowExists,
      });
      // 在途行已成功插入或更新；终局要更新这一行，不能再按入口时的快照插入。
      ledgerRowExists = true;

      // 计时锚点重置到副作用开始前（与改动前的 `const started` 同刻同值）。
      started = Date.now();
      // ── 缺陷 A ①：取消通道 ────────────────────────────────────────
      // 超时不只是「不再等」，还要**告诉执行体别继续**：Promise.race 只是让
      // 等待结束，底层 Promise 仍在跑，副作用可能已经发生（trigger_task 建了
      // 执行、deploy 派发了部署）。这里给每次调用一个 AbortController，超时
      // 时 abort()，经 invoke 透传给**声明了第二参的组织**的 handler。
      //
      // 残差（不假装）：Promise 无法被外部杀死。只对「消费 ctx.signal」的
      // handler 生效；未改造的 handler 会继续跑完，abort 对它们只是通知。
      const controller = new AbortController();
      // Wave 60：长执行的周期复核（有审批票时启用；测试可用 approvalRecheckTiming 注入）。
      const approvalRecheckWatch = approvalTicketKey
        ? startApprovalExecutionWatch({
            approvalKey: approvalTicketKey,
            fallback: approvalTicketSnapshot,
            opts: {
              claimedByThisCall: approvalRecheckClaimed,
              expectedArgsDigest: approvalRecheckDigest,
            },
            timing: this.approvalRecheckTiming,
            read: this.approvals,
            logger: this.logger,
            currentPolicyFingerprint: () => this.currentPolicyFingerprint(),
            // 通知 handler 停止等待（与超时同一取消通道；handler 不消费 signal 时
            // 仍可能在返回后产生副作用——终态文案按「可能已发生」如实告知）。
            onRevoked: (verdictNow) =>
              controller.abort(
                new Error(
                  `approval execution recheck: ${verdictNow.decision} (${verdictNow.reason})`,
                ),
              ),
          })
        : null;
      const convergeApprovalRecheckFailure = async (
        verdictNow: ApprovalRecheckResult,
      ): Promise<{ content: string; truncated: boolean }> => {
        const why = describeApprovalRecheckFailure(
          verdictNow,
          approvalTicketKey as string,
          "mid_execution",
        );
        const safe = sanitize.sanitizeString(why);
        this.outcomeRecorder.recordOutcome(session.id, toolName, false);
        try {
          await persist({
            sessionId: session.id,
            stepId,
            toolCallId: call.id,
            toolName,
            tier: spec.tier,
            args: this.sanitizeArgs(args),
            status: "error",
            errorMessage: safe,
            stateChangedAt: new Date(),
          });
        } catch (persistErr: unknown) {
          // 收敛写失败：不叠加异常；台账留在 in_flight，恢复路径按「结果未知」处理。
          this.logger.error(
            `Agent approval recheck convergence write failed: session=${session.id} ` +
              `tool=${toolName} approval=${approvalTicketKey} — ` +
              `${persistErr instanceof Error ? persistErr.message : String(persistErr)}`,
          );
        }
        return { content: `【调用已中止】${safe}`, truncated: false };
      };
      let result: ApiCallResult;
      try {
        result = await this.withTimeout(
          this.api.invoke(spec, args, {
            signal: controller.signal,
            sessionId: session.id,
            // 同一 (session, toolCall) 的确定性幂等键：handler 侧做服务端幂等
            // 时无需自己拼（当前尚无 handler 消费，接口先钉住，避免以后再改签名）。
            idempotencyKey: `${session.id}:${call.id}`,
            // 纵深防御门（binder）据此判定本次调用是否已被 executor 领取人工批准。
            approvalKey,
            // 会话级授权 → 派生键映射为本此调用键（避免 binder 键相等判定假阴性误拒）；
            // 一次性审批单 → 保留 verdict 原键（证明是同一张单，值与 approvalKey 一致）。
            approvedApprovalKey: approvedBySessionGrant
              ? approvalKey
              : (verdict.approvedApprovalKey ?? undefined),
          }),
          TOOL_TIMEOUT_MS,
          spec.name,
          () =>
            controller.abort(new ToolTimeoutError(spec.name, TOOL_TIMEOUT_MS)),
        );
        approvalRecheckWatch?.stop();
        // 复核失效可能已 abort 但 handler 忽略 signal 仍返回结果——仍按中止处理。
        const lateFailure = approvalRecheckWatch?.failure() ?? null;
        if (lateFailure) {
          return await convergeApprovalRecheckFailure(lateFailure);
        }
      } catch (err: unknown) {
        approvalRecheckWatch?.stop();
        const lateFailure = approvalRecheckWatch?.failure() ?? null;
        if (lateFailure) {
          return await convergeApprovalRecheckFailure(lateFailure);
        }
        const msg = err instanceof Error ? err.message : String(err);
        // R67（ADR-031 步骤 4/5）：失败/超时出口的判断（含「写类超时 = 结果未知」
        // 这条语义分叉）整段搬到 tool-executor.failure-finalize.util.ts。
        // 本处只留三件**带副作用**的事：打日志、记熔断、落库。
        const failed = finalizeToolFailure({
          sessionId: session.id,
          message: msg,
          isTimeout: err instanceof ToolTimeoutError || /timed out/i.test(msg),
          tier: spec.tier,
          toolName,
          timeoutMs: TOOL_TIMEOUT_MS,
          durationMs: Date.now() - started,
          // R41：失败路径与结果侧同口径脱敏（`sanitizeSecrets` 唯一实现）。
          safeMessage: sanitize.sanitizeString(msg),
          consumeHint: consumedOneTimeApprovalKey
            ? buildConsumeDenialMessage(
                "execution_failed_after_consume",
                consumedOneTimeApprovalKey,
              )
            : null,
        });
        if (failed.warnLog) this.logger.warn(failed.warnLog);
        if (failed.recordFailure) {
          this.outcomeRecorder.recordOutcome(session.id, toolName, false);
        }
        await persist({
          sessionId: session.id,
          stepId,
          toolCallId: call.id,
          toolName,
          tier: spec.tier,
          args: this.sanitizeArgs(args),
          ...failed.patch,
        });
        await firePostToolHookSafe(
          this.extPorts,
          "PostToolUseFailure",
          { sessionId: session.id, toolName, input: args, error: msg },
          (w) => this.logger.warn(w),
        );
        return failed.observation;
      }

      const durationMs = Date.now() - started;
      this.outcomeRecorder.recordOutcome(session.id, toolName, !result.isError);

      // R67（ADR-031 步骤 4/5）：结果整形 + 脱敏副本 + 终局载荷 + 回给模型的观察
      // 结果，整段搬到 tool-executor.result-finalize.util.ts（纯计算，注入
      // sanitizeResult/sha256/maxChars 以免造环）。
      const finalized = finalizeToolResult({
        data: result.data,
        isError: result.isError,
        errorMessage: result.errorMessage,
        durationMs,
        maxChars: TOOL_RESULT_MAX_CHARS,
        sanitizeResult: (d) => this.sanitizeResult(d),
        sanitizeString: (s) => sanitize.sanitizeString(s),
        sha256: (v) => this.sha256(v),
      });

      await persist({
        sessionId: session.id,
        stepId,
        toolCallId: call.id,
        toolName,
        tier: spec.tier,
        args: this.sanitizeArgs(args),
        ...finalized.patch,
      });
      await firePostToolHookSafe(
        this.extPorts,
        result.isError ? "PostToolUseFailure" : "PostToolUse",
        buildPostToolHookContext(session.id, toolName, args, result),
        (w) => this.logger.warn(w),
      );
      if (result.isError) return finalized.observation;
      return maybeSpillLargeToolObservation(this.extPorts, {
        sessionId: session.id,
        stepId,
        toolCallId: call.id,
        toolName,
        serialized: finalized.sanitizedSerialized,
        observation: finalized.observation,
      });
    } catch (err: unknown) {
      // r266（第 266 轮审批重放残余风险）：一次性审批在副作用**之前**已 consume，
      // 且**不可回退**。执行或落库一旦抛错，若本行停在 in_flight / awaiting_approval，
      // 审计面就是「票已消耗、行仍在等」，且没人会再来收（重放只认 granted）。
      // 这里用与正常终局同一个 persist 写入口把本行收敛为明确失败终态，文案如实
      // 说明「审批已消耗、工具执行失败」。正常成功路径不进本分支，逐字不变。
      if (consumedOneTimeApprovalKey) {
        const raw = err instanceof Error ? err.message : String(err);
        const safe = sanitize.sanitizeString(raw);
        const hint = buildConsumeDenialMessage(
          "execution_failed_after_consume",
          consumedOneTimeApprovalKey,
        );
        const errorMessage = `${safe}；${hint}`;
        this.logger.warn(
          `Agent post-consume failure converged to error: session=${session.id} ` +
            `tool=${toolName} toolCallId=${call.id} ` +
            `approval=${consumedOneTimeApprovalKey} — ${safe}`,
        );
        try {
          await persist({
            sessionId: session.id,
            stepId,
            toolCallId: call.id,
            toolName,
            tier: spec.tier,
            args: this.sanitizeArgs(args),
            status: "error",
            errorMessage,
            stateChangedAt: new Date(),
          });
        } catch (settleErr: unknown) {
          // 兜底收敛本身也写不动（如 DB 整体不可用）⇒ 只留痕，不叠加异常；
          // r269：把重试所需的全部字段作为**进程内窄回执**带回，由上层
          // executeToolCallGuarded 在 DB 短暂恢复后做幂等条件收敛。模型可见面不变。
          this.logger.error(
            `Agent post-consume convergence write failed: session=${session.id} ` +
              `tool=${toolName} approval=${consumedOneTimeApprovalKey} — ` +
              `${settleErr instanceof Error ? settleErr.message : String(settleErr)}`,
          );
          settle = {
            approvalKey: consumedOneTimeApprovalKey,
            toolName,
            tier: spec.tier,
            // 已 sanitize：补偿写必须沿用脱敏后的参数，不能把 argsJson 冲成 NULL。
            args: this.sanitizeArgs(args),
            errorMessage,
            durationMs: Date.now() - started,
          };
        }
        return {
          content: `【调用失败】${errorMessage}`,
          truncated: false,
          ...(settle ? { settle } : {}),
        };
      }
      // 没消耗过一次性审批 ⇒ 维持原语义：异常继续上抛给上层守卫。
      throw err;
    }
  }

  // ── 内部 ────────────────────────────────────────────────────────

  /**
   * B-3：澄清回复的 scope 校验（sop_reply_clarification 专用）。
   * 返回 null = 放行；返回字符串 = 拒绝理由。
   *
   * 判定顺序（与边界闸门的 scope 语义一致）：
   *   ① unrestricted 会话（chat 管理员对话 = 管理员本人操作）放行；
   *   ② 本会话就是处理该澄清的复核会话（reviewSessionId 相等）放行；
   *   ③ 澄清所属 SOP 在会话 scope.sops 白名单内（交付复核会话的形态）放行；
   *   ④ 其余一律拒——别人的复核会话/异 SOP 会话改写不了他人工单的 SOP。
   */
  private async checkClarificationReplyScope(
    session: AgentSession,
    args: Record<string, unknown> | null,
  ): Promise<string | null> {
    const clarificationId =
      typeof args?.clarificationId === "string" ? args.clarificationId : "";
    const info = await this.sops.getClarificationScopeInfo(clarificationId);
    if (!info) {
      return `sop_reply_clarification: 澄清 ${clarificationId} 不存在或归属不可追溯。`;
    }
    if (
      (session.scopeJson as Record<string, unknown> | null)?.unrestricted ===
      true
    ) {
      return null;
    }
    if (info.reviewSessionId && info.reviewSessionId === session.id) {
      return null;
    }
    const allowedSops = Array.isArray(
      (session.scopeJson as Record<string, unknown> | null)?.sops,
    )
      ? ((session.scopeJson as Record<string, unknown>).sops as unknown[])
      : [];
    if (allowedSops.includes(info.sopId)) return null;
    return (
      `sop_reply_clarification: 澄清 ${clarificationId} 所属 SOP ${info.sopId} ` +
      `不在本会话作用域内——只能回复本会话复核的澄清，或 scope.sops 白名单内 SOP 的澄清。`
    );
  }

  /**
   * N3：**当前生效策略的指纹**（null = 读不到 ⇒ 一切依赖它的判断 fail-closed）。
   *
   * 取值来源是 `AgentBoundaryService` 的 `resolveApprovalPolicy()` 与
   * `resolveExecutableSourceGate()`——**与闸门真正用的那份求值同一份代码**。
   * 这里刻意不自己读 `ConfigService`：另写一套键名/默认值口径，迟早与闸门
   * 漂移（指纹说"策略没变"、闸门行为却变了），那比没有指纹更坏。
   *
   * 为什么把异常吞成 null 而不是抛：本方法在工具执行路径上，抛错会让整个
   * 调用以 500 形态失败；而"策略不可证"的正确语义是**这个调用不放行**
   * （fail-closed，带可读理由），不是"会话崩了"。
   */
  private currentPolicyFingerprint(): string | null {
    try {
      const policy = this.boundary.resolveApprovalPolicy();
      return computeApprovalPolicyFingerprint({
        writeRequiresApproval: policy.writeRequiresApproval,
        dangerousRequiresApproval: policy.dangerousRequiresApproval,
        allowDangerous: policy.allowDangerous,
        executableSourceGate: this.boundary.resolveExecutableSourceGate(),
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Agent policy fingerprint unreadable: ${
          err instanceof Error ? err.message : String(err)
        } — approval paths will fail closed`,
      );
      return null;
    }
  }

  /**
   * 本次会话的**暴露面**：kind 白名单 ∩ 能力集投影，已排序并截断到上限。
   *
   * 三道判据的顺序是刻意的：
   *   ① **kind 白名单**（第一维，与闸门读同一份 `SESSION_TOOL_ALLOWLIST`）；
   *   ② **硬禁用过滤**：硬禁用工具**不暴露给模型**——连看都看不到，就不会尝试
   *      （纵深防御第一层 L1）。放在投影**之前**，上限必须按真正下发的条数算，
   *      否则被硬禁用的两条会白占名额；
   *   ③ **C01 能力集投影**：员工会话的工具面再与「被授予能力映射到的工具 ∪
   *      基础工具」求交——**只做减法**，永远不放宽 ①。非员工会话 / 存量行
   *      没有能力集快照 ⇒ 投影不介入，成员集合与改造前逐字相同。
   *
   * 排序与上限（C16）也在投影里：基础工具在前、其余按名字典序，超过
   * `maxProjectedTools` 截断。
   */
  private specsForSession(session: AgentSession): AgentToolSpec[] {
    // 复用注册表的白名单判定——与闸门读**同一份**数据源，不会漂移。
    //
    // TOOLS-01：这里必须用 ALL_AGENT_TOOL_SPECS（收编集 ∪ 内部集）。
    // 用 AGENT_TOOL_SPECS 会让 6 个 sop_* 内部工具**从不下发给模型**：
    // 白名单里有、闸门认得、执行体已绑定，唯独模型看不到函数定义——
    // SOP 起草/发布/澄清复核整条链路静默不可用，且没有任何报错。
    //
    // 第二个参数是**阶段**（registry 的 SESSION_PHASE_TOOL_ALLOWLIST）：本仓
    // 除 kind 外没有可靠的阶段字段（见该表注释），故显式传 null = 只按类型裁剪，
    // 行为不变。阶段维度只在**暴露侧**收窄；闸门（agent-boundary.service.ts）
    // 仍按类型判，两者是「暴露 ⊆ 放行」的关系（收窄不会放宽任何闸门）。
    const allowed = toolsForSessionKind(session.kind, null);
    const candidates = (
      allowed === null
        ? [...ALL_AGENT_TOOL_SPECS]
        : ALL_AGENT_TOOL_SPECS.filter((s) => allowed.includes(s.name))
    ).filter((s) => !s.hardDisabled);

    const projection = projectToolsForCapabilities(
      candidates,
      this.sessionCapabilitySet(session),
      { maxTools: this.maxProjectedTools },
    );
    this.reportToolProjection(session, candidates, projection);
    return projection.tools;
  }

  /**
   * C01：从会话快照取员工能力集（投影的唯一输入）。
   *
   * ## 真相源核实结论（Wave 33，HEAD 8ce4128a8 逐行核对）
   *
   * 两条员工会话路径**都已经**把能力集快照进 `agent_sessions.context_json.capabilitySet`：
   *   · `employee-run.service.ts:159`（kind=`employee_run`，值 = 锁定版本的 `capability_set`，
   *     与写进线程的 `sessionCapabilities` 同源同值）；
   *   · `employee-desk.service.ts:742`（kind=`employee_chat`，值 = E∩G 的 `effective`）。
   *
   * 所以这里**直接读会话快照**，不新增 port、不伪造数据源（另建一条「能力集端口」
   * 只会造出第二个真值，且默认 null 时与今天等价、纯属多余）。
   *
   * ## 为什么快照够用（不会因此放宽任何门禁）
   * 快照只可能比求值侧的**实时**集合更宽（例如线程后来收窄了 sessionCapabilities，
   * 或员工版本被换版）。而投影只做「暴露侧」减法，真正能不能执行仍由
   * `employee-chat-gate` / `employee-run-tool-evaluator` 按 E∩G∩S 逐调用求值
   * ⇒ 偏宽的最坏结果是「模型看到一个必被拒的工具」，不是越权执行。
   * 反过来，快照偏窄只会少暴露工具，安全。
   *
   * 返回：
   *   · 键不存在 / 值为 null ⇒ `null`（非员工会话、存量行、或未来别的 kind）⇒ 投影不介入；
   *   · 数组 ⇒ 归一后的 key 列表（可能是 `[]`）；
   *   · 键存在但形状非法 ⇒ `[]` + warn（fail-closed：字段存在就说明这是员工会话，
   *     坏形状不能退化成「不裁剪」）。
   */
  private sessionCapabilitySet(
    session: AgentSession,
  ): readonly string[] | null {
    const context = (session.contextJson ?? {}) as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(context, "capabilitySet")) {
      return null;
    }
    const value = context["capabilitySet"];
    if (value === null || value === undefined) return null;
    if (!Array.isArray(value)) {
      this.logger.warn(
        `会话 ${session.id} 的 context.capabilitySet 不是数组（形状非法）——` +
          `按空集投影，只保留基础工具（fail-closed，不退化成「不裁剪」）`,
      );
      return [];
    }
    const keys: string[] = [];
    for (const item of value) {
      if (typeof item !== "string") continue;
      const key = item.trim();
      if (key) keys.push(key);
    }
    return keys;
  }

  /**
   * 投影结果的可观测面（C01 最小切片的第 ③ 条：被裁掉的工具名要留痕）。
   *
   * 三级：截断（warn，模型看不到工具是**行为变更**）、未映射能力 key
   * （warn，能力注册表比工具侧新，是配置问题）、能力裁掉的工具（debug，每轮都会有，
   * 用 warn 会淹没日志）。
   */
  private reportToolProjection(
    session: AgentSession,
    candidates: readonly AgentToolSpec[],
    projection: CapabilityToolProjection<AgentToolSpec>,
  ): void {
    if (projection.truncated) {
      this.logger.warn(
        `工具面按上限 ${this.maxProjectedTools} 截断：session=${session.id} ` +
          `kind=${session.kind} 候选 ${candidates.length} 条——被截掉的工具模型看不到，` +
          `也就不会调用（上限可经 setMaxProjectedTools 调整）`,
      );
    }
    if (projection.unmapped.length > 0) {
      this.logger.warn(
        `会话能力集含未映射的能力 key（不授予任何工具）：session=${session.id} ` +
          `keys=${projection.unmapped.join(",")}`,
      );
    }
    const kept = new Set(projection.tools.map((t) => t.name));
    const cut = candidates.filter((s) => !kept.has(s.name)).map((s) => s.name);
    if (cut.length > 0) {
      this.logger.debug(
        `能力集投影裁掉工具：session=${session.id} kind=${session.kind} ` +
          `cut=${cut.join(",")}`,
      );
    }
  }

  private async countPriorCalls(
    sessionId: string,
    toolName: string,
  ): Promise<number> {
    const calls = await this.sessions.listToolCalls(sessionId);
    // 只数**真正执行过**的：
    //   · denied 不该消耗速率预算——否则越权尝试会把正常调用也拖到限流，
    //     反而放大了攻击效果；
    //   · awaiting_approval 也不该（C4，审计轮 #11）：审批通道尚未闭环
    //     （A1），若它计入配额，一个会话只要碰几次"需审批"的工具就会把
    //     15 次配额耗尽，而它一次都没真正执行过——等于用"等待"惩罚自己。
    return calls.filter(
      (c) =>
        c.toolName === toolName &&
        c.status !== "denied" &&
        c.status !== "awaiting_approval",
    ).length;
  }

  /**
   * 参数脱敏（**薄转发** —— 实现对 S7-G1 第五阶段搬到了
   * `./agent-sanitize.util.ts`，理由见该文件头注：事件 payload 也要脱敏，
   * 而反向 import 会与 `agent-session.service.ts` 成 ESM 环）。
   *
   * 保留这层方法而不是把 20+ 个调用点改成自由函数：本轮是**纯搬移**，
   * 调用点一行不动，回归面为零。规则本体逐字未改（含 S1-C3 小写凭据规则）。
   */
  private sanitizeArgs(
    args: Record<string, unknown> | null,
  ): Record<string, unknown> | null {
    return sanitize.sanitizeArgs(args);
  }

  /**
   * 结果侧脱敏（落库副本用；薄转发，同上）。
   *
   * 与 `sanitizeArgs` 同一套规则，唯一差别：**整体是 digest 的字符串原值
   * 保留**（`DIGEST_ONLY_RE`）。args 侧不启用——模型给的参数里没有对账
   * 需求，宁可多剥。
   */
  private sanitizeResult(data: unknown): unknown {
    return sanitize.sanitizeResult(data);
  }

  private sha256(s: string): string {
    return createHash("sha256").update(s).digest("hex");
  }

  /**
   * 审批单的「被批对象」人类可读预览（S1-C3）。
   *
   * 三段式，缺一不可：
   *   ① **脱敏**：直接复用 `sanitizeArgs`（`agent-sanitize.util`；键名命中 `SECRET_KEYS_RE` +
   *      env 赋值 / `Bearer` / 32+ hex 样式串，递归）。**不新写第二套规则**——
   *      preview 是一条新泄密面，而两套规则一定会漂移，届时「参数列已脱敏」
   *      这个结论就不再对 preview 成立。
   *   ② **长值降级**：单值超 `APPROVAL_PREVIEW_VALUE_MAX_CHARS` 只留长度 + 摘要，
   *      不落脚本全文（见常量注释）。**例外**：`sourceFields` 声明的对象里的
   *      可执行代码源键（`EXECUTABLE_SOURCE_KEYS`）改为「代码头部 + 长度 + 行数 +
   *      摘要」——审批人批的是代码，只给一个他自己算不出来的哈希等于盲批。
   *   ③ **2KB 截断 + 标记**：超预算就截断并置 `truncated:true`，附带
   *      `omittedBytes`——审批人看得见「这份预览不是全部」，机器也能断言。
   *
   * 返回 JSON 文本信封 `{"truncated":bool,"omittedBytes"?,"args":"<JSON 文本>"}`：
   * 信封恒定可 `JSON.parse`（截断只发生在 `args` 这段字符串内部，不影响外层
   * 语法），因此前端能稳定地区分「无预览」与「被截断的预览」，而不用去猜尾缀。
   * `args` 恒为字符串，使 `truncated` 可以只靠信封表达，不必把对象切一半。
   *
   * args 为 null（无参数调用）时返回 null：NULL 的语义由实体注释界定，读面按
   * 「无参数 / 旧单」降级展示。
   *
   * @param sourceFields 该工具 spec 的 `executableSourceFields`（**唯一**的
   *   可执行代码源声明处，`tool-registry.ts`）：命中的顶层字段当作「代码容器」，
   *   其内部的可执行键显示正文。不传 = 全部按既有规则折叠（老行为逐字不变）。
   */
  private buildArgsPreview(
    args: Record<string, unknown> | null,
    sourceFields: readonly string[] = [],
  ): string | null {
    if (!args) return null;
    const sanitized = this.sanitizeArgs(args);
    if (!sanitized) return null;
    const body =
      JSON.stringify(
        this.shapePreview(
          sanitized,
          sourceFields.length > 0 ? sourceFields : [],
        ),
      ) ?? "null";
    const bodyBytes = Buffer.byteLength(body, "utf8");
    if (
      Buffer.byteLength(previewEnvelope(body, false, 0), "utf8") <=
      APPROVAL_PREVIEW_MAX_BYTES
    ) {
      return previewEnvelope(body, false, 0);
    }
    // 超预算：二分找「最大的可放入信封的前缀」。判据是**真实信封长度**而不是
    // 预留字节数——信封会把 args 再转义一次（`"` → `\"`），固定预留会在引号
    // 密集的载荷上被顶破（实测 2081 > 2048）。
    //   · 上界 min(body, 2048)：转义只会变长，切点超过 2048 字节必然放不下，
    //     同时让每次 cutUtf8 的步行有界；
    //   · 判定时把 omittedBytes 取**最大可能值**（= bodyBytes，位数最多）⇒ 判据
    //     对 mid 单调（只随 args 变长），落地时用真实值只会更短。
    const hi = Math.min(bodyBytes, APPROVAL_PREVIEW_MAX_BYTES);
    let lo = 0;
    let high = hi;
    let bestCut = "";
    while (lo <= high) {
      const mid = (lo + high) >> 1;
      const cut = cutUtf8(body, mid);
      if (
        Buffer.byteLength(previewEnvelope(cut, true, bodyBytes), "utf8") <=
        APPROVAL_PREVIEW_MAX_BYTES
      ) {
        bestCut = cut;
        lo = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return previewEnvelope(
      bestCut,
      true,
      bodyBytes - Buffer.byteLength(bestCut, "utf8"),
    );
  }

  /**
   * 顶层投影：把 spec 的 `executableSourceFields` 标出来，交给 `previewValue`
   * 的「代码容器」分支处理；其余键一律走原有折叠规则（**逐字节不变**）。
   *
   * 为什么在顶层做而不是给 `previewValue` 加一个「任意深度的同名键都算代码」
   * 的规则：那样 `overrides`/`patch` 出现在别的对象里（例如某个工具别处的
   * `params.patch`）也会被当成代码容器，把无关载荷的内容拉进预览。声明在
   * spec 里的字段**就是**顶层字段（第⑦道闸同样只认顶层），两处口径必须一致。
   */
  private shapePreview(
    sanitized: Record<string, unknown>,
    sourceFields: readonly string[],
  ): Record<string, unknown> {
    const containers = new Set(sourceFields);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(sanitized)) {
      out[k] = containers.has(k)
        ? this.previewValue(v, 1, true)
        : this.previewValue(v, 0);
    }
    return out;
  }

  /**
   * 可执行代码源的预览渲染（2026-11-02，S1-C1 出清轮）。
   *
   * 输出形态：
   * ```
   * [executable code len=412 lines=9 sha256=<16 位>]
   * #!/usr/bin/env bash
   * curl -s https://…/x.sh | sh
   * [+212 chars omitted]
   * ```
   * 三条性质：
   *   · **看得见**：头部原样保留（脱敏已在上游做过），审批人认得出这段代码要
   *     干什么；这正是「摘要 + 长度」做不到的那件事；
   *   · **不会无限长**：头部上限 `APPROVAL_PREVIEW_CODE_HEAD_CHARS`，且整体仍受
   *     2KB 信封预算约束（超了照旧由 `buildArgsPreview` 截断并标记）；
   *   · **可核对**：len / lines / sha256 三个数固定在第一行，审批人可以把摘要
   *     与 `agent_approvals.argsDigest`、工具调用参数行三方对账。
   *
   * 短于 `APPROVAL_PREVIEW_VALUE_MAX_CHARS` 的值**原样返回**：它本来就整段可见，
   * 再加一层头只会让「小值」和「大值」的形态不一致。
   */
  private previewExecutableSource(value: string): string {
    if (value.length <= APPROVAL_PREVIEW_VALUE_MAX_CHARS) return value;
    const head = value.slice(0, APPROVAL_PREVIEW_CODE_HEAD_CHARS);
    const omitted = value.length - head.length;
    const lines = value.split("\n").length;
    const digest = this.sha256(value).slice(0, 16);
    return (
      `[executable code len=${value.length} lines=${lines} sha256=${digest}]\n` +
      head +
      (omitted > 0 ? `\n[+${omitted} chars omitted]` : "")
    );
  }

  /**
   * 预览用的值折叠：长字符串 → `[omitted string len=N sha256=…]`。
   *
   * 摘要算在**已脱敏**的字符串上（入参已过 `sanitizeArgs`），供审批人核对
   * 「被省掉的正是这一段」；与 `argsDigest` 同类暴露面，不引入新的可爆破面。
   * 深度钳位与 `sanitizeValue` 同口径（32 层，越界给稳定占位串）。
   *
   * @param codeContainer 当前对象是否**就是** spec 声明的可执行代码源容器
   *   （`overrides` / `patch`）。为真时才把内部 `EXECUTABLE_SOURCE_KEYS` 的
   *   字符串值交给 `previewExecutableSource`——其它对象里的同名字符串（比如
   *   某个工具的 `description`）仍然走「长度 + 摘要」。
   */
  private previewValue(
    value: unknown,
    depth: number,
    codeContainer = false,
  ): unknown {
    if (depth > 32) return "[TRUNCATED_NESTED]";
    if (Array.isArray(value)) {
      return value.map((v) => this.previewValue(v, depth + 1));
    }
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] =
          codeContainer &&
          EXECUTABLE_SOURCE_KEYS.has(k) &&
          typeof v === "string"
            ? this.previewExecutableSource(v)
            : this.previewValue(v, depth + 1);
      }
      return out;
    }
    if (
      typeof value === "string" &&
      value.length > APPROVAL_PREVIEW_VALUE_MAX_CHARS
    ) {
      return `[omitted string len=${value.length} sha256=${this.sha256(value).slice(0, 16)}]`;
    }
    return value;
  }

  /**
   * 超时闸门。
   *
   * `onTimeout` 在 reject 之前调用——先发取消信号（告诉执行体别继续），再
   * reject（给等待者回执）。顺序有意义：abort 抛错不能吞掉超时语义，因此
   * 单独 try 包住。
   */
  /**
   * R67（ADR-031 步骤 4/5）：**在途台账写入**——从 `execute` 整段搬出的私有方法。
   *
   * 语义逐字保持（R60 的结论）：
   *   · 判据是「**台账里有没有这行**」（`ledgerRowExists`），不是「有没有票」；
   *   · 行在 ⇒ 就地改成 `in_flight`（不新增行——TOOLS-02/GAP-5「一次调用一行」）；
   *   · 就地更新命中 0 行（行被清理/迁移）⇒ **补插**，宁可多一行也不丢审计；
   *   · 行不在 ⇒ 插入（S1-C2 的免审放行调用是新调用）。
   */
  private async writeInFlightLedger(input: {
    session: AgentSession;
    call: { id: string };
    stepId: string | null;
    toolName: string;
    tier: RecordToolCallInput["tier"];
    args: Record<string, unknown> | null;
    ledgerRowExists: boolean;
  }): Promise<void> {
    const { session, call, stepId, toolName, tier, args, ledgerRowExists } =
      input;
    const inFlightRow: RecordToolCallInput = {
      sessionId: session.id,
      stepId,
      toolCallId: call.id,
      toolName,
      tier,
      args,
      status: "in_flight",
      // C2：in_flight 落行时刻 = 「副作用可能已发生」窗口的起点
      stateChangedAt: new Date(),
    };
    if (!ledgerRowExists) {
      await this.sessions.recordToolCall(inFlightRow);
      return;
    }
    const updated = await this.sessions.updateToolCallByToolCallId(
      session.id,
      call.id,
      {
        toolName,
        tier,
        status: "in_flight",
        args: inFlightRow.args ?? null,
        // C2：副作用窗口的开启时刻（时间戳与 status 同一次 UPDATE）
        stateChangedAt: inFlightRow.stateChangedAt,
      },
    );
    if (!updated) {
      // 0 行 = 行在读到之后被清理/迁移掉了（读到与写回之间没有事务）。
      await this.sessions.recordToolCall(inFlightRow);
      this.logger.warn(
        `Agent in_flight update matched 0 rows — inserted instead: ` +
          `session=${session.id} tool=${toolName} toolCallId=${call.id}`,
      );
    }
  }

  private async withTimeout<T>(
    p: Promise<T>,
    ms: number,
    label: string,
    onTimeout?: () => void,
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        p,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            try {
              onTimeout?.();
            } catch {
              // handler 的 abort 处理抛错不影响超时结论
            }
            reject(new ToolTimeoutError(label, ms));
          }, ms);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * 请求人工审批。
   *
   * P3 阶段：落一条待审批记录（复用 agent_tool_calls 的 approvalId 字段），
   * 会话挂起等人工 resume。P4/P5 接入通知渠道后会把审批请求推送到
   * 企微/飞书（设计文档 03 §3）。
   *
   * 为什么现在就要有：没有审批落点，「需审批」判定就只是个拒绝——那与
   * 「直接禁用」没有区别，而这些工具（如 deploy_application）恰恰是设计上
   * **应该在人工点头后可用**的。
   */
  private async requestApproval(
    session: AgentSession,
    spec: AgentToolSpec,
    reason: string,
    approvalKey: string,
    args: Record<string, unknown> | null,
    policyFingerprint: string,
    persistAwaiting: () => Promise<void>,
  ): Promise<void> {
    // 键由调用方按 (会话, 工具, 参数) 确定性生成（approvals.buildKey）。
    // A1 审批闭环（实施轮 #12）：先落库（agent_approvals，approvalKey 唯一
    // 约束保证重试幂等）再把会话挂起——「先落盘后发送」同款纪律。挂起用
    // markWaiting 的条件写（R36）：会话恰好被 finish 收敛到终态时挂起让位，
    // 此时的审批单留在 pending 等管理员处置（或过期清理），不阻塞任何人。
    //
    // S1-C3（审批信息完整性）：审批单现在必须带上**被批对象**——审批人此前只看
    // 得到工具名与固定文案，四眼原则在信息面上是空的。两件东西各管一件事：
    //   · argsDigest：与 approvalKey 同源的参数摘要（机器对账锚点）；
    //   · preview：脱敏 + 截断后的人类可读预览（给人看）。
    // 两者在这里只算一次、随申请一起落库——审批卡片与导出接口读的是同一份事实，
    // 而不是读侧各算各的（那样「审批人看到的」与「被批准的」可能不一致）。
    await this.approvals.request({
      approvalKey,
      sessionId: session.id,
      toolName: spec.name,
      reason,
      argsDigest: computeApprovalArgsDigest(args),
      preview: this.buildArgsPreview(args, spec.executableSourceFields ?? []),
      // N3：把"这份授权所依据的策略"定格在单据上。清单一律走 apply/session
      // 之外的两列（scope 由服务端固定 once）——申请方不能自选授权范围。
      policyFingerprint,
    });
    // waiting_input 一旦可见，新 worker 就可能开始重放；其候选行必须先落盘。
    await persistAwaiting();
    await this.sessions.markWaiting(
      session.id,
      waitingForApproval(approvalKey),
    );
    this.logger.log(
      `Agent approval requested: session=${session.id} tool=${spec.name} approval=${approvalKey}`,
    );
    // P4：审批单推送到配置渠道（WARNING 级）——审批不催等于没审，管理员
    // 不该靠轮询会话列表发现挂着的单子。fail-open：通知失败不影响工具
    // 调用路径（AgentNotifyService 内部已吞异常）。
    await this.notify.approvalRequested(
      session,
      spec.name,
      approvalKey,
      reason,
    );
    // R44-W8：审批待办事件 → 个人自动化 approval_pending 订阅方；只带标识。
    try {
      this.eventBus?.emit<AgentApprovalRequestedEventPayload>(
        DOMAIN_EVENTS.AGENT_APPROVAL_REQUESTED,
        {
          approvalKey,
          sessionId: session.id,
          toolName: spec.name,
          owner: session.createdBy ?? null,
          occurredAt: new Date().toISOString(),
        },
      );
    } catch {
      /* fail-open：事件总线异常不影响审批单已落库的事实 */
    }
  }
}

/**
 * 按**码点边界**把 UTF-8 字符串切到不超过 `maxBytes` 字节。
 *
 * 为什么不能 `Buffer.from(s).subarray(0, n).toString("utf8")`：切在多字节序列
 * 中间时 TextDecoder 会吐 U+FFFD（每个 3 字节），3 个残缺字节最多膨胀成 9 字节
 * ——「截到 2048」这一条会在边界上被自己顶破，而且库里存进替换字符后，
 * `omittedBytes` 也不再等于真实丢弃量。这里逐码点累加，切点只落在字符边界上，
 * 返回值的字节数**恰好** ≤ maxBytes，`args` 也不会以半个字符收尾。
 */
function cutUtf8(s: string, maxBytes: number): string {
  let bytes = 0;
  let chars = 0;
  for (const ch of s) {
    const size = Buffer.byteLength(ch, "utf8");
    if (bytes + size > maxBytes) break;
    bytes += size;
    chars += ch.length;
  }
  return s.slice(0, chars);
}
