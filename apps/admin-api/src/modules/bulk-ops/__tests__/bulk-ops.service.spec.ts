import { FindOperator } from "typeorm";

import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { BulkOpsService } from "../bulk-ops.service";

/**
 * W4-10 批量操作服务单测（假仓储 + 内存替身，未接真实 PG）。
 *
 * 覆盖：
 *  (a) 入参去重；
 *  (b) 工作项逐项 ACL：非管理员仅授权员工名下成功，他人行失败且不被更新；
 *  (c) 工作项 dryRun 零写库、不写审计；
 *  (d) 工作项状态机非法迁移 / 缺 SLA / 终态关闭逐项失败；
 *  (e) 通知：他人通知失败且不更新；dryRun 不落库；执行只更新本人行；
 *  (f) 委派：发起人 pending 取消成功；他人 pending 禁止；accepted 状态失败；
 *      dryRun 不调委派服务；
 *  (g) 缺少动作参数逐项失败。
 */

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "a@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};

const EMP_A = "emp-a";
const EMP_B = "emp-b";

const workItems = [
  { id: "wi-1", employeeId: EMP_A, state: "created", priority: 1, slaAt: null },
  { id: "wi-2", employeeId: EMP_B, state: "running", priority: 2, slaAt: null },
  { id: "wi-3", employeeId: EMP_A, state: "blocked", priority: 3, slaAt: null },
  { id: "wi-4", employeeId: EMP_A, state: "done", priority: 4, slaAt: null },
];

const notifications = [
  { id: "n-1", userId: ALICE.id, readAt: null },
  { id: "n-2", userId: 99, readAt: null },
];

const delegations = [
  { id: "d-1", fromUserId: ALICE.id, status: "pending", version: 1 },
  { id: "d-2", fromUserId: 99, status: "pending", version: 1 },
  { id: "d-3", fromUserId: ALICE.id, status: "accepted", version: 1 },
];

const employees = [{ id: EMP_A }, { id: EMP_B }];

/** 兼容 FindOperator（In 等）、数组与标量的字段比对。 */
const matchField = (whereVal: unknown, rowVal: unknown): boolean => {
  if (whereVal instanceof FindOperator) {
    if (whereVal.type === "in") {
      return (whereVal.value as unknown[]).includes(rowVal);
    }
    return rowVal === whereVal.value;
  }
  if (Array.isArray(whereVal)) return whereVal.includes(rowVal);
  return rowVal === whereVal;
};

const matchEq = (
  where: Record<string, unknown>,
  row: Record<string, unknown>,
  keys: string[],
): boolean =>
  keys.every((k) =>
    where[k] === undefined ? true : matchField(where[k], row[k]),
  );

function makeRepo(rows: Record<string, unknown>[], keys: string[]) {
  return {
    find: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
      rows.filter((r) => matchEq(where, r, keys)),
    ),
    findOne: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        rows.find((r) => matchEq(where, r, keys)) ?? null,
    ),
    update: jest.fn(async (where: unknown, patch: Record<string, unknown>) => {
      const whereObj: Record<string, unknown> =
        typeof where === "string" || typeof where === "number"
          ? { id: where }
          : (where as Record<string, unknown>);
      let affected = 0;
      rows.forEach((r) => {
        if (!matchEq(whereObj, r, keys)) return;
        Object.assign(r, patch);
        affected += 1;
      });
      return { affected };
    }),
  };
}

function makeService() {
  const workRepo = makeRepo(workItems, ["id", "employeeId", "state"]);
  const notifRepo = makeRepo(notifications, ["id", "userId"]);
  const delegRepo = makeRepo(delegations, ["id"]);
  const empRepo = makeRepo(employees, ["id"]);
  const delegationService = { cancel: jest.fn(async () => ({})) };
  const audit = { log: jest.fn(async () => {}) };
  const dataSource = {
    query: jest.fn(async () => [{ employeeId: EMP_A }]),
  };
  const service = new BulkOpsService(
    workRepo as never,
    notifRepo as never,
    delegRepo as never,
    empRepo as never,
    delegationService as never,
    audit as never,
    dataSource as never,
  );
  return {
    service,
    workRepo,
    notifRepo,
    delegRepo,
    delegationService,
    audit,
    dataSource,
  };
}

