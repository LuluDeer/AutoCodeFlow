import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentStep } from "../../entities/agent-step.entity";
import type { AgentSessionCheckpoint } from "../entities/agent-session-checkpoint.entity";
import { AgentCheckpointService } from "../agent-checkpoint.service";
import {
  AGENT_CHECKPOINT_MAX_SNAPSHOT_BYTES,
  buildAgentSessionCheckpointSnapshot,
} from "../agent-checkpoint-snapshot";

const ALICE: AuthUser = {
  id: 11,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};
const BOB: AuthUser = {
  id: 12,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};
const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SESSION_ID = "22222222-2222-4222-8222-222222222222";

/** 只覆盖 AgentCheckpointService 用到的 Repository 面。 */
class InMemoryCheckpointRepository {
  rows: AgentSessionCheckpoint[] = [];
  private nextId = 1;

  create(values: Partial<AgentSessionCheckpoint>): AgentSessionCheckpoint {
    const id = values.id ?? `checkpoint-${this.nextId++}`;
    return {
      id,
      sessionId: "",
      seq: 0,
      label: null,
      snapshotJson: { steps: [] } as never,
      createdBy: null,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, this.nextId)),
      ...values,
    } as AgentSessionCheckpoint;
  }

  async save(row: AgentSessionCheckpoint): Promise<AgentSessionCheckpoint> {
    if (!row.id) row.id = `checkpoint-${this.nextId++}`;
    this.rows.push(row);
    return row;
  }

  async find(options?: {
    where?: Record<string, unknown>;
    order?: Record<string, string>;
  }): Promise<AgentSessionCheckpoint[]> {
    const where = options?.where ?? {};
    return this.rows.filter((row) =>
      Object.entries(where).every(
        ([key, value]) =>
          (row as unknown as Record<string, unknown>)[key] === value,
      ),
    );
  }

  async findOne(options: {
    where?: Record<string, unknown>;
  }): Promise<AgentSessionCheckpoint | null> {
    const rows = await this.find(options);
    return rows[0] ?? null;
  }
}

function makeStep(
  sessionId: string,
  seq: number,
  role: AgentStep["role"],
  content: string | null,
  extra: Partial<AgentStep> = {},
): AgentStep {
  return {
    id: `step-${sessionId}-${seq}`,
    sessionId,
    seq,
    role,
    content,
    reasoning: null,
    toolCallsJson: null,
    toolCallId: null,
    tokensIn: 0,
    tokensOut: 0,
    latencyMs: 0,
    provider: null,
    model: null,
    summary: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    ...extra,
  } as AgentStep;
}

/** 只覆盖 AgentCheckpointService 用到的 AgentSessionService 面。 */
class FakeAgentSessionService {
  readonly sessions = new Map<string, Record<string, unknown>>();
  readonly steps = new Map<string, AgentStep[]>();
  readonly createInputs: Array<Record<string, unknown>> = [];
  readonly appendCalls: Array<{
    sessionId: string;
    input: Record<string, unknown>;
  }> = [];
  private nextNewSession = 1;
  private nextStepId = 1;

  seedSession(id: string, patch: Record<string, unknown> = {}): void {
    const now = new Date(Date.UTC(2026, 0, 1, 0, 0, this.sessions.size + 1));
    this.sessions.set(id, {
      id,
      kind: "chat",
      status: "succeeded",
      title: `会话 ${id}`,
      triggerSource: "user:alice",
      createdBy: "user:alice",
      parentSessionId: null,
      contextJson: null,
      summary: null,
      errorMessage: null,
      resultJson: null,
      totalSteps: 0,
      totalToolCalls: 0,
      createdAt: now,
      updatedAt: now,
      ...patch,
    });
    this.steps.set(id, []);
  }

  addStep(sessionId: string, step: AgentStep): void {
    const rows = this.steps.get(sessionId) ?? [];
    rows.push(step);
    this.steps.set(sessionId, rows);
    const session = this.sessions.get(sessionId);
    if (session) {
      session.totalSteps = rows.length;
    }
  }

