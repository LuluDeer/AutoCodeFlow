/**
 * Wave 38（W38-1 · r74 P0-1）：`present` 执行体的单测。
 *
 * 验证级别：**内存替身级**。只证明「参数闸 / 轮次回查 / 服务调用」三条分支逻辑成立，
 * 不证明真实 PG 里 `agent_turn_deliverables` 落行（那需要真 TypeORM + 真 Nest）。
 *
 * 覆盖任务书点名的四类判据：
 *   ① 会话身份只来自 ctx（参数里的 sessionId 被拒）；
 *   ② `recordDeclared` 的入参正确（sessionId 来自 ctx、turnSeq 来自台账回查、无伪造 viewer）；
 *   ③ 无 turnSeq 时**不写库**、返回可读错误；
 *   ④ 空 files / 非对象参数 / 越权参数的拒绝。
 */
import {
  executePresentTool,
  lookupPresentTurnSeq,
  toolCallIdFromIdempotencyKey,
  type PresentStepRepo,
  type PresentToolCallRepo,
  type PresentToolDeps,
} from "../deliverables.tool-handler";

describe("toolCallIdFromIdempotencyKey（幂等键 → toolCallId）", () => {
  it("只认 `${sessionId}:` 前缀，取出剩余部分", () => {
    expect(toolCallIdFromIdempotencyKey("s-1", "s-1:call-abc")).toBe(
      "call-abc",
    );
    // toolCallId 自身可能含冒号：按前缀切片，不按最后一段猜
    expect(toolCallIdFromIdempotencyKey("s-1", "s-1:a:b")).toBe("a:b");
  });

  it("前缀不符 / 空 toolCallId / 非字符串 / sessionId 为空 ⇒ null（fail-closed）", () => {
    expect(toolCallIdFromIdempotencyKey("s-1", "s-2:call-abc")).toBeNull();
    expect(toolCallIdFromIdempotencyKey("s-1", "call-abc")).toBeNull();
    expect(toolCallIdFromIdempotencyKey("s-1", "s-1:   ")).toBeNull();
    expect(toolCallIdFromIdempotencyKey("s-1", "s-1:")).toBeNull();
    expect(toolCallIdFromIdempotencyKey("s-1", undefined)).toBeNull();
    expect(toolCallIdFromIdempotencyKey("s-1", 42)).toBeNull();
    expect(toolCallIdFromIdempotencyKey("", "s-1:call-abc")).toBeNull();
    expect(toolCallIdFromIdempotencyKey("   ", "   :call-abc")).toBeNull();
  });
});

/** 最小仓储替身：只实现 findOne，记录调用实参供形状断言。 */
function repoOf<T>(result: T | Error): {
  findOne: jest.Mock;
} {
  return {
    findOne: jest.fn(async () => {
      if (result instanceof Error) throw result;
      return result;
    }),
  };
}

describe("lookupPresentTurnSeq（台账 → 本轮 seq）", () => {
  it("正常：toolCall.stepId → step.seq；查询只取需要的两列", async () => {
    const toolCalls = repoOf({ id: "row-1", stepId: "step-1" });
    const steps = repoOf({ id: "step-1", seq: 7 });
    const seq = await lookupPresentTurnSeq(
      toolCalls as unknown as PresentToolCallRepo,
      steps as unknown as PresentStepRepo,
      "s-1",
      "call-1",
    );
    expect(seq).toBe(7);
    expect(toolCalls.findOne).toHaveBeenCalledWith({
      where: { sessionId: "s-1", toolCallId: "call-1" },
      select: { id: true, stepId: true },
    });
    expect(steps.findOne).toHaveBeenCalledWith({
      where: { id: "step-1", sessionId: "s-1" },
      select: { id: true, seq: true },
    });
  });

  it("台账行缺失 / stepId 为空 ⇒ null，且不再查 steps（零额外查询）", async () => {
    for (const row of [null, { id: "row-1", stepId: null }, { id: "row-1" }]) {
      const toolCalls = repoOf(row);
      const steps = repoOf({ id: "step-1", seq: 3 });
      const seq = await lookupPresentTurnSeq(
        toolCalls as unknown as PresentToolCallRepo,
        steps as unknown as PresentStepRepo,
        "s-1",
        "call-1",
      );
      expect(seq).toBeNull();
      expect(steps.findOne).not.toHaveBeenCalled();
    }
  });

  it("step 行缺失 ⇒ null（step 已被清理也不能编造轮次）", async () => {
    const toolCalls = repoOf({ id: "row-1", stepId: "step-1" });
    const steps = repoOf(null);
    expect(
      await lookupPresentTurnSeq(
        toolCalls as unknown as PresentToolCallRepo,
        steps as unknown as PresentStepRepo,
        "s-1",
        "call-1",
      ),
    ).toBeNull();
  });

  it("坏 seq（小数 / 负数 / 字符串 / 缺失）⇒ null（与读面 assertTurnSeq 同口径）", async () => {
    for (const seq of [1.5, -1, "7", undefined, null, Number.NaN]) {
      const toolCalls = repoOf({ id: "row-1", stepId: "step-1" });
      const steps = repoOf({ id: "step-1", seq });
      expect(
        await lookupPresentTurnSeq(
          toolCalls as unknown as PresentToolCallRepo,
          steps as unknown as PresentStepRepo,
          "s-1",
          "call-1",
        ),
      ).toBeNull();
    }
  });

  it("空 sessionId / 空 toolCallId ⇒ null 且零查询", async () => {
    const toolCalls = repoOf({ id: "row-1", stepId: "step-1" });
    const steps = repoOf({ id: "step-1", seq: 3 });
    for (const [sid, tid] of [
      ["", "call-1"],
      ["   ", "call-1"],
      ["s-1", ""],
      ["s-1", "   "],
    ] as const) {
      expect(
        await lookupPresentTurnSeq(
          toolCalls as unknown as PresentToolCallRepo,
          steps as unknown as PresentStepRepo,
          sid,
          tid,
        ),
      ).toBeNull();
    }
    expect(toolCalls.findOne).not.toHaveBeenCalled();
    expect(steps.findOne).not.toHaveBeenCalled();
  });
});

