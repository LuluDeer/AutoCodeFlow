import { ForbiddenException } from "@nestjs/common";

import { ApprovalCenterService } from "../approval-center.service";
import { ApprovalEscalationService } from "../approval-escalation.service";
import {
  assertCanDecide,
  buildNonAdminVisibilityParams,
  resolveApprovalDecisionAuthz,
} from "../approval-decide-authz.util";
import {
  notifyPendingAgentApproval,
  notifyPendingGrantRequest,
  resolveActiveAdminUserIds,
  resolveSessionCreatorUserId,
} from "../approval-recipient.util";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { CreateUserNotificationInput } from "../../user-notification/user-notification.service";
import { UserRole } from "../../users/entities/user.entity";

const ADMIN: AuthUser = {
  id: 99,
  username: "admin",
  email: "admin@autoflow.local",
  role: UserRole.ADMIN,
  isActive: true,
};
const ALICE: AuthUser = {
  id: 5,
  username: "alice",
  email: "alice@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

const NOW = new Date("2026-12-26T10:00:00.000Z");

function delegation(over: Record<string, unknown> = {}) {
  return {
    id: "del-1",
    delegatorUserId: "99",
    delegatorUsername: "admin",
    delegatorRole: UserRole.ADMIN,
    delegateUserId: "5",
    sourceScope: "all" as const,
    startsAt: new Date(NOW.getTime() - 3600_000),
    endsAt: new Date(NOW.getTime() + 3600_000),
    enabled: true,
    ...over,
  };
}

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

function makeEventRepo(insertedRaw: any[]) {
  const execute = jest.fn(async () => ({ raw: insertedRaw, identifiers: [] }));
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

describe("W41 A-1/A-2 approval-decide-authz.util", () => {
  it("ADMIN → admin；本人会话 agent_approval → owner；其余 403", () => {
    expect(
      resolveApprovalDecisionAuthz({
        actor: ADMIN,
        source: "employee_grant_request",
        now: NOW,
      }),
    ).toEqual({ basis: "admin" });

    const owner = resolveApprovalDecisionAuthz({
      actor: ALICE,
      source: "agent_approval",
      sessionCreatedBy: "user:alice",
      now: NOW,
    });
    expect(owner?.basis).toBe("owner");

    expect(
      resolveApprovalDecisionAuthz({
        actor: ALICE,
        source: "agent_approval",
        sessionCreatedBy: "user:bob",
        now: NOW,
      }),
    ).toBeNull();

    let thrown: unknown;
    try {
      assertCanDecide({
        actor: ALICE,
        source: "employee_grant_request",
        now: NOW,
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ForbiddenException);
    expect((thrown as { errorCode?: string }).errorCode).toBe(
      "BULK_OPS_ITEM_FORBIDDEN",
    );
  });

  it("生效委托覆盖 (source, now) → delegation + onBehalfOf；过期/停用/范围外拒绝", () => {
    expect(
      resolveApprovalDecisionAuthz({
        actor: ALICE,
        source: "employee_grant_request",
        delegations: [delegation()],
        now: NOW,
      }),
    ).toMatchObject({
      basis: "delegation",
      onBehalfOf: "99",
      onBehalfOfUsername: "admin",
    });

    expect(
      resolveApprovalDecisionAuthz({
        actor: ALICE,
        source: "employee_grant_request",
        delegations: [delegation({ endsAt: new Date(NOW.getTime() - 1) })],
        now: NOW,
      }),
    ).toBeNull();
    expect(
      resolveApprovalDecisionAuthz({
        actor: ALICE,
        source: "employee_grant_request",
        delegations: [delegation({ enabled: false })],
        now: NOW,
      }),
    ).toBeNull();
    expect(
      resolveApprovalDecisionAuthz({
        actor: ALICE,
        source: "employee_grant_request",
        delegations: [delegation({ sourceScope: "agent_approval" })],
        now: NOW,
      }),
    ).toBeNull();
  });

  it("普通用户委托不能外借管理员专属来源；其 agent_approval 委托仅覆盖自己会话", () => {
    const userDelegation = delegation({
      delegatorUserId: "6",
      delegatorUsername: "bob",
      delegatorRole: UserRole.USER,
      sourceScope: "all",
    });
    expect(
      resolveApprovalDecisionAuthz({
        actor: ALICE,
        source: "employee_grant_request",
        delegations: [userDelegation],
        now: NOW,
      }),
    ).toBeNull();
    expect(
      resolveApprovalDecisionAuthz({
        actor: ALICE,
        source: "agent_approval",
        sessionCreatedBy: "user:bob",
        delegations: [userDelegation],
        now: NOW,
      })?.basis,
    ).toBe("delegation");
    expect(
      resolveApprovalDecisionAuthz({
        actor: ALICE,
        source: "agent_approval",
        sessionCreatedBy: "user:carol",
        delegations: [userDelegation],
        now: NOW,
      }),
    ).toBeNull();
  });

  it("buildNonAdminVisibilityParams：本人候选 + 管理员委托整来源 + 普通委托会话归属", () => {
    // 显式传 NOW：默认参数是真实 new Date()，固定窗口会随墙上时钟过期变成定时炸弹。
    const vis = buildNonAdminVisibilityParams(
      ALICE,
      [
        delegation({ delegatorRole: UserRole.ADMIN, sourceScope: "all" }),
        delegation({
          id: "del-2",
          delegatorUserId: "6",
          delegatorUsername: "bob",
          delegatorRole: UserRole.USER,
          sourceScope: "agent_approval",
        }),
      ],
      NOW,
    );
    expect(vis.ownerCandidates).toEqual(
      expect.arrayContaining(["5", "user:5", "alice", "user:alice"]),
    );
    expect(vis.delegatedFullSources.sort()).toEqual(
      ["agent_approval", "employee_decision", "employee_grant_request"].sort(),
    );
    expect(vis.delegatedAgentOwnerCandidates).toEqual(
      expect.arrayContaining(["user:bob", "bob"]),
    );
  });
});

describe("W41 A-3 approval-recipient.util", () => {
  it("解析启用 ADMIN / 会话创建人，失败 fail-open", async () => {
    const dataSource = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes("role = 'admin'"))
          return [{ id: 1 }, { id: 3 }, { id: 3 }];
        if (sql.includes("FROM users WHERE username")) return [{ id: 5 }];
        return [];
      }),
    };
    await expect(resolveActiveAdminUserIds(dataSource as any)).resolves.toEqual(
      [1, 3],
    );
    await expect(
      resolveSessionCreatorUserId(dataSource as any, null, "user:alice"),
    ).resolves.toBe(5);

    const broken = {
      query: jest.fn(async () => {
        throw new Error("db down");
      }),
    };
    await expect(resolveActiveAdminUserIds(broken as any)).resolves.toEqual([]);
    await expect(
      resolveSessionCreatorUserId(broken as any, "s1", null),
    ).resolves.toBeNull();
  });

  it("agent.approval.pending / employee.grant.request.pending 落站内通知；单条失败不阻断", async () => {
    const dataSource = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes("role = 'admin'")) return [{ id: 1 }, { id: 3 }];
        if (sql.includes("agent_sessions")) {
          return [{ createdBy: "user:alice" }];
        }
        if (sql.includes("FROM users WHERE username")) return [{ id: 5 }];
        if (sql.includes('"approval_delegations"')) {
          return [{ delegateUserId: "7", delegatorUserId: "1" }];
        }
        return [];
      }),
    };
    const notifications = {
      create: jest.fn(async (_payload: CreateUserNotificationInput) => ({
        id: "n1",
      })),
    };

    const delivered = await notifyPendingAgentApproval({
      notifications,
      dataSource: dataSource as any,
      approval: {
        approvalKey: "ap-1",
        sessionId: "sess-1",
        toolName: "update_task",
        reason: "write",
      },
    });
    expect(delivered).toBe(4);
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 1,
        kind: "agent.approval.pending",
      }),
    );
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 5, kind: "agent.approval.pending" }),
    );
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 7, kind: "agent.approval.pending" }),
    );

    notifications.create.mockClear();
    const grantDelivered = await notifyPendingGrantRequest({
      notifications,
      dataSource: dataSource as any,
      requestId: "req-1",
      employeeId: "emp-1",
      employeeName: "财务小美",
      requesterUserId: 5,
      requesterUsername: "alice",
      reason: "需要财务权限",
    });
    // admin 1, 3 + delegatee 7（5 是申请人，不通知）
    expect(grantDelivered).toBe(3);
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 7,
        kind: "employee.grant.request.pending",
      }),
    );
    expect(
      notifications.create.mock.calls.some(
        (call) => (call[0] as { userId?: number })?.userId === 5,
      ),
    ).toBe(false);

    // fail-open：create 抛错不向上抛，成功条目仍计数
    const flaky = {
      create: jest
        .fn()
        .mockRejectedValueOnce(new Error("notify boom"))
        .mockResolvedValue({ id: "ok" }),
    };
    await expect(
      notifyPendingAgentApproval({
        notifications: flaky,
        dataSource: dataSource as any,
        approval: { approvalKey: "ap-2", sessionId: "s", toolName: "t" },
      }),
    ).resolves.toBe(3);
  });
});

