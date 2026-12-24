import { getQueueToken } from "@nestjs/bullmq";

import { ApprovalCenterService } from "../approval-center.service";
import { ApprovalEscalationService } from "../approval-escalation.service";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { AppError } from "../../../common/errors/app-error";
import { AGENT_QUEUE_NAME } from "../../agent/runtime/agent.processor";

const ADMIN: AuthUser = {
  id: 99,
  username: "admin",
  email: "admin@autoflow.local",
  role: UserRole.ADMIN,
  isActive: true,
};

const QUEUE_TOKEN = getQueueToken(AGENT_QUEUE_NAME);

/** 按类名 / 字符串令牌匹配 token 的 fake ModuleRef（队列令牌是字符串）。 */
function makeModuleRef(resolvers: Record<string, unknown>) {
  return {
    get: jest.fn((token: unknown) => {
      const key =
        typeof token === "string"
          ? token
          : (token as { name?: string } | null)?.name;
      return resolvers[key] ?? null;
    }),
  };
}

function fakeRuleRepo() {
  return {
    find: jest.fn(async () => []),
    findOne: jest.fn(async () => null),
    save: jest.fn(async (e: any) => ({ id: "rule-1", ...e })),
    delete: jest.fn(async () => ({ affected: 1 })),
  };
}

describe("ApprovalCenterService.batchDecide", () => {
  it("混合成功 / 失败：逐条汇总、保持顺序，单条抛错不阻断后续", async () => {
    const approvals = {
      findByKey: jest.fn(async (id: string) => ({
        approvalKey: id,
        sessionId: "sess-1",
        toolName: "update_task",
      })),
      decide: jest.fn(async (id: string) => {
        if (id === "ap-fail") {
          throw new AppError(ErrorCode.AGENT_APPROVAL_ALREADY_DECIDED, {
            approvalKey: id,
          });
        }
        return { approvalKey: id, status: "granted" };
      }),
    };
    const sessions = {
      findById: jest.fn(async () => ({ createdBy: "user:alice" })),
    };
    const grant = {
      approve: jest.fn(async (id: string) => {
        if (id === "req-plainfail") throw new Error("boom");
        return { id, status: "approved" };
      }),
      reject: jest.fn(async (id: string) => ({ id, status: "rejected" })),
    };

    const service = new ApprovalCenterService(
      fakeRuleRepo() as any,
      { query: jest.fn() } as any,
      null,
      null,
      makeModuleRef({
        AgentApprovalsService: approvals,
        AgentSessionService: sessions,
        EmployeeGrantRequestService: grant,
      }) as any,
    );

    const res = await service.batchDecide(ADMIN, {
      decision: "approve",
      items: [
        { source: "agent_approval", id: "ap-ok" },
        { source: "employee_grant_request", id: "req-ok" },
        { source: "agent_approval", id: "ap-fail" },
        { source: "employee_grant_request", id: "req-plainfail" },
      ],
    });

    expect(res.total).toBe(4);
    expect(res.succeeded).toBe(2);
    expect(res.failed).toBe(2);
    expect(res.results.map((r) => r.ok)).toEqual([true, true, false, false]);
    expect(res.results[2].errorCode).toBe("AGENT_APPROVAL_ALREADY_DECIDED");
    expect(res.results[3].errorCode).toBeUndefined();
    expect(res.results[3].message).toBe("boom");
    expect(approvals.decide).toHaveBeenCalledTimes(2);
    expect(grant.approve).toHaveBeenCalledTimes(2);
  });

  it("重复 id 去重后计数；空列表拒绝；超 50 条拒绝", async () => {
    const service = new ApprovalCenterService(
      fakeRuleRepo() as any,
      { query: jest.fn() } as any,
      null,
      null,
      makeModuleRef({}) as any,
    );

    await expect(
      service.batchDecide(ADMIN, { decision: "approve", items: [] }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.APPROVAL_CENTER_BATCH_EMPTY,
    });

    const many = Array.from({ length: 51 }, (_, i) => ({
      source: "employee_grant_request" as const,
      id: `req-${i}`,
    }));
    await expect(
      service.batchDecide(ADMIN, { decision: "approve", items: many }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.APPROVAL_CENTER_BATCH_TOO_MANY,
    });

    const dedup = await service.batchDecide(ADMIN, {
      decision: "deny",
      items: [
        { source: "employee_grant_request", id: "req-1" },
        { source: "employee_grant_request", id: "req-1" },
      ],
    });
    expect(dedup.total).toBe(1);
  });

  it("底层 service 缺席 → 该来源返回 UNSUPPORTED_SOURCE，不手写 UPDATE", async () => {
    const service = new ApprovalCenterService(
      fakeRuleRepo() as any,
      { query: jest.fn() } as any,
      null,
      null,
      makeModuleRef({}) as any,
    );
    const res = await service.batchDecide(ADMIN, {
      decision: "approve",
      items: [{ source: "agent_approval", id: "ap-x" }],
    });
    expect(res.failed).toBe(1);
    expect(res.results[0].errorCode).toBe(
      ErrorCode.APPROVAL_CENTER_UNSUPPORTED_SOURCE,
    );
  });

  it("listItems：LIMIT/OFFSET 进参数；关键词 LIKE 转义 % _ 与反斜杠", async () => {
    const queries: string[] = [];
    const params: any[][] = [];
    const dataSource = {
      query: jest.fn(async (sql: string, p: any[]) => {
        queries.push(sql);
        params.push(p);
        return [{ total: 1 }];
      }),
    };
    const service = new ApprovalCenterService(
      fakeRuleRepo() as any,
      dataSource as any,
      null,
      null,
      makeModuleRef({}) as any,
    );

    await service.listItems({
      source: "all",
      keyword: "100%_x\\y",
      minAgeMinutes: 30,
      page: 3,
      pageSize: 20,
    });

    const listSql = queries[1];
    const listParams = params[1];
    expect(listSql).toMatch(/LIMIT \$5 OFFSET \$6/);
    expect(listParams[4]).toBe(20);
    expect(listParams[5]).toBe(40);
    // 关键词被转义：% _ \ 前面加反斜杠
    expect(String(listParams[3])).toBe("%100\\%\\_x\\\\y%");
  });
});

