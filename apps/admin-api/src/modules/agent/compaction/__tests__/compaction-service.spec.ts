import type { Repository } from "typeorm";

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
    where?: { sessionId?: string; id?: string };
  }): Promise<AgentSessionCompaction | null> {
    const where = options?.where ?? {};
    return (
      this.rows.find(
        (row) =>
          (where.id === undefined || row.id === where.id) &&
          (where.sessionId === undefined || row.sessionId === where.sessionId),
      ) ?? null
    );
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

function harness(steps: CompactionPlannerStep[]) {
  const repo = new InMemoryCompactionRepository();
  const listSteps = jest.fn(async () => steps);
  const sessions = { listSteps } as unknown as {
    listSteps: typeof listSteps;
  };
  const service = new AgentCompactionService(
    repo as unknown as Repository<AgentSessionCompaction>,
    sessions as never,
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
  });
});
