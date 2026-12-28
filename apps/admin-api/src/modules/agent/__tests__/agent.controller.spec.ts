import { ConflictException } from "@nestjs/common";
import { ROUTE_ARGS_METADATA } from "@nestjs/common/constants";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import type { Queue } from "bullmq";

import { AgentController } from "../agent.controller";
import type { AgentSession } from "../entities/agent-session.entity";

/**
 * B-8：resume 的再入队防线——running 会话拒绝重复入队（jobId 带 Date.now()
 * 绕过 BullMQ 去重，双 worker 会双跑同一会话），终态会话仍按既有语义返回
 * ok:false。
 */
function harness(
  sessionRow: Partial<AgentSession> | null,
  opts: {
    hasPending?: boolean;
    reopen?: boolean;
    steps?: unknown[];
    /** decide 后重读到的会话（默认与 requireById 快照相同）。 */
    freshSession?: Partial<AgentSession> | null;
    /** detail 的子会话（默认空）。 */
    children?: Partial<AgentSession>[];
    approval?: unknown;
    decideResult?: unknown;
  } = {},
) {
  const sessions = {
    requireById: jest.fn(async () => sessionRow),
    findById: jest.fn(async () =>
      opts.freshSession !== undefined ? opts.freshSession : sessionRow,
    ),
    create: jest.fn(),
    list: jest.fn(),
    budget: jest.fn(),
    // GAP-6：failed → pending 的条件重开（false 模拟「状态已变化」）
    reopenForResume: jest.fn(async () => opts.reopen ?? true),
    // 数据审计 #2：恢复前检查上下文是否已被保留期清理（默认有步骤）
    listSteps: jest.fn(async () => opts.steps ?? [{ id: "st-1" }]),
    listToolCalls: jest.fn(async () => [{ id: "tc-1", toolName: "get_task" }]),
    findChildren: jest.fn(async () => opts.children ?? []),
  };
  const queue = {
    add: jest.fn(async () => undefined),
  } as unknown as Queue<unknown>;
  const approvals = {
    findByKey: jest.fn(async () => opts.approval ?? null),
    decide: jest.fn(async () => opts.decideResult ?? null),
    listForSession: jest.fn(async () => []),
    // 实施轮 #14：resume 前置校验（有 pending 审批单时拒绝绕过审批）
    hasPendingForSession: jest.fn(async () => opts.hasPending ?? false),
    consume: jest.fn(async () => true),
  };
  const ctl = new AgentController(
    sessions as never,
    { resolveBudget: jest.fn() } as never,
    approvals as never,
    queue as never,
  );
  return { ctl, sessions, approvals, queue };
}

const baseSession = {
  id: "s-1",
  kind: "incident",
  triggerSource: "cron",
  status: "waiting_input",
  totalSteps: 7,
} as Partial<AgentSession>;

describe("AgentController · 深链参数", () => {
  it.each(["detail", "listApprovals"])(
    "%s 在查库前使用 UUID 形状校验",
    (route) => {
      const args = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        AgentController,
        route,
      );
      expect(Object.values(args)).toContainEqual(
        expect.objectContaining({ data: "id", pipes: [ParseUuidShapePipe] }),
      );
    },
  );

  it("confirmExecution 在查库前使用 UUID 形状校验", () => {
    const args = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      AgentController,
      "confirmExecution",
    );
    expect(Object.values(args)).toContainEqual(
      expect.objectContaining({
        data: "execId",
        pipes: [ParseUuidShapePipe],
      }),
    );
  });
});

