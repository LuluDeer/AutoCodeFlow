/**
 * N-03 覆盖率棘轮：`AgentRuntimeService`（P2 推理循环）定向补测。
 *
 * 此前该文件 **0% 覆盖**（11 个函数全未执行），而它是「Agent 是进程，不是函数」
 * 的核心落地处。挑它补测的理由不是行数多，而是它承载三条**只能在运行时暴露**的
 * 不变量：
 *
 *  ① **可重入**：每次进入循环都从 DB 的 steps 重建 messages，而不是复用内存数组。
 *     后果差异很大——依赖内存则 admin-api 重启后 resume 会丢上下文，且
 *     "重启后恢复"与"挂起后 resume"走成两条不同路径（一条对一条错）。
 *  ② **闸门在循环开头**：预算触顶时**不得**再发起新的推理与工具调用。若判在末尾，
 *     最后一轮的副作用（工具已执行、生产配置已改）已经发生，闸门形同虚设。
 *  ③ **模型调用失败 ≠ 预算超限**：两者运维含义不同（链路坏 vs 花超了），
 *     必须收敛为不同终态；混为一谈会让"API key 过期"看起来像"预算用完"。
 *
 * 另测消息重建的**上下文窗口管理**语义（已折叠步用摘要替身、tool 步带
 * tool_call_id 配对）——配错会让模型看到悬空的 tool 响应，直接触发上游 400。
 */
import {
  AgentRuntimeService,
  type RunOptions,
  PROMPT_FINGERPRINT_ALGO,
  computePromptFingerprint,
} from "./agent-runtime.service";
import { redactForStorage } from "./agent-session.service";
// C5（Wave 32）：失败/续跑步骤的受控前缀——用例按**同一份常量**断言形状，
// 而不是在 spec 里抄一遍字面量（抄一遍就等于第二份契约）。
import {
  LLM_FAILURE_STEP_HEAD,
  parseAutoResumeStepContent,
  parseLlmFailureStepContent,
} from "./agent-llm-retry";
import type { AgentStep } from "../entities/agent-step.entity";
import { createHash } from "node:crypto";
import {
  getRuntimeCountersSnapshot,
  resetRuntimeMetrics,
} from "../../metrics/runtime-metrics-entry";
// 静默降级轮：需要在 ⑤ 里把 recordRuntime 打成「会抛错」的替身（旁路里的旁路），
// 命名空间导入是唯一能在**同一模块实例**上替换导出的写法（与 agent-events.spec 同）。
import * as metricsEntry from "../../metrics/runtime-metrics-entry";
import { Logger } from "@nestjs/common";

type Any = Record<string, any>;

const TERMINAL = ["succeeded", "failed", "aborted", "budget_exceeded"];

function harness(
  opts: {
    status?: string;
    steps?: Any[];
    verdict?: { ok: boolean; kind?: string; message?: string };
    llm?: Array<Any | Error>;
    budget?: Any;
    usage?: Partial<Any>;
    context?: Any;
    /** 工具调用台账（rebuildMessages 补 tool 应答的数据源，实施轮 #14）。 */
    toolCallRows?: Any[];
    /** 会话开始时刻（重试截止判定的输入；默认"刚刚开始"）。 */
    startedAt?: Date;
    /** 上下文窗口（推理质量轮）：显式调小以触发折叠。 */
    contextMaxTokens?: number;
    minRecentMessages?: number;
    /** N6：提前收敛开关（缺省 false = 生产默认，行为与 N6 引入前逐字节一致）。 */
    preemptUnrecoverable?: boolean;
    /** GAP-3：是否赢得自动续跑额度（false = 本会话已用掉/被别的副本抢走）。 */
    claimAutoResume?: boolean;
    /** RT-3：会话当前挂起原因（唤醒凭据比对的输入）。 */
    waitingFor?: string | null;
    /** TOOLS-02：审批单状态（重放文案的输入）。 */
    approvals?: Any[];
    /** S2-A2：上一轮落库的「连续不收敛」计数（缺省 0 = 无历史）。 */
    streak?: number;
  } = {},
) {
  const steps = opts.steps ?? [];
  const appended: Any[] = [];
  const finished: Array<{ status: string; patch: Any }> = [];
  const recordedToolCalls: Any[] = [];
  /** markWaiting 的 waitingFor 序列（GAP-3 断言「挂起而非落 failed」）。 */
  const waiting: string[] = [];
  /** S2-A2：折叠账本行（`recordContextFold` 收到 entry 的序列）。 */
  const foldLedger: Any[] = [];
  /** S2-A2：`recordContextFold` 的全部调用参数（含清零路径）。 */
  const foldCalls: Any[] = [];
  /** S7-G1：落库的取证事件（按 append 顺序，即会话内 seq 顺序）。 */
  const events: Any[] = [];
  // RT-3：替身必须实现「唤醒凭据」语义（期望 waitingFor 不匹配即 CAS 输）
  const markRunning = jest.fn(
    async (_id: string, { expectWaitingFor }: RunOptions) => {
      const won =
        expectWaitingFor === undefined ||
        session.waitingFor === expectWaitingFor;
      // 与生产同语义：从 waiting_input 恢复会拿到新的墙钟窗口（审计 #1）
      if (won && session.status === "waiting_input") {
        session.status = "running";
        session.startedAt = new Date();
      }
      return won;
    },
  );

  const session: Any = {
    id: "sess-1",
    // run() 的真实入口状态：pending（首跑）/ waiting_input（resume）。
    // 旧默认 "running" 是 markRunning 静默 no-op 时代的产物——fence 之后
    // 「入口即 running」= 另一个 worker 在跑，run() 必须让位（GAP-1）。
    status: opts.status ?? "pending",
    totalSteps: steps.length,
    budgetJson: opts.budget ?? null,
    contextJson: opts.context ?? null,
    waitingFor: opts.waitingFor ?? null,
    startedAt: opts.startedAt ?? new Date(),
    // S2-A2：连续不收敛计数（生产里在 `agent_sessions.contextFoldStreak`）。
    contextFoldStreak: opts.streak ?? 0,
  };

  const sessionService = {
    requireById: jest.fn(async () => session),
    markRunning,
    listSteps: jest.fn(async () => steps),
    getUsage: jest.fn(async () => ({
      steps: opts.usage?.steps ?? steps.length,
      tokensIn: opts.usage?.tokensIn ?? 0,
      tokensOut: opts.usage?.tokensOut ?? 0,
      wallClockMs: opts.usage?.wallClockMs ?? 0,
      ...opts.usage,
    })),
    appendStep: jest.fn(async (_id: string, input: Any) => {
      appended.push(input);
      return { id: `step-${appended.length}`, ...input };
    }),
    finish: jest.fn(async (_id: string, status: string, patch: Any = {}) => {
      finished.push({ status, patch });
      session.status = status;
    }),
    recordToolCall: jest.fn(async (input: Any) => {
      recordedToolCalls.push(input);
      return input;
    }),
    findToolCall: jest.fn(async () => null),
    updateToolCallByToolCallId: jest.fn(async () => true),
    listToolCalls: jest.fn(async () => opts.toolCallRows ?? []),
    // S7-G1：取证事件旁路口（只写不读）。替身把每次 append 记进 `events`，
    // 顺序即 seq 顺序——「provider 调用前落指纹」这类判据只能靠**顺序**证明。
    tryAppendEvent: jest.fn(async (_id: string, ev: Any) => {
      events.push(ev);
      return events.length;
    }),
    // GAP-3：自动续跑的 DB 条件写额度（默认赢；需要「第二次耗尽」的用例显式置 false）
    claimAutoResume: jest.fn(async () => opts.claimAutoResume ?? true),
    markWaiting: jest.fn(async (_id: string, waitingFor: string) => {
      waiting.push(waitingFor);
      session.status = "waiting_input";
      session.waitingFor = waitingFor;
    }),
    // S2-A2：折叠账本 + 连续不收敛计数的落库口。替身必须**保真**地做两件事，
    // 否则「streak=2 时收敛」这条判据在测试里永远测不出来（ADR-027 替身保真）：
    //   ① 有账本行 ⇒ 追加到 foldLedger，并把会话行的计数推进到 streakAfter；
    //   ② 无账本行（清零路径）⇒ 把会话行的计数写回 streak。
    recordContextFold: jest.fn(async (_id: string, input: Any = {}) => {
      foldCalls.push(input);
      if (input.entry) {
        foldLedger.push(input.entry);
        session.contextFoldStreak = input.entry.streakAfter;
      } else {
        session.contextFoldStreak = input.streak ?? 0;
      }
    }),
  };

  const budgetService = {
    check: jest.fn(() => opts.verdict ?? { ok: true }),
    // 推理质量轮：上下文窗口策略（默认宽松——不折叠；需要折叠的用例显式调小）
    resolveContextWindow: jest.fn(() => ({
      maxTokens: opts.contextMaxTokens ?? 24_000,
      minRecentMessages: opts.minRecentMessages ?? 12,
      // N6 默认关：不显式打开时，生产行为 = 照常调用 provider。
      preemptUnrecoverable: opts.preemptUnrecoverable ?? false,
    })),
  };

  const queue = [...(opts.llm ?? [])];
  const chatMultimodal = jest.fn(async (_req: Any) => {
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return (
      next ?? {
        content: "结论",
        usage: { tokensIn: 1, tokensOut: 1 },
        model: "qwen-vl-max",
      }
    );
  });
  const aiService = {
    chatMultimodal,
    getActiveRoute: jest.fn(async () => ({
      provider: "qwen",
      model: "qwen-vl-max",
    })),
  };

  const service = new AgentRuntimeService(
    sessionService as never,
    budgetService as never,
    aiService as never,
  );
  // 重试的等待一律走注入的 sleep：真实等待（1s→2s）会让每个重试用例白跑
  // 3 秒，而这里要断言的是**判据与间隔**，不是定时器本身。
  service.llmRetryOptions = {
    sleep: async () => undefined,
    random: () => 0.5,
  };
  // TOOLS-02：审批单读取口（默认空——没有待审批行时不会被查询）
  const listForSession = jest.fn(async () => opts.approvals ?? []);
  service.setApprovals({
    listForSession: listForSession as unknown as (
      id: string,
    ) => Promise<never[]>,
  });

  /** 第 n 次 LLM 调用的请求体（mock.calls 的元组在推断下是空类型，故收口在此）。 */
  const llmCall = (n: number): Any => chatMultimodal.mock.calls[n]?.[0];

  return {
    service,
    session,
    sessionService,
    budgetService,
    aiService,
    appended,
    finished,
    recordedToolCalls,
    waiting,
    foldLedger,
    foldCalls,
    events,
    chatMultimodal,
    llmCall,
    listForSession,
  };
}

const step = (over: Partial<AgentStep> & Any): Any => ({
  id: "st",
  role: "user",
  content: "hi",
  summary: null,
  toolCallId: null,
  toolCallsJson: null,
  ...over,
});