describe("W41 A-3/A-4 ApprovalEscalationService", () => {
  function makeRule(source: string, over: Record<string, unknown> = {}) {
    return {
      id: "rule-1",
      name: "超时催办",
      source,
      minAgeMinutes: 60,
      remindAgainMinutes: 0,
      enabled: true,
      ...over,
    };
  }

  it("employee_decision 走显式分支查 employee_decision 表；首轮收件箱优先、无渠道广播", async () => {
    const calls: string[] = [];
    const notify = jest.fn(async () => {
      calls.push("broadcast");
    });
    const inboxCreate = jest.fn(async () => {
      calls.push("inbox");
      return { id: "n" };
    });
    const scanQuery = jest.fn(async (sql: string) => {
      if (sql.includes("FROM employee_decision")) {
        return [
          {
            targetId: "dec-1",
            title: "是否批准报销",
            summary: "金额超限",
            createdAt: new Date(Date.now() - 2 * 3600_000),
          },
        ];
      }
      if (sql.includes("role = 'admin'")) return [{ id: 1 }];
      return [];
    });
    const ruleRepo = {
      find: jest.fn(async () => [makeRule("employee_decision")]),
    };
    const eventRepo = makeEventRepo([{ id: "ev-1" }]);
    const moduleRef = makeModuleRef({
      NotificationService: { notify },
      SchedulerService: { getStats: () => ({ isLeader: true }) },
      UserNotificationService: { create: inboxCreate },
      ApprovalDelegationService: {
        findActiveForSource: jest.fn(async () => [
          delegation({
            delegateUserId: "7",
            delegatorUserId: "1",
            sourceScope: "employee_decision",
          }),
        ]),
      },
    });
    const service = new ApprovalEscalationService(
      ruleRepo as any,
      eventRepo.repo as any,
      { query: scanQuery } as any,
      moduleRef as any,
    );

    await service.runEscalation(new Date());
    expect(
      scanQuery.mock.calls.some(([sql]) =>
        String(sql).includes("FROM employee_decision"),
      ),
    ).toBe(true);
    expect(
      scanQuery.mock.calls.some(([sql]) =>
        String(sql).includes("FROM employee_grant_request"),
      ),
    ).toBe(false);
    expect(inboxCreate).toHaveBeenCalledTimes(2);
    expect(inboxCreate).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "approval.escalation", userId: 1 }),
    );
    expect(inboxCreate).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "approval.escalation", userId: 7 }),
    );
    expect(calls).toEqual(["inbox", "inbox"]);
    expect(notify).not.toHaveBeenCalled();
  });

  it("更高轮次（bucketIndex >= 1）先收件箱后渠道广播", async () => {
    const inboxCreate = jest.fn(async () => ({ id: "n" }));
    const notify = jest.fn(async () => undefined);
    const scanQuery = jest.fn(async (sql: string) => {
      if (sql.includes("FROM agent_approvals")) {
        return [
          {
            targetId: "ap-1",
            title: ".update_task",
            summary: "s",
            createdAt: new Date(Date.now() - 3 * 3600_000),
            sessionCreatedBy: "user:alice",
          },
        ];
      }
      if (sql.includes("role = 'admin'")) return [{ id: 1 }];
      return [];
    });
    const ruleRepo = {
      find: jest.fn(async () => [
        makeRule("agent_approval", { remindAgainMinutes: 60 }),
      ]),
    };
    const eventRepo = makeEventRepo([{ id: "ev-1" }]);
    const moduleRef = makeModuleRef({
      NotificationService: { notify },
      SchedulerService: { getStats: () => ({ isLeader: true }) },
      UserNotificationService: { create: inboxCreate },
    });
    const service = new ApprovalEscalationService(
      ruleRepo as any,
      eventRepo.repo as any,
      { query: scanQuery } as any,
      moduleRef as any,
    );

    await service.runEscalation(new Date());
    expect(inboxCreate).toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(inboxCreate.mock.invocationCallOrder[0]).toBeLessThan(
      notify.mock.invocationCallOrder[0],
    );
  });

  it("未知来源抛 APPROVAL_CENTER_INVALID_SOURCE 且不落入错误表查询", async () => {
    const scanQuery = jest.fn(async () => []);
    const ruleRepo = {
      find: jest.fn(async () => [makeRule("bogus_source")]),
    };
    const eventRepo = makeEventRepo([]);
    const service = new ApprovalEscalationService(
      ruleRepo as any,
      eventRepo.repo as any,
      { query: scanQuery } as any,
      makeModuleRef({}) as any,
    );
    await expect(service.runEscalation(new Date())).rejects.toMatchObject({
      errorCode: "APPROVAL_CENTER_INVALID_SOURCE",
    });
    expect(scanQuery).not.toHaveBeenCalled();
  });
});