describe("BulkOpsService", () => {
  it("工作项：非管理员仅授权员工名下成功，他人行失败且不被更新", async () => {
    const { service, workRepo, audit } = makeService();
    const result = await service.runWorkItems(ALICE, {
      action: "set_priority",
      ids: ["wi-1", "wi-2"],
      params: { priority: 5 },
      dryRun: false,
    });
    expect(result.total).toBe(2);
    expect(result.succeeded).toBe(1);
    expect(result.failed).toBe(1);
    const wi1 = result.results.find((r) => r.id === "wi-1");
    const wi2 = result.results.find((r) => r.id === "wi-2");
    expect(wi1?.ok).toBe(true);
    expect(wi2?.ok).toBe(false);
    expect(wi2?.errorCode).toBe("BULK_OPS_ITEM_FORBIDDEN");

    // 只有 wi-1 落 UPDATE，谓词带归属员工
    expect(workRepo.update).toHaveBeenCalledTimes(1);
    const [where] = workRepo.update.mock.calls[0];
    expect(where).toMatchObject({ id: "wi-1", employeeId: EMP_A });
    // 他人行未被改写
    expect(workItems[1].priority).toBe(2);

    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "bulk_ops.work_items",
        detail: expect.objectContaining({
          action: "set_priority",
          succeeded: 1,
          failed: 1,
        }),
      }),
    );
  });

  it("工作项：dryRun 零写库、不写审计", async () => {
    const { service, workRepo, audit } = makeService();
    const result = await service.runWorkItems(ALICE, {
      action: "assign",
      ids: ["wi-1"],
      params: { employeeId: EMP_B },
      dryRun: true,
    });
    expect(result.dryRun).toBe(true);
    expect(result.succeeded).toBe(1);
    expect(workRepo.update).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("工作项：非法迁移 / 缺 SLA / 终态关闭逐项失败", async () => {
    const { service, workRepo } = makeService();
    const result = await service.runWorkItems(ADMIN, {
      action: "set_status",
      ids: ["wi-1", "wi-2", "wi-3"],
      params: { status: "failed" },
      dryRun: true,
    });
    const byId = Object.fromEntries(result.results.map((r) => [r.id, r]));
    // created → failed 非法迁移
    expect(byId["wi-1"]?.errorCode).toBe("BULK_OPS_INVALID_STATE_TRANSITION");
    // running → failed 合法
    expect(byId["wi-2"]?.ok).toBe(true);
    // blocked → failed 非法迁移
    expect(byId["wi-3"]?.errorCode).toBe("BULK_OPS_INVALID_STATE_TRANSITION");

    const slaResult = await service.runWorkItems(ADMIN, {
      action: "set_status",
      ids: ["wi-2"],
      params: { status: "blocked" },
      dryRun: true,
    });
    // running → blocked 需要 SLA，行内无 slaAt
    expect(slaResult.results[0]?.errorCode).toBe("BULK_OPS_SLA_REQUIRED");

    const closeResult = await service.runWorkItems(ADMIN, {
      action: "close",
      ids: ["wi-4"],
      dryRun: true,
    });
    expect(closeResult.results[0]?.errorCode).toBe(
      "BULK_OPS_INVALID_STATE_TRANSITION",
    );
    expect(workRepo.update).not.toHaveBeenCalled();
  });

  it("工作项：缺少动作参数逐项失败", async () => {
    const { service } = makeService();
    const result = await service.runWorkItems(ADMIN, {
      action: "set_status",
      ids: ["wi-1"],
      dryRun: true,
    });
    expect(result.results[0]?.errorCode).toBe("BULK_OPS_MISSING_PARAM");
  });

  it("通知：他人通知失败且不更新；dryRun 不落库；执行只更新本人行", async () => {
    const { service, notifRepo } = makeService();
    const preview = await service.runNotifications(ALICE, {
      action: "mark_read",
      ids: ["n-1", "n-2"],
      dryRun: true,
    });
    expect(preview.succeeded).toBe(1);
    expect(preview.failed).toBe(1);
    expect(preview.results.find((r) => r.id === "n-2")?.errorCode).toBe(
      "BULK_OPS_ITEM_FORBIDDEN",
    );
    expect(notifRepo.update).not.toHaveBeenCalled();

    const executed = await service.runNotifications(ALICE, {
      action: "mark_read",
      ids: ["n-1", "n-2"],
      dryRun: false,
    });
    expect(executed.succeeded).toBe(1);
    expect(notifRepo.update).toHaveBeenCalledTimes(1);
    const [where] = notifRepo.update.mock.calls[0];
    const whereObj = where as Record<string, unknown>;
    expect(whereObj).toMatchObject({ userId: ALICE.id });
    expect((whereObj.id as FindOperator<string>).value).toEqual(["n-1"]);
    // 他人通知仍未读
    expect(notifications[1].readAt).toBeNull();
  });

  it("通知：重复 id 去重，只计一次", async () => {
    const { service } = makeService();
    const result = await service.runNotifications(ALICE, {
      action: "mark_read",
      ids: ["n-1", "n-1"],
      dryRun: true,
    });
    expect(result.total).toBe(1);
    expect(result.succeeded).toBe(1);
  });

  it("委派：发起人 pending 取消成功；他人 pending 禁止；accepted 状态失败；dryRun 不调服务", async () => {
    const { service, delegationService } = makeService();
    const preview = await service.runDelegations(ALICE, {
      action: "cancel",
      ids: ["d-1", "d-2", "d-3"],
      dryRun: true,
    });
    const byId = Object.fromEntries(preview.results.map((r) => [r.id, r]));
    expect(byId["d-1"]?.ok).toBe(true);
    expect(byId["d-2"]?.errorCode).toBe("BULK_OPS_ITEM_FORBIDDEN");
    expect(byId["d-3"]?.errorCode).toBe("BULK_OPS_DELEGATION_INVALID_STATE");
    expect(delegationService.cancel).not.toHaveBeenCalled();

    const executed = await service.runDelegations(ALICE, {
      action: "cancel",
      ids: ["d-1"],
      dryRun: false,
    });
    expect(executed.succeeded).toBe(1);
    expect(delegationService.cancel).toHaveBeenCalledTimes(1);
    expect(delegationService.cancel).toHaveBeenCalledWith("d-1", ALICE);
  });
});