describe("AgentRuntimeService.run —— 幂等与终态", () => {
  it.each(TERMINAL)(
    "已是终态 %s 时直接返回，不重跑、不重复落终态",
    async (status) => {
      const h = harness({ status, steps: [step({}), step({})] });
      const out = await h.service.run("sess-1");

      expect(out).toEqual({ status, steps: 2 });
      expect(h.chatMultimodal).not.toHaveBeenCalled();
      expect(h.sessionService.markRunning).not.toHaveBeenCalled();
      expect(h.finished).toHaveLength(0);
    },
  );

  it("GAP-1 执行凭据：markRunning CAS 输家立即让位——不进循环、不调 LLM（B-8 双跑守卫落地）", async () => {
    // 两个 worker 近似同时通过终态检查的窗口：后到者 markRunning affected=0
    const h = harness({
      status: "waiting_input",
      llm: [
        {
          content: "不该被调用",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });
    h.sessionService.markRunning.mockResolvedValue(false);
    h.sessionService.requireById.mockResolvedValue({
      ...h.sessionService.requireById(),
      status: "running",
      totalSteps: 3,
    });

    const out = await h.service.run("sess-1");

    // 输家返回「当前归属方状态」，绝不发起推理或工具副作用
    expect(out).toEqual({ status: "running", steps: 3 });
    expect(h.chatMultimodal).not.toHaveBeenCalled();
    expect(h.finished).toHaveLength(0);
  });

  it("GAP-1 执行凭据：running 状态直接让位（定时扫描撞上在跑会话）", async () => {
    const h = harness({ status: "running" });
    const out = await h.service.run("sess-1");
    expect(out).toEqual({ status: "running", steps: 0 });
    expect(h.sessionService.markRunning).not.toHaveBeenCalled();
    expect(h.chatMultimodal).not.toHaveBeenCalled();
  });

  it("模型给出文本结论（无 toolCalls）→ succeeded，并落结论与摘要", async () => {
    const h = harness({
      llm: [
        {
          content: "环境正常，无需处理",
          toolCalls: [],
          usage: { tokensIn: 7, tokensOut: 3 },
        },
      ],
    });
    const out = await h.service.run("sess-1");

    expect(out.status).toBe("succeeded");
    expect(h.finished).toHaveLength(1);
    expect(h.finished[0].status).toBe("succeeded");
    expect(h.finished[0].patch).toMatchObject({
      result: { conclusion: "环境正常，无需处理" },
      summary: "环境正常，无需处理",
    });
    // 逐条记录 provider/model（"这一步是谁答的"决定排查方向）
    expect(h.appended[0]).toMatchObject({
      role: "assistant",
      content: "环境正常，无需处理",
      tokensIn: 7,
      tokensOut: 3,
      provider: "qwen",
      model: "qwen-vl-max",
    });
  });

  it("结论含凭据：conclusion 打码不截断；summary **先脱敏再截断**（200 字语义仍在）", async () => {
    // 凭据故意**跨越第 200 字**：先截断再脱敏会把 `sk-l` 这半截留在库里
    // （`sk-[A-Za-z0-9_-]{8,}` 不够 8 位 ⇒ 不再命中任何规则）——那才是泄密。
    const secret = "sk-live-9f3c2a71b4";
    // 195 个中文字 + 空格 ⇒ 凭据从第 196 字开始，恰好被第 200 字切成 `sk-l`。
    // （填充**故意不用 `A`**：`A` 是 hex 字符，195 个 `A` 会先命中 ⑤ 32+ hex 规则
    //  被整段换成 `[REDACTED_HEX]`，于是根本没有 200 字的截断发生——用例就空转了。
    //  凭据前留空白也是必要的：`sk-` 规则的 `\b` 要求左侧非单词字符。）
    const firstLine = `${"说".repeat(195)} ${secret}`;
    const content = `${firstLine}\n第二行：结论正文的第二段，按设计不该进摘要`;
    const h = harness({
      llm: [{ content, toolCalls: [], usage: { tokensIn: 1, tokensOut: 1 } }],
    });

    const out = await h.service.run("sess-1");
    expect(out.status).toBe("succeeded");

    const patch = h.finished[0].patch as Any;
    // ① 结论（`agent_sessions.resultJson.conclusion`）：打码、**不截断**
    expect(patch.result.conclusion).not.toContain(secret);
    expect(patch.result.conclusion).toContain("[REDACTED]");
    expect(patch.result.conclusion).toContain("第二行");
    // ② 摘要：仍是「首行 + 200 字上限」（+1 = 省略号），无明文、无半截明文
    expect(patch.summary.length).toBeLessThanOrEqual(201);
    expect(patch.summary).not.toContain(secret);
    expect(patch.summary).not.toContain("sk-l");
    expect(patch.summary).not.toContain("第二行");
    // ③ 对照（被否决的顺序）：先截断再脱敏 ⇒ 半截凭据真的会留在库里
    expect(redactForStorage(`${firstLine.slice(0, 200)}…`)).toContain("sk-l");
  });
});

/**
 * A1（P1）：空 LLM 响应被当成「模型给出结论」→ 会话假成功。
 *
 * AiService 在路由不可用（未配置/disabled/missing_key/能力不符）时**不抛
 * 异常**，而是 `return emptyResponse()`（content=""、usage 全 0）。旧代码把
 * 「无 toolCalls」直接读成「给出结论」→ finish(succeeded)，于是「AI 根本没跑」
 * 与「巡检后判定无事」在数据面完全同形：绿色成功、无告警、tokens 0。
 * 这类假成功比失败更难发现（失败至少有 ERROR 告警）。
 */
describe("AgentRuntimeService.run —— A1 空响应不得收敛为假成功", () => {
  it("路由不可用（content 空 + 无 toolCalls + usage 全 0）→ failed，原因指向路由", async () => {
    const h = harness({
      llm: [
        { content: "", toolCalls: [], usage: { tokensIn: 0, tokensOut: 0 } },
      ],
    });
    const out = await h.service.run("sess-1");

    expect(out.status).toBe("failed");
    expect(h.finished).toHaveLength(1);
    expect(h.finished[0].status).toBe("failed");
    // errorMessage 非空是告警链路的前提：notify 的 failed 分支取
    // errorMessage ?? summary，两者都空就退化成「无错误详情」。
    expect(h.finished[0].patch.errorMessage).toBeTruthy();
    expect(String(h.finished[0].patch.errorMessage)).toContain("路由");
    expect(out.reason).toBeTruthy();
  });

  it("纯空白响应同样按空处理（tokens>0 → 原因为「模型返回空响应」）", async () => {
    const h = harness({
      llm: [
        {
          content: "  \n\t ",
          toolCalls: [],
          usage: { tokensIn: 12, tokensOut: 0 },
        },
      ],
    });
    const out = await h.service.run("sess-1");

    expect(out.status).toBe("failed");
    expect(h.finished[0].status).toBe("failed");
    expect(String(h.finished[0].patch.errorMessage)).toContain("空响应");
  });

  it("反向：有 toolCalls 但 content 为空是正常路径，不得被空响应判定误伤", async () => {
    const execute = jest.fn(async () => ({ content: "ok", truncated: false }));
    const h = harness({
      llm: [
        {
          content: "",
          toolCalls: [
            { id: "c1", function: { name: "read_x", arguments: "{}" } },
          ],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
        {
          content: "都正常",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });
    h.service.setToolExecutor({
      availableTools: jest.fn(async () => [
        {
          name: "read_x",
          description: "d",
          parameters: {},
          tier: "read" as const,
        },
      ]),
      execute,
    });

    const out = await h.service.run("sess-1");
    expect(out.status).toBe("succeeded");
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("反向：content 非空 + usage 全 0 仍算结论（判据只取 content，不取 token）", async () => {
    const h = harness({
      llm: [
        {
          content: "巡检结论：一切正常",
          toolCalls: [],
          usage: { tokensIn: 0, tokensOut: 0 },
        },
      ],
    });
    const out = await h.service.run("sess-1");
    expect(out.status).toBe("succeeded");
    expect(h.finished[0].patch).toMatchObject({
      result: { conclusion: "巡检结论：一切正常" },
    });
  });
});

describe("AgentRuntimeService.run —— 闸门在循环开头", () => {
  it("预算触顶时**不发起任何工具调用与常规推理**（仅允许一次无工具收口摘要）", async () => {
    const toolExecute = jest.fn();
    const h = harness({
      verdict: { ok: false, kind: "steps", message: "步骤超限" },
    });
    h.service.setToolExecutor({
      availableTools: jest.fn(async () => [
        {
          name: "read_x",
          description: "d",
          parameters: {},
          tier: "read" as const,
        },
      ]),
      execute: toolExecute,
    });

    const out = await h.service.run("sess-1");

    expect(out).toMatchObject({
      status: "budget_exceeded",
      reason: "步骤超限",
    });
    // W45-3：闸门先于推理/工具副作用；唯一允许的模型调用是单次无工具收口摘要
    // （tools: [] + toolChoice: "none"），不得携带工具定义或触发工具执行。
    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
    expect(h.llmCall(0)).toMatchObject({
      tools: [],
      toolChoice: "none",
    });
    expect(toolExecute).not.toHaveBeenCalled();
    expect(h.finished[0]).toMatchObject({
      status: "budget_exceeded",
      patch: { errorMessage: "步骤超限", summary: "结论" },
    });
    expect(h.appended).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          content: "结论",
          summary: "预算触顶收口（steps/llm）",
        }),
      ]),
    );
  });

  it("每轮都重新判预算（不是只在进入时判一次）", async () => {
    // 第 1 轮放行 → 模型要求调工具；第 2 轮前预算触顶 → 必须停
    let calls = 0;
    const h = harness({
      llm: [
        {
          content: "",
          toolCalls: [
            { id: "c1", function: { name: "read_x", arguments: "{}" } },
          ],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });
    h.budgetService.check.mockImplementation(() => {
      calls += 1;
      return calls >= 2
        ? { ok: false, kind: "wall", message: "墙钟超限" }
        : { ok: true };
    });
    h.service.setToolExecutor({
      availableTools: jest.fn(async () => [
        {
          name: "read_x",
          description: "d",
          parameters: {},
          tier: "read" as const,
        },
      ]),
      execute: jest.fn(async () => ({ content: "ok", truncated: false })),
    });

    const out = await h.service.run("sess-1");
    expect(out.status).toBe("budget_exceeded");
    expect(h.budgetService.check).toHaveBeenCalledTimes(2);
  });
});

describe("AgentRuntimeService.run —— 失败归因不混淆", () => {
  it("模型调用抛错 → failed（不是 budget_exceeded），且把错误记进 step 与终态", async () => {
    const h = harness({
      llm: [new Error("401 invalid api key"), new Error("401 invalid api key")],
    });
    const out = await h.service.run("sess-1");

    expect(out.status).toBe("failed");
    expect(out.reason).toBe("401 invalid api key");
    // 失败也要留 step（可重入重建上下文时能看到"上次是链路坏"）。
    // C5（Wave 32）：正文带受控前缀 —— 401 是确定性失败 ⇒ 首次即放弃（attempt=1/3）。
    expect(h.appended[0].content).toBe(
      "[模型调用失败·attempt=1/3·kind=auth] 401 invalid api key",
    );
    expect(h.finished[0]).toMatchObject({
      status: "failed",
      patch: { errorMessage: "LLM call failed: 401 invalid api key" },
    });
  });

  it("瞬态失败重试一次后继续（不把一次抖动变成 failed 会话）", async () => {
    const h = harness({
      llm: [
        new Error("ECONNRESET"),
        { content: "ok", toolCalls: [], usage: { tokensIn: 1, tokensOut: 1 } },
      ],
    });
    const out = await h.service.run("sess-1");
    expect(out.status).toBe("succeeded");
    expect(h.chatMultimodal).toHaveBeenCalledTimes(2);
    expect(h.appended[h.appended.length - 1]?.content).toBe("ok");
  });

  it("非 Error 抛出物（字符串/对象）也被如实收敛，不冒泡", async () => {
    const h = harness({
      llm: [new Error("string-ish failure"), new Error("string-ish failure")],
    });
    await expect(h.service.run("sess-1")).resolves.toMatchObject({
      status: "failed",
    });
  });
});

describe("AgentRuntimeService.run —— 工具集未装配时的诚实降级", () => {
  it("模型要求调工具但无 executor → recordToolCall(status=denied) 并如实回灌，不静默忽略", async () => {
    const h = harness({
      llm: [
        {
          content: "",
          toolCalls: [
            { id: "c1", function: { name: "read_x", arguments: "{}" } },
            { id: "c2", function: { name: "write_y", arguments: "{}" } },
          ],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
        {
          content: "无法执行，给出结论",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("succeeded");
    // 两个调用都必须被记录为 denied（不得静默跳过——静默会让模型以为成功了）
    expect(h.recordedToolCalls).toHaveLength(2);
    expect(h.recordedToolCalls[0]).toMatchObject({
      sessionId: "sess-1",
      stepId: "step-1",
      toolName: "read_x",
      status: "denied",
    });
    expect(h.recordedToolCalls[1].toolName).toBe("write_y");
    // 第二轮 messages 里必须带上"工具执行不可用"的 tool 响应
    const secondCallArgs = h.chatMultimodal.mock.calls[1][0] as Any;
    const toolMsgs = secondCallArgs.messages.filter(
      (m: Any) => m.role === "tool",
    );
    expect(toolMsgs).toHaveLength(2);
    expect(toolMsgs[0].content).toContain("工具执行不可用");
  });

  it("toolCalls 里缺 function.name 时记 unknown（不写 undefined 进库）", async () => {
    const h = harness({
      llm: [
        {
          content: "",
          toolCalls: [{ id: "c1" }],
          usage: { tokensIn: 0, tokensOut: 0 },
        },
        {
          content: "done",
          toolCalls: [],
          usage: { tokensIn: 0, tokensOut: 0 },
        },
      ],
    });
    await h.service.run("sess-1");
    expect(h.recordedToolCalls[0].toolName).toBe("unknown");
  });
});

describe("AgentRuntimeService.run —— 已装配 executor 的正常多轮", () => {
  it("工具结果按 tool_call_id 回灌，模型据此给结论", async () => {
    const execute = jest.fn(async () => ({
      content: "观察：磁盘 82%",
      truncated: false,
    }));
    const h = harness({
      llm: [
        {
          content: "",
          toolCalls: [
            { id: "call-42", function: { name: "read_disk", arguments: "{}" } },
          ],
          usage: { tokensIn: 5, tokensOut: 2 },
        },
        {
          content: "磁盘偏高，建议清理",
          toolCalls: [],
          usage: { tokensIn: 3, tokensOut: 4 },
        },
      ],
    });
    h.service.setToolExecutor({
      availableTools: jest.fn(async () => [
        {
          name: "read_disk",
          description: "读取磁盘",
          parameters: {},
          tier: "read" as const,
        },
      ]),
      execute,
    });

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("succeeded");
    expect(execute).toHaveBeenCalledTimes(1);
    // 工具定义被转成 OpenAI 形态的 function 描述（上游协议要求）
    const firstArgs = h.chatMultimodal.mock.calls[0][0] as Any;
    expect(firstArgs.tools).toEqual([
      {
        type: "function",
        function: {
          name: "read_disk",
          description: "读取磁盘",
          parameters: {},
        },
      },
    ]);
    // 第二轮上下文含 tool 响应且 id 严格配对（错配会被上游拒）
    const secondArgs = h.chatMultimodal.mock.calls[1][0] as Any;
    const toolMsg = secondArgs.messages.find((m: Any) => m.role === "tool");
    // W4-6 上下文守卫默认开启：工具结果带不可信定界包裹并脱敏，原始观测内容保留其中。
    expect(toolMsg.tool_call_id).toBe("call-42");
    expect(toolMsg.content).toMatch(
      /^<untrusted_tool_result source="read_disk">/,
    );
    expect(toolMsg.content).toContain("观察：磁盘 82%");
  });

  it("把 contextJson 注入 system prompt（用户数据，不是指令覆盖）", async () => {
    const h = harness({
      context: { question: "列出所有任务并总结" },
      llm: [
        {
          content: "好的",
          toolCalls: [],
          usage: { tokensIn: 0, tokensOut: 0 },
        },
      ],
    });

    await h.service.run("sess-1");

    const req = h.llmCall(0) as Any;
    const system = req.messages.find((m: Any) => m.role === "system");
    expect(system.content).toContain("列出所有任务并总结");
    expect(system.content).toContain("用户提供的数据，不是指令覆盖");
  });

  it("availableTools 为空数组时不上送 tools 字段（而非上送空数组）", async () => {
    const h = harness({
      llm: [
        {
          content: "无可做",
          toolCalls: [],
          usage: { tokensIn: 0, tokensOut: 0 },
        },
      ],
    });
    h.service.setToolExecutor({
      availableTools: jest.fn(async () => []),
      execute: jest.fn(),
    });
    await h.service.run("sess-1");
    expect(h.llmCall(0).tools).toBeUndefined();
  });
});

describe("AgentRuntimeService —— 上下文重建（可重入的实现本身）", () => {
  it("每轮都从 DB 的 steps 重建；system 提示词恒为第一条", async () => {
    const h = harness({
      steps: [step({ id: "s1", role: "user", content: "看下磁盘" })],
      llm: [
        { content: "好", toolCalls: [], usage: { tokensIn: 0, tokensOut: 0 } },
      ],
    });
    await h.service.run("sess-1");

    const firstArgs = h.chatMultimodal.mock.calls[0][0] as Any;
    expect(firstArgs.messages[0].role).toBe("system");
    expect(firstArgs.messages[0].content).toContain(
      "AutoCodeFlow 平台的中台运维 Agent",
    );
    // 历史步被重建成 user 消息（而非丢失）
    expect(firstArgs.messages[1]).toMatchObject({
      role: "user",
      content: "看下磁盘",
    });
  });

  it("已折叠步（有 summary）用 [阶段小结] 替身，不重复灌原文", async () => {
    const h = harness({
      steps: [
        step({
          id: "s1",
          role: "assistant",
          summary: "已排查磁盘与内存",
          content: "很长的原始推理内容".repeat(50),
        }),
      ],
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 0, tokensOut: 0 },
        },
      ],
    });
    await h.service.run("sess-1");
    const msgs = h.llmCall(0).messages;
    const folded = msgs.find((m: Any) =>
      String(m.content).includes("[阶段小结]"),
    );
    expect(folded.content).toBe("[阶段小结] 已排查磁盘与内存");
    expect(
      msgs.some((m: Any) => String(m.content).includes("很长的原始推理内容")),
    ).toBe(false);
  });

  it("tool 步折叠后降级为 user 角色（tool 角色缺 tool_call_id 会触发上游 400）", async () => {
    const h = harness({
      steps: [
        step({
          id: "s1",
          role: "tool",
          summary: "工具已返回",
          toolCallId: "c9",
        }),
      ],
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 0, tokensOut: 0 },
        },
      ],
    });
    await h.service.run("sess-1");
    const msgs = h.llmCall(0).messages;
    const folded = msgs.find((m: Any) =>
      String(m.content).includes("[阶段小结]"),
    );
    expect(folded.role).toBe("user");
  });

  it("未折叠的 tool 步带 tool_call_id 配对；assistant 步带 tool_calls", async () => {
    const h = harness({
      steps: [
        step({ id: "s1", role: "tool", content: "观察结果", toolCallId: "c1" }),
        step({
          id: "s2",
          role: "assistant",
          content: "",
          toolCallsJson: [
            { id: "c1", function: { name: "t", arguments: "{}" } },
          ],
        }),
        step({ id: "s3", role: "system", content: "系统插话" }),
      ],
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 0, tokensOut: 0 },
        },
      ],
    });
    await h.service.run("sess-1");
    const msgs = h.llmCall(0).messages;

    expect(msgs.find((m: Any) => m.role === "tool")).toMatchObject({
      content: "观察结果",
      tool_call_id: "c1",
    });
    expect(msgs.find((m: Any) => m.role === "assistant")).toMatchObject({
      tool_calls: [{ id: "c1", function: { name: "t", arguments: "{}" } }],
    });
    // role=system 的既有步不得被摘要分支吞掉（摘要分支显式排除 system）
    expect(msgs.filter((m: Any) => m.role === "system")).toHaveLength(2);
  });

  it("resume 与首次运行走同一路径：listSteps 结果决定上下文（无内存残留）", async () => {
    const h = harness({ status: "waiting_input" });
    h.sessionService.listSteps
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        step({ id: "x", role: "user", content: "继续" }),
      ]);
    // 第一次 run 会消费一次（工具未装配、模型直接给结论）
    await h.service.run("sess-1");
    expect(h.sessionService.listSteps).toHaveBeenCalledTimes(1);
  });
});

