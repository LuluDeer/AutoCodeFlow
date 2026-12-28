/**
 * W39-5（W38 遗留 B）：轮末工作区变更回写的单测。
 *
 * 验证级别：**内存替身级**。只证明「事实提取 / 轮次号判定 / 跳过分支 / 异常吞咽」
 * 四条判据成立，不证明真实 PG 里 `agent_turn_deliverables` 落行（那需要真
 * TypeORM + 真 Nest），也不证明生产工具面真的会产出 `writtenFiles`（今天没有——
 * 见切片报告的诚实边界）。
 *
 * 任务书点名的四类判据逐条对应下面的 describe：
 *   ① 有变更 ⇒ 写一行（入参 sessionId/turnSeq/文件清单正确）；
 *   ② 无变更 ⇒ 零写；
 *   ③ 异常 ⇒ 不影响回合结束（不抛）+ warn；
 *   ④ turnSeq 取不到 ⇒ 跳过，且**不硬编码 0**（连台账读都不发生）。
 */
import { AgentRuntimeService } from "../../runtime/agent-runtime.service";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import type { AgentDeliverablesService } from "../deliverables.service";
import {
  collectWorkspaceChangeFiles,
  isTurnSeq,
  recordTurnWorkspaceChanges,
  TurnWorkspaceChangesRecorder,
  WORKSPACE_CHANGE_FACT_FIELD,
  type TurnToolCallFact,
  type TurnWorkspaceChangesDeps,
} from "../workspace-changes.turn-hook";

type Any = Record<string, any>;

/** `recordWorkspaceChanges` 的替身（只实现一法，返回带 recorded 的结果）。 */
function recordOf(behavior: { recorded?: number } | Error = {}): {
  recordWorkspaceChanges: jest.Mock;
} {
  return {
    recordWorkspaceChanges: jest.fn(async () => {
      if (behavior instanceof Error) throw behavior;
      return { recorded: behavior.recorded ?? 1, items: [], summary: {} };
    }),
  };
}

/** 完整的 deps 替身：默认「一轮两文件、服务层写成功」。 */
function depsOf(over: Partial<TurnWorkspaceChangesDeps> & Any = {}): Any {
  const warn = jest.fn();
  const resolveChangedFiles =
    over.resolveChangedFiles ??
    jest.fn(async () => [{ path: "src/a.ts" }, { path: "src/b.ts" }]);
  return {
    sessionId: "sess-1",
    turnSeq: 7,
    resolveChangedFiles,
    record: recordOf(),
    warn,
    warnMock: warn,
    resolveMock: resolveChangedFiles,
    ...over,
  };
}