/** 服务层返回值的最小合法形状（`RecordDeliverablesResult` 的 summary 是结构化的）。 */
const RECORDED_VIEW = {
  summary: {
    total: 1,
    added: 0,
    deleted: 0,
    byFile: { "out/report.md": { added: 0, deleted: 0, binary: false } },
  },
  items: [],
  recorded: 1,
  duplicates: 0,
  truncated: 0,
};

/** 执行体替身：记录 recordDeclared 的全部实参，便于断言「没有第四参」。 */
function depsOf(overrides: Partial<PresentToolDeps> = {}): {
  deps: PresentToolDeps;
  recordDeclared: jest.Mock;
  lookupTurnSeq: jest.Mock;
  resolveDeliverables: jest.Mock;
} {
  const recordDeclared = jest.fn(async () => RECORDED_VIEW);
  const lookupTurnSeq = jest.fn(async () => 7);
  const resolveDeliverables = jest.fn(() => ({ recordDeclared }));
  const deps: PresentToolDeps = {
    sessionId: "s-1",
    idempotencyKey: "s-1:call-1",
    lookupTurnSeq,
    resolveDeliverables,
    ...overrides,
  };
  return { deps, recordDeclared, lookupTurnSeq, resolveDeliverables };
}

describe("executePresentTool · 参数闸（空 files / 越权 / 形状）", () => {
  it("参数非对象 / 数组 ⇒ 拒绝，零解析零写入", async () => {
    for (const args of [null, undefined, "files", 42, ["a"]]) {
      const { deps, recordDeclared, resolveDeliverables } = depsOf();
      await expect(executePresentTool(args as never, deps)).rejects.toThrow(
        /参数必须是对象/,
      );
      expect(recordDeclared).not.toHaveBeenCalled();
      expect(resolveDeliverables).not.toHaveBeenCalled();
    }
  });

  it("参数里带 sessionId（越权自证身份）⇒ 硬拒绝，零查询零写入", async () => {
    const { deps, recordDeclared, lookupTurnSeq } = depsOf();
    await expect(
      executePresentTool(
        { files: [{ path: "out/report.md" }], sessionId: "s-2" },
        deps,
      ),
    ).rejects.toThrow(/不接受参数 sessionId/);
    expect(lookupTurnSeq).not.toHaveBeenCalled();
    expect(recordDeclared).not.toHaveBeenCalled();
  });

  it("任何非 files 的未知键都拒绝（不只看 sessionId）", async () => {
    const { deps, recordDeclared } = depsOf();
    await expect(
      executePresentTool(
        { files: [{ path: "a.md" }], turnSeq: 3, viewer: { id: 1 } },
        deps,
      ),
    ).rejects.toThrow(/不接受参数 turnSeq, viewer/);
    expect(recordDeclared).not.toHaveBeenCalled();
  });

  it("files 非数组 / 空数组 ⇒ 拒绝（空声明静默成功比失败更难发现）", async () => {
    const missing = depsOf();
    await expect(executePresentTool({}, missing.deps)).rejects.toThrow(
      /files 必须是数组/,
    );
    const empty = depsOf();
    await expect(executePresentTool({ files: [] }, empty.deps)).rejects.toThrow(
      /files 不能为空/,
    );
    for (const probe of [missing, empty]) {
      expect(probe.recordDeclared).not.toHaveBeenCalled();
      expect(probe.lookupTurnSeq).not.toHaveBeenCalled();
    }
  });

  it("ctx 缺 sessionId ⇒ 拒绝（不写任何交付物，也不伪造会话）", async () => {
    const { deps, recordDeclared } = depsOf({ sessionId: "" });
    await expect(
      executePresentTool({ files: [{ path: "a.md" }] }, deps),
    ).rejects.toThrow(/缺少 sessionId/);
    expect(recordDeclared).not.toHaveBeenCalled();
  });
});