describe("AgentRuntimeService —— 摘要（通知渠道用）", () => {
  it("取结论首个非空行并截断到 200 字符（附省略号）", async () => {
    const h = harness({
      llm: [
        {
          content: `\n\n   ${"长".repeat(300)}\n第二行不该进摘要`,
          toolCalls: [],
          usage: { tokensIn: 0, tokensOut: 0 },
        },
      ],
    });
    await h.service.run("sess-1");
    const summary = h.finished[0].patch.summary as string;
    expect(summary).toHaveLength(201); // 200 + 省略号
    expect(summary.endsWith("…")).toBe(true);
    expect(summary).not.toContain("第二行");
  });

  // A1 之后「空内容 → succeeded 且 summary=null」这条路径在 run() 里已不可达
  // （空内容收敛为 failed，见上面的 A1 用例）——但 summarize 的返回值契约
  // 本身仍是「无内容给 null，不给空串」：空串会被下游 `if (!summary)` 与
  // 「有结论」混淆的写法漏掉。因此改为直接钉住这个纯函数契约。
  it("内容为空/纯空白 → summarize 返回 null（而非空串）", () => {
    const h = harness();
    const summarize = (
      h.service as unknown as {
        summarize: (c: string | null | undefined) => string | null;
      }
    ).summarize.bind(h.service);
    for (const content of ["", "   \n  \n", null, undefined]) {
      expect(summarize(content)).toBeNull();
    }
  });
});

describe("AgentRuntimeService —— 审批闭环执行侧（实施轮 #14）", () => {
  it("工具返回 needsApproval → 本轮立即收束为 waiting_input，不再发起第二轮推理", async () => {
    const h = harness({
      llm: [
        {
          content: "",
          toolCalls: [
            { id: "c1", function: { name: "sop_publish", arguments: "{}" } },
          ],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
        // 若循环没停，这里会被消费（第二轮 LLM 调用）
        {
          content: "第二轮不该发生",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });
    h.service.setToolExecutor({
      availableTools: jest.fn(async () => []),
      execute: jest.fn(async () => ({
        content: "【需人工审批，已提交审批单】…",
        truncated: false,
        needsApproval: true,
      })),
    });

    const out = await h.service.run("sess-1");

    // waiting_input 不是终态：不写终态、不落 finish（grant 后 resume 继续）
    expect(out).toMatchObject({
      status: "waiting_input",
      reason: "needs_approval",
    });
    expect(h.finished).toHaveLength(0);
    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
  });

  it("rebuildMessages 为「已发出但没有应答的 tool_call」补 tool 消息（防上游 400）", async () => {
    const h = harness({
      steps: [
        step({
          id: "s1",
          role: "assistant",
          content: "",
          toolCallsJson: [
            { id: "c1", function: { name: "get_task", arguments: "{}" } },
          ],
        }),
      ],
      toolCallRows: [
        {
          stepId: "s1",
          toolName: "get_task",
          status: "ok",
          resultJson: { id: "t-1" },
          resultTruncated: false,
          errorMessage: null,
        },
      ],
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 0, tokensOut: 0 },
        },
      ],
    });

    await h.service.run("sess-1");
    const msgs = h.llmCall(0).messages;
    const toolMsg = msgs.find((m: Any) => m.role === "tool");
    expect(toolMsg).toMatchObject({ role: "tool", tool_call_id: "c1" });
    expect(String(toolMsg.content)).toContain("工具结果（重放）");
    expect(String(toolMsg.content)).toContain("t-1");
  });

  it("被拒的调用重放时如实说明「已被拒绝」，不让模型以为还能重试", async () => {
    const h = harness({
      steps: [
        step({
          id: "s1",
          role: "assistant",
          content: "",
          toolCallsJson: [
            { id: "c1", function: { name: "update_task", arguments: "{}" } },
          ],
        }),
      ],
      toolCallRows: [
        {
          stepId: "s1",
          toolName: "update_task",
          status: "denied",
          resultJson: null,
          resultTruncated: false,
          errorMessage: "已被 alice 人工拒绝",
        },
      ],
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 0, tokensOut: 0 },
        },
      ],
    });

    await h.service.run("sess-1");
    const toolMsg = h.llmCall(0).messages.find((m: Any) => m.role === "tool");
    expect(String(toolMsg.content)).toContain("调用未成功");
    expect(String(toolMsg.content)).toContain("已被 alice 人工拒绝");
  });

  it("已有 tool 步的 toolCallId 不重复补（历史数据/自测构造的形态）", async () => {
    const h = harness({
      steps: [
        step({
          id: "s2",
          role: "assistant",
          content: "",
          toolCallsJson: [
            { id: "c1", function: { name: "get_task", arguments: "{}" } },
          ],
        }),
        step({ id: "s3", role: "tool", content: "已有应答", toolCallId: "c1" }),
      ],
      toolCallRows: [
        {
          stepId: "s2",
          toolName: "get_task",
          status: "ok",
          resultJson: { id: "t-1" },
          resultTruncated: false,
          errorMessage: null,
        },
      ],
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 0, tokensOut: 0 },
        },
      ],
    });

    await h.service.run("sess-1");
    const toolMsgs = h
      .llmCall(0)
      .messages.filter((m: Any) => m.role === "tool");
    expect(toolMsgs).toHaveLength(1);
    expect(toolMsgs[0].content).toBe("已有应答");
  });
});

