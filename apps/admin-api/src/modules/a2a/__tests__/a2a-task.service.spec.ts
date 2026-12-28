/**
 * A2A 受理/查询/取消的**单测级**验收（§4.4 第 2 级：假仓储 + 假派发）。
 *
 * 断言的是**实际副作用**而不是「接口返回成功」：
 *  · 新建：work_item 恰好 1 次 create（source=peer + 派生 dedupeKey）、句柄 1 行、
 *    派发 1 次、工作项 created→assigned；
 *  · 重放：零新增（不调 save、不调派发）；
 *  · 同键不同体：409 A2A_IDEMPOTENCY_CONFLICT；
 *  · 派发失败：句柄落 failure_code、工作项转 cancelled、原错误原样抛给调用方；
 *  · 取消：已终态幂等（不调 requestAbort）。
 *
 * 未覆盖（需真 PG，属第 3 级）：唯一索引在并发下是否真的只留一行。
 */
import { AppError } from "../../../common/errors/app-error";
import { A2aTaskService } from "../a2a-task.service";
import type { A2aPrincipal } from "../a2a-auth.util";
import type { A2aTask } from "../entities/a2a-task.entity";
import { deriveDedupeKey, fingerprintA2aCreate } from "../a2a-idempotency.util";

type Row = A2aTask;

function principal(): A2aPrincipal {
  return {
    apiKeyId: 11,
    userId: 42,
    keyPrefix: "acf_abcd",
    principalKind: "user" as const,
    agentRef: null,
    scope: "readonly",
    words: ["a2a:task:create", "a2a:task:read", "a2a:task:cancel"],
  };
}

function duplicateError(): Error {
  const err = new Error(
    "duplicate key value violates unique constraint",
  ) as Error & {
    code: string;
    constraint: string;
  };
  err.code = "23505";
  err.constraint = "uq_a2a_task_caller_idempotency";
  return err;
}

/** 内存版 a2a_task 仓储（只实现被调用到的 4 个方法）。 */
class MemoryTaskRepo {
  rows: Row[] = [];
  saves = 0;
  create(input: Partial<Row>): Row {
    // 模拟 DB 的 CreateDateColumn / UpdateDateColumn 默认值。
    const now = new Date();
    return { createdAt: now, updatedAt: now, ...input } as Row;
  }
  async save(row: Row): Promise<Row> {
    const clash = this.rows.some(
      (r) =>
        r.callerApiKeyId === row.callerApiKeyId &&
        r.idempotencyKey === row.idempotencyKey,
    );
    if (clash) throw duplicateError();
    this.saves += 1;
    this.rows.push(row);
    return row;
  }
  async findOne(options: {
    where: Record<string, unknown>;
  }): Promise<Row | null> {
    const where = options.where;
    return (
      this.rows.find((row) =>
        Object.entries(where).every(
          ([key, value]) =>
            (row as unknown as Record<string, unknown>)[key] === value,
        ),
      ) ?? null
    );
  }
  async update(id: string, patch: Partial<Row>): Promise<{ affected: number }> {
    const row = this.rows.find((r) => r.id === id);
    if (!row) return { affected: 0 };
    Object.assign(row, patch);
    return { affected: 1 };
  }
}

interface Harness {
  service: A2aTaskService;
  repo: MemoryTaskRepo;
  calls: {
    workItemCreate: number;
    dispatch: number;
    transitions: string[];
    abort: number;
  };
}