describe("W41 A-1/A-2/E-2 ApprovalCenterService 服务层鉴权与逐条审计", () => {
  it("非 ADMIN 持生效委托可处置 employee_grant_request，逐条审计记录 basis/onBehalfOf/channel", async () => {
    const auditLog = jest.fn(
      async (_payload: Record<string, unknown>) => undefined,
    );
    const grant = {
      approve: jest.fn(async (id: string) => ({ id, status: "approved" })),
      reject: jest.fn(async (id: string) => ({ id, status: "rejected" })),
    };
    const delegationSvc = {
      // batchDecide 内部用真实 new Date() 取 now 并透传给 effectiveFor；
      // 委托窗口按传入的 at 构造，避免写死 NOW 的窗口随墙上时钟过期。
      effectiveFor: jest.fn(async (_userId: number | string, at: Date) => [
        delegation({
          sourceScope: "all",
          startsAt: new Date(at.getTime() - 3600_000),
          endsAt: new Date(at.getTime() + 3600_000),
        }),
      ]),
    };
    const dataSource = {
      query: jest.fn(async () => [{ userId: 2 }]),
    };
    const service = new ApprovalCenterService(
      { find: jest.fn(async () => []) } as any,
      dataSource as any,
      { log: auditLog } as any,
      null,
      makeModuleRef({
        EmployeeGrantRequestService: grant,
        ApprovalDelegationService: delegationSvc,
      }) as any,
    );

    const res = await service.batchDecide(
      ALICE,
      {
        decision: "approve",
        reason: "ok",
        items: [{ source: "employee_grant_request", id: "req-1" }],
      },
      { channel: "im" },
    );
    expect(res.succeeded).toBe(1);
    expect(res.results[0]).toMatchObject({
      ok: true,
      basis: "delegation",
      onBehalfOf: "99",
    });
    expect(grant.approve).toHaveBeenCalledTimes(1);
    const itemAudit = auditLog.mock.calls.find(
      (call) =>
        (call[0] as { action?: string; detail?: { scope?: string } }).action ===
          "approval_center.batch_decision" &&
        (call[0] as { detail?: { scope?: string } }).detail?.scope === "item",
    );
    expect(itemAudit?.[0]).toMatchObject({
      action: "approval_center.batch_decision",
      resourceId: "req-1",
      detail: {
        source: "employee_grant_request",
        id: "req-1",
        decision: "approve",
        basis: "delegation",
        onBehalfOf: "99",
        channel: "im",
      },
    });
  });

  it("非 ADMIN 无委托：服务层 403 拒绝且不调用底层审批", async () => {
    const grant = {
      approve: jest.fn(async () => ({})),
      reject: jest.fn(async () => ({})),
    };
    const service = new ApprovalCenterService(
      { find: jest.fn(async () => []) } as any,
      { query: jest.fn(async () => []) } as any,
      null,
      null,
      makeModuleRef({
        EmployeeGrantRequestService: grant,
        ApprovalDelegationService: {
          effectiveFor: jest.fn(async () => []),
        },
      }) as any,
    );
    const res = await service.batchDecide(ALICE, {
      decision: "approve",
      items: [{ source: "employee_grant_request", id: "req-1" }],
    });
    expect(res.succeeded).toBe(0);
    expect(res.results[0].errorCode).toBe("BULK_OPS_ITEM_FORBIDDEN");
    expect(grant.approve).not.toHaveBeenCalled();
  });
});
