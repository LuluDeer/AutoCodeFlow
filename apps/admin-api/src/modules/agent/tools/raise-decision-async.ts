/**
 * 升级链·无人值守侧：`raise_decision_async` 工具（spec + 执行体）。
 *
 * ## 为什么要第二个「提请示」工具
 *
 * `raise_decision` 只对 `employee_chat` 放行（`tool-registry.ts` 的
 * `EMPLOYEE_CHAT_ONLY_TOOLS` 把它排除在通用只读集之外，正是为了不让它泄进
 * `ops_watch` / `incident` / `employee_run`）。但 `employee_run` 是**无人值守**
 * 会话——请示恰恰最常在那里出现（定时作业撞上口径冲突），而它拿不到工具，于是
 * 下属的请示只能靠人恰好看见。本工具就是那一侧的入口。
 *
 * ## 与 `raise_decision` 的差别（刻意的）
 *
 * 语义完全相同（只落 `proposed` + 追加一条 ask 展示 step + 审计，**不挂起回合**、
 * 不执行裁决），落库路径复用 `EmployeeDecisionService.raiseFromSession`——本文件
 * 不复制校验逻辑，避免两份口径漂移。差别只有两点：
 *
 *  1. **名字与描述**：`async` 显式告诉模型「拿不到回执」；
 *  2. **返回体带 `blocking: true` 与一段语义提示**：无人值守会话不会停下来等
 *     裁决，它会带着这个未决项继续往下走。所以返回值必须把「谁还没答、什么时候
 *     谁接管」讲清楚，让模型主动在后续输出里说明未决项，而不是当成「已解决」。
 *
 * ## 边界
 *
 * 本文件**不**改 `tool-registry.ts`、也不碰 DI：spec 由装配方决定挂进哪个白名单
 * （`employee_run`，不是 `employee_chat`），执行体由装配方绑定到
 * `EmployeeDecisionService.raiseFromSession`。
 */

import type { AgentToolSpec } from "./tool-registry";

/** 工具的稳定名字（白名单、门禁、投影三处都按它对齐）。 */
export const RAISE_DECISION_ASYNC_TOOL_NAME = "raise_decision_async";

/**
 * 返回体里的语义提示（**契约的一部分**：单测逐字钉住）。
 *
 * 为什么不是一句笼统的「已提交」：无人值守会话不会挂起等回执，模型容易把
 * 「工具返回成功」读成「冲突已解决」。提示必须同时说清三件事——现在是什么状态、
 * 谁还没答、超时后谁接管。
 */
export const RAISE_DECISION_ASYNC_BLOCKING_HINT =
  "已登记为 proposed 请示并通知了裁决方，但**没有拿到回执**：" +
  "本会话不会挂起等待，会继续往下执行。" +
  "该请示在无人值守期间由主脑/主管异步裁决；超过 SLA 仍无人处理时由升级链" +
  "接管（有主管则转给主管并落「待裁决」工作项，无主管则置 needs_human 交人工）。" +
  "请在你本轮的结论里显式列出这个未决项，不要当作已经解决的问题。";

/**
 * 工具规格。
 *
 * - `tier: "read"`：与 `raise_decision` 同口径——它是员工的**控制面升级通道**，
 *   只新建内部请示记录 + ask 展示消息，不触达业务对象、不外发、不改变既有对象，
 *   因此不该要求岗位 capability 授权（`resolveToolCapability` 对 read 返回
 *   not-required），也不挂逐工具审批；
 * - `effectBound: "call"`：效果在本次调用内收敛（不写出后续会被无门执行的产物）；
 * - `resourceKind: "none"`：不绑定 application / executor / task / project / sop
 *   任何既有资源，scope 交叉校验不适用；
 * - `freeTextFields`：question / options / evidence 是自然语言（会带换行、`$`、
 *   `|`、`;`），危险模式扫描对它们无差别套用会把正常请示判成攻击；
 * - 参数与 `raise_decision` 逐字一致：接线时模型看到的是同一个契约，只是换到了
 *   无人值守侧。
 */
