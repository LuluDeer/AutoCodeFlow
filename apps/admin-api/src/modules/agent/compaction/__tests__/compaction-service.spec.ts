import type { Repository } from "typeorm";

import type { MultimodalRequest } from "../../../ai/ai.service";
import { AgentCompactionService } from "../agent-compaction.service";
import {
  estimateCompactionTokens,
  type CompactionPlannerStep,
} from "../compaction-planner";
import { buildFallbackCompactionSummary } from "../compaction-summary";
import type { AgentSessionCompaction } from "../entities/agent-session-compaction.entity";

const SID = "11111111-1111-4111-8111-111111111111";

class InMemoryCompactionRepository {
  rows: AgentSessionCompaction[] = [];
  private nextId = 0;
  saveCalls = 0;

  create(input: Partial<AgentSessionCompaction>): AgentSessionCompaction {
    return { ...input } as AgentSessionCompaction;
  }

  async save(row: AgentSessionCompaction): Promise<AgentSessionCompaction> {
    this.saveCalls += 1;
    if (!row.id) {
      this.nextId += 1;
      row.id = `00000000-0000-4000-8000-${String(this.nextId).padStart(12, "0")}`;
    }
    if (!row.createdAt)
      row.createdAt = new Date(1_700_000_000_000 + this.nextId);
    this.rows.push(row);
    return row;
  }

