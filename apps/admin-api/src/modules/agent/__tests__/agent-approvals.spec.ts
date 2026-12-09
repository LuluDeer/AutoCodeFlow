import { ConflictException, NotFoundException } from "@nestjs/common";

import { AgentController } from "../agent.controller";
import type { AgentApproval } from "../entities/agent-approval.entity";
import type { AgentSession } from "../entities/agent-session.entity";
import { AgentApprovalsService } from "../runtime/agent-approvals.service";
import { AgentApprovalWakeupService } from "../runtime/agent-approval-wakeup.service";
import { waitingForApproval } from "../runtime/agent-approval-waiting";

/**
 * A1 审批闭环（实施轮 #12）：grant/deny 端点 + AgentApprovalsService 的
 * 状态机。重点钉三件事：
 *   ① 处置是条件写——并发处置后到者收 409（结论唯一，ADR-026 精神）；
 *   ② 归属校验——审批单不属于 URL 里的会话就拒绝；
 *   ③ grant 后只有挂起会话被 resume（reason=resume:approval），其余状态不动。
 */
function harness(options: {
  session: Partial<AgentSession> | null;
  approval?: Partial<AgentApproval> | null;
  decideResult?: Partial<AgentApproval> | null;
  /** 处置后是否仍有其它待审批单（grant 的恢复前置）。 */
  hasPending?: boolean;
  /** G4 四眼原则开关（ConfigService 替身）。 */
  config?: { get: (k: string) => unknown };
}) {
  const approvals = {
    findByKey: jest.fn(async () => options.approval ?? null),
    decide: jest.fn(async () => options.decideResult ?? null),
    listForSession: jest.fn(async () => []),
    request: jest.fn(),
    hasPendingForSession: jest.fn(async () => options.hasPending ?? false),
  };
  const sessions = {
    requireById: jest.fn(async () => {
      // 对齐真实 requireById 的语义：找不到就抛 AppError（404 原型映射）。
      if (!options.session) throw new NotFoundException();
      return options.session;
    }),
    create: jest.fn(),
    list: jest.fn(),
    budget: jest.fn(),
    settleToolCallByApprovalId: jest.fn(async () => 1),
  };
  const queue = {
    add: jest.fn(async () => undefined),
  } as unknown as QueueLike;
  const ctl = new AgentController(
    sessions as never,
    { resolveBudget: jest.fn() } as never,
    approvals as unknown as AgentApprovalsService,
    queue as never,
    (options.config ?? { get: () => false }) as never,
  );
  return { ctl, approvals, sessions, queue };
}
type QueueLike = {
  add: (name: string, data: unknown, opts?: unknown) => Promise<void>;
};

const admin = { id: 1, username: "alice", role: "admin" } as never;

const pendingApproval = {
  approvalKey: "apr-s-1-1700000000000",
  sessionId: "s-1",
  toolName: "update_task",
  status: "pending",
} as Partial<AgentApproval>;

const grantedRow = {
  ...pendingApproval,
  status: "granted",
  decidedBy: "alice",
  decidedAt: new Date(),
} as Partial<AgentApproval>;