function harness(options?: {
  dispatchThrows?: AppError;
  workItemState?: "created" | "running" | "done";
  sessionStatus?: string;
}): Harness {
  const repo = new MemoryTaskRepo();
  const calls = {
    workItemCreate: 0,
    dispatch: 0,
    transitions: [] as string[],
    abort: 0,
  };
  let workItemState = options?.workItemState ?? "created";
  const workItems = {
    create: async (dto: Record<string, unknown>) => {
      calls.workItemCreate += 1;
      return { deduped: false, row: { id: "wi-1", ...dto } };
    },
    getEntity: async () => ({ id: "wi-1", state: workItemState }),
    transition: async (_id: string, dto: { to: string }) => {
      calls.transitions.push(dto.to);
      workItemState = dto.to as typeof workItemState;
      return { id: "wi-1", state: dto.to };
    },
  };
  const desk = {
    startSession: async () => {
      calls.dispatch += 1;
      if (options?.dispatchThrows) throw options.dispatchThrows;
      return {
        sessionId: "s-1",
        threadId: "t-1",
        status: "pending",
        kind: "employee_chat",
      };
    },
  };
  // 会话状态是可变的：requestAbort 真的会把 status 条件写成 aborted（现状如此），
  // 假替身必须表现同一事实，否则「取消后在途任务 ⇒ 对外 cancelled」这条断言就
  // 只是在测假象。
  const session = {
    status: options?.sessionStatus ?? "pending",
  };
  const stream = {
    requestAbort: async () => {
      calls.abort += 1;
      session.status = "aborted";
      return { aborted: true };
    },
  };
  const agentSessions = {
    findById: async () => ({
      id: "s-1",
      status: session.status,
      summary: "完成对账",
      resultJson: { rows: 3 },
    }),
  };
  const users = {
    findByIdOrNull: async () => ({
      id: 42,
      username: "ci-bot",
      email: "ci@example.com",
      role: "USER",
      isActive: true,
    }),
  };
  const access = {
    resolveTarget: async () => "e-1",
  };
  const service = new A2aTaskService(
    repo as never,
    access as never,
    workItems as never,
    desk as never,
    stream as never,
    agentSessions as never,
    users as never,
  );
  return { service, repo, calls };
}

const DTO = {
  target: { employeeId: "a1111111-1111-4111-8111-111111111111" },
  objective: "把上个月的账对一遍",
  idempotencyKey: "idem-1",
};

describe("a2a-task.service · 受理", () => {
  it("新建：工作项 + 句柄各一行，派发一次，工作项转 assigned", async () => {
    const { service, repo, calls } = harness();
    const res = await service.create(DTO as never, principal());
    expect(calls.workItemCreate).toBe(1);
    expect(calls.dispatch).toBe(1);
    expect(calls.transitions).toEqual(["assigned"]);
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].idempotencyKey).toBe("idem-1");
    expect(repo.rows[0].agentSessionId).toBe("s-1");
    expect(res.deduplicated).toBe(false);
    expect(res.state).toBe("assigned");
    expect(res.pollUrl).toBe(`/api/a2a/tasks/${res.taskId}`);
  });

  it("工作项的 dedupeKey 只由 (keyId, idempotencyKey) 派生（同键不同体不产生孤儿行）", async () => {
    const { service, repo } = harness();
    const captured: Record<string, unknown>[] = [];
    (service as unknown as { workItems: unknown }).workItems = {
      create: async (dto: Record<string, unknown>) => {
        captured.push(dto);
        return { deduped: false, row: { id: "wi-1" } };
      },
      getEntity: async () => ({ id: "wi-1", state: "created" }),
      transition: async () => ({ id: "wi-1", state: "assigned" }),
    };
    await service.create(DTO as never, principal());
    await service
      .create({ ...DTO, objective: "完全不同的活" } as never, principal())
      .catch(() => undefined);
    expect(captured[0].dedupeKey).toBe(deriveDedupeKey(11, "idem-1"));
    // 第二次：句柄指纹不同 ⇒ 409，但工作项层的 dedupeKey 仍相同
    expect(
      captured.every((c) => c.dedupeKey === deriveDedupeKey(11, "idem-1")),
    ).toBe(true);
    expect(repo.rows).toHaveLength(1);
  });

  it("同键同体重放：零新增、零派发，deduplicated=true", async () => {
    const { service, repo, calls } = harness();
    const first = await service.create(DTO as never, principal());
    const savesAfterFirst = repo.saves;
    const second = await service.create(DTO as never, principal());
    expect(second.taskId).toBe(first.taskId);
    expect(second.deduplicated).toBe(true);
    expect(repo.saves).toBe(savesAfterFirst);
    expect(calls.dispatch).toBe(1);
  });

  it("同键不同体 ⇒ 409 A2A_IDEMPOTENCY_CONFLICT（不新建任何行）", async () => {
    const { service, repo } = harness();
    await service.create(DTO as never, principal());
    const before = repo.rows.length;
    await expect(
      service.create({ ...DTO, objective: "换一个活" } as never, principal()),
    ).rejects.toMatchObject({ errorCode: "A2A_IDEMPOTENCY_CONFLICT" });
    expect(repo.rows).toHaveLength(before);
  });

  it("派发失败：句柄落 failure_code、工作项转 cancelled、原错误原样抛出", async () => {
    const { service, repo, calls } = harness({
      dispatchThrows: new AppError("EMPLOYEE_GRANT_MISSING", {
        employeeId: "e-1",
      }),
    });
    await expect(
      service.create(DTO as never, principal()),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_GRANT_MISSING",
    });
    expect(repo.rows[0].failureCode).toBe(
      "dispatch_failed:EMPLOYEE_GRANT_MISSING",
    );
    expect(calls.transitions).toContain("cancelled");
  });

  it("指纹来自语义字段：码表外的目标也能稳定重放", async () => {
    const fp = fingerprintA2aCreate({
      employeeId: "e-1",
      objective: DTO.objective,
      inputs: null,
      slaMs: null,
    });
    const { service, repo } = harness();
    await service.create(DTO as never, principal());
    expect(repo.rows[0].requestFingerprint).toBe(fp);
  });
});