export const RAISE_DECISION_ASYNC_TOOL_SPEC: AgentToolSpec = {
  name: RAISE_DECISION_ASYNC_TOOL_NAME,
  description:
    "Raise a fact/strategy conflict for asynchronous adjudication from an " +
    "unattended session. Creates a proposed decision with a 30-minute SLA and an " +
    "ask message, then returns immediately: the turn is NEVER suspended and no " +
    "choice is applied. The result carries blocking=true plus a pending-item hint " +
    "— state the open item in your answer instead of treating it as resolved.",
  parameters: {
    type: "object",
    properties: {
      kind: {
        type: "string",
        enum: ["fact", "strategy"],
        description: "fact = conflicting facts; strategy = conflicting advice",
      },
      subjectType: {
        type: "string",
        minLength: 1,
        maxLength: 32,
        description:
          "Business object type (customer | order | ticket | custom)",
      },
      subjectId: {
        type: "string",
        minLength: 1,
        maxLength: 128,
        description: "Business object id",
      },
      question: {
        type: "string",
        minLength: 1,
        maxLength: 4000,
        description: "The conflict question to decide",
      },
      options: {
        type: "array",
        minItems: 2,
        maxItems: 20,
        items: {
          type: "object",
          properties: {
            key: {
              type: "string",
              minLength: 1,
              maxLength: 128,
              description: "Stable option key (unique within this decision)",
            },
            label: {
              type: "string",
              description: "Human-readable option label",
            },
            impact: {
              type: "string",
              description: "Impact of choosing this option",
            },
          },
          required: ["key", "label", "impact"],
          additionalProperties: false,
        },
        description: "At least two options with unique keys",
      },
      evidence: {
        type: "array",
        items: { type: "string", description: "Evidence text" },
        description: "Optional evidence snippets",
      },
    },
    required: ["kind", "subjectType", "subjectId", "question", "options"],
    additionalProperties: false,
  },
  freeTextFields: ["question", "options", "evidence"],
  tier: "read",
  effectBound: "call",
  resourceKind: "none",
};

/** 执行体接受的参数形状（模型可控，全部由服务层重新校验）。 */
export interface RaiseDecisionAsyncArgs {
  kind?: unknown;
  subjectType?: unknown;
  subjectId?: unknown;
  question?: unknown;
  options?: unknown;
  evidence?: unknown;
}

/** per-call 上下文：会话 id 由执行器注入，模型不可控（不接受参数里的会话/员工）。 */
export interface RaiseDecisionAsyncContext {
  readonly sessionId?: string | null;
}
/**
 * 装配口：只注入一个落库函数，本文件不碰 DI。
 *
 * 形状刻意等于 `EmployeeDecisionService.raiseFromSession(args, sessionId)`——
 * 装配方直接传方法引用即可，同时单测可以给一个假函数而不必构造整个服务。
 */
export interface RaiseDecisionAsyncDeps {
  raiseFromSession(
    args: RaiseDecisionAsyncArgs,
    sessionId?: string,
  ): Promise<RaiseDecisionAsyncResult>;
}

/** 落库结果里本工具要读的字段（`EmployeeDecisionResponseDto` 的子集）。 */
export interface RaiseDecisionAsyncResult {
  id: string;
  status: string;
  kind: string;
  subjectType: string;
  subjectId: string;
  question: string;
  options: { key: string }[];
  slaAt: string | null;
}

/**
 * 执行体：校验会话 → 委派落库（`proposed` + ask 通知）→ 回一个「未决项」信封。
 *
 * 失败一律抛普通 `Error`（执行器翻成 `invalid_params` / `tool_error`），文案里带
 * 稳定原因：这类失败是**零写入**的（服务层先校验后落库），模型重试代价低，但
 * 不该被误读成「请示已登记」。
 */
export async function executeRaiseDecisionAsync(
  args: RaiseDecisionAsyncArgs | null | undefined,
  ctx: RaiseDecisionAsyncContext | null | undefined,
  deps: RaiseDecisionAsyncDeps,
): Promise<Record<string, unknown>> {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("raise_decision_async: 参数必须是 JSON object");
  }
  const sessionId =
    typeof ctx?.sessionId === "string" ? ctx.sessionId.trim() : "";
  if (!sessionId) {
    throw new Error(
      "raise_decision_async: 缺少服务端会话上下文（sessionId），未登记请示",
    );
  }

  const decision = await deps.raiseFromSession(args, sessionId);
  return {
    ok: true,
    // 无人值守会话不等回执：这个布尔是给模型的**指令**，不是给前端的展示字段。
    blocking: true,
    blockingHint: RAISE_DECISION_ASYNC_BLOCKING_HINT,
    decisionId: decision.id,
    status: decision.status,
    kind: decision.kind,
    subjectType: decision.subjectType,
    subjectId: decision.subjectId,
    question: decision.question,
    optionKeys: (decision.options ?? []).map((option) => option.key),
    slaAt: decision.slaAt ?? null,
    // 明确「谁还没答」：没有这一行，模型只能从 blocking 猜。
    awaiting: {
      status: "proposed",
      answeredBy: null,
      escalateAfter: decision.slaAt ?? null,
      onTimeout: "manager_takeover_or_human",
    },
  };
}
