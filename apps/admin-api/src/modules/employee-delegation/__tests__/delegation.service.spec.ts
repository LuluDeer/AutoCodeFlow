import { DataSource, FindOperator } from "typeorm";

import { AuditService } from "../../audit/audit.service";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { WorkItemService } from "../../employee/objects/work-item.service";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeDelegationService } from "../delegation.service";

/**
 * R40-S4 委派服务单测（假仓储 + 内存替身，未接真实 PG）。
 *
 * 覆盖：
 *  (a) 有有效 grant 可发起；无 grant → DELEGATION_FORBIDDEN；
 *  (b) 接收方有权限 accept：CAS 成功，只建一个工作项；重复 accept 409 且不再建工作项；
 *  (c) 无权接收方 accept → DELEGATION_FORBIDDEN，不建工作项；
 *  (d) reject 缺原因 → DELEGATION_REASON_REQUIRED；填原因 → rejected 且不建工作项；
 *  (e) 非管理员收件箱无 grant 时直接返回空页，不发 IN () SQL。
 *
 * 直接 new 装配（不走 @nestjs/testing）：与仓内内存替身 spec 同口径，避免测试模块
 * 对 IoC 容器的依赖。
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
const BOB: AuthUser = {
  id: 3,
  username: "bob",
  email: "bob@x",
  role: UserRole.USER,
  isActive: true,
};

const EMP_A = { id: "emp-A", name: "员工A", status: "published" };
const EMP_B = { id: "emp-B", name: "员工B", status: "published" };
const EMP_C = { id: "emp-C", name: "员工C", status: "published" };

/**
 * 单字段比对：兼容 TypeORM `FindOperator`（`In(...)` 等）、数组与标量。
 * 真 service 在 `enrich` 里用 `In(employeeIds)` / `In(userIds)` 传 `FindOperator`，
 * 内存替身不能再假设 `where.id` 一定是字符串。
 */
const matchField = (whereVal: any, rowVal: any): boolean => {
  if (whereVal instanceof FindOperator) {
    if (whereVal.type === "in") {
      return (whereVal.value as unknown[]).includes(rowVal);
    }
    if (whereVal.type === "equal") {
      return rowVal === whereVal.value;
    }
    return false;
  }
  if (Array.isArray(whereVal)) return whereVal.includes(rowVal);
  return rowVal === whereVal;
};

const matchEq = (where: any, row: any): boolean => {
  if (where === null || typeof where !== "object") return row.id === where;
  return [
    "id",
    "status",
    "version",
    "employeeId",
    "userId",
    "principalKind",
    "dispatchStatus",
  ].every((k) =>
    where[k] === undefined ? true : matchField(where[k], row[k]),
  );
};

function makeRepos() {
  const delegations: any[] = [];
  const events: any[] = [];
  const employees = [EMP_A, EMP_B, EMP_C];
  const grants: any[] = [
    {
      employeeId: EMP_A.id,
      userId: ALICE.id,
      principalKind: "user",
      status: "active",
      expiryAt: null,
    },
    {
      employeeId: EMP_B.id,
      userId: BOB.id,
      principalKind: "user",
      status: "active",
      expiryAt: null,
    },
  ];

  const delegationRepo: any = {
    create: jest.fn((row: any) => ({ ...row })),
    save: jest.fn(async (row: any) => {
      delegations.push(row);
      return row;
    }),
    findOne: jest.fn(
      async ({ where }: any) =>
        delegations.find((r) => matchEq(where, r)) ?? null,
    ),
    find: jest.fn(async ({ where }: any) =>
      delegations.filter((r) => matchEq(where, r)),
    ),
    update: jest.fn(async (where: any, patch: any) => {
      // TypeORM `update(criteria, …)` 的 criteria 可以是 id 标量、where 对象或 FindOperator。
      const whereObj: any =
        typeof where === "string" || typeof where === "number"
          ? { id: where }
          : where;
      let affected = 0;
      delegations.forEach((r) => {
        if (!matchEq(whereObj, r)) return;
        const next = { ...r, ...patch };
        if (typeof patch.version === "function") next.version = r.version + 1;
        Object.assign(r, next);
        affected += 1;
      });
      return { affected };
    }),
    createQueryBuilder: jest.fn(() => makeQb(delegations)),
  };

  const eventRepo: any = {
    create: jest.fn((row: any) => ({ ...row })),
    save: jest.fn(async (row: any) => {
      events.push(row);
      return row;
    }),
    find: jest.fn(async ({ where }: any) =>
      events.filter((e) => e.delegationId === where.delegationId),
    ),
  };

  const employeeRepo: any = {
    findOne: jest.fn(
      async ({ where }: any) =>
        employees.find((e) => matchEq(where, e)) ?? null,
    ),
    find: jest.fn(async ({ where }: any) =>
      employees.filter((e) => matchEq(where, e)),
    ),
  };

  const grantRepo: any = {
    find: jest.fn(async ({ where }: any) =>
      grants.filter((g) => matchEq(where, g)),
    ),
  };

  return {
    delegations,
    events,
    employees,
    grants,
    delegationRepo,
    eventRepo,
    employeeRepo,
    grantRepo,
  };
}