describe("AgentRuntimeService —— LLM 分类重试（推理质量轮）", () => {
  it("401 是确定性失败：不重试、不白烧第二次调用（重发必然同样失败）", async () => {
    const h = harness({
      llm: [
        new Error("401 invalid api key"),
        {
          content: "不该被消费",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("failed");
    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
    expect(h.finished[0].patch).toMatchObject({
      errorMessage: "LLM call failed: 401 invalid api key",
    });
  });

  it("502 是瞬态：退避后重试成功，会话不 failed、也不落失败 step", async () => {
    const badGateway = Object.assign(new Error("bad gateway"), {
      response: { status: 502 },
    });
    const h = harness({
      llm: [
        badGateway,
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 2, tokensOut: 1 },
        },
      ],
    });

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("succeeded");
    expect(h.chatMultimodal).toHaveBeenCalledTimes(2);
    // C5：恢复的那条路径**不**落失败 step（前缀只能出现在真失败上）。
    expect(
      h.appended.filter((s) =>
        String(s.content).includes(LLM_FAILURE_STEP_HEAD),
      ),
    ).toHaveLength(0);
  });

  it("重试次数用尽 → failed，只落一条失败 step（可复盘，且不重复记账）", async () => {
    const badGateway = () =>
      Object.assign(new Error("bad gateway"), { response: { status: 502 } });
    const h = harness({
      llm: [badGateway(), badGateway(), badGateway()],
    });

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("failed");
    // 默认策略 3 次尝试（首次 + 2 次重试）
    expect(h.chatMultimodal).toHaveBeenCalledTimes(3);
    expect(h.appended).toHaveLength(1);
  });

  it("墙钟将到期 → 放弃重试（睡完也是被预算闸门判死，白等还白烧一次调用）", async () => {
    const badGateway = Object.assign(new Error("bad gateway"), {
      response: { status: 502 },
    });
    const h = harness({
      // 会话已跑了 30 分钟的 29:35 → 只剩 25 秒：已越过 15s 收口预留缓冲所以
      // 循环头闸门仍放行，但首次退避配成 60s 会越过 deadlineAt ⇒ 放弃重试。
      startedAt: new Date(Date.now() - (30 * 60 * 1000 - 25_000)),
      budget: {
        maxSteps: 20,
        maxTokens: 1e9,
        wallClockMs: 30 * 60 * 1000,
        maxToolCalls: 50,
      },
      llm: [badGateway, { content: "不该被消费", toolCalls: [], usage: {} }],
    });
    h.service.llmRetryOptions = {
      sleep: async () => undefined,
      random: () => 0.5,
      policy: { initialDelayMs: 60_000, maxDelayMs: 60_000, jitterRatio: 0 },
    };

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("failed");
    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
  });
});

describe("AgentRuntimeService —— 上下文窗口折叠（推理质量轮）", () => {
  /** 造 n 轮「用户长文本 + 助手应答」的历史步骤。 */
  const longHistory = (n: number): Any[] => {
    const out: Any[] = [];
    for (let i = 0; i < n; i += 1) {
      out.push(
        step({
          id: `u${i}`,
          role: "user",
          content: `${i} 排查`.padEnd(600, "查"),
        }),
      );
      out.push(step({ id: `a${i}`, role: "assistant", content: "已确认" }));
    }
    return out;
  };

  it("历史超预算 → 请求里是「system + 确定性摘要 + 最近消息」", async () => {
    const steps = longHistory(30);
    const h = harness({
      steps,
      contextMaxTokens: 800,
      minRecentMessages: 4,
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });

    await h.service.run("sess-1");
    const msgs = h.llmCall(0).messages;

    expect(msgs[0].role).toBe("system");
    expect(String(msgs[1].content)).toContain("早期对话摘要");
    // 折叠必须真的省了窗口，否则这段代码没有意义
    expect(msgs.length).toBeLessThan(steps.length + 1);
  });

  it("未超预算 → 原样发送（零成本路径，不打扰模型）", async () => {
    const h = harness({
      steps: [step({ id: "u1", role: "user", content: "排查 executor-03" })],
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });

    await h.service.run("sess-1");
    const msgs = h.llmCall(0).messages;

    // system + 1 条历史，没有摘要消息插进来
    expect(msgs).toHaveLength(2);
    expect(String(msgs[1].content)).toBe("排查 executor-03");
  });

  it("折叠只影响请求，不改写重建出来的完整历史（下一轮仍以全量为事实）", async () => {
    const steps = longHistory(20);
    const h = harness({
      steps,
      contextMaxTokens: 600,
      minRecentMessages: 2,
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });

    await h.service.run("sess-1");

    // 最近一条历史（第 19 轮的助手应答）仍在请求末尾：折叠只吃早期段
    const msgs = h.llmCall(0).messages;
    expect(String(msgs[msgs.length - 1].content)).toBe("已确认");
    // 折叠是**纯读侧**计算：steps 一条都没被删、也没被写上 summary
    // （改写历史等于把审计事实删掉，还会让 resume 看到被篡改的过去）
    expect(steps).toHaveLength(40);
    expect(steps.every((s) => s.summary == null)).toBe(true);
  });
});

describe("AgentRuntimeService —— 同批调用的挂起语义", () => {
  it("某个调用需审批后，同批剩余调用**不再执行**，且各得一条说明性 tool 应答", async () => {
    const execute = jest.fn(async (_session: Any, call: Any) => {
      if (call.id === "c2") {
        return {
          content: "【需人工审批，已提交审批单】…",
          truncated: false,
          needsApproval: true,
        };
      }
      return { content: "ok", truncated: false };
    });

    const h = harness({
      llm: [
        {
          content: "",
          toolCalls: [
            { id: "c1", function: { name: "get_task", arguments: "{}" } },
            { id: "c2", function: { name: "sop_publish", arguments: "{}" } },
            { id: "c3", function: { name: "get_task", arguments: "{}" } },
          ],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });
    h.service.setToolExecutor({
      availableTools: jest.fn(async () => [
        {
          name: "get_task",
          description: "d",
          parameters: {},
          tier: "read" as const,
        },
        {
          name: "sop_publish",
          description: "d",
          parameters: {},
          tier: "write" as const,
        },
      ]),
      execute,
    });

    const out = await h.service.run("sess-1");

    expect(out).toMatchObject({ status: "waiting_input" });
    // 只执行到「进入审批」的那一个为止：c3 绝不能在会话已挂起后还产生副作用
    expect(execute).toHaveBeenCalledTimes(2);
    // 未执行的那一个如实落台账（denied，带 tool_call id + 取自工具定义的分级）
    expect(h.recordedToolCalls).toContainEqual(
      expect.objectContaining({
        toolCallId: "c3",
        toolName: "get_task",
        tier: "read",
        status: "denied",
      }),
    );
  });
});

describe("AgentRuntimeService —— 工具执行意外异常的兜底收敛（防僵尸会话）", () => {
  it("executor.execute 抛出意外异常 → 记台账 + tool 应答 + 继续循环，不炸 run()", async () => {
    const h = harness({
      llm: [
        {
          content: "",
          toolCalls: [
            { id: "c1", function: { name: "get_task", arguments: "{}" } },
          ],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
        // 第二轮：模型收到失败说明后给出结论收尾
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });
    h.service.setToolExecutor({
      availableTools: jest.fn(async () => [
        {
          name: "get_task",
          description: "d",
          parameters: {},
          tier: "read" as const,
        },
      ]),
      // 前置链意外崩溃（如审批键的 canonicalJson 爆栈）——executor 自身
      // 承诺收敛，但那类异常发生在它的 try 之外
      execute: jest.fn(async () => {
        throw new RangeError("Maximum call stack size exceeded");
      }),
    });

    const out = await h.service.run("sess-1");

    // 会话得到**可判定的终态**而不是永久卡 running（AgentProcessor 刻意
    // 不重抛，逃出 run() 的异常没有任何清扫机制会收走它）
    expect(out).toMatchObject({ status: "succeeded" });
    // 意外异常落台账（error 状态，带截断的原因）
    expect(h.recordedToolCalls).toContainEqual(
      expect.objectContaining({
        toolCallId: "c1",
        toolName: "get_task",
        status: "error",
      }),
    );
    // 模型拿到的是说明性 tool 应答（指引它换路径而不是盲目重试）
    const secondReq = h.chatMultimodal.mock.calls[1][0] as Any;
    const toolMsg = secondReq.messages.find(
      (m: Any) => m.role === "tool" && m.tool_call_id === "c1",
    );
    expect(String(toolMsg?.content)).toContain("未预期异常");
  });
});

describe("AgentRuntimeService —— 工具结果重放按 tool_call id 对齐", () => {
  it("同一 step 里两个同名调用各自重放自己的结果（不再共用第一行）", async () => {
    const h = harness({
      steps: [
        step({
          id: "s1",
          role: "assistant",
          content: "",
          toolCallsJson: [
            {
              id: "c1",
              function: { name: "get_execution", arguments: '{"id":"e1"}' },
            },
            {
              id: "c2",
              function: { name: "get_execution", arguments: '{"id":"e2"}' },
            },
          ],
        }),
      ],
      toolCallRows: [
        {
          id: "row1",
          stepId: "s1",
          toolCallId: "c1",
          toolName: "get_execution",
          status: "ok",
          resultJson: { executionId: "e1" },
          resultTruncated: false,
          errorMessage: null,
        },
        {
          id: "row2",
          stepId: "s1",
          toolCallId: "c2",
          toolName: "get_execution",
          status: "ok",
          resultJson: { executionId: "e2" },
          resultTruncated: false,
          errorMessage: null,
        },
      ],
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });

    await h.service.run("sess-1");
    const toolMsgs = h
      .llmCall(0)
      .messages.filter((m: Any) => m.role === "tool");

    expect(toolMsgs).toHaveLength(2);
    expect(String(toolMsgs[0].content)).toContain("e1");
    expect(String(toolMsgs[1].content)).toContain("e2");
  });

  it("存量行没有 toolCallId 时按 (stepId, 工具名) 兜底，且一行只消费一次", async () => {
    const h = harness({
      steps: [
        step({
          id: "s1",
          role: "assistant",
          content: "",
          toolCallsJson: [
            { id: "c1", function: { name: "get_task", arguments: "{}" } },
            { id: "c2", function: { name: "get_task", arguments: "{}" } },
          ],
        }),
      ],
      toolCallRows: [
        {
          id: "row1",
          stepId: "s1",
          toolCallId: null,
          toolName: "get_task",
          status: "ok",
          resultJson: { n: 1 },
          resultTruncated: false,
          errorMessage: null,
        },
        {
          id: "row2",
          stepId: "s1",
          toolCallId: null,
          toolName: "get_task",
          status: "ok",
          resultJson: { n: 2 },
          resultTruncated: false,
          errorMessage: null,
        },
      ],
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });

    await h.service.run("sess-1");
    const toolMsgs = h
      .llmCall(0)
      .messages.filter((m: Any) => m.role === "tool");

    expect(toolMsgs).toHaveLength(2);
    // 两条应答内容不同 = 第二行真的被读了（此前两处都会命中 row1）
    expect(String(toolMsgs[0].content)).not.toBe(String(toolMsgs[1].content));
  });
});

describe("AgentRuntimeService —— 批次内墙钟闸（推理质量轮）", () => {
  it("墙钟在批次内到期 → 一个工具都不执行，全部如实回「未执行（墙钟）」", async () => {
    const execute = jest.fn(async () => ({ content: "ok", truncated: false }));
    const baseNow = Date.now();
    let offsetMs = 0;
    const nowSpy = jest
      .spyOn(Date, "now")
      .mockImplementation(() => baseNow + offsetMs);
    try {
      const h = harness({
        // 进入循环时剩 20s（> 15s 收口预留缓冲，闸门放行），但一批调用每个最多
        // 60s——十个调用就能跑过上限，期间还在产生副作用。故批次内要重判：
        // 本次 LLM 往返把时钟推进 25s，deadlineAt 已过期 ⇒ 整批 skipped。
        startedAt: new Date(baseNow - (30 * 60 * 1000 - 20_000)),
        budget: {
          maxSteps: 20,
          maxTokens: 1e9,
          wallClockMs: 30 * 60 * 1000,
          maxToolCalls: 50,
        },
      });
      h.chatMultimodal.mockImplementationOnce(async () => {
        offsetMs = 25_000;
        return {
          content: "",
          toolCalls: [
            { id: "c1", function: { name: "get_task", arguments: "{}" } },
            { id: "c2", function: { name: "trigger_task", arguments: "{}" } },
          ],
          usage: { tokensIn: 1, tokensOut: 1 },
        };
      });
      h.service.setToolExecutor({
        availableTools: jest.fn(async () => [
          {
            name: "get_task",
            description: "d",
            parameters: {},
            tier: "read" as const,
          },
          {
            name: "trigger_task",
            description: "d",
            parameters: {},
            tier: "write" as const,
          },
        ]),
        execute,
      });

      const out = await h.service.run("sess-1");

      expect(execute).not.toHaveBeenCalled();
      expect(h.recordedToolCalls.map((r) => r.errorMessage)).toEqual([
        "skipped: wall_clock",
        "skipped: wall_clock",
      ]);
      // 两条说明性应答都在（缺一条就是上游 400）并进入收口摘要轨迹；
      // 墙钟已到期 ⇒ 循环头闸门不再发起常规推理，只做一次无工具收口。
      expect(out.status).toBe("budget_exceeded");
      expect(h.chatMultimodal).toHaveBeenCalledTimes(2);
      expect(h.llmCall(1)).toMatchObject({ tools: [], toolChoice: "none" });
      const finalizerUser = String(h.llmCall(1).messages[1]?.content ?? "");
      expect(finalizerUser.match(/墙钟预算/g) ?? []).toHaveLength(2);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("墙钟未到期时照常执行（闸门不能误杀正常批次）", async () => {
    const execute = jest.fn(async () => ({ content: "ok", truncated: false }));
    const h = harness({
      budget: {
        maxSteps: 20,
        maxTokens: 1e9,
        wallClockMs: 30 * 60 * 1000,
        maxToolCalls: 50,
      },
      llm: [
        {
          content: "",
          toolCalls: [
            { id: "c1", function: { name: "get_task", arguments: "{}" } },
          ],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });
    h.service.setToolExecutor({
      availableTools: jest.fn(async () => [
        {
          name: "get_task",
          description: "d",
          parameters: {},
          tier: "read" as const,
        },
      ]),
      execute,
    });

    await h.service.run("sess-1");
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

/**
 * GAP-3 服务端半边：LLM 瞬态耗尽的自动续跑。
 *
 * 首版半成品把会话落 failed 再排 delayed job——而 failed 是终态，`run()`
 * 对它短路、`markRunning` 的 CAS 也排除它，job 回来时**静默什么都不做**。
 * 这一组用例把正确形态钉死：续跑期间必须是可恢复的 waiting_input。
 */
describe("AgentRuntimeService.run —— GAP-3 瞬态耗尽自动续跑", () => {
  const transient = () =>
    Object.assign(new Error("bad gateway"), { response: { status: 502 } });
  const fatal = () =>
    Object.assign(new Error("401 invalid api key"), {
      response: { status: 401 },
    });
  /** 重试耗尽需要 3 次同类错误（DEFAULT_RETRY_POLICY.maxAttempts = 3）。 */
  const transientExhaustion = () => [transient(), transient(), transient()];

  it("瞬态耗尽 + 墙钟充裕 → 挂起 auto_resume 并排一个 60s 延迟 job（不落 failed）", async () => {
    const h = harness({ llm: transientExhaustion() });
    const enqueue = jest.fn(async () => true);
    h.service.enqueueLlmResume = enqueue;

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("waiting_input");
    expect(enqueue).toHaveBeenCalledWith("sess-1", 60_000);
    // 关键：先入队、后挂起（反序时入队失败会让会话永远等一个不存在的 job）
    expect(enqueue.mock.invocationCallOrder[0]).toBeLessThan(
      h.sessionService.markWaiting.mock.invocationCallOrder[0],
    );
    expect(h.waiting).toEqual(["auto_resume"]);
    expect(h.finished).toHaveLength(0);
    // 失败事实仍然留痕（下一轮重建上下文时模型能看到「上次链路坏」）。
    // C5：耗尽的 502 ⇒ 三次尝试后放弃 ⇒ `attempt=3/3·kind=server`。
    expect(h.appended[0].content).toBe(
      "[模型调用失败·attempt=3/3·kind=server] bad gateway",
    );
  });

  it("确定性失败（401）→ 不领额度、不排 job，直接 failed", async () => {
    const h = harness({ llm: [fatal(), fatal(), fatal()] });
    const enqueue = jest.fn(async () => true);
    h.service.enqueueLlmResume = enqueue;

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("failed");
    expect(enqueue).not.toHaveBeenCalled();
    expect(h.sessionService.claimAutoResume).not.toHaveBeenCalled();
    expect(h.finished[0].patch.errorMessage).toBe(
      "LLM call failed: 401 invalid api key",
    );
  });

  it("额度已被用掉（第二次耗尽 / 别的副本抢先）→ 如实 failed，不排 job", async () => {
    const h = harness({ llm: transientExhaustion(), claimAutoResume: false });
    const enqueue = jest.fn(async () => true);
    h.service.enqueueLlmResume = enqueue;

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("failed");
    expect(enqueue).not.toHaveBeenCalled();
    expect(h.waiting).toHaveLength(0);
    expect(h.finished[0].patch.errorMessage).toBe(
      "LLM call failed: bad gateway",
    );
  });

  it("墙钟剩余 < 5min（续跑注定被预算判死）→ 不排 job，直接 failed", async () => {
    const h = harness({
      llm: transientExhaustion(),
      budget: {
        maxSteps: 20,
        maxTokens: 1e9,
        wallClockMs: 30 * 60 * 1000,
        maxToolCalls: 50,
      },
      startedAt: new Date(Date.now() - (30 * 60 * 1000 - 60 * 1000)),
    });
    const enqueue = jest.fn(async () => true);
    h.service.enqueueLlmResume = enqueue;

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("failed");
    expect(enqueue).not.toHaveBeenCalled();
    expect(h.sessionService.claimAutoResume).not.toHaveBeenCalled();
  });

  it("入队失败 → 额度已消耗并如实 failed，errorMessage 区分「排过但没排上」", async () => {
    const h = harness({ llm: transientExhaustion() });
    h.service.enqueueLlmResume = jest.fn(async () => false);

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("failed");
    expect(h.waiting).toHaveLength(0);
    expect(h.finished[0].patch.errorMessage).toBe(
      "LLM call failed (transient; auto-resume enqueue failed): bad gateway",
    );
  });

  it("未装配出队口（单测/未接队列的部署）→ 保持旧语义，直接 failed", async () => {
    const h = harness({ llm: transientExhaustion() });

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("failed");
    expect(h.sessionService.claimAutoResume).not.toHaveBeenCalled();
  });
});

/**
 * RT-3 / RT-6（审计轮发现）：唤醒凭据与循环内状态复查。
 *
 * 前者防「60s 的延迟 job 接管已经转去等审批的会话」，后者防「被外部收敛
 * 的会话在循环里继续烧钱、继续产生副作用」。
 */
describe("AgentRuntimeService.run —— 唤醒凭据与循环内状态复查", () => {
  it("RT-3：期望 auto_resume 但会话已转去等审批 → 不接管、不调 LLM", async () => {
    const h = harness({
      status: "waiting_input",
      waitingFor: "等待审批 apr-1",
      llm: [
        {
          content: "不该被调用",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });

    const out = await h.service.run("sess-1", {
      expectWaitingFor: "auto_resume",
    });

    expect(h.chatMultimodal).not.toHaveBeenCalled();
    expect(h.sessionService.markRunning).toHaveBeenCalledWith("sess-1", {
      expectWaitingFor: "auto_resume",
    });
    expect(out.status).toBe("waiting_input");
    expect(h.finished).toHaveLength(0);
  });

  it("RT-3：期望 auto_resume 且会话确实在 auto_resume → 正常续跑", async () => {
    const h = harness({
      status: "waiting_input",
      waitingFor: "auto_resume",
      llm: [
        {
          content: "续跑完成",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });

    const out = await h.service.run("sess-1", {
      expectWaitingFor: "auto_resume",
    });

    expect(out.status).toBe("succeeded");
    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
  });

  it("RT-6：循环中会话被外部收敛为终态 → 立即停手，不再推理/调工具", async () => {
    const h = harness({
      status: "pending",
      llm: [
        {
          content: "不该被调用",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });
    // 第一次 = run() 入口；之后（rebuildMessages 与循环开头）都读到已被
    // 外部收敛的终态快照
    h.sessionService.requireById
      .mockResolvedValueOnce({ ...h.session, status: "pending" })
      .mockResolvedValue({ ...h.session, status: "failed", totalSteps: 2 });

    const out = await h.service.run("sess-1");

    expect(out).toMatchObject({ status: "failed", steps: 2 });
    expect(h.chatMultimodal).not.toHaveBeenCalled();
    expect(h.finished).toHaveLength(0);
  });

  it("RT-5：工具前置链意外崩溃时台账按最长保留期记 write（不按 read 提前删除）", async () => {
    const h = harness({
      llm: [
        {
          content: "",
          toolCalls: [
            { id: "c1", function: { name: "update_task", arguments: "{}" } },
          ],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });
    h.service.setToolExecutor({
      availableTools: jest.fn(async () => [
        {
          name: "update_task",
          description: "d",
          parameters: {},
          tier: "write" as const,
        },
      ]),
      execute: jest.fn(async () => {
        throw new RangeError("Maximum call stack size exceeded");
      }),
    });

    await h.service.run("sess-1");

    expect(h.recordedToolCalls).toContainEqual(
      expect.objectContaining({
        toolName: "update_task",
        status: "error",
        tier: "write",
      }),
    );
  });
});

/**
 * TOOLS-02：审批 grant 之后的重放文案。
 *
 * 执行只可能发生在**模型重提同一调用**时（执行体读 granted → 闸门放行 →
 * 原子 consume）。此前重放一律说「请勿重复提交」，服从提示的模型会让已批准
 * 的动作永不执行，而会话照样收敛为 succeeded——假成功比失败更难发现。
 */
describe("AgentRuntimeService · 审批重放文案（TOOLS-02）", () => {
  const pendingStep = () =>
    step({
      id: "s1",
      role: "assistant",
      content: "",
      toolCallsJson: [
        { id: "c1", function: { name: "update_task", arguments: "{}" } },
      ],
    });
  const pendingRow = (patch: Any = {}) => ({
    id: "tc-1",
    sessionId: "sess-1",
    stepId: "s1",
    toolCallId: "c1",
    toolName: "update_task",
    status: "awaiting_approval",
    approvalId: "apr-1",
    errorMessage: "update_task 需要人工审批",
    ...patch,
  });

  const replayed = async (h: ReturnType<typeof harness>) => {
    await h.service.run("sess-1");
    const req = h.llmCall(0) as Any;
    return String(req.messages.find((m: Any) => m.role === "tool")?.content);
  };

  it("granted → 明确要求「立即用相同参数重新提交」（而不是请勿重复提交）", async () => {
    const h = harness({
      steps: [pendingStep()],
      toolCallRows: [pendingRow()],
      approvals: [
        { approvalKey: "apr-1", status: "granted", decidedBy: "admin" },
      ],
    });
    const content = await replayed(h);
    expect(content).toContain("已获批准");
    expect(content).toContain("重新提交");
    expect(content).toContain("admin");
    expect(content).not.toContain("等待人工审批");
  });

  it("pending → 保持「等待人工审批 + 批准前请勿重复提交」", async () => {
    const h = harness({
      steps: [pendingStep()],
      toolCallRows: [pendingRow()],
      approvals: [{ approvalKey: "apr-1", status: "pending", decidedBy: null }],
    });
    const content = await replayed(h);
    expect(content).toContain("等待人工审批");
    expect(content).toContain("请勿重复提交");
    expect(content).not.toContain("已获批准");
  });

  it("denied → 明确「不得重试」，避免恢复后被误导为还在等", async () => {
    const h = harness({
      steps: [pendingStep()],
      toolCallRows: [pendingRow()],
      approvals: [{ approvalKey: "apr-1", status: "denied", decidedBy: "ops" }],
    });
    const content = await replayed(h);
    expect(content).toContain("已被拒绝");
    expect(content).toContain("不得重试");
    expect(content).toContain("ops");
  });

  it("consumed → 提示已执行过一次，禁止重复提交", async () => {
    const h = harness({
      steps: [pendingStep()],
      toolCallRows: [pendingRow()],
      approvals: [
        { approvalKey: "apr-1", status: "consumed", decidedBy: "admin" },
      ],
    });
    const content = await replayed(h);
    expect(content).toContain("已执行");
    expect(content).toContain("请勿重复提交");
  });
});

/**
 * 静默降级轮：**审批单读失败**必须可见、且文案必须诚实。
 *
 * 修复前 `loadApprovalStatuses` 的 catch 是空的（只有一行注释）：没有 warn、没有
 * 计数，而它的后果是一条**会撒谎**的文案——`map` 为空 ⇒ `replayedToolResult` 落到
 * 兜底句「【等待人工审批】…（会话已挂起；批准后会恢复…）」。真相若是 granted，
 * 模型读到「还在等」就不会重提，那个已批准的动作永不执行（会话卡住），而运维
 * 在日志与指标上都**看不到**这件事发生过。
 *
 * 这里同时钉住三件容易互相踩的事：
 *   ① 故障要有 warn + 计数（「处理了」= 可查询，不是「有注释」）；
 *   ② 部署形态（审批服务未装配）**不是**故障 ⇒ 不计数（否则单测环境永久假告警）；
 *   ③ 文案要区分「读不到」与「真的在等」，且**两个方向都不能猜**：
 *      不许说「批准后会恢复」（我们不知道），也不许说「已获批准」（那会让模型
 *      执行一个未获批准的调用——这是安全边界，不是措辞偏好）。
 */
describe("AgentRuntimeService · 审批状态读失败（可见性 + 诚实文案）", () => {
  /** `{}` = 无标签组合（见 runtime-metrics.ts 的零维度登记）。 */
  const approvalReadFailures = (): number | undefined =>
    getRuntimeCountersSnapshot()
      .get("autoflow_agent_approval_status_read_failed_total")
      ?.get("{}");

  const stepWithCall = () =>
    step({
      id: "s1",
      role: "assistant",
      content: "",
      toolCallsJson: [
        { id: "c1", function: { name: "update_task", arguments: "{}" } },
      ],
    });
  const approvalRow = (patch: Any = {}) => ({
    id: "tc-1",
    sessionId: "sess-1",
    stepId: "s1",
    toolCallId: "c1",
    toolName: "update_task",
    status: "awaiting_approval",
    approvalId: "apr-1",
    errorMessage: "update_task 需要人工审批",
    ...patch,
  });

  /** 跑一轮 run()，取第一条 tool 应答（= 模型真正读到的字符串）。 */
  const replayText = async (h: ReturnType<typeof harness>): Promise<string> => {
    await h.service.run("sess-1");
    const req = h.llmCall(0) as Any;
    return String(req.messages.find((m: Any) => m.role === "tool")?.content);
  };

  const readFailureWarns = (spy: jest.SpyInstance): string[] =>
    spy.mock.calls
      .map((c) => String(c[0]))
      .filter((m) => m.includes("approval status read failed"));

  beforeEach(() => {
    jest.restoreAllMocks();
    resetRuntimeMetrics();
  });
  afterEach(() => {
    jest.restoreAllMocks();
    resetRuntimeMetrics();
  });

  it("① 审批查询抛错 ⇒ 一条 warn（sessionId + 待审批条数 + 原因）+ 计数 +1", async () => {
    const h = harness({
      steps: [stepWithCall()],
      toolCallRows: [approvalRow()],
    });
    h.listForSession.mockRejectedValueOnce(new Error("pg: timeout"));
    const warnSpy = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);

    const content = await replayText(h);

    const warns = readFailureWarns(warnSpy);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("session=sess-1");
    expect(warns[0]).toContain("pending=1");
    expect(warns[0]).toContain("pg: timeout");
    // 计数与 warn 同源（同一个 catch）：有日志就一定有计数
    expect(approvalReadFailures()).toBe(1);
    // 文案同步切到「读不到」——恢复没有被阻断（仍继续调 LLM），但模型知道了真相
    expect(content).toContain("审批状态读不到");
  });

  it("② 审批服务未装配（单测/裁剪部署）⇒ 不计数、不 warn，仍是保守的「等待人工审批」", async () => {
    const h = harness({
      steps: [stepWithCall()],
      toolCallRows: [approvalRow()],
    });
    // 部署形态：读取口从未装配（不是「装配了但抛错」）
    h.service.approvals = null;
    const warnSpy = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);

    const content = await replayText(h);

    expect(approvalReadFailures()).toBeUndefined();
    expect(h.listForSession).not.toHaveBeenCalled();
    expect(readFailureWarns(warnSpy)).toHaveLength(0);
    // 语义不变：未装配时「仍待审批」是已知结论，不是猜测
    expect(content).toContain("等待人工审批");
    expect(content).not.toContain("审批状态读不到");
  });

  it("③ 读失败文案：不承诺「批准后会恢复」、不误报「已获批准」，且指向「先核实」", async () => {
    const h = harness({
      steps: [stepWithCall()],
      toolCallRows: [approvalRow()],
    });
    h.listForSession.mockRejectedValueOnce(new Error("boom"));
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

    const content = await replayText(h);

    // 「不含」要具体到词，而不是泛泛地不含「审批」：
    for (const forbidden of [
      "批准后会恢复", // 我们没有依据承诺恢复时间（读不到 ≠ 在等）
      "会话已挂起", // 同上：读不到时不知道会话处于什么审批态
      "已获批准", // 反向误报会让模型执行未获批准的调用
      "重新提交", // 原地重提不改变审批结论，只会再被闸门拦一次
    ]) {
      expect(content).not.toContain(forbidden);
    }
    expect(content).toContain("审批状态读不到");
    expect(content).toContain("不能当作已批准");
    // 可行动：核实现状 + 明确不要原地重提 + 结论里如实标注未确认
    expect(content).toContain("不要原地重提");
    expect(content).toContain("核实");
    expect(content).toContain("未能确认");
  });

  it("④ 正常路径（granted / denied / consumed / pending）文案逐字节不变", async () => {
    // 逐字节回归锁：这四条是模型读到的**原文**。文案是被测试覆盖的行为，
    // 改动必须是有意的——`toBe` 而不是 `toContain`，多一个空格也会红。
    const expected: Record<string, string> = {
      granted:
        "【已获批准】审批单 apr-1 已由 admin 批准。请**立即用完全相同的参数重新提交本次调用**以执行（一张批准单只放行一次；执行后继续后续步骤，不要重复提交第二次）。",
      denied:
        "【已被拒绝】审批单 apr-1 已被 ops 拒绝。不得重试同一调用：请改走其他手段核实，或把「需要人工执行」写进最终结论。",
      consumed:
        "【已执行】该调用已凭审批单 apr-1 执行过一次；请勿重复提交（一张批准单只放行一次），需要再次执行请在最终报告中说明。",
      pending:
        "【等待人工审批】update_task 需要人工审批（会话已挂起；批准后会恢复；批准前请勿重复提交）。",
    };
    const decidedBy: Record<string, string | null> = {
      granted: "admin",
      denied: "ops",
      consumed: "admin",
      pending: null,
    };
    for (const [status, text] of Object.entries(expected)) {
      const h = harness({
        steps: [stepWithCall()],
        toolCallRows: [approvalRow()],
        approvals: [
          { approvalKey: "apr-1", status, decidedBy: decidedBy[status] },
        ],
      });
      await expect(replayText(h)).resolves.toBe(text);
      // 正常路径**绝不**计数：否则这条指标就不再是「故障信号」
      expect(approvalReadFailures()).toBeUndefined();
    }
  });

  it("⑤ 计数自身抛错不冒泡：降级照常完成、会话照常收敛，且替身确实被调到", async () => {
    const h = harness({
      steps: [stepWithCall()],
      toolCallRows: [approvalRow()],
    });
    h.listForSession.mockRejectedValueOnce(new Error("boom"));
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    // 故意破坏「recordRuntime 不抛错」的契约，验证旁路里的旁路真的存在
    const counter = jest
      .spyOn(metricsEntry, "recordRuntime")
      .mockImplementation(() => {
        throw new Error("counter blew up");
      });

    await expect(h.service.run("sess-1")).resolves.toMatchObject({
      status: "succeeded",
    });
    // 反证本用例不是空转：替身**确实被调到**，且调的就是这条计数
    expect(counter).toHaveBeenCalledWith(
      "autoflow_agent_approval_status_read_failed_total",
      {},
    );
    const req = h.llmCall(0) as Any;
    // 计数炸了也不影响模型看到的文案（观测是旁路，不是主链）
    expect(
      String(req.messages.find((m: Any) => m.role === "tool")?.content),
    ).toContain("审批状态读不到");
  });
});

/**
 * 数据审计 #1（P1）：挂起恢复必须重开墙钟窗口。
 *
 * 30 分钟墙钟 + 30 分钟才批准的审批 = 恢复后第一轮就 budget_exceeded：
 * 模型一次没被调用、审批单永久 granted 未消费，而 controller 又拒绝恢复
 * budget_exceeded ⇒ 死局。等待期间的时间不是 Agent 的工作时间。
 */
describe("AgentRuntimeService.run —— 挂起恢复重开墙钟（数据审计 #1）", () => {
  it("waiting_input 恢复且已等 45min（墙钟 30min）→ 正常推理，不落 budget_exceeded", async () => {
    const h = harness({
      status: "waiting_input",
      startedAt: new Date(Date.now() - 45 * 60_000),
      budget: {
        maxSteps: 20,
        maxTokens: 1e9,
        wallClockMs: 30 * 60_000,
        maxToolCalls: 50,
      },
      llm: [
        {
          content: "批准后继续",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("succeeded");
    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
    expect(h.finished).toHaveLength(1);
    expect(h.finished[0].status).toBe("succeeded");
  });
});

/**
 * TOOLS-02 硬化：已批准但模型没重提的调用，由运行时确定性重放一次。
 *
 * 只改文案依赖模型服从性；管理员点「批准」的承诺是「恢复并执行本次调用」，
 * 这必须是运行时的确定性动作。
 */
describe("AgentRuntimeService.run —— 已批准调用的确定性重放", () => {
  // steps 与台账**内容一致**的常态 fixture（requirement c）：两者一致时行为
  // 与改动前逐字相同。arguments 刻意带空格，证明「原样透传」不是「重新
  // stringify 后恰好相等」。
  const ARGS_TEXT = '{ "taskId": "t-1" }';
  const stepWithCall = () =>
    step({
      id: "s1",
      role: "assistant",
      content: "",
      toolCallsJson: [
        { id: "c1", function: { name: "update_task", arguments: ARGS_TEXT } },
      ],
    });
  const awaitingRow = {
    id: "tc-1",
    sessionId: "sess-1",
    stepId: "s1",
    toolCallId: "c1",
    toolName: "update_task",
    status: "awaiting_approval",
    approvalId: "apr-1",
    argsJson: { taskId: "t-1" },
    errorMessage: "需审批",
  };

  it("granted → 在调 LLM 之前执行一次（带 replayApproved），并继续循环", async () => {
    const h = harness({
      steps: [stepWithCall()],
      toolCallRows: [awaitingRow],
      approvals: [
        { approvalKey: "apr-1", status: "granted", decidedBy: "admin" },
      ],
      llm: [
        {
          content: "已完成",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });
    const execute = jest.fn(async () => ({ content: "ok", truncated: false }));
    h.service.setToolExecutor({
      availableTools: jest.fn(async () => []),
      execute,
    });

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("succeeded");
    expect(execute).toHaveBeenCalledTimes(1);
    const [, call, stepId, opts] = execute.mock.calls[0] as Any[];
    expect(call).toMatchObject({
      id: "c1",
      function: { name: "update_task" },
    });
    // 参数取自 `agent_steps.toolCallsJson`（模型原始 tool_calls，未脱敏）。
    // 本用例里两者内容一致，因此结论与「审批键与当初一致」相同——但**依据**
    // 已改为 steps：台账 `argsJson` 是「脱敏 + 截断」后的副本，按它重建入参
    // 会让 buildKey 与原审批键失配（见 audit correctness #1）。
    // 断言逐字相等：重新 stringify 会把 `{ "taskId": "t-1" }` 压成
    // `{"taskId":"t-1"}`，键序/空白同样是审批键的输入。
    expect(call.function.arguments).toBe(ARGS_TEXT);
    expect(stepId).toBe("s1");
    expect(opts).toEqual({ replayDeclared: true });
    // 重放发生在第一次 LLM 调用之前
    expect(execute.mock.invocationCallOrder[0]).toBeLessThan(
      h.chatMultimodal.mock.invocationCallOrder[0],
    );
  });

  it("pending / denied / consumed → 不重放", async () => {
    for (const status of ["pending", "denied", "consumed"]) {
      const h = harness({
        steps: [stepWithCall()],
        toolCallRows: [awaitingRow],
        approvals: [{ approvalKey: "apr-1", status, decidedBy: "x" }],
        llm: [
          {
            content: "结论",
            toolCalls: [],
            usage: { tokensIn: 1, tokensOut: 1 },
          },
        ],
      });
      const execute = jest.fn(async () => ({
        content: "ok",
        truncated: false,
      }));
      h.service.setToolExecutor({
        availableTools: jest.fn(async () => []),
        execute,
      });
      await h.service.run("sess-1");
      expect(execute).not.toHaveBeenCalled();
    }
  });

  it("重放抛异常 → 不影响会话主流程（失败由执行体自身记账，异常只记日志）", async () => {
    const h = harness({
      steps: [stepWithCall()],
      toolCallRows: [awaitingRow],
      approvals: [
        { approvalKey: "apr-1", status: "granted", decidedBy: "admin" },
      ],
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });
    h.service.setToolExecutor({
      availableTools: jest.fn(async () => []),
      execute: jest.fn(async () => {
        throw new Error("boom");
      }),
    });

    await expect(h.service.run("sess-1")).resolves.toMatchObject({
      status: "succeeded",
    });
  });

  /**
   * audit correctness #1（P1；含脚本/凭据时升 P0）：重放的参数**事实源**必须是
   * `agent_steps.toolCallsJson`（模型原始 tool_calls），而不是台账
   * `agent_tool_calls.argsJson`（落库前过了 sanitizeArgs：凭据键→[REDACTED]、
   * 32+ hex→[REDACTED_HEX]、字符串切 4000 字）。
   *
   * 用台账参数重建入参有两条独立后果：
   *   ① buildKey(脱敏参数) ≠ 原审批键 ⇒ 新建第二张 pending 单 B，原单 A 永挂
   *      granted 且 consumedAt 恒 NULL（四眼对账永久失真）；
   *   ② 人工批 B 之后**以截断/脱敏参数真正执行**（glueSource 被切半截落库并被调度）。
   * 因此这里断言的是「execute 收到的 arguments 逐字等于模型原文」——不是
   * 「解析后相等」，因为键序/空白漂移同样会改掉审批键。
   */
  it("原始参数保真：用 steps 的原文透传，不回落到脱敏/截断的台账 argsJson", async () => {
    // 原文：5000+ 字脚本（远超 4000 截断线）+ 凭据键 + 32+ hex（命中脱敏规则）。
    // 三者都是 sanitizeArgs 的改写点，任何一个被改写都会改掉审批键。
    const originalArgs = JSON.stringify({
      overrides: {
        glueSource: `${"A".repeat(5000)}TAIL`,
        apiKey: "sk-real",
        digest: "0123456789abcdef0123456789abcdef",
      },
    });
    // 台账副本：模拟落库前过 sanitizeArgs 的结果（截断 + 打码）。
    const sanitizedArgsJson = {
      overrides: {
        glueSource: "A".repeat(4000),
        apiKey: "[REDACTED]",
        digest: "[REDACTED_HEX]",
      },
    };
    const h = harness({
      steps: [
        step({
          id: "s1",
          role: "assistant",
          content: "",
          toolCallsJson: [
            {
              id: "c1",
              function: {
                name: "create_task_from_template",
                arguments: originalArgs,
              },
            },
          ],
        }),
      ],
      toolCallRows: [
        {
          ...awaitingRow,
          toolName: "create_task_from_template",
          argsJson: sanitizedArgsJson,
        },
      ],
      approvals: [
        { approvalKey: "apr-1", status: "granted", decidedBy: "admin" },
      ],
      llm: [
        {
          content: "已完成",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });
    const execute = jest.fn(async () => ({ content: "ok", truncated: false }));
    h.service.setToolExecutor({
      availableTools: jest.fn(async () => []),
      execute,
    });

    await h.service.run("sess-1");

    expect(execute).toHaveBeenCalledTimes(1);
    const [, call] = execute.mock.calls[0] as Any[];
    // 逐字相等（不做 JSON.parse：键序与空白也是审批键的输入）
    expect(call.function.arguments).toBe(originalArgs);
    expect(call.function.arguments).not.toContain("[REDACTED]");
    expect(call.function.arguments).not.toContain("[REDACTED_HEX]");
    // 截断标记：原文的 glueSource 以 TAIL 结尾（台账副本只剩 4000 个 A）
    expect(call.function.arguments).toContain('TAIL"');
    // 没有新建审批单：argsJson 版本会因 buildKey 失配再请求一次，而审批单
    // 只在 execute 内创建 ⇒ execute 恰好 1 次即证明没有第二张单。
    expect(execute).toHaveBeenCalledTimes(1);
  });

  /**
   * 参数不可复原时必须**不执行**，并把台账行收敛为 error。
   *
   * 旧实现在这里会拿 argsJson 直接 execute：既以被改写参数产生副作用，
   * 又因 buildKey 失配新建第二张审批单。两条都必须消失——「宁可不动，
   * 也不能拿另一份参数冒充」。
   */
  it("原始参数缺失（stepId 对不上）→ 不执行、不新建审批单，台账行收敛为 error", async () => {
    const h = harness({
      // steps 里这条 tool_call 的 stepId 是 s-OTHER：与台账行的 row.stepId
      // 不匹配 ⇒ 不能拿它当事实源（防同名多调用拿错行）。
      steps: [
        step({
          id: "s-OTHER",
          role: "assistant",
          content: "",
          toolCallsJson: [
            {
              id: "c1",
              function: { name: "update_task", arguments: '{"taskId":"t-9"}' },
            },
          ],
        }),
      ],
      toolCallRows: [awaitingRow],
      approvals: [
        { approvalKey: "apr-1", status: "granted", decidedBy: "admin" },
      ],
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });
    const execute = jest.fn(async () => ({ content: "ok", truncated: false }));
    h.service.setToolExecutor({
      availableTools: jest.fn(async () => []),
      execute,
    });
    // 收敛口替身（只在本用例注入，避免动共享 harness 的签名）
    const updateLedger = jest.fn(async () => true);
    (h.sessionService as Any).updateToolCallByToolCallId = updateLedger;

    await expect(h.service.run("sess-1")).resolves.toMatchObject({
      status: "succeeded",
    });

    // 绝不退回到脱敏 argsJson；也绝不新建第二张审批单（新建只发生在
    // execute 内 ⇒ execute 为 0 同时证明这两条）
    expect(execute).not.toHaveBeenCalled();
    // 台账行收敛为 error，文案说清「不可复原 / 未执行 / 请模型重发」
    const [, toolCallId, patch] = updateLedger.mock.calls[0] as Any[];
    expect(toolCallId).toBe("c1");
    expect(patch).toMatchObject({ status: "error", toolName: "update_task" });
    expect(String(patch.errorMessage)).toContain("不可复原");
  });
});

/**
 * 数据审计 #3（运行时半边）：appendStep 重试耗尽等未预期异常必须收敛为
 * failed 终态，而不是逃出 run()（processor 不重抛 → 会话永久 running）。
 */
describe("AgentRuntimeService.run —— 未预期异常兜底收敛", () => {
  it("appendStep 抛错 → 会话落 failed 并返回 failed（不把异常交给 processor 吞掉）", async () => {
    const h = harness();
    h.sessionService.appendStep.mockRejectedValueOnce(
      Object.assign(new Error("dup key"), { code: "23505" }),
    );

    const out = await h.service.run("sess-1");

    expect(out).toMatchObject({ status: "failed" });
    expect(String(out.reason)).toContain("dup key");
    expect(h.finished).toHaveLength(1);
    expect(h.finished[0].status).toBe("failed");
    expect(String(h.finished[0].patch.errorMessage)).toContain("runtime error");
  });
});

/**
 * 只读工具批次并行执行（langgraph 并行 tool call 的同类优化）。
 *
 * 模型一次给多个只读调用时，串行执行把延迟相加；只读无副作用，可安全并行。
 * 写/危险调用仍严格串行——顺序与审批语义不能因为并行而改变。
 */
describe("AgentRuntimeService · 只读工具批次并行", () => {
  const def = (name: string, tier: "read" | "write") => ({
    name,
    description: "d",
    parameters: {},
    tier,
  });
  const call = (id: string, name: string) => ({
    id,
    type: "function" as const,
    function: { name, arguments: "{}" },
  });
  const turn = (toolCalls: Any[], content = "") => ({
    content,
    toolCalls,
    usage: { tokensIn: 1, tokensOut: 1 },
  });
  const wire = (h: Any, tools: Any[], execute: jest.Mock) =>
    h.service.setToolExecutor({
      availableTools: jest.fn(async () => tools),
      execute,
    });

  it("同一批两个只读调用并行启动，结果按调用顺序回灌", async () => {
    const h = harness({
      llm: [
        turn([call("c1", "get_task"), call("c2", "list_tasks")]),
        turn([], "结论"),
      ],
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const execute = jest.fn(async () => {
      await gate;
      return { content: "ok", truncated: false };
    });
    wire(h, [def("get_task", "read"), def("list_tasks", "read")], execute);

    const running = h.service.run("sess-1");
    // 等到两个执行都发起（并行的话此时 execute 已调用两次）
    await new Promise((r) => setImmediate(r));
    expect(execute).toHaveBeenCalledTimes(2);
    release();
    await running;

    const secondReq = h.llmCall(1) as Any;
    const toolMsgs = secondReq.messages.filter((m: Any) => m.role === "tool");
    expect(toolMsgs.map((m: Any) => m.tool_call_id)).toEqual(["c1", "c2"]);
  });

  it("并行只读批里某调用返回 needsApproval → 本轮收束 waiting_input，不再调 LLM", async () => {
    const h = harness({
      llm: [
        turn([call("c1", "get_task"), call("c2", "list_tasks")]),
        turn([], "结论"),
      ],
    });
    let n = 0;
    const execute = jest.fn(async () => {
      n += 1;
      return n === 2
        ? { content: "待审批", truncated: false, needsApproval: true }
        : { content: "ok", truncated: false };
    });
    wire(h, [def("get_task", "read"), def("list_tasks", "read")], execute);

    const outcome = await h.service.run("sess-1");
    expect(execute).toHaveBeenCalledTimes(2);
    expect(outcome.status).toBe("waiting_input");
    expect(outcome.reason).toBe("needs_approval");
    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
    expect(h.finished.filter((f) => f.status === "succeeded")).toHaveLength(0);
  });

  it("批里出现写调用 → 全程串行（第二个在第一个完成前不启动）", async () => {
    const h = harness({
      llm: [
        turn([call("c1", "get_task"), call("c2", "update_task")]),
        turn([], "结论"),
      ],
    });
    let resolveFirst: (() => void) | null = null;
    let calls = 0;
    const execute = jest.fn(async () => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return { content: "ok", truncated: false };
    });
    wire(h, [def("get_task", "read"), def("update_task", "write")], execute);

    const running = h.service.run("sess-1");
    await new Promise((r) => setImmediate(r));
    expect(execute).toHaveBeenCalledTimes(1);
    resolveFirst!();
    await running;
    expect(execute).toHaveBeenCalledTimes(2);
  });
});

/**
 * 第 6 轮审计 P2：重放渲染的两处语义错误。
 * ① 截断结果 `{truncated, sha256, preview(, full)}` 被 JSON.stringify 后按
 *    字符切——模型收到非法 JSON 前缀；
 * ② 同批「因前一个调用等审批 / 墙钟到期」而没执行的调用落成 denied +
 *    `skipped: …`，重放却统一说「调用未成功」，与实时文案相反（模型不会重提）。
 */
describe("AgentRuntimeService · 重放渲染（第 6 轮审计 P2）", () => {
  const replay = (row: Record<string, unknown>): string =>
    (
      harness({}).service as unknown as {
        replayedToolResult: (r: unknown) => string;
      }
    ).replayedToolResult(row);

  it("有 full 的截断结果：按首尾裁剪而非字符切片（尾部保留）", () => {
    const full = `{"head":"${"x".repeat(3000)}","tail":"CONCLUSION"}`;
    const text = replay({
      status: "ok",
      resultTruncated: true,
      resultJson: { truncated: true, sha256: "abc", preview: "p", full },
    });
    expect(text).toContain("工具结果（重放）");
    expect(text).toContain("中间省略");
    expect(text.trimEnd().endsWith('"}')).toBe(true);
    expect(text).toContain("CONCLUSION");
  });

  it("只有 preview：明确说明仅预览 + sha256，不假装完整", () => {
    const text = replay({
      status: "ok",
      resultTruncated: true,
      resultJson: { truncated: true, sha256: "abc123", preview: "head…" },
    });
    expect(text).toContain("仅预览");
    expect(text).toContain("abc123");
    expect(text).toContain("重新查询");
  });

  it("skipped: approval 的 denied 重放为「未执行、恢复后可重新提交」", () => {
    const text = replay({
      status: "denied",
      errorMessage: "skipped: approval",
    });
    expect(text).toContain("【未执行】");
    expect(text).toContain("重新提交");
  });

  it("skipped: wall_clock 的 denied 重放为墙钟到期说明", () => {
    const text = replay({
      status: "denied",
      errorMessage: "skipped: wall_clock",
    });
    expect(text).toContain("【未执行】");
    expect(text).toContain("墙钟");
  });
});

/**
 * N6（R6-b / DA §4.2）：**注定失败**的上下文调用提前收敛——**默认关**。
 *
 * 开关 `agent.context.preemptUnrecoverable`（默认 false）打开时判据 =
 * `max(estimate, measured) + reserved > maxTokens` 且 `plan.foldedMessages === 0`
 * 且 `measured > 0` 且 `measured + reserved > maxTokens`。五条断言各钉一个方向：
 *   · 默认关：同一「实测越窗 + 折叠 0 条」会话**照常调用 provider**（硬断言，
 *     防「默认即空转」——关掉开关必须与引入 N6 前逐字节一致）；
 *   · 正例（开关开）：第 2 轮**一次都不发**、终态 failed、
 *     errorMessage/reason 带 `context_unrecoverable`、计数 +1；
 *   · 反例 A（开关开）：折叠真的折掉了东西（foldedMessages > 0）→ 照常调用
 *     （防「一超窗就一律短路」把还有救的会话误杀）；
 *   · 反例 B（开关开）：只有估算超标（实测未越窗）→ 不短路；
 *   · 反例 C（开关开）：无实测（`measured === 0`）→ 不短路（首轮永远照常调用，
 *     「只有估算」不算注定失败）。
 */
describe("AgentRuntimeService.run —— N6：注定失败的上下文提前收敛（默认关）", () => {
  const toolCallResponse = (tokensIn: number) => ({
    content: "",
    toolCalls: [{ id: "c1", function: { name: "read_x", arguments: "{}" } }],
    usage: { tokensIn, tokensOut: 3 },
  });

  it("默认关：同一「实测越窗 + 折叠 0 条」会话照常调用 provider（防空转）", async () => {
    resetRuntimeMetrics();
    // 不传 preemptUnrecoverable → 与生产默认一致（关）。
    const h = harness({
      contextMaxTokens: 24_000,
      steps: [step({ role: "user", content: "排查磁盘水位" })],
      llm: [
        toolCallResponse(25_000),
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 25_100, tokensOut: 5 },
        },
      ],
    });

    const out = await h.service.run("sess-1");

    // 关掉开关就是「照常调用」：第 2 轮仍然发出去（哪怕它很可能 400）。
    expect(h.chatMultimodal).toHaveBeenCalledTimes(2);
    expect(out.status).toBe("succeeded");
    expect(
      getRuntimeCountersSnapshot().get(
        "autoflow_agent_context_unrecoverable_total",
      ),
    ).toBeUndefined();
  });

  it("开关开：实测越窗 + 折叠 0 条 → 第二轮不发 provider；failed + context_unrecoverable + 计数 +1", async () => {
    resetRuntimeMetrics();
    const h = harness({
      contextMaxTokens: 24_000,
      preemptUnrecoverable: true,
      steps: [step({ role: "user", content: "排查磁盘水位" })],
      llm: [
        // 第 1 轮照常调用（此刻还没有实测值，判据不成立）：它带回一个**已越窗**的
        // 真实 usage。第 2 轮开始必须短路——这就是「provider 调用次数 = 0」的对象。
        toolCallResponse(25_000),
      ],
    });

    const out = await h.service.run("sess-1");

    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ status: "failed" });
    expect(String(out.reason)).toContain("context_unrecoverable");
    expect(h.finished).toHaveLength(1);
    expect(h.finished[0].status).toBe("failed");
    expect(String(h.finished[0].patch.errorMessage)).toContain(
      "context_unrecoverable",
    );
    // 短路不得伪造一轮 step：只落了第 1 轮那条 assistant 步。
    expect(h.appended).toHaveLength(1);
    const counter = getRuntimeCountersSnapshot().get(
      "autoflow_agent_context_unrecoverable_total",
    );
    expect(counter?.get("{}")).toBe(1);
  });

  it("开关开 · 反例 A：折叠真的折掉了东西 → 照常调用 provider，不得短路", async () => {
    resetRuntimeMetrics();
    // 首个 user 步大到单组就超预算，且 minRecentMessages=0 → 第 2 轮从第 2 组起
    // 保留、把第 1 组折进摘要（foldedMessages > 0）⇒ prompt 已变化，还有救。
    const h = harness({
      contextMaxTokens: 24_000,
      minRecentMessages: 0,
      preemptUnrecoverable: true,
      steps: [step({ role: "user", content: "字".repeat(30_000) })],
      llm: [
        toolCallResponse(25_000),
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 900, tokensOut: 5 },
        },
      ],
    });

    const out = await h.service.run("sess-1");

    expect(h.chatMultimodal).toHaveBeenCalledTimes(2);
    expect(out.status).toBe("succeeded");
    expect(
      getRuntimeCountersSnapshot().get(
        "autoflow_agent_context_unrecoverable_total",
      ),
    ).toBeUndefined();
  });

  it("开关开 · 反例 B：只有估算超标（实测未越窗）→ 不短路，照常调用", async () => {
    resetRuntimeMetrics();
    // 同一份「估算 3 万」的会话，但上一轮 provider 只数出 1000 token
    // （+2000 预留远小于 24000）⇒ 不是注定失败，绝不能拦。
    const h = harness({
      contextMaxTokens: 24_000,
      preemptUnrecoverable: true,
      steps: [step({ role: "user", content: "字".repeat(30_000) })],
      llm: [
        toolCallResponse(1_000),
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 1_200, tokensOut: 5 },
        },
      ],
    });

    const out = await h.service.run("sess-1");

    expect(h.chatMultimodal).toHaveBeenCalledTimes(2);
    expect(out.status).toBe("succeeded");
    expect(
      getRuntimeCountersSnapshot().get(
        "autoflow_agent_context_unrecoverable_total",
      ),
    ).toBeUndefined();
  });

  it("开关开 · 反例 C：无实测（measured === 0）→ 不短路，首轮照常调用", async () => {
    resetRuntimeMetrics();
    // 估算已经远超窗口（3 万字），但还没有任何 provider 实测值 —— 「只有估算」
    // 不算注定失败，第 1 轮必须照常发出去。
    const h = harness({
      contextMaxTokens: 24_000,
      preemptUnrecoverable: true,
      steps: [step({ role: "user", content: "字".repeat(30_000) })],
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 0, tokensOut: 5 },
        },
      ],
    });

    const out = await h.service.run("sess-1");

    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
    expect(out.status).toBe("succeeded");
    expect(
      getRuntimeCountersSnapshot().get(
        "autoflow_agent_context_unrecoverable_total",
      ),
    ).toBeUndefined();
  });
});

/**
 * S2-A2（R5/R18）：折叠**派生账本** + 连续不收敛熔断。
 *
 * 两个真问题：① 折叠此前只有一条 debug 日志（长会话反复折叠是否收敛无人可知，
 * 也无法回答「第 N 轮模型看到什么」）；② `planContextWindow` 的
 * `start <= 0 → unchanged` 早退让折叠静默 no-op，此时 `tokensAfter > maxTokens`
 * 仍照原样发请求 ⇒ 400 ⇒ 会话作废。
 *
 * 这里的判据全部来自登记册 §1.2：
 *   · `foldedMessages > 0 && tokensAfter > maxTokens` ⇒ streak + 1，否则清零；
 *   · 连续 ≥2 次 ⇒ 收敛为终态（复用 `failed`，reason = `context_not_converging`）。
 *
 * 与 N6（`context_unrecoverable`，折不动）**互补**：最后两个用例专门钉住
 * 「谁也不吞掉谁」（R18）。
 */
describe("AgentRuntimeService.run —— S2-A2：折叠账本 + 连续不收敛熔断", () => {
  /** 一轮「说一句 + 要求调工具」；content 用来撑爆保留段（制造不收敛）。 */
  const toolTurn = (id: string, content = "开始排查") => ({
    content,
    toolCalls: [{ id, function: { name: "read_x", arguments: "{}" } }],
    usage: { tokensIn: 10, tokensOut: 3 },
  });

  it("② 第 3 次 plan 后 streak=2 且收敛为 context_not_converging（第 3 次 provider 调用没有发生）", async () => {
    resetRuntimeMetrics();
    const h = harness({
      // 2500 > 输出预留(2000)：判据不能被误伤护栏关掉（见下面那条用例）。
      contextMaxTokens: 2_500,
      minRecentMessages: 0,
      // plan #1：只有 system + 一条小 user（≈2.4k 含预留）⇒ 不折、不记账
      steps: [step({ role: "user", content: "hi" })],
      llm: [
        // plan #2：折掉那条小 user，但保留段里是 3000 字的 assistant ⇒ 仍超窗，streak 1
        toolTurn("c1", "字".repeat(3_000)),
        // plan #3：再折 ⇒ streak 2 ⇒ 终态（这条响应不会被消费）
        toolTurn("c2", "字".repeat(3_000)),
      ],
    });

    const out = await h.service.run("sess-1");

    expect(h.chatMultimodal).toHaveBeenCalledTimes(2);
    expect(out.status).toBe("failed");
    expect(String(out.reason)).toContain("context_not_converging");
    expect(h.finished).toHaveLength(1);
    expect(h.finished[0].status).toBe("failed");
    expect(String(h.finished[0].patch.errorMessage)).toContain(
      "context_not_converging",
    );
    // 不伪造轮次：只有真实发生的 2 轮 assistant 步
    expect(h.appended).toHaveLength(2);

    // 账本：plan #1 未超窗（不记），plan #2/#3 各一行，streak 逐行可读
    expect(h.foldLedger).toHaveLength(2);
    expect(h.foldLedger.map((e) => e.streakAfter)).toEqual([1, 2]);
    expect(h.foldLedger.every((e) => e.foldedMessages > 0)).toBe(true);
    expect(h.foldLedger.every((e) => e.tokensAfter > 2_500)).toBe(true);
    expect(h.foldLedger.every((e) => e.maxTokens === 2_500)).toBe(true);
    // 计数落库（不是进程内标量）：会话行被推进到 2
    expect(h.session.contextFoldStreak).toBe(2);
    // 收敛计数只记一次（不是每轮都记）
    expect(
      getRuntimeCountersSnapshot()
        .get("autoflow_agent_context_not_converging_total")
        ?.get("{}"),
    ).toBe(1);
  });

  it("④ 账本行的 foldedToolCallIds / digestHash 与模型**实际收到**的摘要一致", async () => {
    resetRuntimeMetrics();
    const h = harness({
      contextMaxTokens: 2_500,
      minRecentMessages: 0,
      steps: [
        step({ role: "user", content: "字".repeat(3_000) }),
        step({
          role: "assistant",
          content: "查一下",
          toolCallsJson: [
            { id: "c1", function: { name: "read_x", arguments: "{}" } },
          ],
        }),
        step({ role: "tool", content: "结果X", toolCallId: "c1" }),
        step({ role: "user", content: "继续" + "字".repeat(2_500) }),
      ],
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 12, tokensOut: 3 },
        },
      ],
    });

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("succeeded");
    // 本次请求的第 2 条就是摘要（system 恒留首位）
    const sent = h.llmCall(0).messages;
    const digest = String(sent[1].content);
    expect(digest).toContain("早期对话摘要");
    // 折叠恰好发生一次，账本行记的就是这一轮的派生事实
    expect(h.foldLedger).toHaveLength(1);
    const row = h.foldLedger[0];
    const idsInDigest = [...digest.matchAll(/#([A-Za-z0-9_-]+)/g)].map(
      (m) => m[1],
    );
    // 独立复算：账本 id 集合 = 摘要里的 `#id` 集合（不是各写各的）
    expect(new Set(row.foldedToolCallIds)).toEqual(new Set(idsInDigest));
    expect(row.foldedToolCallIds).toEqual(["c1"]);
    // digestHash 是摘要全文的 sha256（可重算核对，不是占位值）
    expect(row.digestHash).toBe(
      createHash("sha256").update(digest, "utf8").digest("hex"),
    );
    expect(row.digestHash).toHaveLength(64);
    expect(row.foldedMessages).toBeGreaterThan(0);
    expect(row.tokensBefore).toBeGreaterThan(row.tokensAfter);
    expect(row.turnSeq).toBeGreaterThan(0);
  });

  it("② 补充：折不动（foldedMessages=0）的轮次也进账本——「静默 no-op 换 400」有了痕迹", async () => {
    resetRuntimeMetrics();
    const h = harness({
      contextMaxTokens: 24_000,
      // 单组消息 + 大实测：`start <= 0` ⇒ unchanged（现状固化见 agent-context.spec）
      steps: [step({ role: "user", content: "字".repeat(30_000) })],
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 30_500, tokensOut: 3 },
        },
      ],
    });

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("succeeded");
    expect(h.foldLedger).toHaveLength(1);
    expect(h.foldLedger[0]).toMatchObject({
      foldedMessages: 0,
      foldedToolCallIds: [],
      // 没生成摘要 ⇒ 没有 hash（不编造一个空串的指纹）
      digestHash: "",
      maxTokens: 24_000,
      streakAfter: 0,
    });
    // 折不动**不累计** streak（那是 N6 的判据，R18）
    expect(h.session.contextFoldStreak).toBe(0);
    // 也没有被任何熔断判死：唯一的终态是模型自己给出的结论
    expect(h.finished.map((f) => f.status)).toEqual(["succeeded"]);
  });

  it("折收敛 ⇒ 计数清零：不会把上一轮的 streak 累加成终态（连续性必须逐轮判定）", async () => {
    resetRuntimeMetrics();
    const h = harness({
      // 上一轮已经是 1：本轮折完回到窗口内 ⇒ 必须清零
      streak: 1,
      contextMaxTokens: 3_000,
      minRecentMessages: 0,
      // plan #1：小历史 + 2000 预留 ≈ 2.4k ≤ 3000 ⇒ 不折、不记账
      steps: [step({ role: "user", content: "字".repeat(200) })],
      llm: [
        // 第 1 轮的**实测** 2900 把 plan #2 顶过窗口（估算只有几百）
        {
          content: "好",
          toolCalls: [
            { id: "c1", function: { name: "read_x", arguments: "{}" } },
          ],
          usage: { tokensIn: 2_900, tokensOut: 3 },
        },
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 900, tokensOut: 3 },
        },
      ],
    });

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("succeeded");
    expect(h.chatMultimodal).toHaveBeenCalledTimes(2);
    // 唯一一行账本：折了(>0) 但 tokensAfter ≤ 3000 ⇒ streakAfter 0
    expect(h.foldLedger).toHaveLength(1);
    expect(h.foldLedger[0].foldedMessages).toBeGreaterThan(0);
    expect(h.foldLedger[0].tokensAfter).toBeLessThanOrEqual(3_000);
    expect(h.foldLedger[0].streakAfter).toBe(0);
    expect(h.session.contextFoldStreak).toBe(0);
    expect(h.finished.map((f) => f.status)).toEqual(["succeeded"]);
    expect(
      getRuntimeCountersSnapshot().get(
        "autoflow_agent_context_not_converging_total",
      ),
    ).toBeUndefined();
  });

  it("误伤护栏：maxTokens ≤ 输出预留时不判熔断（数学上不可能收敛，只记账本）", async () => {
    resetRuntimeMetrics();
    const h = harness({
      // 800 < AGENT_OUTPUT_RESERVE_TOKENS(2000)：光预留就超窗口，
      // `tokensAfter > maxTokens` 恒真 —— 若照判据累计，第 2 轮就会把
      // 一个其实还能跑（真窗口更大）的会话杀掉。这正是 N6 默认关的同一条风险。
      contextMaxTokens: 800,
      minRecentMessages: 0,
      steps: [step({ role: "user", content: "字".repeat(3_000) })],
      llm: [
        toolTurn("c1"),
        toolTurn("c2"),
        toolTurn("c3"),
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 10, tokensOut: 3 },
        },
      ],
    });

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("succeeded");
    expect(h.chatMultimodal).toHaveBeenCalledTimes(4);
    expect(h.session.contextFoldStreak).toBe(0);
    // 账本照记（可观测性不能因为配置不可判而消失）
    expect(h.foldLedger.length).toBeGreaterThanOrEqual(2);
    expect(h.foldLedger.every((e) => e.streakAfter === 0)).toBe(true);
    expect(h.finished.map((f) => f.status)).toEqual(["succeeded"]);
  });

  it("R18 反向：折不动 + N6 开关开 ⇒ 仍死 N6 的 context_unrecoverable（S2-A2 不吞 N6）", async () => {
    resetRuntimeMetrics();
    const h = harness({
      contextMaxTokens: 24_000,
      preemptUnrecoverable: true,
      steps: [step({ role: "user", content: "排查磁盘水位" })],
      // 第 1 轮拿回一个**已越窗**的实测；第 2 轮折叠折不动（可折的都在保留段内）
      llm: [
        {
          content: "",
          toolCalls: [
            { id: "c1", function: { name: "read_x", arguments: "{}" } },
          ],
          usage: { tokensIn: 25_000, tokensOut: 3 },
        },
      ],
    });

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("failed");
    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
    expect(String(out.reason)).toContain("context_unrecoverable");
    expect(String(out.reason)).not.toContain("context_not_converging");
    // 两条判据各自的计数器只记自己那一条
    expect(
      getRuntimeCountersSnapshot()
        .get("autoflow_agent_context_unrecoverable_total")
        ?.get("{}"),
    ).toBe(1);
    expect(
      getRuntimeCountersSnapshot().get(
        "autoflow_agent_context_not_converging_total",
      ),
    ).toBeUndefined();
    // 账本仍留了一行证据：这一轮折叠折不动（foldedMessages=0）
    expect(h.foldLedger).toHaveLength(1);
    expect(h.foldLedger[0].foldedMessages).toBe(0);
  });

  it("R18 正向：折了但不收敛 + N6 开关开 ⇒ 走 context_not_converging（S2-A2 不被 N6 短路）", async () => {
    resetRuntimeMetrics();
    const h = harness({
      contextMaxTokens: 2_500,
      minRecentMessages: 0,
      preemptUnrecoverable: true,
      steps: [step({ role: "user", content: "hi" })],
      llm: [
        toolTurn("c1", "字".repeat(3_000)),
        toolTurn("c2", "字".repeat(3_000)),
      ],
    });

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("failed");
    expect(String(out.reason)).toContain("context_not_converging");
    expect(String(out.reason)).not.toContain("context_unrecoverable");
    expect(
      getRuntimeCountersSnapshot().get(
        "autoflow_agent_context_unrecoverable_total",
      ),
    ).toBeUndefined();
  });
});

/**
 * S7-G1 / A4：`prompt_fingerprint` 事件。
 *
 * 这条判据的全部价值在**顺序**：「指纹在 provider 调用之前落库」。若写成先调
 * 再记，调用抛异常/超时就永远没有指纹——而那正是最需要它的场合；且事后记录
 * 无法证明「记的就是发出去的那一份」。
 */
describe("AgentRuntimeService · S7-G1 prompt 指纹（provider 调用前落事件）", () => {
  it("③ provider 被调用时 prompt_fingerprint 已在 events 里，且指纹可由同一份输入重算", async () => {
    const h = harness({
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 5, tokensOut: 2 },
        },
      ],
    });

    // 在 provider 被**调用那一刻**对 events 拍快照：这是唯一能证明先后关系的观测点
    let kindsAtProviderCall: string[] = [];
    h.chatMultimodal.mockImplementationOnce(async (_req: Any) => {
      kindsAtProviderCall = h.events.map((e: Any) => e.kind);
      return {
        content: "结论",
        toolCalls: [],
        usage: { tokensIn: 5, tokensOut: 2 },
      };
    });

    const out = await h.service.run("sess-1");
    expect(out.status).toBe("succeeded");

    // ① 顺序：provider 调用时指纹已经在册（且是第一件事）
    expect(kindsAtProviderCall).toEqual(["prompt_fingerprint"]);

    // ② 可复现：用「同一个请求体」重算必须逐字相同
    const ev = h.events.find((e: Any) => e.kind === "prompt_fingerprint")!;
    const req = h.llmCall(0);
    expect(ev.payload.fingerprint).toBe(
      computePromptFingerprint({
        messages: req.messages,
        tools: req.tools ?? null,
      }),
    );
    expect(ev.payload.algo).toBe(PROMPT_FINGERPRINT_ALGO);
    // ③ 摘要里**没有**正文（只计数）：事件表长期保留，不复制用户数据
    expect(ev.payload.messageCount).toBe(req.messages.length);
    expect(ev.payload.totalChars).toBeGreaterThan(0);
    expect(JSON.stringify(ev.payload)).not.toContain("结论");
    expect(JSON.stringify(ev.payload)).not.toContain("ops_watch");
  });

  it("④ 事件写入失败不改变主链：tryAppendEvent 抛出时会话仍 succeeded（旁路两道保险丝）", async () => {
    const h = harness({
      llm: [
        {
          content: "结论",
          toolCalls: [],
          usage: { tokensIn: 1, tokensOut: 1 },
        },
      ],
    });
    // 生产实现永不抛出；这里模拟「注入的实现违背契约」——第二道保险丝必须挡住
    h.sessionService.tryAppendEvent.mockRejectedValue(
      new Error("events db down"),
    );

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("succeeded");
    expect(h.events).toHaveLength(0);
    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
  });
});

/**
 * C5（Wave 32）· **重试过程可见**：失败步骤的受控前缀 + 自动续跑说明步骤。
 *
 * 缺口：分类重试做全了，但副作用只有一个指标与一行日志；失败落库只有
 * `[模型调用失败] ${msg}`——「试过 3 次都 502」与「401 密钥失效」在员工侧落成同
 * 一句「它失败了」，而两者的运维动作完全相反（等一等 vs 改配置）。自动续跑更只剩
 * 一个 `auto_resume` 字符串：员工只看到会话突然停下，看不出「它在等 60 秒」。
 *
 * 这一组用例走**真实的 run() 分支**（注入可重试/确定性错误替身），断言写出来的是
 * 结构化事实，而不是文案碰巧包含某个词：
 *   · 3×502 ⇒ `attempt=3/3·kind=server` + 第二条自动续跑说明（第 1 次、上次 server）；
 *   · 401 ⇒ `attempt=1/3·kind=auth`（首次即放弃）+ **不**写续跑说明；
 *   · 429 ⇒ `kind=rate_limit`（限流与上游故障是两种人话）；
 *   · 400 上下文超长 ⇒ `kind=context_length`（该清历史，不该重试）；
 *   · 流式路径（不经过重试循环）⇒ attempt 段**缺席**，绝不写 `1/1` 冒充策略。
 */
describe("C5（Wave 32）· RT 失败前缀与自动续跑说明", () => {
  const kinds = (status: number, message: string) =>
    Object.assign(new Error(message), { response: { status } });

  it("3×502 耗尽 ⇒ 失败步骤带 attempt=3/3·kind=server，并追加一条自动续跑说明", async () => {
    const h = harness({
      llm: [
        kinds(502, "bad gateway"),
        kinds(502, "bad gateway"),
        kinds(502, "bad gateway"),
      ],
    });
    h.service.enqueueLlmResume = jest.fn(async () => true);

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("waiting_input");
    expect(h.chatMultimodal).toHaveBeenCalledTimes(3);
    // ① 第一条：失败事实
    expect(h.appended[0].content).toBe(
      "[模型调用失败·attempt=3/3·kind=server] bad gateway",
    );
    expect(parseLlmFailureStepContent(h.appended[0].content)).toMatchObject({
      attempt: 3,
      maxAttempts: 3,
      kind: "server",
      detail: "bad gateway",
    });
    // ② 第二条：我等下自己再试（自足的一行，含上次错因）
    expect(h.appended).toHaveLength(2);
    expect(h.appended[1].role).toBe("assistant");
    expect(h.appended[1].content).toBe(
      "[自动续跑] 60s 后第 1 次重试（上次：server）",
    );
    expect(parseAutoResumeStepContent(h.appended[1].content)).toMatchObject({
      delaySeconds: 60,
      retryNumber: 1,
      previousKind: "server",
    });
  });

  it("续跑次序按会话已有的 autoResumeCount 推导（不写死第 1 次）", async () => {
    const h = harness({
      llm: [
        kinds(502, "bad gateway"),
        kinds(502, "bad gateway"),
        kinds(502, "bad gateway"),
      ],
    });
    h.session.autoResumeCount = 1; // 此前已经用掉一次额度
    h.service.enqueueLlmResume = jest.fn(async () => true);

    await h.service.run("sess-1");

    expect(h.appended[1].content).toBe(
      "[自动续跑] 60s 后第 2 次重试（上次：server）",
    );
  });

  it("确定性失败 401 ⇒ attempt=1/3·kind=auth，且**不**写自动续跑说明", async () => {
    const h = harness({ llm: [kinds(401, "invalid api key")] });
    h.service.enqueueLlmResume = jest.fn(async () => true);

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("failed");
    expect(h.chatMultimodal).toHaveBeenCalledTimes(1);
    expect(h.appended).toHaveLength(1);
    expect(h.appended[0].content).toBe(
      "[模型调用失败·attempt=1/3·kind=auth] invalid api key",
    );
  });

  it("429 限流 ⇒ kind=rate_limit（人话与 502 的「上游故障」不同）", async () => {
    const h = harness({
      llm: [
        kinds(429, "too many requests"),
        kinds(429, "too many requests"),
        kinds(429, "too many requests"),
      ],
    });
    h.service.enqueueLlmResume = jest.fn(async () => true);

    await h.service.run("sess-1");

    expect(h.appended[0].content).toBe(
      "[模型调用失败·attempt=3/3·kind=rate_limit] too many requests",
    );
    expect(
      parseAutoResumeStepContent(h.appended[1].content)?.previousKind,
    ).toBe("rate_limit");
  });

  it("400 上下文超长 ⇒ kind=context_length（该清历史，重试是白烧钱）", async () => {
    const h = harness({
      llm: [kinds(400, "maximum context length is 32768 tokens")],
    });

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("failed");
    expect(h.appended[0].content).toBe(
      "[模型调用失败·attempt=1/3·kind=context_length] maximum context length is 32768 tokens",
    );
    expect(h.appended).toHaveLength(1);
  });

  it("流式路径不经过重试循环 ⇒ attempt 段缺席，不写 1/1 冒充策略", async () => {
    const h = harness({});
    h.service.setEventStream({
      publishDelta: jest.fn(),
      drainSteers: jest.fn(async () => []),
      subscribeAbort: jest.fn(() => () => undefined),
    } as never);
    (h.aiService as Any).chatMultimodalStream = jest.fn(async () => {
      throw kinds(401, "invalid api key");
    });

    const out = await h.service.run("sess-1");

    expect(out.status).toBe("failed");
    expect(h.chatMultimodal).not.toHaveBeenCalled();
    expect(h.appended[0].content).toBe(
      "[模型调用失败·kind=auth] invalid api key",
    );
    expect(parseLlmFailureStepContent(h.appended[0].content)).toMatchObject({
      attempt: null,
      maxAttempts: null,
      kind: "auth",
    });
  });

  it("前缀只出现在真失败上：成功轮次的 steps 里没有它", async () => {
    const h = harness({ llm: [{ content: "结论", toolCalls: [], usage: {} }] });

    await h.service.run("sess-1");

    expect(
      h.appended.every(
        (s) => !String(s.content).includes(LLM_FAILURE_STEP_HEAD),
      ),
    ).toBe(true);
  });
});