describe("AgentController · resume 状态防线（B-8）", () => {
  it("running 会话 → 409 Conflict，不入队", async () => {
    const h = harness({ ...baseSession, status: "running" });
    await expect(h.ctl.resume("s-1")).rejects.toThrow(ConflictException);
    expect(h.queue.add).not.toHaveBeenCalled();
  });

  it("终态（succeeded/aborted）→ ok:false（既有语义不变），不入队", async () => {
    for (const status of ["succeeded", "aborted"] as const) {
      const h = harness({ ...baseSession, status });
      const out = await h.ctl.resume("s-1");
      expect(out).toEqual({
        ok: false,
        reason: expect.stringContaining(status),
      });
      expect(h.queue.add).not.toHaveBeenCalled();
    }
  });

  it("挂起态（waiting_input）→ 正常入队（reason=resume:manual）", async () => {
    const h = harness({ ...baseSession, status: "waiting_input" });
    await expect(h.ctl.resume("s-1")).resolves.toEqual({ ok: true });
    expect(h.queue.add).toHaveBeenCalledWith(
      "run",
      { sessionId: "s-1", reason: "resume:manual", expectTotalSteps: 7 },
      {
        attempts: 1,
        removeOnComplete: true,
        deduplication: { id: "resume-s-1-7" },
      },
    );
  });

  // 实施轮 #14：审批必须先处置——否则「审批」从门退化成通知，会话在未
  // 批准状态下继续推理并重提同一工具。
  it("仍有 pending 审批单 → 409，不入队（审批不能被 resume 绕过）", async () => {
    const h = harness(
      { ...baseSession, status: "waiting_input" },
      { hasPending: true },
    );
    await expect(h.ctl.resume("s-1")).rejects.toThrow(ConflictException);
    expect(h.queue.add).not.toHaveBeenCalled();
  });

  it("GAP-6：failed → 先条件重开为 pending 再入队（否则 run() 对终态短路 = 静默 no-op）", async () => {
    const h = harness({ ...baseSession, status: "failed" });
    await expect(h.ctl.resume("s-1")).resolves.toEqual({ ok: true });
    expect(h.sessions.reopenForResume).toHaveBeenCalledWith("s-1");
    expect(h.queue.add).toHaveBeenCalledWith(
      "run",
      { sessionId: "s-1", reason: "resume:manual", expectTotalSteps: 7 },
      {
        attempts: 1,
        removeOnComplete: true,
        deduplication: { id: "resume-s-1-7", keepLastIfActive: true },
      },
    );
    expect(h.queue.add).toHaveBeenCalledTimes(1);
    expect(h.sessions.reopenForResume.mock.invocationCallOrder[0]).toBeLessThan(
      (h.queue.add as unknown as jest.Mock).mock.invocationCallOrder[0],
    );
  });

  it("数据审计 #2：steps 已被保留期清理 → ok:false，不重开、不入队（不做半截恢复）", async () => {
    const h = harness(
      { ...baseSession, status: "failed", totalSteps: 3 } as never,
      { steps: [] },
    );
    const out = await h.ctl.resume("s-1");
    expect(out).toEqual({
      ok: false,
      reason: expect.stringContaining("保留期清理"),
    });
    expect(h.sessions.reopenForResume).not.toHaveBeenCalled();
    expect(h.queue.add).not.toHaveBeenCalled();
  });

  it("GAP-6：重开竞态失败（状态已变化）→ ok:false，不入队", async () => {
    const h = harness({ ...baseSession, status: "failed" }, { reopen: false });
    const out = await h.ctl.resume("s-1");
    expect(out).toEqual({
      ok: false,
      reason: expect.stringContaining("状态已变化"),
    });
    expect(h.queue.add).not.toHaveBeenCalled();
  });

  it("GAP-6：budget_exceeded → ok:false（预算是创建时快照，重开必然立刻再次触顶）", async () => {
    const h = harness({ ...baseSession, status: "budget_exceeded" });
    const out = await h.ctl.resume("s-1");
    expect(out).toEqual({ ok: false, reason: expect.stringContaining("预算") });
    expect(h.sessions.reopenForResume).not.toHaveBeenCalled();
    expect(h.queue.add).not.toHaveBeenCalled();
  });

  it("pending 仍放行入队（首跑 job 可能已丢，显式重排是合法动作）", async () => {
    const h = harness({ ...baseSession, status: "pending" });
    await expect(h.ctl.resume("s-1")).resolves.toEqual({ ok: true });
    expect(h.queue.add).toHaveBeenCalledTimes(1);
    expect(h.sessions.reopenForResume).not.toHaveBeenCalled();
  });

  it("G5 排障：export 返回会话 + 步骤 + 工具调用 + 审批单的自包含转录", async () => {
    const { ctl, sessions } = harness({
      id: "s-1",
      status: "failed",
      kind: "ops_watch",
    } as Partial<AgentSession>);
    const out = (await ctl.exportSession("s-1")) as {
      exportedAt: string;
      session: { id: string };
      steps: unknown[];
      toolCalls: unknown[];
      approvals: unknown[];
    };
    expect(out.session.id).toBe("s-1");
    expect(out.steps).toHaveLength(1);
    expect(out.toolCalls).toHaveLength(1);
    expect(Array.isArray(out.approvals)).toBe(true);
    expect(Date.parse(out.exportedAt)).not.toBeNaN();
    expect(sessions.requireById).toHaveBeenCalledWith("s-1");
  });

  it("审批时序死锁：快照 running、decide 后重读为 waiting_input → 入队 resume:approval，单仍 granted 未 consume", async () => {
    const approvalKey = "apr-s-1-1700000000000";
    const h = harness(
      { ...baseSession, status: "running", totalSteps: 6 },
      {
        approval: {
          approvalKey,
          sessionId: "s-1",
          toolName: "update_task",
          status: "pending",
        },
        decideResult: {
          approvalKey,
          sessionId: "s-1",
          status: "granted",
          decidedBy: "alice",
          decidedAt: new Date(),
        },
        freshSession: {
          ...baseSession,
          status: "waiting_input",
          totalSteps: 7,
        },
        hasPending: false,
      },
    );
    const out = await h.ctl.grantApproval("s-1", approvalKey, {
      id: 1,
      username: "alice",
      role: "admin",
    } as never);

    expect(out).toEqual(
      expect.objectContaining({
        ok: true,
        resumed: true,
        approval: expect.objectContaining({ status: "granted" }),
      }),
    );
    expect(h.sessions.findById).toHaveBeenCalledWith("s-1");
    expect(h.approvals.decide).toHaveBeenCalledWith(
      approvalKey,
      "granted",
      "alice",
      undefined,
      { deriveSessionGrant: true },
    );
    // 步数取重读快照（6 → 7），证明入队用的是 freshSession 而非旧 session。
    expect(h.queue.add).toHaveBeenCalledWith(
      "run",
      { sessionId: "s-1", reason: "resume:approval", expectTotalSteps: 7 },
      {
        attempts: 1,
        removeOnComplete: true,
        deduplication: { id: "resume-s-1-7" },
      },
    );
    expect(h.approvals.consume).not.toHaveBeenCalled();
  });
});