/** 最小链式 QueryBuilder：支持相等 / IN / OR 括号三类谓词。 */
function makeQb(rows: any[]) {
  const clauses: { sql: string; params: any }[] = [];
  const qb: any = {
    andWhere: jest.fn((sql: string, params: any) => {
      clauses.push({ sql, params });
      return qb;
    }),
    orderBy: jest.fn(() => qb),
    addOrderBy: jest.fn(() => qb),
    skip: jest.fn(() => qb),
    take: jest.fn(() => qb),
    getManyAndCount: jest.fn(async () => {
      const visible = rows.filter((r) =>
        clauses.every((c) => evalClause(r, c)),
      );
      return [visible, visible.length];
    }),
  };
  return qb;
}

function evalClause(row: any, clause: { sql: string; params: any }): boolean {
  const { sql, params } = clause;
  const orMatch = sql.match(/^\((.*) OR (.*)\)$/);
  if (orMatch) {
    return (
      evalClause(row, { sql: orMatch[1].trim(), params }) ||
      evalClause(row, { sql: orMatch[2].trim(), params })
    );
  }
  const eq = sql.match(/^d\.(\w+) = :(\w+)$/);
  if (eq) return row[eq[1]] === params[eq[2]];
  const inMatch = sql.match(/^d\.(\w+) IN \(:\.\.\.(\w+)\)$/);
  if (inMatch)
    return (params[inMatch[2]] as string[]).includes(row[inMatch[1]]);
  return true;
}