  snapshotOf(sessionId: string): string {
    return JSON.stringify({
      session: this.sessions.get(sessionId) ?? null,
      steps: this.steps.get(sessionId) ?? [],
    });
  }

  async findById(id: string): Promise<Record<string, unknown> | null> {
    return this.sessions.get(id) ?? null;
  }

  async findChildren(
    parentSessionId: string,
  ): Promise<Array<Record<string, unknown>>> {
    return [...this.sessions.values()].filter(
      (s) => s.parentSessionId === parentSessionId,
    );
  }

  async listSteps(sessionId: string): Promise<AgentStep[]> {
    return [...(this.steps.get(sessionId) ?? [])].sort((a, b) => a.seq - b.seq);
  }

  async create(
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const id = `99999999-9999-4999-8999-${String(this.nextNewSession++).padStart(12, "0")}`;
    const now = new Date(Date.UTC(2026, 0, 1, 0, 1, this.nextNewSession));
    const row = {
      id,
      status: "pending",
      title: input.title ?? null,
      kind: input.kind,
      triggerSource: input.triggerSource,
      parentSessionId: input.parentSessionId ?? null,
      contextJson: input.context ?? null,
      createdBy: input.createdBy ?? null,
      summary: null,
      errorMessage: null,
      resultJson: null,
      totalSteps: 0,
      totalToolCalls: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(id, row);
    this.steps.set(id, []);
    this.createInputs.push(input);
    return row;
  }

  async appendStep(
    sessionId: string,
    input: Record<string, unknown>,
  ): Promise<AgentStep> {
    const rows = this.steps.get(sessionId) ?? [];
    const seq = rows.reduce((max, row) => Math.max(max, row.seq), 0) + 1;
    const row = makeStep(
      sessionId,
      seq,
      input.role as AgentStep["role"],
      null,
      {
        id: `appended-${this.nextStepId++}`,
        content: (input.content as string | null) ?? null,
        reasoning: (input.reasoning as string | null) ?? null,
        toolCallsJson: (input.toolCallsJson as unknown[] | null) ?? null,
        toolCallId: (input.toolCallId as string | null) ?? null,
        tokensIn: (input.tokensIn as number) ?? 0,
        tokensOut: (input.tokensOut as number) ?? 0,
        latencyMs: (input.latencyMs as number) ?? 0,
        provider: (input.provider as string | null) ?? null,
        model: (input.model as string | null) ?? null,
        summary: (input.summary as string | null) ?? null,
      },
    );
    rows.push(row);
    this.steps.set(sessionId, rows);
    const session = this.sessions.get(sessionId);
    if (session) {
      session.totalSteps = rows.length;
    }
    this.appendCalls.push({ sessionId, input });
    return row;
  }
}

async function captureError(fn: () => Promise<unknown>): Promise<any> {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  throw new Error("expected promise to reject");
}

describe("AgentCheckpointService (W19 checkpoint slice)", () => {
  let repo: InMemoryCheckpointRepository;
  let sessions: FakeAgentSessionService;
  let audit: { log: jest.Mock };
  let service: AgentCheckpointService;

  beforeEach(() => {
    repo = new InMemoryCheckpointRepository();
    sessions = new FakeAgentSessionService();
    sessions.seedSession(SESSION_ID);
    sessions.addStep(
      SESSION_ID,
      makeStep(SESSION_ID, 1, "user", "请检查执行器"),
    );
    sessions.addStep(
      SESSION_ID,
      makeStep(SESSION_ID, 2, "assistant", "我先看看", {
        toolCallsJson: [
          {
            id: "call-1",
            type: "function",
            function: { name: "get_session_steps", arguments: "{}" },
          },
        ],
      }),
    );
    audit = { log: jest.fn().mockResolvedValue(undefined) };
    service = new AgentCheckpointService(
      repo as never,
      sessions as never,
      audit as never,
    );
  });

  it("createCheckpoint：取当前最大 seq，快照含 steps 摘要 + messageCount，原会话零改动", async () => {
    const before = sessions.snapshotOf(SESSION_ID);

    const checkpoint = await service.createCheckpoint(SESSION_ID, ALICE, {
      label: "  改提示前  ",
    });

    expect(checkpoint.sessionId).toBe(SESSION_ID);
    expect(checkpoint.seq).toBe(2);
    expect(checkpoint.label).toBe("改提示前");
    expect(checkpoint.createdBy).toBe("user:alice");

    const snapshot = checkpoint.snapshotJson;
    expect(snapshot.messageCount).toBe(2);
    expect(snapshot.totalSteps).toBe(2);
    expect(snapshot.truncated).toBe(false);
    expect(snapshot.steps.map((s) => s.seq)).toEqual([1, 2]);
    expect(snapshot.steps.map((s) => s.role)).toEqual(["user", "assistant"]);
    expect(snapshot.steps.map((s) => s.content)).toEqual([
      "请检查执行器",
      "我先看看",
    ]);
    expect(snapshot.steps[1].toolCalls).toHaveLength(1);
    expect(snapshot.steps[1].toolCalls[0].name).toBe("get_session_steps");
    expect(snapshot.steps[1].toolCallCount).toBe(1);

    // 原会话 sessions 行 + steps 行逐字未变，且没往源会话 append 任何 step。
    expect(sessions.snapshotOf(SESSION_ID)).toBe(before);
    expect(sessions.appendCalls).toHaveLength(0);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log.mock.calls[0][0]).toMatchObject({
      action: "agent.session_checkpoint.create",
      resourceId: checkpoint.id,
    });
  });

  it("fork：指定 checkpoint 只复制该 checkpoint 的前缀（checkpoint 之后的新 step 不带）", async () => {
    const checkpoint = await service.createCheckpoint(SESSION_ID, ALICE);
    sessions.addStep(
      SESSION_ID,
      makeStep(SESSION_ID, 3, "assistant", "checkpoint 之后的新步骤"),
    );
    const before = sessions.snapshotOf(SESSION_ID);

    const result = await service.fork(
      SESSION_ID,
      { checkpointId: checkpoint.id },
      ALICE,
    );

    expect(result.newSessionId).not.toBe(SESSION_ID);
    expect(result.kind).toBe("fork");
    expect(result.checkpointId).toBe(checkpoint.id);
    expect(result.checkpointSeq).toBe(2);
    expect(result.copiedSteps).toBe(2);

    const newSteps = await sessions.listSteps(result.newSessionId);
    expect(newSteps.map((s) => [s.seq, s.role, s.content])).toEqual(
      checkpoint.snapshotJson.steps.map((s) => [s.seq, s.role, s.content]),
    );
    expect(newSteps).toHaveLength(2);
    expect(newSteps.some((s) => s.content?.includes("之后的新步骤"))).toBe(
      false,
    );

    const createdInput =
      sessions.createInputs[sessions.createInputs.length - 1]!;
    expect(createdInput.kind).toBe("chat");
    expect(createdInput.triggerSource).toBe("checkpoint:fork");
    expect(createdInput.parentSessionId).toBe(SESSION_ID);
    expect(sessions.snapshotOf(SESSION_ID)).toBe(before);
  });

  it("fork 不传 checkpointId：从当前全量前缀复制", async () => {
    sessions.addStep(
      SESSION_ID,
      makeStep(SESSION_ID, 3, "assistant", "最新一步"),
    );

    const result = await service.fork(SESSION_ID, {}, ALICE);

    expect(result.copiedSteps).toBe(3);
    expect(result.checkpointId).toBeNull();
    expect(
      (await sessions.listSteps(result.newSessionId)).map((s) => s.seq),
    ).toEqual([1, 2, 3]);
  });

  it("rewind：新会话承载 checkpoint 时点的快照前缀，原会话与源 steps 零改动", async () => {
    const checkpoint = await service.createCheckpoint(SESSION_ID, ALICE, {
      label: "回退点",
    });
    sessions.addStep(
      SESSION_ID,
      makeStep(SESSION_ID, 3, "assistant", "错误分支"),
    );
    const before = sessions.snapshotOf(SESSION_ID);

    const result = await service.rewind(
      SESSION_ID,
      { checkpointId: checkpoint.id },
      ALICE,
    );

    expect(result.newSessionId).toBeTruthy();
    expect(result.kind).toBe("rewind");
    expect(result.checkpointSeq).toBe(2);
    expect(result.copiedSteps).toBe(2);

    const newSteps = await sessions.listSteps(result.newSessionId);
    expect(newSteps.map((s) => s.seq)).toEqual([1, 2]);
    expect(newSteps.map((s) => s.content)).toEqual([
      "请检查执行器",
      "我先看看",
    ]);
    expect(newSteps.some((s) => s.content === "错误分支")).toBe(false);

    const createdInput =
      sessions.createInputs[sessions.createInputs.length - 1]!;
    expect(createdInput.triggerSource).toBe("checkpoint:rewind");
    expect(createdInput.parentSessionId).toBe(SESSION_ID);
    expect(createdInput.kind).toBe("chat");
    // 原会话：session 行、steps 行、以及不向源会话 append 的约束全部成立。
    expect(sessions.snapshotOf(SESSION_ID)).toBe(before);
    expect(sessions.appendCalls.every((c) => c.sessionId !== SESSION_ID)).toBe(
      true,
    );
    const lastAuditCall = audit.log.mock.calls[audit.log.mock.calls.length - 1];
    expect(lastAuditCall[0]).toMatchObject({
      action: "agent.session_checkpoint.rewind",
      resourceId: result.newSessionId,
    });
  });

  it("越权 USER 的 create/list/get/rewind/fork 全部同形 404 AGENT_SESSION_NOT_FOUND", async () => {
    const checkpoint = await service.createCheckpoint(SESSION_ID, ALICE);
    for (const fn of [
      () => service.createCheckpoint(SESSION_ID, BOB),
      () => service.list(SESSION_ID, BOB),
      () => service.getCheckpoint(SESSION_ID, checkpoint.id, BOB),
      () => service.rewind(SESSION_ID, { checkpointId: checkpoint.id }, BOB),
      () => service.fork(SESSION_ID, {}, BOB),
    ]) {
      const err = await captureError(fn);
      expect(err.errorCode).toBe("AGENT_SESSION_NOT_FOUND");
      expect(err.getStatus()).toBe(404);
    }
    expect(sessions.createInputs).toHaveLength(0);
    expect(sessions.appendCalls).toHaveLength(0);

    // ADMIN 全量可看（不受 createdBy 限制）。
    await expect(service.list(SESSION_ID, ADMIN)).resolves.toHaveLength(1);
  });

  it("不存在的会话 404；不存在的 checkpoint / 跨会话 checkpoint 404 AGENT_CHECKPOINT_NOT_FOUND", async () => {
    const missingSession = await captureError(() =>
      service.list("33333333-3333-4333-8333-333333333333", ALICE),
    );
    expect(missingSession.errorCode).toBe("AGENT_SESSION_NOT_FOUND");
    expect(missingSession.getStatus()).toBe(404);

    const missingCheckpoint = await captureError(() =>
      service.getCheckpoint(SESSION_ID, "missing-checkpoint", ALICE),
    );
    expect(missingCheckpoint.errorCode).toBe("AGENT_CHECKPOINT_NOT_FOUND");
    expect(missingCheckpoint.getStatus()).toBe(404);

    const checkpoint = await service.createCheckpoint(SESSION_ID, ALICE);
    sessions.seedSession(OTHER_SESSION_ID, { createdBy: "user:alice" });
    const cross = await captureError(() =>
      service.rewind(OTHER_SESSION_ID, { checkpointId: checkpoint.id }, ALICE),
    );
    expect(cross.errorCode).toBe("AGENT_CHECKPOINT_NOT_FOUND");
    expect(cross.getStatus()).toBe(404);
  });

  it("快照有界：超过 200 步只保留最近 200 步，并标注 truncated", async () => {
    const many = Array.from({ length: 250 }, (_, i) =>
      makeStep(
        SESSION_ID,
        i + 1,
        i % 2 ? "assistant" : "user",
        `消息 ${i + 1}`,
      ),
    );
    const snapshot = buildAgentSessionCheckpointSnapshot(many);
    expect(snapshot.steps).toHaveLength(200);
    expect(snapshot.steps[0].seq).toBe(51);
    expect(snapshot.steps[199].seq).toBe(250);
    expect(snapshot.messageCount).toBe(200);
    expect(snapshot.totalSteps).toBe(250);
    expect(snapshot.omittedSteps).toBe(50);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.truncationReason).toBe("max_steps");
  });