describe("ApprovalCenterService.batchDecide · 审批后会话恢复入队（W3-4）", () => {
  const waitingSession = {
    id: "sess-1",
    status: "waiting_input",
    totalSteps: 3,
    createdBy: "user:alice",
  };

  function makeHarness(opts?: {
    queueAddThrows?: boolean;
    blockSelfApproval?: boolean;
  }) {
    const queue = {
      add: jest.fn(async () => {
        if (opts?.queueAddThrows) throw new Error("queue down");
        return {};
      }),
    };
    const probe = { probe: jest.fn(async () => undefined) };
    const approvals = {
      findByKey: jest.fn(async (id: string) => ({
        approvalKey: id,
        sessionId: waitingSession.id,
        toolName: "update_task",
      })),
      decide: jest.fn(async (id: string) => ({
        approvalKey: id,
        status: "granted",
      })),
      hasPendingForSession: jest.fn(async () => false),
    };
    const sessions = {
      findById: jest.fn(async () => waitingSession),
      settleToolCallByApprovalId: jest.fn(async () => 1),
      listToolCalls: jest.fn(async () => []),
      findEventSeqByRef: jest.fn(async () => null),
      tryAppendEvent: jest.fn(async () => undefined),
    };
    const config = {
      get: jest.fn(
        (key: string) =>
          opts?.blockSelfApproval && key === "agent.policy.blockSelfApproval",
      ),
    };
    const service = new ApprovalCenterService(
      fakeRuleRepo() as any,
      { query: jest.fn() } as any,
      null,
      config as any,
      makeModuleRef({
        AgentApprovalsService: approvals,
        AgentSessionService: sessions,
        AgentApprovalWakeupService: probe,
        [QUEUE_TOKEN]: queue,
      }) as any,
    );
    return { service, queue, probe, approvals, sessions };
  }

  it("approve 后会话 waiting_input 且无 pending 单 → 入队 resume:approval", async () => {
    const { service, queue, approvals, sessions } = makeHarness();
    const res = await service.batchDecide(ADMIN, {
      decision: "approve",
      items: [{ source: "agent_approval", id: "ap-1" }],
    });
    expect(res.results[0].ok).toBe(true);
    expect(approvals.decide).toHaveBeenCalledWith(
      "ap-1",
      "granted",
      ADMIN.username,
      undefined,
      { deriveSessionGrant: false },
    );
    expect(sessions.findById).toHaveBeenCalledWith(waitingSession.id);
    expect(queue.add).toHaveBeenCalledTimes(1);
    const [jobName, jobData] = (
      queue.add.mock.calls as unknown as Array<[string, { reason?: string }]>
    )[0];
    expect(jobName).toBe("run");
    expect(jobData.reason).toBe("resume:approval");
  });

  it("deny 后先 settle 台账行，再入队 resume:approval_denied", async () => {
    const { service, queue, sessions } = makeHarness();
    const res = await service.batchDecide(ADMIN, {
      decision: "deny",
      items: [{ source: "agent_approval", id: "ap-1" }],
    });
    expect(res.results[0].ok).toBe(true);
    expect(sessions.settleToolCallByApprovalId).toHaveBeenCalledWith(
      "ap-1",
      "denied",
      expect.any(String),
    );
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(
      (
        queue.add.mock.calls as unknown as Array<[string, { reason?: string }]>
      )[0][1].reason,
    ).toBe("resume:approval_denied");
  });

  it("审批单不存在 → 不入队，结果失败", async () => {
    const { service, queue, approvals } = makeHarness();
    (approvals as unknown as { findByKey: unknown }).findByKey = jest.fn(
      async () => null,
    );
    const res = await service.batchDecide(ADMIN, {
      decision: "approve",
      items: [{ source: "agent_approval", id: "ap-missing" }],
    });
    expect(res.results[0].ok).toBe(false);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("四眼自批拒绝 → 不 decide、不入队", async () => {
    const { service, queue, approvals, sessions } = makeHarness({
      blockSelfApproval: true,
    });
    sessions.findById = jest.fn(async () => ({
      ...waitingSession,
      createdBy: `user:${ADMIN.username}`,
    }));
    const res = await service.batchDecide(ADMIN, {
      decision: "approve",
      items: [{ source: "agent_approval", id: "ap-self" }],
    });
    expect(res.results[0].ok).toBe(false);
    expect(res.results[0].errorCode).toBe("AGENT_APPROVAL_SELF_DENIED");
    expect(approvals.decide).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("恢复入队抛错 → 决定仍 ok:true，带 resumeWarning，probe 兜底", async () => {
    const { service, queue, probe } = makeHarness({ queueAddThrows: true });
    const res = await service.batchDecide(ADMIN, {
      decision: "approve",
      items: [{ source: "agent_approval", id: "ap-1" }],
    });
    expect(res.results[0].ok).toBe(true);
    expect((res.results[0] as any).resumeWarning).toBeTruthy();
    expect(probe.probe).toHaveBeenCalledWith(waitingSession.id);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });
});

describe("ApprovalEscalationService.runEscalation", () => {
  function makeEventRepo(insertedRaw: any[]) {
    const execute = jest.fn(async () => ({
      raw: insertedRaw,
      identifiers: [],
    }));
    const chain = {
      insert: () => chain,
      into: () => chain,
      values: () => chain,
      returning: () => chain,
      orIgnore: () => chain,
      execute,
    };
    return { repo: { createQueryBuilder: () => chain }, execute };
  }

  it("账本冲突（raw 空）不重复发通知；新行 raw 有一条才通知", async () => {
    const notify = jest.fn(async (..._args: unknown[]) => undefined);
    const ruleRepo = {
      find: jest.fn(async () => [
        {
          id: "rule-1",
          name: "超时催办",
          source: "agent_approval",
          minAgeMinutes: 60,
          remindAgainMinutes: 240,
          enabled: true,
        },
      ]),
    };
    // 第一次插入冲突（raw=[]），第二次新行（raw=[id]）
    const eventRepoA = makeEventRepo([]);
    const dataSource = {
      query: jest.fn(async () => [
        {
          targetId: "ap-1",
          title: "工具A",
          summary: "s",
          createdAt: new Date(Date.now() - 2 * 3600_000),
        },
      ]),
    };
    const moduleRef = makeModuleRef({
      NotificationService: { notify },
      SchedulerService: { getStats: () => ({ isLeader: true }) },
    });

    const service = new ApprovalEscalationService(
      ruleRepo as any,
      eventRepoA.repo as any,
      dataSource as any,
      moduleRef as any,
    );
    await service.runEscalation(new Date());
    expect(eventRepoA.execute).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();

    // 新行情形
    const eventRepoB = makeEventRepo([{ id: "ev-1" }]);
    const service2 = new ApprovalEscalationService(
      ruleRepo as any,
      eventRepoB.repo as any,
      dataSource as any,
      moduleRef as any,
    );
    await service2.runEscalation(new Date());
    expect(eventRepoB.execute).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(String(notify.mock.calls[0][1])).toContain("/approval-center");
  });
});