describe("collectWorkspaceChangeFiles（台账事实 → 变更文件）", () => {
  const field = WORKSPACE_CHANGE_FACT_FIELD;

  it("只认 status=ok 的调用：denied / awaiting_approval / in_flight / error 一律不算", () => {
    const calls: TurnToolCallFact[] = [
      { status: "ok", resultJson: { [field]: ["src/ok.ts"] } },
      { status: "denied", resultJson: { [field]: ["src/denied.ts"] } },
      {
        status: "awaiting_approval",
        resultJson: { [field]: ["src/awaiting.ts"] },
      },
      { status: "in_flight", resultJson: { [field]: ["src/inflight.ts"] } },
      { status: "error", resultJson: { [field]: ["src/error.ts"] } },
    ];
    expect(collectWorkspaceChangeFiles(calls)).toEqual([{ path: "src/ok.ts" }]);
  });

  it("字段缺席 / 非数组 / 非对象调用 ⇒ 零事实（不猜、不从参数编造）", () => {
    expect(collectWorkspaceChangeFiles([])).toEqual([]);
    expect(collectWorkspaceChangeFiles(undefined)).toEqual([]);
    expect(
      collectWorkspaceChangeFiles([{ status: "ok", resultJson: null }]),
    ).toEqual([]);
    expect(
      collectWorkspaceChangeFiles([
        { status: "ok", resultJson: { [field]: "x" } },
      ]),
    ).toEqual([]);
    // 无 status 的存量行也不算：判断「写没写」必须有成功状态这一列。
    expect(
      collectWorkspaceChangeFiles([{ resultJson: { [field]: ["src/a.ts"] } }]),
    ).toEqual([]);
  });

  it("字符串条目归一化 + 按规范化路径去重 + 拒绝 .. 逃逸", () => {
    const calls: TurnToolCallFact[] = [
      {
        status: "ok",
        resultJson: {
          [field]: ["src/./a.ts", "src/a.ts", "../escape.ts", "  ", 42],
        },
      },
      { status: "ok", resultJson: { [field]: ["src/b.ts"] } },
    ];
    expect(collectWorkspaceChangeFiles(calls)).toEqual([
      { path: "src/a.ts" },
      { path: "src/b.ts" },
    ]);
  });

  it("对象条目原样透传（added/deleted/binary/hash 由服务层判，这里不实现第二套）", () => {
    const calls: TurnToolCallFact[] = [
      {
        status: "ok",
        resultJson: {
          [field]: [
            {
              path: "lib/c.js",
              display: "lib/c.js",
              added: 3,
              deleted: 1,
              beforeHash: "abc",
            },
          ],
        },
      },
    ];
    expect(collectWorkspaceChangeFiles(calls)).toEqual([
      {
        path: "lib/c.js",
        display: "lib/c.js",
        added: 3,
        deleted: 1,
        beforeHash: "abc",
      },
    ]);
  });

  it("超过 200 文件上限时先截断（剩下的服务层也会判 truncated）", () => {
    const calls: TurnToolCallFact[] = [
      {
        status: "ok",
        resultJson: {
          [field]: Array.from({ length: 260 }, (_v, i) => `f/${i}.ts`),
        },
      },
    ];
    const files = collectWorkspaceChangeFiles(calls);
    expect(files).toHaveLength(200);
    expect(files[0].path).toBe("f/0.ts");
    expect(files[199].path).toBe("f/199.ts");
  });
});

describe("isTurnSeq（轮次号口径：非负整数）", () => {
  it("接受 0 与正整数，拒绝负数 / 小数 / 非数 / 超 int4 / 字符串", () => {
    expect(isTurnSeq(0)).toBe(true);
    expect(isTurnSeq(1)).toBe(true);
    expect(isTurnSeq(2_147_483_647)).toBe(true);
    expect(isTurnSeq(-1)).toBe(false);
    expect(isTurnSeq(1.5)).toBe(false);
    expect(isTurnSeq(Number.NaN)).toBe(false);
    expect(isTurnSeq(2_147_483_648)).toBe(false);
    expect(isTurnSeq("3")).toBe(false);
    expect(isTurnSeq(null)).toBe(false);
    expect(isTurnSeq(undefined)).toBe(false);
  });
});