describe("AgentApprovalsService · decide 条件写（结论唯一）", () => {
  it("pending → granted：条件 UPDATE 命中后返回新行", async () => {
    const rows: Array<Partial<AgentApproval>> = [{ ...pendingApproval }];
    const repo = {
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => x),
      update: jest.fn(async () => ({ affected: 1 })),
      findOne: jest.fn(async () => grantedRow),
      find: jest.fn(async () => []),
    };
    const svc = new AgentApprovalsService(repo as never);
    const out = await svc.decide(
      pendingApproval.approvalKey!,
      "granted",
      "alice",
    );
    expect(out?.status).toBe("granted");
    expect(repo.update).toHaveBeenCalledWith(
      { approvalKey: pendingApproval.approvalKey, status: expect.anything() },
      expect.objectContaining({ status: "granted", decidedBy: "alice" }),
    );
    void rows;
  });

  it("并发处置：条件写命中 0 行 → 读回已是终态 → 409（APPROVAL_ALREADY_DECIDED）", async () => {
    const repo = {
      update: jest.fn(async () => ({ affected: 0 })),
      findOne: jest.fn(async () => ({ ...pendingApproval, status: "granted" })),
      find: jest.fn(async () => []),
    };
    const svc = new AgentApprovalsService(repo as never);
    await expect(
      svc.decide(pendingApproval.approvalKey!, "denied", "bob"),
    ).rejects.toThrow(ConflictException);
  });

  it("request 幂等：唯一约束冲突（23505）返回既有单，不抛", async () => {
    const conflict = Object.assign(new Error("duplicate key"), {
      code: "23505",
    });
    const repo = {
      create: jest.fn((x) => x),
      save: jest.fn(async () => {
        throw conflict;
      }),
      findOne: jest.fn(async () => ({ ...pendingApproval })),
      find: jest.fn(async () => []),
    };
    const svc = new AgentApprovalsService(repo as never);
    await expect(
      svc.request({
        approvalKey: pendingApproval.approvalKey!,
        sessionId: "s-1",
        toolName: "update_task",
        reason: "r",
        // S1-C3：摘要与预览自本批起是**必填**（新行的 NULL 只允许表示「本列
        // 上线前创建」），逐条断言见 agent-approval-args-preview.spec.ts。
        argsDigest: "d".repeat(64),
        preview: null,
        // N3（迁移 1790000000087）：策略指纹同样是**必填**（NULL 只允许表示
        // 「本列上线前创建」，不许表示「忘了采集」）。
        policyFingerprint: "c".repeat(64),
      }),
    ).resolves.toMatchObject({ approvalKey: pendingApproval.approvalKey });
  });
});

/**
 * A2（P2）：审批单 TTL 过期后 approvalKey 永久钉死为 expired。
 *
 * 后果链（旧实现）：审批超时 → expireStalePending 标 expired + 会话 failed
 * 「重新发起」→ 管理员 resume → 模型重提同一工具同参（buildKey 确定性）→
 * request() 命中同一行（无条件返回既有单）→ 会话又 waiting_input；而 decide
 * 只允许从 pending 出发，grant/deny 永远 409。这张单成了**永久死单**，每次
 * resume 都白烧一轮 LLM。
 *
 * 修法：只有 expired 可以复位（TTL 从新窗口算）；denied/consumed/granted
 * 仍不得复位——那等于给已被拒绝或已用过的动作发第二张通行证。
 */