  async find(options?: {
    where?: { sessionId?: string };
  }): Promise<AgentSessionCompaction[]> {
    const sid = options?.where?.sessionId;
    return this.rows
      .filter((row) => sid === undefined || row.sessionId === sid)
      .slice()
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  async findOne(options?: {
    where?: { sessionId?: string; id?: string; status?: string };
    order?: { createdAt?: "ASC" | "DESC"; id?: "ASC" | "DESC" };
  }): Promise<AgentSessionCompaction | null> {
    const where = options?.where ?? {};
    const matched = this.rows.filter(
      (row) =>
        (where.id === undefined || row.id === where.id) &&
        (where.sessionId === undefined || row.sessionId === where.sessionId) &&
        (where.status === undefined || row.status === where.status),
    );
    if (matched.length === 0) return null;
    if (options?.order?.createdAt === "DESC") {
      matched.sort((a, b) => {
        const diff = b.createdAt.getTime() - a.createdAt.getTime();
        return diff !== 0 ? diff : b.id.localeCompare(a.id);
      });
    }
    return matched[0] ?? null;
  }
}

function largeSteps(): CompactionPlannerStep[] {
  const steps: CompactionPlannerStep[] = [
    { seq: 1, role: "system", content: "system rules" },
  ];
  for (let i = 2; i <= 12; i += 1) {
    steps.push({ seq: i, role: "user", content: "历史内容".repeat(20) });
  }
  return steps;
}

function harness(
  steps: CompactionPlannerStep[],
  aiService?: { chatMultimodal: jest.Mock },
) {
  const repo = new InMemoryCompactionRepository();
  const listSteps = jest.fn(async () => steps);
  const sessions = { listSteps } as unknown as {
    listSteps: typeof listSteps;
  };
  const service = new AgentCompactionService(
    repo as unknown as Repository<AgentSessionCompaction>,
    sessions as never,
    aiService as never,
  );
  return { service, repo, listSteps };
}

describe("AgentCompactionService · 账本写入", () => {
  it("低于阈值 → skipped，不写账本", async () => {
    const { service, repo, listSteps } = harness([
      { seq: 1, role: "system", content: "rules" },
      { seq: 2, role: "user", content: "hello" },
    ]);
    const result = await service.runCompaction(SID);
    expect(result.status).toBe("skipped");
    expect(result.skipped).toBe(true);
    expect(result.reason).toBe("below-threshold");
    expect(result.compaction).toBeNull();
    expect(repo.rows).toHaveLength(0);
    expect(repo.saveCalls).toBe(0);
    expect(listSteps).toHaveBeenCalledWith(SID);
  });

  it("达到阈值 → 写一行账本并返回（字段齐全）", async () => {
    const steps = largeSteps();
    const tokenBefore = estimateCompactionTokens(steps);
    const { service, repo } = harness(steps);
    const result = await service.runCompaction(SID, {
      summaryText: "Early steps summarized.",
      model: "test-model",
      createdBy: "user:alice",
      contextWindow: tokenBefore - 1,
      thresholdRatio: 1,
    });

    expect(result.status).toBe("compacted");
    expect(result.skipped).toBe(false);
    expect(result.reason).toBeNull();
    expect(result.dryRun).toBe(false);
    expect(result.compaction).not.toBeNull();
    expect(repo.rows).toHaveLength(1);

    const row = repo.rows[0];
    expect(row).toBe(result.compaction);
    expect(row.id).toBeTruthy();
    expect(row.sessionId).toBe(SID);
    expect(row.startSeq).toBe(result.plan.startSeq);
    expect(row.endSeq).toBe(result.plan.endSeq);
    expect(row.shadowedSeqs).toEqual(result.plan.shadowedSeqs);
    expect(row.shadowedSeqs.length).toBeGreaterThan(0);
    expect(row.summaryText).toBe("Early steps summarized.");
    expect(row.tokenBefore).toBe(tokenBefore);
    expect(row.tokenAfter).toBe(result.plan.tokenAfter);
    expect(row.tokenAfter).toBeLessThan(row.tokenBefore);
    expect(row.model).toBe("test-model");
    expect(row.status).toBe("ok");
    expect(row.createdBy).toBe("user:alice");
    expect(row.createdAt).toBeInstanceOf(Date);
  });

  it("无 summaryText → 确定性 fallback 摘要（同输入同输出）", async () => {
    const steps = largeSteps();
    const tokenBefore = estimateCompactionTokens(steps);
    const { service } = harness(steps);
    const input = { contextWindow: tokenBefore - 1, thresholdRatio: 1 };
    const first = await service.runCompaction(SID, input);
    const second = await service.runCompaction(SID, input);

    expect(first.status).toBe("compacted");
    expect(first.compaction!.summaryText).toBe(
      buildFallbackCompactionSummary(steps, first.plan.shadowedSeqs),
    );
    expect(first.compaction!.summaryText).toContain("历史内容");
    expect(second.compaction!.summaryText).toBe(first.compaction!.summaryText);
  });

  it("dryRun 只出计划，不写账本", async () => {
    const steps = largeSteps();
    const tokenBefore = estimateCompactionTokens(steps);
    const { service, repo } = harness(steps);
    const result = await service.runCompaction(SID, {
      contextWindow: tokenBefore - 1,
      thresholdRatio: 1,
      dryRun: true,
    });
    expect(result.status).toBe("dry_run");
    expect(result.dryRun).toBe(true);
    expect(result.compaction).toBeNull();
    expect(result.plan.needed).toBe(true);
    expect(repo.rows).toHaveLength(0);
  });

  it("list 只返回该会话的账本；getById 跨会话取不到", async () => {
    const steps = largeSteps();
    const tokenBefore = estimateCompactionTokens(steps);
    const { service, repo } = harness(steps);
    await service.runCompaction(SID, {
      summaryText: "first",
      contextWindow: tokenBefore - 1,
      thresholdRatio: 1,
    });
    repo.rows.push({
      ...repo.rows[0],
      id: "00000000-0000-4000-8000-999999999999",
      sessionId: "22222222-2222-4222-8222-222222222222",
    });

    const rows = await service.list(SID);
    expect(rows).toHaveLength(1);
    expect(rows[0].sessionId).toBe(SID);
    expect(await service.getById(SID, repo.rows[0].id)).not.toBeNull();
    expect(
      await service.getById(SID, "00000000-0000-4000-8000-999999999999"),
    ).toBeNull();
  });

  it("非法 thresholdRatio → COMPACTION_INVALID_INPUT", async () => {
    const { service, repo } = harness(largeSteps());
    await expect(
      service.runCompaction(SID, { thresholdRatio: 0 }),
    ).rejects.toMatchObject({ errorCode: "COMPACTION_INVALID_INPUT" });
    expect(repo.rows).toHaveLength(0);
    expect(service.isCompactionInFlight(SID)).toBe(false);
  });
});

describe("AgentCompactionService · W45-2 LLM 摘要、并发锁、余量判定与锚点应用", () => {
  it("注入 AiService 时默认走快速 analysis 路由生成 6 节结构化摘要", async () => {
    const steps = largeSteps();
    const tokenBefore = estimateCompactionTokens(steps);
    const structuredSummary = [
      "## 目标",
      "排查任务超时并修复配置",
      "## 已验证事实",
      "步骤 2-4 确认超时由连接池上限触发",
      "## 已产生副作用",
      "已更新任务配置（taskId=t-1）",
      "## 失败路径",
      "重启节点未缓解问题",
      "## 未完成清单",
      "复测最新一次执行日志",
      "## 关键路径或 ID",
      "taskId=t-1, [SPILL:12345678-1234-4123-8123-123456789012]",
    ].join("\n");
    const chatMultimodal = jest.fn(async (_req: MultimodalRequest) => ({
      content: `\`\`\`markdown\n${structuredSummary}\n\`\`\``,
      model: "qwen-turbo-fast",
      usage: { tokensIn: 400, tokensOut: 120 },
    }));

    const { service, repo } = harness(steps, { chatMultimodal });
    const result = await service.runCompaction(SID, {
      contextWindow: tokenBefore - 1,
      thresholdRatio: 1,
      createdBy: "runtime:auto",
    });

    expect(result.status).toBe("compacted");
    expect(chatMultimodal).toHaveBeenCalledTimes(1);
    const req = chatMultimodal.mock.calls[0]![0];
    expect(req.purpose).toBe("analysis");
    expect(req.sessionId).toBe(SID);
    expect(req.messages[0].role).toBe("system");
    expect(req.messages[0].content).toContain("## 目标");
    expect(req.messages[0].content).toContain("## 已验证事实");
    expect(req.messages[0].content).toContain("## 已产生副作用");
    expect(req.messages[0].content).toContain("## 失败路径");
    expect(req.messages[0].content).toContain("## 未完成清单");
    expect(req.messages[0].content).toContain("## 关键路径或 ID");
    expect(result.compaction!.summaryText).toBe(structuredSummary);
    expect(result.compaction!.model).toBe("qwen-turbo-fast");
    expect(repo.rows).toHaveLength(1);
  });

  it("LLM 报错或返回空内容时无缝降级到确定性 buildFallbackCompactionSummary", async () => {
    const steps = largeSteps();
    const tokenBefore = estimateCompactionTokens(steps);

    const failingAi = {
      chatMultimodal: jest.fn(async () => {
        throw new Error("provider 503 overloaded");
      }),
    };
    const { service: svcErr } = harness(steps, failingAi);
    const errRes = await svcErr.runCompaction(SID, {
      contextWindow: tokenBefore - 1,
      thresholdRatio: 1,
    });
    expect(errRes.status).toBe("compacted");
    expect(errRes.compaction!.summaryText).toBe(
      buildFallbackCompactionSummary(steps, errRes.plan.shadowedSeqs),
    );

    const emptyAi = {
      chatMultimodal: jest.fn(async () => ({
        content: "   ",
        model: "",
        usage: { tokensIn: 0, tokensOut: 0 },
      })),
    };
    const { service: svcEmpty } = harness(steps, emptyAi);
    const emptyRes = await svcEmpty.runCompaction(SID, {
      contextWindow: tokenBefore - 1,
      thresholdRatio: 1,
    });
    expect(emptyRes.status).toBe("compacted");
    expect(emptyRes.compaction!.summaryText).toBe(
      buildFallbackCompactionSummary(steps, emptyRes.plan.shadowedSeqs),
    );
  });

  it("会话级内存互斥锁防并发双写；结束后自动释放且不阻塞其他会话", async () => {
    const steps = largeSteps();
    const tokenBefore = estimateCompactionTokens(steps);
    let releaseLlm!: () => void;
    const llmStarted = new Promise<void>((resolve) => {
      releaseLlm = resolve;
    });
    let notifyCalled!: () => void;
    const calledPromise = new Promise<void>((resolve) => {
      notifyCalled = resolve;
    });

    const chatMultimodal = jest.fn(async () => {
      notifyCalled();
      await llmStarted;
      return {
        content: "## 目标\n已汇总",
        model: "fast-model",
        usage: { tokensIn: 100, tokensOut: 40 },
      };
    });

    const { service, repo } = harness(steps, { chatMultimodal });
    const firstPromise = service.runCompaction(SID, {
      contextWindow: tokenBefore - 1,
      thresholdRatio: 1,
    });
    await calledPromise;
    expect(service.isCompactionInFlight(SID)).toBe(true);

    // 同一会话并发触发 → 立刻 skipped(in-flight)，不调用 LLM、不写第二行。
    const concurrent = await service.runCompaction(SID, {
      contextWindow: tokenBefore - 1,
      thresholdRatio: 1,
    });
    expect(concurrent.status).toBe("skipped");
    expect(concurrent.skipped).toBe(true);
    expect(concurrent.reason).toBe("in-flight");
    expect(concurrent.compaction).toBeNull();
    expect(chatMultimodal).toHaveBeenCalledTimes(1);

    releaseLlm();
    const first = await firstPromise;
    expect(first.status).toBe("compacted");
    expect(repo.rows).toHaveLength(1);
    expect(service.isCompactionInFlight(SID)).toBe(false);
  });

  it("shouldTriggerCompaction 按窗口余量触发而不盲扣输出上限", () => {
    const { service } = harness([]);
    // 24k 默认余量 = min(16k, 24k * 0.2) = 4.8k → 阈值 19.2k
    expect(service.shouldTriggerCompaction(19_200, 24_000)).toBe(false);
    expect(service.shouldTriggerCompaction(19_201, 24_000)).toBe(true);
    // 128k 默认余量 = 16k → 阈值 112k（不因 0.8 比例或盲扣大输出上限而过早在 102.4k 压缩）
    expect(service.shouldTriggerCompaction(105_000, 128_000)).toBe(false);
    expect(service.shouldTriggerCompaction(112_000, 128_000)).toBe(false);
    expect(service.shouldTriggerCompaction(112_001, 128_000)).toBe(true);
    // 显式指定 headroomTokens
    expect(service.shouldTriggerCompaction(90_000, 100_000, 10_000)).toBe(
      false,
    );
    expect(service.shouldTriggerCompaction(90_001, 100_000, 10_000)).toBe(true);
    // 边界非法值安全返回 false
    expect(service.shouldTriggerCompaction(0, 24_000)).toBe(false);
    expect(service.shouldTriggerCompaction(-1, 24_000)).toBe(false);
    expect(service.shouldTriggerCompaction(1000, 0)).toBe(false);
  });

  it("applyLatestCompactionToSteps 将旧步骤替换为稳定单条摘要前缀，保持 KV Cache 前缀稳定并防止悬空 tool 消息", async () => {
    const steps: CompactionPlannerStep[] = [
      { seq: 1, role: "system", content: "system rules" },
      { seq: 2, role: "user", content: "第一轮需求" },
      {
        seq: 3,
        role: "assistant",
        content: "",
        toolCallsJson: [
          {
            id: "call_old_1",
            type: "function",
            function: { name: "list_tasks", arguments: "{}" },
          },
        ],
      },
      { seq: 4, role: "tool", content: "old result", toolCallId: "call_old_1" },
      { seq: 5, role: "user", content: "第二轮问题" },
      { seq: 6, role: "assistant", content: "第二轮答复" },
    ];
    const { service, repo } = harness(steps);

    // 无锚点时原样返回
    expect(await service.applyLatestCompactionToSteps(SID, steps)).toEqual(
      steps,
    );

    // 写入一条压缩锚点覆盖 seq 2..4（故意漏写 seq 4 以验证悬空 tool 兜底）
    await repo.save(
      repo.create({
        sessionId: SID,
        startSeq: 2,
        endSeq: 4,
        shadowedSeqs: [2, 3],
        summaryText: "## 目标\n验证锚点压缩",
        tokenBefore: 1000,
        tokenAfter: 200,
        model: "fast-model",
        status: "ok",
        createdBy: "runtime:auto",
      }),
    );

    const applied1 = await service.applyLatestCompactionToSteps(SID, steps);
    expect(applied1.map((s) => s.role)).toEqual([
      "system",
      "user",
      "user",
      "assistant",
    ]);
    expect(applied1[0].seq).toBe(1);
    expect(applied1[1].content).toContain("[上下文压缩摘要]");
    expect(applied1[1].content).toContain("seq 2–4");
    expect(applied1[1].content).toContain("## 目标\n验证锚点压缩");
    // 关联的悬空 seq 4 tool 步已被一并剔除，保留 seq 5/6
    expect(applied1.slice(2).map((s) => s.seq)).toEqual([5, 6]);

    // 后续追加新步骤后，摘要前缀与原保留前缀逐字节不变（KV Cache 友好）
    const nextTurnSteps = [
      ...steps,
      { seq: 7, role: "user", content: "第三轮追问" },
    ];
    const applied2 = await service.applyLatestCompactionToSteps(
      SID,
      nextTurnSteps,
    );
    expect(applied2[1].content).toBe(applied1[1].content);
    expect(applied2.slice(0, 4).map((s) => s.content)).toEqual(
      applied1.map((s) => s.content),
    );
    expect(applied2[4].seq).toBe(7);
  });
});