/**
 * R-RL-01（响应 DTO 投影反证）：`reviewKey` 是 sop_review 会话的服务端去重键，
 * 实体头注明确「不进 DTO/前端」，AgentSessionDto 也未声明。读面一旦直接回传
 * TypeORM 实体（全局 ClassSerializerInterceptor 只裁 @Exclude 字段，此列无），
 * 该键就随响应明文出网。下面两条断言钉住列表与详情都不含它。
 */
describe("AgentController · 读面响应不回显 reviewKey（R-RL-01）", () => {
  const REVIEW_KEY =
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

  it("GET /agent/sessions/:id —— session 与 children 都不含 reviewKey，其余字段保留", async () => {
    const h = harness(
      {
        ...baseSession,
        reviewKey: REVIEW_KEY,
        title: "复核会话",
      } as Partial<AgentSession>,
      {
        children: [
          {
            id: "s-child",
            kind: "sop_review",
            reviewKey: "child-review-key",
          } as Partial<AgentSession>,
        ],
      },
    );

    const out = (await h.ctl.detail("s-1")) as {
      session: Record<string, unknown>;
      children: Record<string, unknown>[];
    };

    expect(out.session).not.toHaveProperty("reviewKey");
    expect(JSON.stringify(out)).not.toContain(REVIEW_KEY);
    expect(out.session.id).toBe("s-1");
    expect(out.session.title).toBe("复核会话");
    expect(out.children).toHaveLength(1);
    expect(out.children[0]).not.toHaveProperty("reviewKey");
    expect(out.children[0].id).toBe("s-child");
  });

  it("GET /agent/sessions/:id/export —— 导出转录不含 reviewKey（否则去重键随自包含 JSON 出网）", async () => {
    const h = harness({
      ...baseSession,
      reviewKey: REVIEW_KEY,
      title: "复核会话",
    } as Partial<AgentSession>);

    const out = (await h.ctl.exportSession("s-1")) as {
      session: Record<string, unknown>;
    };

    expect(out.session).not.toHaveProperty("reviewKey");
    expect(JSON.stringify(out)).not.toContain(REVIEW_KEY);
    expect(out.session.id).toBe("s-1");
    expect(out.session.title).toBe("复核会话");
  });

  it("GET /agent/sessions —— 分页 items 不含 reviewKey，total 不变", async () => {
    const { ctl, sessions } = harness({
      ...baseSession,
      reviewKey: REVIEW_KEY,
    });
    sessions.list.mockResolvedValue({
      items: [
        { ...baseSession, reviewKey: REVIEW_KEY },
        { ...baseSession, id: "s-2", reviewKey: "another-review-key" },
      ],
      total: 2,
    });

    const out = (await ctl.list()) as {
      items: Record<string, unknown>[];
      total: number;
    };

    expect(out.total).toBe(2);
    expect(out.items).toHaveLength(2);
    for (const item of out.items) {
      expect(item).not.toHaveProperty("reviewKey");
    }
    expect(JSON.stringify(out)).not.toContain(REVIEW_KEY);
    expect(out.items[0].id).toBe("s-1");
    expect(out.items[1].id).toBe("s-2");
  });
});