describe("AgentApprovalsService · TTL 过期单复位（A2）", () => {
  const conflict = Object.assign(new Error("duplicate key"), { code: "23505" });
  const baseRow = {
    id: "a-1",
    approvalKey: "apr-s-1-expired",
    sessionId: "s-1",
    toolName: "update_task",
    reason: "r",
    status: "pending" as string,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    decidedBy: null as string | null,
    decidedAt: null as Date | null,
    consumedAt: null as Date | null,
  };

  /** 忠实模拟「条件写」的 fake repo：谓词不匹配就 affected=0。 */
  function conditionalRepo(initial: Record<string, unknown>) {
    let row: Record<string, unknown> = { ...baseRow, ...initial };
    const update = jest.fn(
      async (
        criteria: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        const match = Object.entries(criteria).every(([k, v]) => row[k] === v);
        if (!match) return { affected: 0 };
        row = { ...row, ...patch };
        return { affected: 1 };
      },
    );
    return {
      update,
      repo: {
        create: jest.fn((x: unknown) => x),
        save: jest.fn(async () => {
          throw conflict;
        }),
        findOne: jest.fn(async () => ({ ...row })),
        update,
        find: jest.fn(async () => []),
      },
    };
  }

  const request = (svc: AgentApprovalsService) =>
    svc.request({
      approvalKey: baseRow.approvalKey,
      sessionId: "s-1",
      toolName: "update_task",
      reason: "r",
      // S1-C3：复活路径会**一并刷新**这两列（旧单复活后必须带上本次调用的事实）
      argsDigest: "e".repeat(64),
      preview: '{"truncated":false,"args":"{}"}',
      // N3：复活 = 新一轮授权窗口 ⇒ 指纹也按本次申请重记（见 request 的复活分支）
      policyFingerprint: "c".repeat(64),
    });

  it("expired 单再次 request → 条件写复位为 pending、createdAt 刷新、处置痕迹清空", async () => {
    const { repo, update } = conditionalRepo({
      status: "expired",
      decidedBy: "system:approval-ttl",
      decidedAt: new Date("2026-01-08T00:00:00Z"),
    });
    const svc = new AgentApprovalsService(repo as never);
    const now = Date.now();
    const out = await request(svc);

    expect(out.status).toBe("pending");
    expect(
      new Date(out.createdAt as unknown as string).getTime(),
    ).toBeGreaterThanOrEqual(now);
    // 谓词必须钉住 expired（并发下别把 granted/denied 复位）、并按 id 定位
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "a-1", status: "expired" }),
      expect.objectContaining({
        status: "pending",
        createdAt: expect.any(Date),
        decidedBy: null,
        decidedAt: null,
      }),
    );
  });

  it("复位后 grant 不再 409（同一张单重新可处置）", async () => {
    const { repo } = conditionalRepo({ status: "expired" });
    const svc = new AgentApprovalsService(repo as never);

    await request(svc);
    const decided = await svc.decide(baseRow.approvalKey, "granted", "alice");

    expect(decided?.status).toBe("granted");
    expect(decided?.decidedBy).toBe("alice");
  });

  it("denied 单再次 request → 仍返回 denied，且不复活（不能补发通行证）", async () => {
    const { repo, update } = conditionalRepo({
      status: "denied",
      decidedBy: "alice",
      decidedAt: new Date("2026-01-02T00:00:00Z"),
    });
    const svc = new AgentApprovalsService(repo as never);
    const out = await request(svc);

    expect(out.status).toBe("denied");
    expect(update).not.toHaveBeenCalled();
    // 拒绝仍是终点：grant 照旧 409
    await expect(
      svc.decide(baseRow.approvalKey, "granted", "bob"),
    ).rejects.toThrow(ConflictException);
  });

  it("consumed 单再次 request → 不复活（已执行过的动作不重复放行）", async () => {
    const { repo, update } = conditionalRepo({ status: "consumed" });
    const svc = new AgentApprovalsService(repo as never);
    const out = await request(svc);
    expect(out.status).toBe("consumed");
    expect(update).not.toHaveBeenCalled();
  });

  it("复位条件写未命中（并发被别人改）→ 重新读取返回最新行，不抛", async () => {
    const repo = {
      create: jest.fn((x: unknown) => x),
      save: jest.fn(async () => {
        throw conflict;
      }),
      // 第一次读到 expired，复位条件写命中 0 行，再读回 granted（别人刚批了）
      findOne: jest
        .fn()
        .mockResolvedValueOnce({ ...baseRow, status: "expired" })
        .mockResolvedValue({
          ...baseRow,
          status: "granted",
          decidedBy: "alice",
        }),
      update: jest.fn(async () => ({ affected: 0 })),
      find: jest.fn(async () => []),
    };
    const svc = new AgentApprovalsService(repo as never);
    await expect(request(svc)).resolves.toMatchObject({ status: "granted" });
  });
});