describe("recordTurnChanges（轮末回写）", () => {
  it("① 有变更 ⇒ 按 (sessionId, turnSeq, 文件清单) 写一次", async () => {
    const deps = depsOf();
    const out = await recordTurnWorkspaceChanges(
      deps as unknown as TurnWorkspaceChangesDeps,
    );

    expect(out).toEqual({ recorded: 1, skipped: null });
    const record = (deps.record as Any).recordWorkspaceChanges as jest.Mock;
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith("sess-1", 7, [
      { path: "src/a.ts" },
      { path: "src/b.ts" },
    ]);
    expect(deps.warnMock).not.toHaveBeenCalled();
  });

  it("② 无变更 ⇒ 零写，且不算错误（不刷 warn）", async () => {
    const deps = depsOf({ resolveChangedFiles: jest.fn(async () => []) });
    const out = await recordTurnWorkspaceChanges(
      deps as unknown as TurnWorkspaceChangesDeps,
    );

    expect(out).toEqual({ recorded: 0, skipped: "no_changes" });
    expect((deps.record as Any).recordWorkspaceChanges).not.toHaveBeenCalled();
    expect(deps.warnMock).not.toHaveBeenCalled();
  });

  it("② 事实源缺席（返回 null / undefined）也按「无变更」处理，不写", async () => {
    for (const empty of [null, undefined]) {
      const deps = depsOf({ resolveChangedFiles: jest.fn(async () => empty) });
      const out = await recordTurnWorkspaceChanges(
        deps as unknown as TurnWorkspaceChangesDeps,
      );
      expect(out).toEqual({ recorded: 0, skipped: "no_changes" });
      expect(
        (deps.record as Any).recordWorkspaceChanges,
      ).not.toHaveBeenCalled();
    }
  });

  it("③ 服务层抛错 ⇒ 不抛（回合结束不受影响）+ warn 带原因", async () => {
    const deps = depsOf({ record: recordOf(new Error("db down")) });
    await expect(
      recordTurnWorkspaceChanges(deps as unknown as TurnWorkspaceChangesDeps),
    ).resolves.toEqual({ recorded: 0, skipped: "error" });
    expect(deps.warnMock).toHaveBeenCalledTimes(1);
    expect(String(deps.warnMock.mock.calls[0][0])).toContain("db down");
    expect(String(deps.warnMock.mock.calls[0][0])).toContain("sess-1");
  });

  it("③ 取事实本身抛错 ⇒ 同样吞咽（不写库、不抛）", async () => {
    const deps = depsOf({
      resolveChangedFiles: jest.fn(async () => {
        throw new Error("ledger read failed");
      }),
    });
    await expect(
      recordTurnWorkspaceChanges(deps as unknown as TurnWorkspaceChangesDeps),
    ).resolves.toEqual({ recorded: 0, skipped: "error" });
    expect((deps.record as Any).recordWorkspaceChanges).not.toHaveBeenCalled();
  });

  it("④ turnSeq 取不到 ⇒ 跳过、零写、零台账读（不硬编码 0）", async () => {
    const badTurnSeqs: unknown[] = [undefined, null, -1, 1.5, Number.NaN, "3"];
    for (const turnSeq of badTurnSeqs) {
      const deps = depsOf({ turnSeq } as Any);
      const out = await recordTurnWorkspaceChanges(
        deps as unknown as TurnWorkspaceChangesDeps,
      );
      expect(out).toEqual({ recorded: 0, skipped: "invalid_turn" });
      expect(
        (deps.record as Any).recordWorkspaceChanges,
      ).not.toHaveBeenCalled();
      // 顺序证明：轮次号不合法时**连事实读取都不发生**（不查库）
      expect(deps.resolveMock).not.toHaveBeenCalled();
      expect(deps.warnMock).toHaveBeenCalledTimes(1);
      // 文案里带出真实取值，避免「静默跳过」不可诊断
      expect(String(deps.warnMock.mock.calls[0][0])).toContain("turnSeq=");
    }
  });

  it("④ 会话 id 为空 ⇒ 装配异常跳过（不写、不抛）", async () => {
    const deps = depsOf({ sessionId: "   " });
    await expect(
      recordTurnWorkspaceChanges(deps as unknown as TurnWorkspaceChangesDeps),
    ).resolves.toEqual({ recorded: 0, skipped: "invalid_turn" });
    expect((deps.record as Any).recordWorkspaceChanges).not.toHaveBeenCalled();
    expect(deps.warnMock).toHaveBeenCalledTimes(1);
  });
});

