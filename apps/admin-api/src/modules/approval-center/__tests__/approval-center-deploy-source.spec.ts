/**
 * approval-center-deploy-* · 部署审批接入审批中心（第 4 源）。
 *
 * 覆盖：
 *  - UNION SQL 含 `app_deployment` 分支，映射 pending_approval 行；
 *  - 非 ADMIN 列表按 executor_user_bindings 收窄（SQL 层归属谓词 + 参数）；
 *  - 属主 USER 可批 / 驳，非属主与提交人本人不可；ADMIN  approverKind=admin；
 *  - 驳回理由透传、第二人规则不绕过（交回 AppDeploymentService）。
 */
import { getQueueToken } from "@nestjs/bullmq";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AGENT_QUEUE_NAME } from "../../agent/runtime/agent.processor";
import { UserRole } from "../../users/entities/user.entity";
import { ApprovalCenterService } from "../approval-center.service";

const ADMIN: AuthUser = {
  id: 99,
  username: "admin",
  email: "admin@autoflow.local",
  role: UserRole.ADMIN,
  isActive: true,
};
const OWNER: AuthUser = {
  id: 3,
  username: "dev",
  email: "dev@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};
const STRANGER: AuthUser = {
  id: 4,
  username: "stranger",
  email: "stranger@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

function makeModuleRef(resolvers: Record<string, unknown> = {}) {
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

const DEPLOYMENT_SQL_ROW = {
  source: "app_deployment",
  id: "dep-uuid-1",
  entityId: "dep-uuid-1",
  title: "my-app · 10.0.0.1",
  summary: "发布 v2",
  requesterId: "7",
  employeeId: null,
  executorId: "exec-owned",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  expiresAt: null,
  escalationCount: 0,
  ageSeconds: 60,
};

/**
 * 假的 AppDeploymentService：复刻第二人规则（requestedBy === actor.id 抛 403），
 * 以便验证审批中心**透传 actor.id 而不绕过**底层门禁。
 */
function makeDeployService(requestedBy: number | null = 7) {
  return {
    approveDeployment: jest.fn(
      async (
        id: string,
        actor: { id: number | null; name: string | null },
        reason?: string,
        _trigger?: unknown,
        kind?: string,
      ) => {
        if (actor.id == null || actor.id === requestedBy) {
          throw new AppError(ErrorCode.APP_DEPLOYMENT_SECOND_PERSON_REQUIRED);
        }
        return { id, decision: "approve", actor, reason, kind };
      },
    ),
    rejectDeployment: jest.fn(
      async (
        id: string,
        actor: { id: number | null; name: string | null },
        reason?: string,
        kind?: string,
      ) => {
        if (actor.id == null || actor.id === requestedBy) {
          throw new AppError(ErrorCode.APP_DEPLOYMENT_SECOND_PERSON_REQUIRED);
        }
        return { id, decision: "reject", actor, reason, kind };
      },
    ),
  };
}

/** 归属查询替身：只有 (userId=3, executorId='exec-owned') 有绑定。 */
function makeDataSource(
  rows: Record<string, unknown>[] = [DEPLOYMENT_SQL_ROW],
) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  return {
    queries,
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      if (/SELECT COUNT\(\*\) AS "total"/.test(sql)) {
        return [{ total: rows.length }];
      }
      if (/^SELECT 1 FROM executor_user_bindings/.test(sql)) {
        const userId = params[1];
        return params[0] === "exec-owned" && userId === 3 ? [1] : [];
      }
      if (/^SELECT "executorId" FROM app_deployments/.test(sql)) {
        return [
          { executorId: "exec-owned", approvalStatus: "pending_approval" },
        ];
      }
      return rows;
    }),
  };
}

function makeService(
  ds: ReturnType<typeof makeDataSource>,
  deploySvc: unknown,
) {
  return new ApprovalCenterService(
    fakeRuleRepo() as any,
    ds as any,
    null,
    null,
    makeModuleRef({
      AppDeploymentService: deploySvc,
      [getQueueToken(AGENT_QUEUE_NAME)]: { add: jest.fn() },
    }) as any,
  );
}