describe("AgentController · grant/deny（A1 审批闭环）", () => {
  /**
   * 用真实 wakeup service + 最小内存替身装配尾钩（不使用 Nest 容器）。
   * 会话替身按引用返回，以便测试在 grant 后原地推进到 waiting_input。
   */
  function makeWakeup(
    session: Partial<AgentSession>,
    approvals: { hasPendingForSession: (id: string) => Promise<boolean> },
    add: (name: string, data: unknown, opts?: unknown) => Promise<void>,
  ): AgentApprovalWakeupService {
    return new AgentApprovalWakeupService(
      { add } as never,
      {
        hasPendingForSession: approvals.hasPendingForSession,
        hasGrantAwaitingResumeForSession: jest.fn(async () => true),
      } as never,
      { findById: jest.fn(async () => session) } as never,
    );
  }

  /**
   * R296 丢失唤醒竞态（E-pure，R321 §7）：requestApproval 顺序 ①落 pending 单 →
   * ②persistAwaiting → ③markWaiting。管理员可能在 ①与③之间批准（session 仍
   * running），decideApproval 按快照不入队；随后 markWaiting 挂起 ⇒ 单已 granted
   * 却没有任何 job 消费，会话永久卡死。
   *
   * 完整时序：t0 running → grant（仍 resumed=false，PM 决策 1：不改 HTTP 响应）
   * → t1 markWaiting 写入 waiting_input → 显式触发尾钩 wakeup.probe("s-race")
   * ⇒ 补偿一条 resume job。内存替身，不引入 DB / Redis / Nest 容器。
   */
  it("R296 竞态：running 窗口 grant 后 markWaiting 尾钩补偿入队（E-pure）", async () => {
    // t0：可变 session，grant 读到的是 running 快照。
    const liveSession = {
      id: "s-race",
      status: "running" as string,
      totalSteps: 3,
      waitingFor: null as string | null,
    } as Partial<AgentSession>;
    const approvals = {
      findByKey: jest.fn(async () => ({
        ...pendingApproval,
        sessionId: "s-race",
      })),
      decide: jest.fn(async () => ({ ...grantedRow, sessionId: "s-race" })),
      listForSession: jest.fn(async () => []),
      request: jest.fn(),
      hasPendingForSession: jest.fn(async () => false),
    };
    const sessions = {
      requireById: jest.fn(async () => liveSession),
      settleToolCallByApprovalId: jest.fn(async () => 1),
    };
    const enqueue = jest.fn(
      async (_name: string, _data: unknown, _opts?: unknown) => undefined,
    );
    const queue = { add: enqueue } as unknown as QueueLike;
    const ctl = new AgentController(
      sessions as never,
      { resolveBudget: jest.fn() } as never,
      approvals as unknown as AgentApprovalsService,
      queue as never,
      { get: () => false } as never,
    );
    const wakeup = makeWakeup(liveSession, approvals, enqueue);

    // ① 单已落库（findByKey/decide 替身） ② grant 发生在 running 窗口。
    const out = (await ctl.grantApproval(
      "s-race",
      pendingApproval.approvalKey!,
      admin,
    )) as { ok: boolean; resumed: boolean };
    expect(out.ok).toBe(true);
    expect(out.resumed).toBe(false);
    expect(enqueue).not.toHaveBeenCalled();

    // ③ markWaiting 提交：status + waitingFor 一起写入（真实时序由 tool-executor 完成）。
    liveSession.status = "waiting_input";
    liveSession.waitingFor = waitingForApproval(pendingApproval.approvalKey!);

    // 显式模拟 markWaiting 尾钩（运行时由 session.attachApprovalWakeupProbe 注册）。
    await wakeup.probe("s-race");

    expect(enqueue).toHaveBeenCalledTimes(1);
    const [name, data, opts] = enqueue.mock.calls[0];
    expect(name).toBe("run");
    expect(data).toMatchObject({
      reason: "resume:approval",
      expectTotalSteps: 3,
      expectWaitingFor: "等待审批 apr-s-1-1700000000000",
    });
    // R323：尾钩补偿 job 走独立 dedup 命名空间，避免与手动 resume 互相吞并。
    expect((opts as { deduplication: { id: string } }).deduplication.id).toBe(
      "resume-wakeup-s-race-3",
    );
  });

  it("probe 幂等：重复 probe 不再增加 job（BullMQ dedup 语义由 mock 模拟）", async () => {
    const liveSession = {
      id: "s-race",
      status: "waiting_input",
      waitingFor: waitingForApproval(pendingApproval.approvalKey!),
      totalSteps: 3,
    } as Partial<AgentSession>;
    const jobs: string[] = [];
    const add = jest.fn(
      async (_name: string, _data: unknown, opts?: unknown): Promise<void> => {
        const id = (opts as { deduplication: { id: string } }).deduplication.id;
        // 同一 dedup id 在 job 终结前只保留一份（真实 BullMQ 行为）。
        if (!jobs.includes(id)) jobs.push(id);
      },
    );
    const wakeup = makeWakeup(
      liveSession,
      { hasPendingForSession: jest.fn(async () => false) },
      add,
    );

    await wakeup.probe("s-race");
    await wakeup.probe("s-race");
    await wakeup.probe("s-race");

    expect(add).toHaveBeenCalledTimes(3);
    // 幂等仍按补偿 job 自己的 dedup id 收敛（R323 换命名空间，语义不变）。
    expect(jobs).toEqual(["resume-wakeup-s-race-3"]);
  });

  it("非等待审批的 waiting_input 不入队", async () => {
    const liveSession = {
      id: "s-race",
      status: "waiting_input",
      waitingFor: "等待执行器 asg-1 澄清回复",
      totalSteps: 3,
    } as Partial<AgentSession>;
    const add = jest.fn(async () => undefined);
    const hasPending = jest.fn(async () => false);
    const wakeup = makeWakeup(
      liveSession,
      { hasPendingForSession: hasPending },
      add,
    );

    await wakeup.probe("s-race");

    expect(hasPending).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });

  /**
   * R323 并存反证（内存替身级）：两条来源共用同一个 queue 替身，替身按 BullMQ
   * 语义模拟 dedup——同 id 后者被吞、不同 id 两条都留存。旧实现两条都用
   * `resume-{sid}-{steps}`，此用例会红（jobs 只剩 1 条）；换命名空间后转绿。
   */
  it("手动 resume 与补偿 job 用不同 dedup id，可并存（R323）", async () => {
    const sessionId = "s-coexist";
    const liveSession = {
      id: sessionId,
      status: "waiting_input",
      waitingFor: waitingForApproval(pendingApproval.approvalKey!),
      totalSteps: 3,
    } as Partial<AgentSession>;

    type RecordedJob = { name: string; id: string };
    const jobs: RecordedJob[] = [];
    const add = jest.fn(
      async (name: string, _data: unknown, opts?: unknown): Promise<void> => {
        const id = (opts as { deduplication: { id: string } }).deduplication.id;
        // 模拟 BullMQ：dedup id 在 job 终结前唯一，同 id 的 add 被吞。
        if (!jobs.some((j) => j.id === id)) jobs.push({ name, id });
      },
    );
    const approvals = {
      hasPendingForSession: jest.fn(async () => false),
    };
    const queue = { add } as unknown as QueueLike;
    const ctl = new AgentController(
      { requireById: jest.fn(async () => liveSession) } as never,
      { resolveBudget: jest.fn() } as never,
      approvals as unknown as AgentApprovalsService,
      queue as never,
      { get: () => false } as never,
    );
    const wakeup = makeWakeup(liveSession, approvals, add);

    // ① 手动路径：controller.enqueueResume → manualResumeJobOptions。
    await (
      ctl as unknown as { resume: (id: string) => Promise<unknown> }
    ).resume(sessionId);
    // ② 补偿路径：markWaiting 尾钩 → wakeup.probe → approvalWakeupJobOptions。
    await wakeup.probe(sessionId);

    expect(add).toHaveBeenCalledTimes(2);
    const manualId = (add.mock.calls[0][2] as { deduplication: { id: string } })
      .deduplication.id;
    const wakeupId = (add.mock.calls[1][2] as { deduplication: { id: string } })
      .deduplication.id;
    expect(manualId).toBe(`resume-${sessionId}-3`);
    expect(wakeupId).toBe(`resume-wakeup-${sessionId}-3`);
    expect(wakeupId).not.toBe(manualId);
    // 两个 job 都被队列记录——手动 resume 没有被补偿 job 的 dedup 吞掉。
    expect(jobs).toEqual([
      { name: "run", id: `resume-${sessionId}-3` },
      { name: "run", id: `resume-wakeup-${sessionId}-3` },
    ]);
  });

  it("grant：单不存在 → 404", async () => {
    const h = harness({
      session: { id: "s-1", status: "waiting_input" } as Partial<AgentSession>,
    });
    await expect(
      (
        h.ctl as unknown as {
          grantApproval: (a: string, b: string, c: unknown) => Promise<unknown>;
        }
      ).grantApproval("s-1", "apr-missing", admin),
    ).rejects.toThrow(NotFoundException);
    expect(h.queue.add).not.toHaveBeenCalled();
  });

  it("归属校验：审批单属于别的会话 → 409（SESSION_MISMATCH）", async () => {
    const h = harness({
      session: { id: "s-1", status: "waiting_input" } as Partial<AgentSession>,
      approval: {
        ...pendingApproval,
        sessionId: "s-OTHER",
      } as Partial<AgentApproval>,
    });
    await expect(
      (
        h.ctl as unknown as {
          grantApproval: (a: string, b: string, c: unknown) => Promise<unknown>;
        }
      ).grantApproval("s-1", pendingApproval.approvalKey!, admin),
    ).rejects.toThrow(ConflictException);
    expect(h.approvals.decide).not.toHaveBeenCalled();
  });

  it("grant：挂起会话 → 条件写 + 复用 resume 链路（reason=resume:approval）", async () => {
    const h = harness({
      session: { id: "s-1", status: "waiting_input", totalSteps: 7 },
      approval: pendingApproval as Partial<AgentApproval>,
      decideResult: grantedRow as Partial<AgentApproval>,
    });
    const out = (await (
      h.ctl as unknown as {
        grantApproval: (a: string, b: string, c: unknown) => Promise<unknown>;
      }
    ).grantApproval("s-1", pendingApproval.approvalKey!, admin)) as {
      ok: boolean;
      resumed: boolean;
    };
    expect(out.ok).toBe(true);
    expect(out.resumed).toBe(true);
    expect(h.approvals.decide).toHaveBeenCalledWith(
      pendingApproval.approvalKey,
      "granted",
      "alice",
      undefined,
      { deriveSessionGrant: true },
    );
    expect(h.queue.add).toHaveBeenCalledWith(
      "run",
      { sessionId: "s-1", reason: "resume:approval", expectTotalSteps: 7 },
      {
        attempts: 1,
        removeOnComplete: true,
        deduplication: { id: "resume-s-1-7" },
      },
    );
  });

  it("deny：**不**自动 resume；按审批单把调用行落成 denied（实施轮 #14 语义反转）", async () => {
    const h = harness({
      session: { id: "s-1", status: "waiting_input" } as Partial<AgentSession>,
      approval: pendingApproval as Partial<AgentApproval>,
      decideResult: {
        ...pendingApproval,
        status: "denied",
        decidedBy: "alice",
      } as Partial<AgentApproval>,
    });
    const out = (await (
      h.ctl as unknown as {
        denyApproval: (a: string, b: string, c: unknown) => Promise<unknown>;
      }
    ).denyApproval("s-1", pendingApproval.approvalKey!, admin)) as {
      ok: boolean;
      resumed: boolean;
    };
    // 原实现 deny 也 resume：模型手里没有「被拒绝」的事实，下一轮必然重提
    // 同一调用 → 再生成一张单 → 管理员只能无限拒绝（可持续驱动的执行循环）。
    expect(out.resumed).toBe(false);
    expect(h.queue.add).not.toHaveBeenCalled();
    expect(h.approvals.decide).toHaveBeenCalledWith(
      pendingApproval.approvalKey,
      "denied",
      "alice",
      undefined,
      undefined,
    );
    expect(h.sessions.settleToolCallByApprovalId).toHaveBeenCalledWith(
      pendingApproval.approvalKey,
      "denied",
      expect.stringContaining("alice"),
    );
  });

  it("grant：仍有其它 pending 单 → 先不恢复（恢复只会立刻再次挂起）", async () => {
    const h = harness({
      session: { id: "s-1", status: "waiting_input" } as Partial<AgentSession>,
      approval: pendingApproval as Partial<AgentApproval>,
      decideResult: grantedRow as Partial<AgentApproval>,
      hasPending: true,
    });
    const out = (await (
      h.ctl as unknown as {
        grantApproval: (a: string, b: string, c: unknown) => Promise<unknown>;
      }
    ).grantApproval("s-1", pendingApproval.approvalKey!, admin)) as {
      resumed: boolean;
    };
    expect(out.resumed).toBe(false);
    expect(h.queue.add).not.toHaveBeenCalled();
  });

  it("resume：会话仍有 pending 审批单 → 409（审批不能被绕过）", async () => {
    const h = harness({
      session: { id: "s-1", status: "waiting_input" } as Partial<AgentSession>,
      hasPending: true,
    });
    await expect(
      (h.ctl as unknown as { resume: (id: string) => Promise<unknown> }).resume(
        "s-1",
      ),
    ).rejects.toThrow(ConflictException);
    expect(h.queue.add).not.toHaveBeenCalled();
  });

  it("非挂起会话（如已被 sweep 终态化）→ 只翻转审批单，不入队", async () => {
    const h = harness({
      session: { id: "s-1", status: "failed" } as Partial<AgentSession>,
      approval: pendingApproval as Partial<AgentApproval>,
      decideResult: grantedRow as Partial<AgentApproval>,
    });
    const out = (await (
      h.ctl as unknown as {
        grantApproval: (a: string, b: string, c: unknown) => Promise<unknown>;
      }
    ).grantApproval("s-1", pendingApproval.approvalKey!, admin)) as {
      resumed: boolean;
    };
    expect(out.resumed).toBe(false);
    expect(h.queue.add).not.toHaveBeenCalled();
  });

  it("listApprovals：会话不存在 → 404（requireById 前置）", async () => {
    const h = harness({ session: null });
    await expect(
      (
        h.ctl as unknown as { listApprovals: (id: string) => Promise<unknown> }
      ).listApprovals("missing"),
    ).rejects.toThrow(NotFoundException);
  });
});