describe("executePresentTool · 无 turnSeq 的行为（拿不到就不写）", () => {
  it("幂等键缺失 ⇒ 可读错误，零查询零写入", async () => {
    const { deps, recordDeclared, lookupTurnSeq } = depsOf({
      idempotencyKey: undefined,
    });
    await expect(
      executePresentTool({ files: [{ path: "a.md" }] }, deps),
    ).rejects.toThrow(/无法确定本次调用的 toolCallId/);
    expect(lookupTurnSeq).not.toHaveBeenCalled();
    expect(recordDeclared).not.toHaveBeenCalled();
  });

  it("幂等键不属于本会话 ⇒ 视为拿不到，零写入", async () => {
    const { deps, recordDeclared } = depsOf({
      idempotencyKey: "s-2:call-1",
    });
    await expect(
      executePresentTool({ files: [{ path: "a.md" }] }, deps),
    ).rejects.toThrow(/无法确定本次调用的 toolCallId/);
    expect(recordDeclared).not.toHaveBeenCalled();
  });

  it("台账回查返回 null ⇒ 可读错误 + 明确不写库（绝不编造第 0 轮）", async () => {
    const { deps, recordDeclared } = depsOf({
      lookupTurnSeq: jest.fn(async () => null),
    });
    await expect(
      executePresentTool({ files: [{ path: "a.md" }] }, deps),
    ).rejects.toThrow(/无法确定本轮轮次号/);
    expect(recordDeclared).not.toHaveBeenCalled();
    // 错误文案必须让模型知道「重试无用」
    await expect(
      executePresentTool({ files: [{ path: "a.md" }] }, deps),
    ).rejects.toThrow(/请勿重试/);
  });
});

describe("executePresentTool · 正常路径与失败透传", () => {
  it("recordDeclared 收到 (ctx.sessionId, 回查 turnSeq, files)，且没有第四参 viewer", async () => {
    const files = [
      { path: "./out/report.md", display: "周报" },
      { path: "out/data.csv" },
    ];
    const { deps, recordDeclared, lookupTurnSeq } = depsOf();
    const result = await executePresentTool({ files }, deps);
    expect(lookupTurnSeq).toHaveBeenCalledWith("call-1");
    expect(recordDeclared).toHaveBeenCalledTimes(1);
    expect(recordDeclared).toHaveBeenCalledWith("s-1", 7, files);
    // 第四参 viewer 缺失（undefined = 内部可信调用；不伪造 AuthUser）
    expect(recordDeclared.mock.calls[0]).toHaveLength(3);
    expect(result).toMatchObject({ recorded: 1, duplicates: 0, truncated: 0 });
  });

  it("sessionId 只来自 ctx：ctx 与参数里的值不同时只写 ctx 的会话", async () => {
    const { deps, recordDeclared } = depsOf();
    await executePresentTool(
      { files: [{ path: "a.md" }], sessionId: "s-attacker" },
      deps,
    ).catch(() => undefined);
    expect(recordDeclared).not.toHaveBeenCalled();
    await executePresentTool({ files: [{ path: "a.md" }] }, deps);
    expect(recordDeclared).toHaveBeenCalledWith("s-1", 7, [{ path: "a.md" }]);
  });

  it("服务层拒绝（如路径逃逸）原样透传为可读错误，不回吞成成功", async () => {
    const recordDeclared = jest.fn(async () => {
      throw Object.assign(
        new Error("交付文件路径无效或超出工作区：../etc/passwd"),
        {
          errorCode: "DELIVERABLES_INVALID_PATH",
        },
      );
    });
    const { deps } = depsOf({
      resolveDeliverables: () => ({ recordDeclared }),
    });
    await expect(
      executePresentTool({ files: [{ path: "../etc/passwd" }] }, deps),
    ).rejects.toThrow(/交付文件路径无效或超出工作区/);
  });
});