  it("快照有界：超过 1MB 时裁剪文本并标注 max_bytes，结果仍可序列化", async () => {
    const huge = [makeStep(SESSION_ID, 1, "user", "x".repeat(2 * 1024 * 1024))];
    const snapshot = buildAgentSessionCheckpointSnapshot(huge);
    expect(
      Buffer.byteLength(JSON.stringify(snapshot), "utf8"),
    ).toBeLessThanOrEqual(AGENT_CHECKPOINT_MAX_SNAPSHOT_BYTES);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.truncationReason).toBe("max_bytes");
  });

  it("label 超 200 字符 → 400 AGENT_CHECKPOINT_INVALID_LABEL；audit 失败不阻断主流程", async () => {
    const err = await captureError(() =>
      service.createCheckpoint(SESSION_ID, ALICE, { label: "a".repeat(201) }),
    );
    expect(err.errorCode).toBe("AGENT_CHECKPOINT_INVALID_LABEL");
    expect(err.getStatus()).toBe(400);
    expect(repo.rows).toHaveLength(0);

    audit.log.mockRejectedValueOnce(new Error("audit db down"));
    const checkpoint = await service.createCheckpoint(SESSION_ID, ALICE);
    expect(checkpoint.id).toBeTruthy();
  });

  it("list 只返回该会话的检查点", async () => {
    const first = await service.createCheckpoint(SESSION_ID, ALICE, {
      label: "a",
    });
    const second = await service.createCheckpoint(SESSION_ID, ALICE, {
      label: "b",
    });
    sessions.seedSession(OTHER_SESSION_ID, { createdBy: "user:alice" });
    await service.createCheckpoint(OTHER_SESSION_ID, ALICE, { label: "other" });

    const list = await service.list(SESSION_ID, ALICE);
    expect(list.map((c) => c.id).sort()).toEqual([first.id, second.id].sort());
  });

  it("fork 传 upToStepSeq 与 followUpPrompt：自动隐式落检查点切片、原会话零改动、写入 branchMeta 与 forkFollowUpPrompt", async () => {
    sessions.addStep(
      SESSION_ID,
      makeStep(SESSION_ID, 3, "assistant", "第三步（不应被带入）"),
    );
    const before = sessions.snapshotOf(SESSION_ID);

    const result = await service.fork(
      SESSION_ID,
      {
        upToStepSeq: 2,
        label: "  保守排查方案  ",
        followUpPrompt: "  先检查日志再决定是否重启  ",
      },
      ALICE,
    );

    expect(result.kind).toBe("fork");
    expect(result.checkpointId).toBeTruthy();
    expect(result.checkpointSeq).toBe(2);
    expect(result.copiedSteps).toBe(2);
    expect(result.followUpPrompt).toBe("先检查日志再决定是否重启");

    // 自动隐式落了 1 条检查点，原会话只读零改动
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].id).toBe(result.checkpointId);
    expect(repo.rows[0].seq).toBe(2);
    expect(sessions.snapshotOf(SESSION_ID)).toBe(before);

    // 新分支仅复制前 2 步，并写入 context.forkFollowUpPrompt 与 branchMeta
    const newSteps = await sessions.listSteps(result.newSessionId);
    expect(newSteps.map((s) => s.seq)).toEqual([1, 2]);
    const createdInput =
      sessions.createInputs[sessions.createInputs.length - 1]!;
    expect(createdInput.context).toMatchObject({
      forkFollowUpPrompt: "先检查日志再决定是否重启",
      branchMeta: {
        forkedFromSessionId: SESSION_ID,
        forkedAtStepSeq: 2,
        label: "保守排查方案",
      },
    });
  });

  it("fork 传非法 upToStepSeq 或超长 followUpPrompt → 400 且不落隐式检查点", async () => {
    const badSeq = await captureError(() =>
      service.fork(SESSION_ID, { upToStepSeq: -1 }, ALICE),
    );
    expect(badSeq.errorCode).toBe("AGENT_CHECKPOINT_INVALID_INPUT");
    expect(badSeq.getStatus()).toBe(400);

    const badPrompt = await captureError(() =>
      service.fork(
        SESSION_ID,
        { upToStepSeq: 1, followUpPrompt: "x".repeat(4001) },
        ALICE,
      ),
    );
    expect(badPrompt.errorCode).toBe("AGENT_CHECKPOINT_INVALID_INPUT");
    expect(badPrompt.getStatus()).toBe(400);
    expect(repo.rows).toHaveLength(0);
    expect(sessions.createInputs).toHaveLength(0);
  });

  it("listBranches：聚合根会话与全部同源兄弟/子孙分支，排除子代理与无权分支，越权 404", async () => {
    const rootSession = sessions.sessions.get(SESSION_ID)!;
    rootSession.summary = "根会话结论：发现执行器心跳超时";
    rootSession.totalToolCalls = 3;

    const branch1 = await service.fork(
      SESSION_ID,
      { upToStepSeq: 1, label: "分支 A", followUpPrompt: "走路径 A" },
      ALICE,
    );
    const branch2 = await service.fork(
      SESSION_ID,
      { upToStepSeq: 2, label: "分支 B" },
      ALICE,
    );
    const grandchild = await service.fork(
      branch1.newSessionId,
      { upToStepSeq: 1, label: "分支 A-1" },
      ALICE,
    );

    // 混入一个子代理会话和一个其他用户（Bob）的无权分支，均应被排除
    sessions.seedSession("44444444-4444-4444-8444-444444444444", {
      parentSessionId: SESSION_ID,
      triggerSource: `agent:${SESSION_ID}`,
      contextJson: { subagent: true },
      createdBy: "user:alice",
    });
    sessions.seedSession("55555555-5555-4555-8555-555555555555", {
      parentSessionId: SESSION_ID,
      triggerSource: "checkpoint:fork",
      createdBy: "user:bob",
    });

    // 从孙分支查询也能回溯到根会话并看到所有同源可见兄弟
    const res = await service.listBranches(grandchild.newSessionId, ALICE);
    expect(res.rootSessionId).toBe(SESSION_ID);
    expect(res.currentSessionId).toBe(grandchild.newSessionId);
    expect(res.total).toBe(4);
    expect(res.branches.map((b) => b.id)).toEqual([
      SESSION_ID,
      branch1.newSessionId,
      branch2.newSessionId,
      grandchild.newSessionId,
    ]);
    expect(res.currentIndex).toBe(3);

    expect(res.branches[0]).toMatchObject({
      id: SESSION_ID,
      parentSessionId: null,
      forkedAtStepSeq: null,
      stepCount: 2,
      toolCallCount: 3,
      branchKind: "root",
      summaryPreview: "根会话结论：发现执行器心跳超时",
      isCurrent: false,
    });
    expect(res.branches[1]).toMatchObject({
      id: branch1.newSessionId,
      parentSessionId: SESSION_ID,
      forkedAtStepSeq: 1,
      stepCount: 1,
      branchKind: "fork",
      label: "分支 A",
      followUpPrompt: "走路径 A",
      isCurrent: false,
    });
    expect(res.branches[3].isCurrent).toBe(true);

    // 越权用户查询同形 404
    const denied = await captureError(() =>
      service.listBranches(SESSION_ID, BOB),
    );
    expect(denied.errorCode).toBe("AGENT_SESSION_NOT_FOUND");
    expect(denied.getStatus()).toBe(404);
  });
});