describe("AgentApprovalsService · 确定性键与一次性领取（实施轮 #14）", () => {
  it("同会话 + 同工具 + 同参数（键序不同）→ 同一键（重试幂等的前提）", () => {
    const svc = new AgentApprovalsService({} as never);
    const a = svc.buildKey("s-1", "update_task", { taskId: "t-1", name: "n" });
    const b = svc.buildKey("s-1", "update_task", { name: "n", taskId: "t-1" });
    expect(a).toBe(b);
    expect(a).toMatch(/^apr-s-1-[0-9a-f]{16}$/);
  });

  it("参数/工具/会话任一不同 → 不同键（不同调用各自申请）", () => {
    const svc = new AgentApprovalsService({} as never);
    const base = svc.buildKey("s-1", "update_task", { taskId: "t-1" });
    expect(svc.buildKey("s-1", "update_task", { taskId: "t-2" })).not.toBe(
      base,
    );
    expect(
      svc.buildKey("s-1", "deploy_application", { taskId: "t-1" }),
    ).not.toBe(base);
    expect(svc.buildKey("s-2", "update_task", { taskId: "t-1" })).not.toBe(
      base,
    );
    // 原实现用 Date.now()：同一调用两次执行必然不同键（此断言把它钉死）
    expect(svc.buildKey("s-1", "update_task", { taskId: "t-1" })).toBe(base);
  });

  it("数组保序：参数顺序不同是不同调用", () => {
    const svc = new AgentApprovalsService({} as never);
    expect(svc.buildKey("s", "t", { ids: ["a", "b"] })).not.toBe(
      svc.buildKey("s", "t", { ids: ["b", "a"] }),
    );
  });

  it("深嵌套参数不爆栈（canonicalJson 递归有深度钳位——RangeError 不得在 boundary 深度闸之前逃出）", () => {
    const svc = new AgentApprovalsService({} as never);
    // 5 万层嵌套：boundary 的 MAX_SCAN_DEPTH=32 会拒它，但 buildKey 在闸门
    // **之前**执行——若无钳位，这里先以 RangeError 崩掉 tool-executor，
    // 异常沿运行时循环上逃、会话永久卡 running。
    let deep: unknown = "leaf";
    for (let i = 0; i < 50_000; i += 1) deep = [deep];
    expect(() => svc.buildKey("s", "t", { params: deep })).not.toThrow();
    // 键仍是确定性字符串（超深部分被截断为稳定占位串）
    expect(svc.buildKey("s", "t", { params: deep })).toMatch(
      /^apr-s-[0-9a-f]{16}$/,
    );
  });

  /**
   * R37（2026-11-05，真机并发第 5 轴）：**同一审批至多被执行一次**。
   *
   * ## 这条为什么必须单独写
   *
   * 既有用例（下一条）只断言"单次调用命中 1 行 ⇒ true / 命中 0 行 ⇒ false"，
   * 是**形状**判据；它挡不住"两次并发调用都拿到 true"这种真实竞态。
   * 这里用一个**有状态的 CAS 替身**（只有 `status==='granted'` 才 affected=1 并翻成 consumed），
   * 直接驱动两次并发 consume，断言**恰好一个赢**、输家拿到**明确且可恢复**的结果。
   *
   * 不变量：
   *   I1 至多执行一次 —— `outs.sort()` 必须是 `[false, true]`；
   *   I2 输家明确可恢复 —— `explainConsumeFailure` 返回 `not_granted`（= 已被别处用掉，
   *      处置是"让管理员重新批准"，不是静默成功、也不是永久卡住）。
   */
  it("R37: 并发 consume 同一审批 ⇒ 恰好一个成功（I1），输家得到 not_granted（I2）", async () => {
    const FP = "d".repeat(64);
    const row: Record<string, any> = {
      approvalKey: "apr-s-1-race",
      status: "granted",
      scope: "once",
      policyFingerprint: FP,
    };
    // CAS 替身：谓词不匹配 ⇒ affected=0（**不写**）；匹配 ⇒ affected=1 且原子翻转。
    const casRepo = {
      update: jest.fn(async (where: Record<string, any>) => {
        if (
          where.approvalKey !== row.approvalKey ||
          where.status !== row.status ||
          where.scope !== row.scope ||
          where.policyFingerprint !== row.policyFingerprint
        ) {
          return { affected: 0 };
        }
        row.status = "consumed";
        return { affected: 1 };
      }),
      findOne: jest.fn(async () => ({ ...row })),
    };
    const svc = new AgentApprovalsService(casRepo as never);
    const results = await Promise.all([
      svc.consume(row.approvalKey, FP),
      svc.consume(row.approvalKey, FP),
    ]);
    expect([...results].sort()).toEqual([false, true]); // I1：恰好一个
    await expect(svc.explainConsumeFailure(row.approvalKey, FP)).resolves.toBe(
      "not_granted", // I2：输家拿到明确理由
    );
  });

  it("consume：条件写 granted+指纹 → consumed，命中 0 行即未领取", async () => {
    const FP = "c".repeat(64);
    const repo = {
      update: jest.fn(async () => ({ affected: 1 })),
      findOne: jest.fn(async () => null),
    };
    const svc = new AgentApprovalsService(repo as never);
    await expect(svc.consume("apr-s-1-x", FP)).resolves.toBe(true);
    // 状态与执行时刻必须是**同一条** UPDATE（两次写会留下「status=consumed、
    // consumedAt 为空」的窗口，而审计恰恰要区分这一格）。
    //
    // N3：谓词里必须同时钉住 `scope='once'`（会话级授权行永不被领取）与
    // `policyFingerprint`（策略一变就在这里命中 0 行 ⇒ fail-closed，原子求值）。
    expect(repo.update).toHaveBeenCalledWith(
      {
        approvalKey: "apr-s-1-x",
        status: "granted",
        scope: "once",
        policyFingerprint: FP,
      },
      { status: "consumed", consumedAt: expect.any(Date) },
    );

    const lost = new AgentApprovalsService({
      update: jest.fn(async () => ({ affected: 0 })),
      findOne: jest.fn(async () => null),
    } as never);
    await expect(lost.consume("apr-s-1-x", FP)).resolves.toBe(false);
  });
});

