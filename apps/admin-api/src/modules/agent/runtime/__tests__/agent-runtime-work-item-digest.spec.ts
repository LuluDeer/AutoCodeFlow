import { Logger } from "@nestjs/common";

import { AgentRuntimeService } from "../agent-runtime.service";
import {
  WORK_ITEM_DIGEST_MAX_ITEMS,
  resetWorkItemReadPort,
  setWorkItemReadPort,
  type WorkItemListRow,
  type WorkItemReadPort,
} from "../../tools/work-item-tools";

/**
 * Wave 33 · 接线反证：`AgentRuntimeService.run` 在入站护栏之后、LLM 循环之前，
 * 把「[待办摘要]」作为一条 user 消息注入发往 provider 的 messages。
 *
 * 为什么单独一个 spec：`work-item-tools.spec.ts` 钉渲染与端口语义（纯函数），
 * 本文件钉**接线位置**——把 runtime 里那段 `withWorkItemDigest(...)` 注入删掉，
 * 这里的「注入」用例立刻红（provider 收到的 messages 里没有摘要），而渲染侧仍全绿。
 *
 * 内存替身（假端口 + 假 provider），只证明分支与接线，不代表真实 PG 或真实模型。
 */

type Any = Record<string, any>;

const EMP = "11111111-1111-4111-8111-111111111111";
const ITEM = "33333333-3333-4333-8333-333333333333";
const ITEM_2 = "44444444-4444-4444-8444-444444444444";

const step = (over: Any = {}): Any => ({
  id: "st",
  role: "user",
  content: "开始干活",
  summary: null,
  toolCallId: null,
  toolCallsJson: null,
  ...over,
});

function workItemRow(over: Partial<WorkItemListRow> = {}): WorkItemListRow {
  return {
    id: ITEM,
    title: "核对客户账单",
    state: "assigned",
    dueAt: "2026-01-02T03:04:05.000Z",
    source: "peer",
    externalRef: `delegation:${ITEM}`,
    ...over,
  };
}

function harness(sessionOver: Any = {}, steps: Any[] = [step()]) {
  const session: Any = {
    id: "sess-digest",
    status: "pending",
    totalSteps: steps.length,
    budgetJson: null,
    // 员工主体：createdBy 前缀 + contextJson.employeeId（都是服务端写入字段）。
    createdBy: "user:alice",
    contextJson: { employeeId: EMP },
    waitingFor: null,
    startedAt: new Date(),
    contextFoldStreak: 0,
    ...sessionOver,
  };
  const finished: Array<{ status: string; patch: Any }> = [];
  let appended = 0;
  const sessionService = {
    requireById: jest.fn(async () => session),
    markRunning: jest.fn(async () => {
      session.status = "running";
      return true;
    }),
    listSteps: jest.fn(async () => steps),
    listToolCalls: jest.fn(async () => []),
    getUsage: jest.fn(async () => ({
      steps: 0,
      tokensIn: 0,
      tokensOut: 0,
      wallClockMs: 0,
    })),
    appendStep: jest.fn(async (_id: string, input: Any) => {
      appended += 1;
      return { id: `step-${appended}`, eventSeq: appended, ...input };
    }),
    finish: jest.fn(async (_id: string, status: string, patch: Any = {}) => {
      finished.push({ status, patch });
      session.status = status;
    }),
    recordToolCall: jest.fn(async (input: Any) => input),
    tryAppendEvent: jest.fn(async () => 1),
    markWaiting: jest.fn(async () => undefined),
    claimAutoResume: jest.fn(async () => true),
    recordContextFold: jest.fn(async () => undefined),
    updateToolCallByToolCallId: jest.fn(async () => true),
  };
  const budgetService = {
    check: jest.fn(() => ({ ok: true })),
    resolveContextWindow: jest.fn(() => ({
      maxTokens: 24_000,
      minRecentMessages: 12,
      preemptUnrecoverable: false,
    })),
  };
  const chatMultimodal = jest.fn(async () => ({
    content: "结论",
    toolCalls: [],
    usage: { tokensIn: 1, tokensOut: 1 },
    model: "qwen-vl-max",
  }));
  const aiService = {
    chatMultimodal,
    getActiveRoute: jest.fn(async () => ({
      provider: "qwen",
      model: "qwen-vl-max",
    })),
  };
  const runtime = new AgentRuntimeService(
    sessionService as never,
    budgetService as never,
    aiService as never,
  );
  runtime.llmRetryOptions = { sleep: async () => undefined, random: () => 0.5 };
  return { runtime, session, finished, chatMultimodal };
}

/** 本次 run 真正发给 provider 的 messages（第一次调用即足够）。 */
function sentMessages(chatMultimodal: jest.Mock): Any[] {
  const request = chatMultimodal.mock.calls[0]?.[0] as { messages?: Any[] };
  return Array.isArray(request?.messages) ? (request.messages as Any[]) : [];
}

function digestMessages(chatMultimodal: jest.Mock): Any[] {
  return sentMessages(chatMultimodal).filter(
    (message) =>
      message.role === "user" &&
      typeof message.content === "string" &&
      message.content.includes("[待办摘要]"),
  );
}

function fakePort(rows: WorkItemListRow[]): WorkItemReadPort & {
  listByEmployee: jest.Mock;
  getForEmployee: jest.Mock;
} {
  return {
    listByEmployee: jest.fn(async () => rows),
    getForEmployee: jest.fn(async () => null),
  } as never;
}