describe("approval-center-deploy-source · 列表与归属过滤", () => {
  it("UNION SQL 含 app_deployment 分支且 pending_approval 行映射为 ApprovalItem", async () => {
    const ds = makeDataSource();
    const svc = makeService(ds, makeDeployService());

    const list = await svc.listItems({ source: "app_deployment" }, ADMIN);

    const countSql = ds.queries[0].sql;
    expect(countSql).toContain("'app_deployment' AS source");
    expect(countSql).toContain(`d."approvalStatus" = 'pending_approval'`);
    expect(countSql).toContain(`d."approvalMeta"->>'requestedBy'`);
    // 真 PG 42804 回归护栏：coalesce 两侧必须同为 varchar，不能混 uuid。
    expect(countSql).toContain(
      `coalesce(app.name, ad."applicationId"::varchar)`,
    );
    expect(ds.queries[0].params[0]).toBe("app_deployment");
    expect(list.total).toBe(1);
    expect(list.items[0]).toMatchObject({
      source: "app_deployment",
      id: "dep-uuid-1",
      title: "my-app · 10.0.0.1",
      requesterId: "7",
      expiresAt: null,
      decisionBasis: "admin",
    });
  });

  it("非 ADMIN 列表在 SQL 层按绑定设备收窄，且委托不绕过设备归属", async () => {
    const ds = makeDataSource();
    const svc = makeService(ds, makeDeployService());

    const list = await svc.listItems({ source: "app_deployment" }, OWNER);

    const whereSql = ds.queries[0].sql;
    expect(whereSql).toContain("executor_user_bindings");
    expect(whereSql).toContain(`b."userId" = $8::int`);
    // 真 PG 42883 回归护栏：UNION 的 executorId 列为 varchar，绑定表是 uuid。
    expect(whereSql).toContain(`b."executorId"::varchar = x."executorId"`);
    expect(ds.queries[0].params[7]).toBe(3);
    expect(list.items[0].decisionBasis).toBe("owner");
    expect(list.items[0].onBehalfOfUserId).toBeUndefined();
  });
});

describe("approval-center-deploy-source · 决策与授权", () => {
  it("ADMIN 批/驳调用 AppDeploymentService，approverKind=admin，驳回理由透传", async () => {
    const deploy = makeDeployService(7);
    const ds = makeDataSource();
    const svc = makeService(ds, deploy);

    const approve = await svc.batchDecide(ADMIN, {
      decision: "approve",
      items: [{ source: "app_deployment", id: "dep-uuid-1" }],
    });
    expect(approve.succeeded).toBe(1);
    expect(approve.results[0].basis).toBe("admin");
    expect(deploy.approveDeployment).toHaveBeenCalledWith(
      "dep-uuid-1",
      { id: 99, name: "admin" },
      undefined,
      undefined,
      "admin",
    );

    const deny = await svc.batchDecide(ADMIN, {
      decision: "deny",
      reason: "版本未通过测试",
      items: [{ source: "app_deployment", id: "dep-uuid-1" }],
    });
    expect(deny.succeeded).toBe(1);
    expect(deploy.rejectDeployment).toHaveBeenCalledWith(
      "dep-uuid-1",
      { id: 99, name: "admin" },
      "版本未通过测试",
      "admin",
    );
  });

  it("绑定设备属主 USER 可批/驳（approverKind=owner），非属主被拒", async () => {
    const deploy = makeDeployService(7);
    const ds = makeDataSource();
    const svc = makeService(ds, deploy);

    const ok = await svc.batchDecide(OWNER, {
      decision: "approve",
      items: [{ source: "app_deployment", id: "dep-uuid-1" }],
    });
    expect(ok.succeeded).toBe(1);
    expect(ok.results[0].basis).toBe("owner");
    expect(deploy.approveDeployment).toHaveBeenCalledWith(
      "dep-uuid-1",
      { id: 3, name: "dev" },
      undefined,
      undefined,
      "owner",
    );

    const forbidden = await svc.batchDecide(STRANGER, {
      decision: "approve",
      items: [{ source: "app_deployment", id: "dep-uuid-1" }],
    });
    expect(forbidden.failed).toBe(1);
    expect(deploy.approveDeployment).toHaveBeenCalledTimes(1);
  });

  it("提交人本人与无 actor.id 均 fail-closed（第二人规则不绕过）", async () => {
    const deploy = makeDeployService(3); // requestedBy = OWNER.id
    const ds = makeDataSource();
    const svc = makeService(ds, deploy);

    const self = await svc.batchDecide(OWNER, {
      decision: "approve",
      items: [{ source: "app_deployment", id: "dep-uuid-1" }],
    });
    expect(self.failed).toBe(1);
    expect(self.results[0].errorCode).toBe(
      ErrorCode.APP_DEPLOYMENT_SECOND_PERSON_REQUIRED,
    );

    const anonymous: AuthUser = {
      ...OWNER,
      id: undefined as unknown as number,
    };
    const noActor = await svc.batchDecide(anonymous, {
      decision: "approve",
      items: [{ source: "app_deployment", id: "dep-uuid-1" }],
    });
    expect(noActor.failed).toBe(1);
    // self 用例已调一次；noActor 用例没有新增调用（fail-closed）。
    expect(deploy.approveDeployment).toHaveBeenCalledTimes(1);
  });
});