/**
 * G4（OSS 对照审计）：四眼原则——发起人不能批准自己发起的会话的审批单。
 * 默认关闭（单人部署不被卡死），部署方显式开启后生效。
 */
describe("AgentController · 审批四眼原则（G4）", () => {
  const session = {
    id: "s-1",
    status: "waiting_input",
    createdBy: "user:alice",
    kind: "ops_watch",
  } as Partial<AgentSession>;

  it("开关开启：发起人批准自己的审批单 → 403，且不落任何处置", async () => {
    const h = harness({
      session,
      approval: pendingApproval,
      decideResult: grantedRow,
      config: { get: () => true },
    });
    await expect(
      h.ctl.grantApproval("s-1", pendingApproval.approvalKey!, admin),
    ).rejects.toMatchObject({ errorCode: "AGENT_APPROVAL_SELF_DENIED" });
    expect(h.approvals.decide).not.toHaveBeenCalled();
  });

  it("开关关闭（默认）：同一管理员仍可处置（行为与改动前一致）", async () => {
    const h = harness({
      session,
      approval: pendingApproval,
      decideResult: null,
      config: { get: () => false },
    });
    // decide 返回 null → 走既有的 NOT_FOUND 分支（证明没有被四眼原则拦住）
    await expect(
      h.ctl.grantApproval("s-1", pendingApproval.approvalKey!, admin),
    ).rejects.toMatchObject({ errorCode: "AGENT_APPROVAL_NOT_FOUND" });
  });

  it("存量会话 createdBy=NULL：不可判定 → 不拦（只 warn）", async () => {
    const h = harness({
      session: { ...session, createdBy: null },
      approval: pendingApproval,
      decideResult: null,
      config: { get: () => true },
    });
    await expect(
      h.ctl.grantApproval("s-1", pendingApproval.approvalKey!, admin),
    ).rejects.toMatchObject({ errorCode: "AGENT_APPROVAL_NOT_FOUND" });
  });
});