afterEach(() => {
  resetWorkItemReadPort();
  jest.restoreAllMocks();
});

describe("AgentRuntimeService.run · 待办摘要注入（Wave 33）", () => {
  it("端口已装配 + 会话有员工主体 ⇒ provider 收到的 messages 末尾多一条 [待办摘要]", async () => {
    setWorkItemReadPort(fakePort([workItemRow()]));
    const h = harness();

    const out = await h.runtime.run("sess-digest");

    expect(out.status).toBe("succeeded");
    const digests = digestMessages(h.chatMultimodal);
    expect(digests).toHaveLength(1);
    expect(digests[0].content).toContain("[待办摘要]");
    expect(digests[0].content).toContain(ITEM);
    expect(digests[0].content).toContain("核对客户账单");
    // 是末尾那条（模型这一轮最后读到的内容）。
    const messages = sentMessages(h.chatMultimodal);
    expect(messages[messages.length - 1]).toBe(digests[0]);
    // 既有 system 段与用户步骤都还在（注入是追加，不是替换）。
    expect(messages[0].role).toBe("system");
    expect(messages.some((m) => m.content === "开始干活")).toBe(true);
  });

  it("摘要最多 5 条：端口无视 limit 回 9 条也只注入 5 条", async () => {
    const rows = Array.from({ length: 9 }, (_v, index) =>
      workItemRow({ id: `item-${index}`, title: `单子 ${index}` }),
    );
    const port = fakePort(rows);
    setWorkItemReadPort(port);
    const h = harness();

    await h.runtime.run("sess-digest");

    // 端口是按「摘要只要 5 条」的预算去问的。
    expect(port.listByEmployee).toHaveBeenCalledWith(EMP, {
      limit: WORK_ITEM_DIGEST_MAX_ITEMS,
    });
    const text = String(digestMessages(h.chatMultimodal)[0]?.content ?? "");
    expect(
      text.split("\n").filter((line) => line.startsWith("- ")).length,
    ).toBeLessThanOrEqual(WORK_ITEM_DIGEST_MAX_ITEMS);
  });

  it("摘要整段 ≤800 字符（超长标题也压不爆预算）", async () => {
    setWorkItemReadPort(
      fakePort(
        Array.from({ length: 9 }, (_v, index) =>
          workItemRow({
            id: `item-${index}`,
            title: "很长的标题".repeat(40),
            externalRef: "x".repeat(200),
          }),
        ),
      ),
    );
    const h = harness();

    await h.runtime.run("sess-digest");

    const text = String(digestMessages(h.chatMultimodal)[0]?.content ?? "");
    expect(text.length).toBeGreaterThan(0);
    expect(text.length).toBeLessThanOrEqual(800);
  });

  it("反证：端口在场但会话无员工主体 ⇒ 不注入，messages 与无端口时逐字相同", async () => {
    // 基线：同一份会话形状（同样解析不出员工主体的 contextJson），无端口。
    resetWorkItemReadPort();
    const sessionOver = { contextJson: { sopId: "x" } };
    const baseline = harness(sessionOver);
    await baseline.runtime.run("sess-digest");
    const baselineMessages = sentMessages(baseline.chatMultimodal);
    expect(digestMessages(baseline.chatMultimodal)).toHaveLength(0);

    // 端口装上了，但主体仍不可证明 ⇒ 结果必须与上面那份基线一模一样
    //（「无端口 / 无主体 ⇒ 行为与改造前逐字相同」的唯一可执行证据）。
    const port = fakePort([workItemRow()]);
    setWorkItemReadPort(port);
    const noSubject = harness(sessionOver);
    await noSubject.runtime.run("sess-digest");

    expect(port.listByEmployee).not.toHaveBeenCalled();
    expect(sentMessages(noSubject.chatMultimodal)).toEqual(baselineMessages);
  });

  it("反证：createdBy 为空（主体不可证明）⇒ 零注入", async () => {
    const port = fakePort([workItemRow()]);
    setWorkItemReadPort(port);
    const h = harness({ createdBy: null });

    await h.runtime.run("sess-digest");

    expect(port.listByEmployee).not.toHaveBeenCalled();
    expect(digestMessages(h.chatMultimodal)).toHaveLength(0);
  });

  it("值守会话（system:employee_duty）也注入——那是待办最该被看见的路径", async () => {
    setWorkItemReadPort(
      fakePort([workItemRow({ id: ITEM_2, title: "值守职责产生的单子" })]),
    );
    const h = harness({ createdBy: "system:employee_duty" });

    await h.runtime.run("sess-digest");

    const digests = digestMessages(h.chatMultimodal);
    expect(digests).toHaveLength(1);
    expect(digests[0].content).toContain("值守职责产生的单子");
  });

  it("读口抛错 ⇒ 会话照常跑完（fail-open），只 warn 不注入", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    setWorkItemReadPort({
      listByEmployee: jest.fn(async () => {
        throw new Error("pg down");
      }),
      getForEmployee: jest.fn(async () => null),
    } as never);
    const h = harness();

    const out = await h.runtime.run("sess-digest");

    expect(out.status).toBe("succeeded");
    expect(digestMessages(h.chatMultimodal)).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("pg down"));
  });
});
