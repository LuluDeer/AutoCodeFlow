import { ApprovalEscalationService } from "../approval-escalation.service";

/**
 * SLA 催办覆盖第 4 源 `app_deployment`（仅催办提醒，不扩委托代办）。
 *
 * 内存替身 DataSource 记录 SQL/参数并模拟 WHERE 语义；替身 UserNotificationService
 * 记录收件人；替身账本仓储按 (ruleId, source, targetId, bucketIndex) 唯一去重。
 */

const NOW = new Date("2026-12-29T10:00:00.000Z");
const HOUR = 3600_000;

function makeRule(source: string, over: Record<string, unknown> = {}) {
  return {
    id: "rule-deploy",
    name: "部署超时催办",
    source,
    minAgeMinutes: 60,
    remindAgainMinutes: 0,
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

/** 带唯一键去重的替身账本：重复 (ruleId, source, targetId, bucketIndex) 返回空 raw。 */
function makeLedgerRepo() {
  const inserted: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  let pending: Record<string, unknown> | null = null;
  const execute = jest.fn(async () => {
    const entry = pending ?? {};
    const key = `${String(entry.ruleId)}|${String(entry.source)}|${String(entry.targetId)}|${String(entry.bucketIndex)}`;
    if (seen.has(key)) return { raw: [], identifiers: [] };
    seen.add(key);
    inserted.push(entry);
    return { raw: [{ id: `ev-${inserted.length}` }], identifiers: [] };
  });
  const chain: Record<string, unknown> = {
    insert: () => chain,
    into: () => chain,
    values: (entry: Record<string, unknown>) => {
      pending = entry;
      return chain;
    },
    returning: () => chain,
    orIgnore: () => chain,
    execute,
  };
  return {
    repo: { createQueryBuilder: () => chain },
    inserted,
    execute,
  };
}

function makeInbox() {
  return jest.fn(async (_payload: Record<string, any>) => ({ id: "n" }));
}

describe("SLA escalation · app_deployment source", () => {
  it("source='app_deployment'：超期 pending 部署 → 落账本 → 通知 ADMIN + 设备绑定用户，不含委托受托人", async () => {
    const createdAt = new Date(NOW.getTime() - 2 * HOUR);
    const query = jest.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes("FROM app_deployments")) {
        return [
          {
            targetId: "dep-1",
            title: "demo-app · http://10.0.0.1:9000",
            summary: "升级审批",
            createdAt,
            executorId: "exec-1",
          },
        ];
      }
      if (sql.includes("role = 'admin'")) return [{ id: 1 }, { id: 3 }];
      if (sql.includes("executor_user_bindings")) return [{ userId: 5 }];
      return [];
    });
    const ledger = makeLedgerRepo();
    const inboxCreate = makeInbox();
    const broadcast = jest.fn(async () => undefined);
    const findActiveForSource = jest.fn(async () => [
      { delegatorUserId: "1", delegateUserId: "7" },
      { delegatorUserId: "3", delegateUserId: "8" },
    ]);
    const service = new ApprovalEscalationService(
      { find: jest.fn(async () => [makeRule("app_deployment")]) } as any,
      ledger.repo as any,
      { query } as any,
      makeModuleRef({
        NotificationService: { notify: broadcast },
        SchedulerService: { getStats: () => ({ isLeader: true }) },
        UserNotificationService: { create: inboxCreate },
        ApprovalDelegationService: { findActiveForSource },
      }) as any,
    );

    await service.runEscalation(NOW);

    const deployCall = query.mock.calls.find(([sql]) =>
      String(sql).includes("FROM app_deployments"),
    );
    expect(deployCall).toBeDefined();
    const [deploySql, deployParams] = deployCall as [string, unknown[]];
    expect(deploySql).toContain(`ad."approvalStatus" = 'pending_approval'`);
    expect(deploySql).toContain(`ad."createdAt" <= $1`);
    expect(deploySql).toContain(`ORDER BY ad."createdAt" ASC`);
    expect(deploySql).toContain("LIMIT $2");
    expect(deploySql).toContain(`ad."approvalMeta"->>'reason'`);
    expect(deploySql).toContain(`ad."executorId"`);
    expect(deployParams).toEqual([new Date(NOW.getTime() - 60 * 60_000), 100]);

    const bindingCall = query.mock.calls.find(([sql]) =>
      String(sql).includes("executor_user_bindings"),
    );
    expect(bindingCall).toBeDefined();
    expect(String(bindingCall?.[0])).toContain("::varchar");
    expect(bindingCall?.[1]?.[0]).toBe("exec-1");

    expect(ledger.inserted).toEqual([
      {
        ruleId: "rule-deploy",
        source: "app_deployment",
        targetId: "dep-1",
        bucketIndex: 0,
      },
    ]);

    const recipients = inboxCreate.mock.calls
      .map(([payload]) => payload.userId)
      .sort((a, b) => a - b);
    expect(recipients).toEqual([1, 3, 5]);
    expect(inboxCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "approval.escalation",
        payload: expect.objectContaining({
          source: "app_deployment",
          targetId: "dep-1",
          title: "demo-app · http://10.0.0.1:9000",
          path: "/approval-center",
        }),
      }),
    );
    // 委托代办不覆盖部署审批：不解析受托人，也不通知受托人 7/8。
    expect(findActiveForSource).not.toHaveBeenCalled();
    expect(
      inboxCreate.mock.calls.some(([payload]) =>
        [7, 8].includes(payload.userId),
      ),
    ).toBe(false);
    // 首轮收件箱已送达，不叠加渠道广播。
    expect(broadcast).not.toHaveBeenCalled();
  });

  it("未超期 / 非 pending_approval 的部署行不被扫到", async () => {
    const dataset = [
      {
        id: "dep-overdue",
        approvalStatus: "pending_approval",
        createdAt: new Date(NOW.getTime() - 2 * HOUR),
        executorId: "exec-1",
        title: "overdue-app",
        summary: "超期",
      },
      {
        id: "dep-fresh",
        approvalStatus: "pending_approval",
        createdAt: new Date(NOW.getTime() - 10 * 60_000),
        executorId: "exec-1",
        title: "fresh-app",
        summary: "未超期",
      },
      {
        id: "dep-approved",
        approvalStatus: "approved",
        createdAt: new Date(NOW.getTime() - 5 * HOUR),
        executorId: "exec-1",
        title: "approved-app",
        summary: "已终态",
      },
    ];
    const query = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes("FROM app_deployments")) {
        // 模拟 SQL WHERE：approvalStatus = 'pending_approval' AND createdAt <= $1
        // ORDER BY createdAt ASC LIMIT $2
        const cutoff = params?.[0] as Date;
        const limit = params?.[1] as number;
        return dataset
          .filter(
            (row) =>
              row.approvalStatus === "pending_approval" &&
              row.createdAt.getTime() <= cutoff.getTime(),
          )
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .slice(0, limit)
          .map((row) => ({
            targetId: row.id,
            title: row.title,
            summary: row.summary,
            createdAt: row.createdAt,
            executorId: row.executorId,
          }));
      }
      if (sql.includes("role = 'admin'")) return [{ id: 1 }];
      if (sql.includes("executor_user_bindings")) return [{ userId: 5 }];
      return [];
    });
    const ledger = makeLedgerRepo();
    const inboxCreate = makeInbox();
    const service = new ApprovalEscalationService(
      { find: jest.fn(async () => [makeRule("app_deployment")]) } as any,
      ledger.repo as any,
      { query } as any,
      makeModuleRef({
        NotificationService: { notify: jest.fn(async () => undefined) },
        SchedulerService: { getStats: () => ({ isLeader: true }) },
        UserNotificationService: { create: inboxCreate },
      }) as any,
    );

    await service.runEscalation(NOW);

    expect(ledger.inserted.map((entry) => entry.targetId)).toEqual([
      "dep-overdue",
    ]);
    expect(inboxCreate).toHaveBeenCalledTimes(2);
    expect(
      inboxCreate.mock.calls.every(
        ([payload]) => payload.payload.targetId === "dep-overdue",
      ),
    ).toBe(true);
  });

  it("source='all' 时部署审批也被覆盖，其它来源计数不回归", async () => {
    const createdAt = new Date(NOW.getTime() - 2 * HOUR);
    const query = jest.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes("FROM agent_approvals")) {
        return [
          {
            targetId: "ap-1",
            title: "tool",
            summary: "",
            createdAt,
            sessionCreatedBy: null,
          },
        ];
      }
      if (sql.includes("FROM employee_grant_request")) {
        return [{ targetId: "req-1", title: "员工", summary: "", createdAt }];
      }
      if (sql.includes("FROM employee_decision")) {
        return [{ targetId: "dec-1", title: "裁决", summary: "", createdAt }];
      }
      if (sql.includes("FROM app_deployments")) {
        return [
          {
            targetId: "dep-1",
            title: "部署",
            summary: "",
            createdAt,
            executorId: "exec-1",
          },
        ];
      }
      if (sql.includes("role = 'admin'")) return [{ id: 1 }];
      if (sql.includes("executor_user_bindings")) return [{ userId: 5 }];
      return [];
    });
    const ledger = makeLedgerRepo();
    const inboxCreate = makeInbox();
    const service = new ApprovalEscalationService(
      { find: jest.fn(async () => [makeRule("all")]) } as any,
      ledger.repo as any,
      { query } as any,
      makeModuleRef({
        NotificationService: { notify: jest.fn(async () => undefined) },
        SchedulerService: { getStats: () => ({ isLeader: true }) },
        UserNotificationService: { create: inboxCreate },
        ApprovalDelegationService: {
          findActiveForSource: jest.fn(async () => []),
        },
      }) as any,
    );

    await service.runEscalation(NOW);

    expect(ledger.inserted.map((entry) => entry.source).sort()).toEqual(
      [
        "agent_approval",
        "employee_decision",
        "employee_grant_request",
        "app_deployment",
      ].sort(),
    );
    // 3 个委托来源各通知 admin(1)；部署额外通知设备绑定用户(5)。
    expect(inboxCreate).toHaveBeenCalledTimes(5);
    expect(
      inboxCreate.mock.calls.filter(([payload]) => payload.userId === 5),
    ).toHaveLength(1);
    expect(
      inboxCreate.mock.calls.find(([payload]) => payload.userId === 5)?.[0]
        .payload.source,
    ).toBe("app_deployment");
  });

  it("同一 rule/target/bucket 重复扫描不重复通知（账本去重仍生效）", async () => {
    const createdAt = new Date(NOW.getTime() - 2 * HOUR);
    const query = jest.fn(async (sql: string) => {
      if (sql.includes("FROM app_deployments")) {
        return [
          {
            targetId: "dep-1",
            title: "demo-app",
            summary: "",
            createdAt,
            executorId: "exec-1",
          },
        ];
      }
      if (sql.includes("role = 'admin'")) return [{ id: 1 }, { id: 3 }];
      if (sql.includes("executor_user_bindings")) return [{ userId: 5 }];
      return [];
    });
    const ledger = makeLedgerRepo();
    const inboxCreate = makeInbox();
    const service = new ApprovalEscalationService(
      { find: jest.fn(async () => [makeRule("app_deployment")]) } as any,
      ledger.repo as any,
      { query } as any,
      makeModuleRef({
        NotificationService: { notify: jest.fn(async () => undefined) },
        SchedulerService: { getStats: () => ({ isLeader: true }) },
        UserNotificationService: { create: inboxCreate },
      }) as any,
    );

    await service.runEscalation(NOW);
    expect(ledger.inserted).toHaveLength(1);
    expect(inboxCreate).toHaveBeenCalledTimes(3);

    inboxCreate.mockClear();
    await service.runEscalation(NOW);
    expect(ledger.execute).toHaveBeenCalledTimes(2);
    expect(ledger.inserted).toHaveLength(1);
    expect(inboxCreate).not.toHaveBeenCalled();
  });

  it("部署审批高轮次（bucketIndex >= 1）仍先收件箱后渠道广播，标签含应用部署审批", async () => {
    const createdAt = new Date(NOW.getTime() - 3 * HOUR);
    const query = jest.fn(async (sql: string) => {
      if (sql.includes("FROM app_deployments")) {
        return [
          {
            targetId: "dep-1",
            title: "demo-app",
            summary: "升级审批",
            createdAt,
            executorId: "exec-1",
          },
        ];
      }
      if (sql.includes("role = 'admin'")) return [{ id: 1 }];
      if (sql.includes("executor_user_bindings")) return [{ userId: 5 }];
      return [];
    });
    const ledger = makeLedgerRepo();
    const inboxCreate = makeInbox();
    const broadcast = jest.fn(async () => undefined);
    const service = new ApprovalEscalationService(
      {
        find: jest.fn(async () => [
          makeRule("app_deployment", { remindAgainMinutes: 60 }),
        ]),
      } as any,
      ledger.repo as any,
      { query } as any,
      makeModuleRef({
        NotificationService: { notify: broadcast },
        SchedulerService: { getStats: () => ({ isLeader: true }) },
        UserNotificationService: { create: inboxCreate },
      }) as any,
    );

    await service.runEscalation(NOW);

    // age 3h / remindAgain 60m = bucketIndex 3
    expect(ledger.inserted[0].bucketIndex).toBe(3);
    expect(inboxCreate).toHaveBeenCalledTimes(2);
    expect(broadcast).toHaveBeenCalledTimes(1);
    const [title, body] = broadcast.mock.calls[0] as unknown as [
      string,
      string,
    ];
    expect(title).toContain("部署超时催办");
    expect(body).toContain("应用部署审批");
    expect(inboxCreate.mock.invocationCallOrder[0]).toBeLessThan(
      broadcast.mock.invocationCallOrder[0],
    );
  });
});