describe("TurnWorkspaceChangesRecorder（端口适配器）", () => {
  const build = (rows: readonly Any[], recorded = 1) => {
    const listToolCalls = jest.fn(async () => rows);
    const deliverables = recordOf({ recorded });
    const warn = jest.fn();
    const recorder = new TurnWorkspaceChangesRecorder({
      deliverables: deliverables as unknown as Pick<
        AgentDeliverablesService,
        "recordWorkspaceChanges"
      >,
      sessions: { listToolCalls } as unknown as Pick<
        AgentSessionService,
        "listToolCalls"
      >,
      warn,
    });
    return { recorder, listToolCalls, deliverables, warn };
  };

  it("只取本轮步的台账行：别步的 writtenFiles 不得记进本轮", async () => {
    const { recorder, deliverables } = build([
      {
        stepId: "step-9",
        status: "ok",
        resultJson: { [WORKSPACE_CHANGE_FACT_FIELD]: ["src/mine.ts"] },
      },
      {
        stepId: "step-10",
        status: "ok",
        resultJson: { [WORKSPACE_CHANGE_FACT_FIELD]: ["src/other-turn.ts"] },
      },
    ]);

    await recorder.recordTurnChanges("sess-1", {
      id: "step-9",
      seq: 9,
    });

    expect(deliverables.recordWorkspaceChanges).toHaveBeenCalledTimes(1);
    expect(deliverables.recordWorkspaceChanges).toHaveBeenCalledWith(
      "sess-1",
      9,
      [{ path: "src/mine.ts" }],
    );
  });

  it("没有 step id ⇒ 不读台账、不写（不猜「最后一行」）", async () => {
    const { recorder, listToolCalls, deliverables } = build([
      {
        stepId: "step-9",
        status: "ok",
        resultJson: { [WORKSPACE_CHANGE_FACT_FIELD]: ["src/mine.ts"] },
      },
    ]);

    await expect(
      recorder.recordTurnChanges("sess-1", { id: null, seq: 9 }),
    ).resolves.toBeUndefined();

    expect(listToolCalls).not.toHaveBeenCalled();
    expect(deliverables.recordWorkspaceChanges).not.toHaveBeenCalled();
  });

  it("step 整个缺席 / seq 取不到 ⇒ 跳过且不读台账", async () => {
    const { recorder, listToolCalls, deliverables } = build([]);

    await recorder.recordTurnChanges("sess-1", null);

    expect(listToolCalls).not.toHaveBeenCalled();
    expect(deliverables.recordWorkspaceChanges).not.toHaveBeenCalled();
  });

  it("契约：底层抛错也不向外抛（端口声明永不抛）", async () => {
    const listToolCalls = jest.fn(async () => {
      throw new Error("boom");
    });
    const recorder = new TurnWorkspaceChangesRecorder({
      deliverables: recordOf() as unknown as Pick<
        AgentDeliverablesService,
        "recordWorkspaceChanges"
      >,
      sessions: { listToolCalls } as unknown as Pick<
        AgentSessionService,
        "listToolCalls"
      >,
      warn: jest.fn(),
    });

    await expect(
      recorder.recordTurnChanges("sess-1", { id: "step-1", seq: 1 }),
    ).resolves.toBeUndefined();
  });
});

/**
 * 接线级：**真 `AgentRuntimeService.run()`** + 本切片的端口/适配器。
 *
 * 为什么放本文件而不是 `agent-runtime.service.spec.ts`：那份共享 spec 的非注释行数
 * **正好等于**体积基线的 ceiling（2684），任何新增都会把棘轮推红，而重签基线是 lead
 * 的决定（切片不得自理）。这里用只覆盖「成功一轮工具调用」的最小替身（运行期实际
 * 只用到 11 个会话方法 + 2 个预算方法 + 2 个 AI 方法），把「挂点在回合收尾被调用」
 * 钉住，同时不动共享文件。
 */