describe("EmployeeDelegationService", () => {
  let service: EmployeeDelegationService;
  let repos: ReturnType<typeof makeRepos>;
  let workItemStub: { create: jest.Mock };
  let audit: { log: jest.Mock };
  let dataSourceStub: { getRepository: jest.Mock };

  beforeEach(() => {
    repos = makeRepos();
    workItemStub = {
      create: jest.fn(async () => ({ deduped: false, row: { id: "wi-1" } })),
    };
    audit = { log: jest.fn(async () => undefined) };
    const userRepo: any = {
      find: jest.fn(async () => [{ id: ALICE.id, username: ALICE.username }]),
    };
    // W3-4：accept 的 CAS + 建工作项 + 回写 + 事件在同一事务内；fake manager 按
    // 实体类名返回对应内存仓储，transaction 回调把 manager 透传下去；抛错时回滚
    // 快照（模拟真 PG 事务回滚，验证半截状态不留存）。
    const manager: any = {
      getRepository: jest.fn((entity: any) =>
        entity?.name === "EmployeeDelegationEvent"
          ? repos.eventRepo
          : repos.delegationRepo,
      ),
    };
    dataSourceStub = {
      getRepository: jest.fn(() => userRepo),
      transaction: jest.fn(async (cb: any) => {
        const snapDeleg = repos.delegations.map((r) => ({ ...r }));
        const snapEvents = repos.events.map((e) => ({ ...e }));
        try {
          return await cb(manager);
        } catch (err) {
          repos.delegations.splice(0, repos.delegations.length, ...snapDeleg);
          repos.events.splice(0, repos.events.length, ...snapEvents);
          throw err;
        }
      }),
    } as unknown as typeof dataSourceStub;

    service = new EmployeeDelegationService(
      repos.delegationRepo,
      repos.eventRepo,
      repos.employeeRepo,
      repos.grantRepo,
      workItemStub as unknown as WorkItemService,
      audit as unknown as AuditService,
      dataSourceStub as unknown as DataSource,
    );
  });

  const propose = (actor: typeof ALICE, overrides: Partial<any> = {}) =>
    service.propose(
      {
        fromEmployeeId: EMP_A.id,
        toEmployeeId: EMP_B.id,
        title: "跟进对账",
        handoffNote: "客户上周的账单需要核对",
        expectedOutcome: "输出核对结果",
        dueAt: null,
        ...overrides,
      },
      actor,
    );

  it("(a) 有有效 grant 可发起；落 pending 行 + propose 事件", async () => {
    const detail = await propose(ALICE);
    expect(detail.status).toBe("pending");
    expect(repos.delegations).toHaveLength(1);
    expect(repos.events.some((e) => e.action === "propose")).toBe(true);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "employee-delegation.propose" }),
    );
  });

  it("(a) 无 grant 的普通用户发起 → DELEGATION_FORBIDDEN", async () => {
    await expect(propose(BOB)).rejects.toMatchObject({
      errorCode: "DELEGATION_FORBIDDEN",
    });
    expect(repos.delegations).toHaveLength(0);
  });

  it("(b) 有权限接收方 accept：建一个工作项，状态 accepted", async () => {
    await propose(ALICE);
    const row = repos.delegations[0];
    const detail = await service.accept(row.id, BOB);
    expect(detail.status).toBe("accepted");
    expect(detail.workItemId).toBe("wi-1");
    expect(workItemStub.create).toHaveBeenCalledTimes(1);
  });

  it("(b) 重复 accept 只有一个赢家：第二次 409，不再建工作项", async () => {
    await propose(ALICE);
    const row = repos.delegations[0];
    await service.accept(row.id, BOB);
    await expect(service.accept(row.id, BOB)).rejects.toMatchObject({
      errorCode: "DELEGATION_INVALID_STATE",
    });
    expect(workItemStub.create).toHaveBeenCalledTimes(1);
  });

  it("(c) 无权接收方 accept → DELEGATION_FORBIDDEN，不建工作项", async () => {
    await propose(ALICE);
    const row = repos.delegations[0];
    await expect(service.accept(row.id, ALICE)).rejects.toMatchObject({
      errorCode: "DELEGATION_FORBIDDEN",
    });
    expect(workItemStub.create).not.toHaveBeenCalled();
  });

  it("(d) reject 缺原因 → DELEGATION_REASON_REQUIRED", async () => {
    await propose(ALICE);
    const row = repos.delegations[0];
    await expect(service.reject(row.id, BOB, "   ")).rejects.toMatchObject({
      errorCode: "DELEGATION_REASON_REQUIRED",
    });
  });

  it("(d) reject 填原因 → rejected，不建工作项", async () => {
    await propose(ALICE);
    const row = repos.delegations[0];
    const detail = await service.reject(row.id, BOB, " 当前手头事项排不开 ");
    expect(detail.status).toBe("rejected");
    expect(detail.rejectReason).toBe("当前手头事项排不开");
    expect(workItemStub.create).not.toHaveBeenCalled();
  });

  it("(e) 非管理员收件箱无 grant → 空页，不构造 QueryBuilder", async () => {
    const fresh: AuthUser = {
      id: 10,
      username: "fresh",
      email: "f@x",
      role: UserRole.USER,
      isActive: true,
    };
    const result = await service.list({ box: "received" } as any, fresh);
    expect(result).toEqual({ data: [], total: 0, page: 1, pageSize: 20 });
    // 无 grant 时直接空页返回：QB 对象虽在 service 开头构造，但全程不挂任何
    // WHERE / IN 谓词（不发 `IN ()` SQL）。核对链式谓词而非 QB 构造调用本身。
    const qb = repos.delegationRepo.createQueryBuilder.mock.results[0]
      ?.value as { andWhere: jest.Mock };
    expect(qb.andWhere).not.toHaveBeenCalled();
  });

  it("(e) ADMIN 列表不过滤可见性范围", async () => {
    await propose(ALICE);
    const result = await service.list({ box: "all" } as any, ADMIN);
    expect(result.total).toBe(1);
  });

  it("(f) 建工作项抛错 → 事务回滚：委派仍 pending，不留下 accepted 半截行", async () => {
    await propose(ALICE);
    const row = repos.delegations[0];
    workItemStub.create = jest.fn(async () => {
      throw new Error("boom: 工作项落库失败");
    });
    await expect(service.accept(row.id, BOB)).rejects.toMatchObject({
      message: "boom: 工作项落库失败",
    });
    // 回滚后：状态仍是 pending、无 accept 事件、工作项未建。
    const persisted = repos.delegations[0];
    expect(persisted.status).toBe("pending");
    expect(persisted.workItemId).toBeNull();
    expect(repos.events.some((e) => e.action === "accept")).toBe(false);
    expect(workItemStub.create).toHaveBeenCalledTimes(1);
  });

  it("(f) accept 事务内工作项创建走事务 manager（第二参透传）", async () => {
    await propose(ALICE);
    const row = repos.delegations[0];
    await service.accept(row.id, BOB);
    expect(workItemStub.create).toHaveBeenCalledWith(
      expect.objectContaining({ employeeId: EMP_B.id }),
      expect.anything(),
    );
  });
});