describe("a2a-task.service · 查询与取消", () => {
  it("句柄不属于当前调用方 ⇒ 404 A2A_TASK_NOT_FOUND（不留枚举口）", async () => {
    const { service } = harness();
    await expect(service.get("no-such-id", principal())).rejects.toMatchObject({
      errorCode: "A2A_TASK_NOT_FOUND",
    });
  });

  it("终态时把会话输出带回（summary + result），并标记 terminal", async () => {
    const { service } = harness({
      workItemState: "done",
      sessionStatus: "succeeded",
    });
    const created = await service.create(DTO as never, principal());
    const status = await service.get(created.taskId, principal());
    expect(status.state).toBe("done");
    expect(status.terminal).toBe(true);
    expect(status.outputs).toEqual({
      summary: "完成对账",
      result: { rows: 3 },
    });
    expect(status.internal.correlationId).toMatch(/[0-9a-f-]{36}/);
  });

  it("escalated 不是终态、不返回 outputs（在等人批，别当超时重试）", async () => {
    const { service } = harness({ sessionStatus: "waiting_input" });
    const created = await service.create(DTO as never, principal());
    const status = await service.get(created.taskId, principal());
    expect(status.state).toBe("escalated");
    expect(status.stateReason).toBe("waiting_human_approval");
    expect(status.terminal).toBe(false);
    expect(status.outputs).toBeNull();
  });

  it("取消已终态 ⇒ cancelled=false 且不调 requestAbort（幂等）", async () => {
    const { service, calls } = harness({
      workItemState: "done",
      sessionStatus: "succeeded",
    });
    const created = await service.create(DTO as never, principal());
    const res = await service.cancel(created.taskId, {}, principal());
    expect(res.cancelled).toBe(false);
    expect(calls.abort).toBe(0);
  });

  it("取消在途 ⇒ 调 requestAbort 并把对外状态置 cancelled", async () => {
    const { service, calls } = harness({
      workItemState: "running",
      sessionStatus: "running",
    });
    const created = await service.create(DTO as never, principal());
    const res = await service.cancel(
      created.taskId,
      { reason: "业务撤单" },
      principal(),
    );
    expect(calls.abort).toBe(1);
    expect(res.cancelled).toBe(true);
    expect(res.state).toBe("cancelled");
  });
});