describe("接线：run() 回合收尾回写工作区变更", () => {
  const FACT = WORKSPACE_CHANGE_FACT_FIELD;

  function runtimeFake(toolCallRows: readonly Any[] = []): Any {
    const session: Any = {
      id: "sess-1",
      status: "pending",
      totalSteps: 0,
      budgetJson: null,
      contextJson: null,
      waitingFor: null,
      startedAt: new Date(),
      contextFoldStreak: 0,
    };
    const appended: Any[] = [];
    const finished: Any[] = [];
    const sessionService = {
      requireById: jest.fn(async () => session),
      markRunning: jest.fn(async () => true),
      listSteps: jest.fn(async () => []),
      getUsage: jest.fn(async () => ({
        steps: appended.length,
        tokensIn: 0,
        tokensOut: 0,
        wallClockMs: 0,
      })),
      // seq 与生产同口径（从 1 开始）：挂点按本轮 assistant 步的 seq 取 turnSeq。
      appendStep: jest.fn(async (_id: string, input: Any) => {
        appended.push(input);
        return {
          id: `step-${appended.length}`,
          seq: appended.length,
          ...input,
        };
      }),
      finish: jest.fn(async (_id: string, status: string, patch: Any = {}) => {
        finished.push({ status, patch });
        session.status = status;
      }),
      recordToolCall: jest.fn(async (input: Any) => input),
      findToolCall: jest.fn(async () => null),
      updateToolCallByToolCallId: jest.fn(async () => true),
      listToolCalls: jest.fn(async () => toolCallRows),
      tryAppendEvent: jest.fn(async () => null),
      claimAutoResume: jest.fn(async () => false),
      markWaiting: jest.fn(async (_id: string, waitingFor: string) => {
        session.status = "waiting_input";
        session.waitingFor = waitingFor;
      }),
      recordContextFold: jest.fn(async () => undefined),
    };
    const budgetService = {
      check: jest.fn(() => ({ ok: true })),
      resolveContextWindow: jest.fn(() => ({
        maxTokens: 24_000,
        minRecentMessages: 12,
        preemptUnrecoverable: false,
      })),
    };
    const queue: Any[] = [
      {
        content: "",
        toolCalls: [
          { id: "call-1", function: { name: "write_disk", arguments: "{}" } },
        ],
        usage: { tokensIn: 5, tokensOut: 2 },
      },
      {
        content: "改完了",
        toolCalls: [],
        usage: { tokensIn: 3, tokensOut: 4 },
      },
    ];
    const aiService = {
      chatMultimodal: jest.fn(async () => queue.shift()),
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
    // 重试等待走注入的 sleep：真实等待会让用例白跑几秒，而这里要断言的不是定时器
    service.llmRetryOptions = {
      sleep: async () => undefined,
      random: () => 0.5,
    };
    service.setApprovals({ listForSession: jest.fn(async () => []) } as never);
    service.setToolExecutor({
      availableTools: jest.fn(async () => [
        {
          name: "write_disk",
          description: "写工作区",
          parameters: {},
          tier: "write" as const,
        },
      ]),
      execute: jest.fn(async () => ({ content: "已写入", truncated: false })),
    });
    return { service, sessionService, finished, appended };
  }

  /** 接**真适配器**（不是假端口）：证明台账事实真的被用上。 */
  function wirePort(runtime: Any, recordImpl?: jest.Mock): Any {
    const deliverables = {
      recordWorkspaceChanges:
        recordImpl ?? jest.fn(async () => ({ recorded: 1 })),
    };
    const warn = jest.fn();
    runtime.service.setWorkspaceChangesPort(
      new TurnWorkspaceChangesRecorder({
        deliverables: deliverables as never,
        sessions: runtime.sessionService as never,
        warn,
      }),
    );
    return { deliverables, warn };
  }

  it("工具轮收尾 ⇒ 按本轮 seq（=1）回写一次，不是 0 也不是总步数", async () => {
    const runtime = runtimeFake([
      { stepId: "step-1", status: "ok", resultJson: { [FACT]: ["src/a.ts"] } },
      // 别的步的变更不得混进本轮
      {
        stepId: "step-2",
        status: "ok",
        resultJson: { [FACT]: ["src/later.ts"] },
      },
    ]);
    const { deliverables } = wirePort(runtime);

    const out = await runtime.service.run("sess-1");

    expect(out.status).toBe("succeeded");
    expect(deliverables.recordWorkspaceChanges).toHaveBeenCalledTimes(1);
    expect(deliverables.recordWorkspaceChanges).toHaveBeenCalledWith(
      "sess-1",
      1,
      [{ path: "src/a.ts" }],
    );
  });

  it("无结构化事实（今天大多数工具）⇒ 零写，会话照常成功", async () => {
    const runtime = runtimeFake([]);
    const { deliverables } = wirePort(runtime);

    const out = await runtime.service.run("sess-1");

    expect(out.status).toBe("succeeded");
    expect(deliverables.recordWorkspaceChanges).not.toHaveBeenCalled();
  });

  it("回写抛错 ⇒ 回合照样收敛为 succeeded（写交付物是旁路事实）", async () => {
    const runtime = runtimeFake([
      { stepId: "step-1", status: "ok", resultJson: { [FACT]: ["src/a.ts"] } },
    ]);
    const { deliverables, warn } = wirePort(
      runtime,
      jest.fn(async () => {
        throw new Error("db down");
      }),
    );

    const out = await runtime.service.run("sess-1");

    expect(out.status).toBe("succeeded");
    expect(runtime.finished.some((f: Any) => f.status === "succeeded")).toBe(
      true,
    );
    expect(deliverables.recordWorkspaceChanges).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("db down");
  });
});