describe("BUG-FE-01 · GET /agent/sessions/:id/export 权限与归属隔离", () => {
  const adminUser: AuthUser = {
    id: 1,
    username: "root",
    email: "root@local",
    role: UserRole.ADMIN,
    isActive: true,
  };
  const aliceUser: AuthUser = {
    id: 2,
    username: "alice",
    email: "alice@local",
    role: UserRole.USER,
    isActive: true,
  };
  const bobUser: AuthUser = {
    id: 3,
    username: "bob",
    email: "bob@local",
    role: UserRole.USER,
    isActive: true,
  };

  it("方法级 @Roles 覆写为 [ADMIN, USER]（不再被类级 ADMIN 拦 403）", () => {
    const handler = AgentController.prototype.exportSession;
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
  });

  it("USER 可导出本人发起会话及交接给本人的会话，ADMIN 可导出任意会话", async () => {
    const ownHarness = harness({
      ...baseSession,
      id: "s-alice",
      createdBy: "user:alice",
      assignedToUserId: null,
    });
    const ownOut = await ownHarness.ctl.exportSession("s-alice", aliceUser);
    expect(ownOut.session.id).toBe("s-alice");

    const assignedHarness = harness({
      ...baseSession,
      id: "s-assigned",
      createdBy: "user:bob",
      assignedToUserId: 2,
    });
    const assignedOut = await assignedHarness.ctl.exportSession(
      "s-assigned",
      aliceUser,
    );
    expect(assignedOut.session.id).toBe("s-assigned");

    const adminOut = await assignedHarness.ctl.exportSession(
      "s-assigned",
      adminUser,
    );
    expect(adminOut.session.id).toBe("s-assigned");
  });

  it("USER 导出他人会话与 null 主体均同形 404（AGENT_SESSION_NOT_FOUND）且不拉取步骤/审批", async () => {
    const h = harness({
      ...baseSession,
      id: "s-alice",
      createdBy: "user:alice",
      assignedToUserId: null,
    });

    await expect(h.ctl.exportSession("s-alice", bobUser)).rejects.toMatchObject(
      {
        errorCode: "AGENT_SESSION_NOT_FOUND",
      },
    );
    await expect(h.ctl.exportSession("s-alice", null)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    expect(h.sessions.listSteps).not.toHaveBeenCalled();
    expect(h.sessions.listToolCalls).not.toHaveBeenCalled();
    expect(h.approvals.listForSession).not.toHaveBeenCalled();
  });
});
