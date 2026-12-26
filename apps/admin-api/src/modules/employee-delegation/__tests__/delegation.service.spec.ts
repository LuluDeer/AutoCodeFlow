import { DataSource, FindOperator } from "typeorm";

import { AuditService } from "../../audit/audit.service";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { RUN_BUDGET_REASONS } from "../../orchestration/budget/run-budget-gate.util";
import { WorkItemService } from "../../employee/objects/work-item.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  EmployeeDelegationService,
  truncateHandoff,
} from "../delegation.service";
import { MAX_DELEGATION_DEPTH } from "../delegation-chain.util";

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
    // R71 链路：propose 的链内回环判重按 rootId 收范围；归档联动按
    // to/from + status 挑行，两处都走 find({ where })，替身必须认这几个键。
    "rootId",
    "parentDelegationId",
    "fromEmployeeId",
    "toEmployeeId",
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
    count: jest.fn(
      async ({ where }: any) =>
        delegations.filter((r) => matchEq(where, r)).length,
    ),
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

/** 最小链式 QueryBuilder：支持相等 / IN / OR 括号三类谓词 + 分组聚合。 */
function makeQb(rows: any[], sharedClauses?: { sql: string; params: any }[]) {
  const clauses: { sql: string; params: any }[] = sharedClauses ?? [];
  const qb: any = {
    andWhere: jest.fn((sql: string, params: any) => {
      clauses.push({ sql, params });
      return qb;
    }),
    orderBy: jest.fn(() => qb),
    addOrderBy: jest.fn(() => qb),
    skip: jest.fn(() => qb),
    take: jest.fn(() => qb),
    clone: jest.fn(() => makeQb(rows, clauses)),
    select: jest.fn(() => qb),
    addSelect: jest.fn(() => qb),
    groupBy: jest.fn(() => qb),
    getManyAndCount: jest.fn(async () => {
      const visible = rows.filter((r) =>
        clauses.every((c) => evalClause(r, c)),
      );
      return [visible, visible.length];
    }),
    getRawMany: jest.fn(async () => {
      const visible = rows.filter((r) =>
        clauses.every((c) => evalClause(r, c)),
      );
      const byStatus = new Map<
        string,
        { status: string; total: number; lastCompletedAt: Date | null }
      >();
      for (const r of visible) {
        const entry = byStatus.get(r.status) ?? {
          status: r.status,
          total: 0,
          lastCompletedAt: null,
        };
        entry.total += 1;
        if (r.status === "completed" && r.decidedAt) {
          if (!entry.lastCompletedAt || r.decidedAt > entry.lastCompletedAt) {
            entry.lastCompletedAt = r.decidedAt;
          }
        }
        byStatus.set(r.status, entry);
      }
      return [...byStatus.values()];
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
    expect(result).toEqual({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
      summary: {
        total: 0,
        statusCounts: {
          pending: 0,
          accepted: 0,
          completed: 0,
          rejected: 0,
          cancelled: 0,
        },
        lastCompletedAt: null,
      },
    });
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

  // ── R71 委派链：root / depth / 链内回环 / 归档联动 ────────────────────
  // 直接往内存替身里塞历史行（等于库里的既有链），不走 propose，避免用被测逻辑
  // 造测试数据。

  /** 造一条历史委派行并塞进替身仓储。 */
  const seedDelegation = (overrides: Record<string, any> = {}) => {
    const row: any = {
      id: "seed-1",
      fromEmployeeId: EMP_C.id,
      toEmployeeId: EMP_B.id,
      fromUserId: ALICE.id,
      rootId: "seed-1",
      depth: 1,
      parentDelegationId: null,
      title: "历史委派",
      handoffNote: "历史交接正文：客户账单需要核对",
      expectedOutcome: "输出核对结果",
      status: "pending",
      workItemId: null,
      decidedByUserId: null,
      decidedAt: null,
      rejectReason: null,
      returnReason: null,
      dueAt: null,
      dispatchStatus: "pending_dispatch",
      version: 1,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
      ...overrides,
    };
    repos.delegations.push(row);
    return row;
  };

  it("(g) 正常继承 rootId：接在父单之后 → 同 rootId、depth+1、parent 指向父单", async () => {
    const parent = seedDelegation({ id: "root-1", rootId: "root-1", depth: 1 });
    const detail = await propose(ALICE, { parentDelegationId: parent.id });
    expect(detail.rootId).toBe("root-1");
    expect(detail.depth).toBe(2);
    expect(detail.parentDelegationId).toBe("root-1");
    // 落库行同口径（不是只在返回体里算对）
    const saved = repos.delegations.find((r) => r.id === detail.id)!;
    expect(saved.rootId).toBe("root-1");
    expect(saved.depth).toBe(2);
    expect(saved.parentDelegationId).toBe("root-1");
  });

  it("(g) 不传 parentDelegationId → 自成一链：rootId 等于自身 id、depth=1", async () => {
    const detail = await propose(ALICE);
    expect(detail.rootId).toBe(detail.id);
    expect(detail.depth).toBe(1);
    expect(detail.parentDelegationId).toBeNull();
  });

  it("(g) 超深：父单已在第 3 层 → 409 DELEGATION_CHAIN_DEPTH_EXCEEDED，不落库", async () => {
    const root = seedDelegation({
      id: "root-1",
      rootId: "root-1",
      depth: 1,
      fromEmployeeId: EMP_C.id,
      toEmployeeId: EMP_B.id,
    });
    const mid = seedDelegation({
      id: "d-2",
      rootId: "root-1",
      depth: 2,
      parentDelegationId: root.id,
      fromEmployeeId: EMP_B.id,
      toEmployeeId: EMP_C.id,
    });
    const leaf = seedDelegation({
      id: "d-3",
      rootId: "root-1",
      depth: 3,
      parentDelegationId: mid.id,
      fromEmployeeId: EMP_C.id,
      toEmployeeId: EMP_A.id,
    });
    expect(MAX_DELEGATION_DEPTH).toBe(3);
    const before = repos.delegations.length;
    await expect(
      propose(ALICE, { parentDelegationId: leaf.id }),
    ).rejects.toMatchObject({ errorCode: "DELEGATION_CHAIN_DEPTH_EXCEEDED" });
    expect(repos.delegations).toHaveLength(before);
  });

  it("(g) 链内回环：同一条链里重复同一 (from,to) → 409 DELEGATION_CHAIN_CYCLE", async () => {
    // 链根就是 A→B；再从它派生一次 A→B（同一段交接在链里重复）
    const root = seedDelegation({
      id: "root-1",
      rootId: "root-1",
      depth: 1,
      fromEmployeeId: EMP_A.id,
      toEmployeeId: EMP_B.id,
    });
    const before = repos.delegations.length;
    await expect(
      propose(ALICE, { parentDelegationId: root.id }),
    ).rejects.toMatchObject({ errorCode: "DELEGATION_CHAIN_CYCLE" });
    expect(repos.delegations).toHaveLength(before);
  });

  it("(g) 链内回环判重排除 rejected/cancelled：没发生的交接不永久占位", async () => {
    const root = seedDelegation({
      id: "root-1",
      rootId: "root-1",
      depth: 1,
      fromEmployeeId: EMP_A.id,
      toEmployeeId: EMP_B.id,
      status: "cancelled",
    });
    const detail = await propose(ALICE, { parentDelegationId: root.id });
    expect(detail.depth).toBe(2);
    expect(detail.rootId).toBe("root-1");
  });

  it("(h) cancelForArchivedEmployee：双向收口 pending/accepted，且幂等", async () => {
    const inbound = seedDelegation({
      id: "in-1",
      toEmployeeId: EMP_B.id,
      status: "pending",
    });
    const outbound = seedDelegation({
      id: "out-1",
      fromEmployeeId: EMP_B.id,
      toEmployeeId: EMP_C.id,
      status: "accepted",
    });
    const done = seedDelegation({
      id: "done-1",
      toEmployeeId: EMP_B.id,
      status: "completed",
    });
    const rejected = seedDelegation({
      id: "rej-1",
      fromEmployeeId: EMP_B.id,
      toEmployeeId: EMP_C.id,
      status: "rejected",
    });

    await expect(
      service.cancelForArchivedEmployee(EMP_B.id, " 员工已离职归档 "),
    ).resolves.toBe(2);

    expect(inbound.status).toBe("cancelled");
    expect(outbound.status).toBe("cancelled");
    // 终态行不动
    expect(done.status).toBe("completed");
    expect(rejected.status).toBe("rejected");
    // 交接正文原样保留（归档只收「会不会被执行」，不改历史）
    expect(inbound.handoffNote).toBe("历史交接正文：客户账单需要核对");
    expect(inbound.expectedOutcome).toBe("输出核对结果");
    // 每行一条 cancel 事件，note 为原因（已 trim）
    const cancels = repos.events.filter((e) => e.action === "cancel");
    expect(cancels.map((e) => e.delegationId).sort()).toEqual([
      "in-1",
      "out-1",
    ]);
    expect(cancels.every((e) => e.toStatus === "cancelled")).toBe(true);
    expect(cancels.every((e) => e.note === "员工已离职归档")).toBe(true);

    // 幂等：第二次没有可迁移行 → 0，且不重复写事件
    await expect(
      service.cancelForArchivedEmployee(EMP_B.id, "员工已离职归档"),
    ).resolves.toBe(0);
    expect(repos.events.filter((e) => e.action === "cancel")).toHaveLength(2);
  });

  it("(h) cancelForArchivedEmployee：空 employeeId → 0，不查库", async () => {
    await expect(service.cancelForArchivedEmployee("  ", "x")).resolves.toBe(0);
    expect(repos.delegationRepo.find).not.toHaveBeenCalled();
  });

  it("(j) dispatch：startRun 预算拒绝 → dispatch_failed，且原因是人话不是系统出错", async () => {
    await propose(ALICE);
    const row = repos.delegations[0];
    // accept 之后的真实形状：accepted + workItemId + pending_dispatch。
    row.status = "accepted";
    row.workItemId = "wi-1";
    row.dispatchStatus = "pending_dispatch";

    const orchestration = {
      getGraph: jest.fn(async () => ({ version: 1 })),
      startRun: jest.fn(async () => {
        throw new AppError(ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED, {
          layer: "employee_budget",
          scope: "run",
          scopeId: "run-1",
          availableRu: 0,
          requestedRu: 0,
          reason: RUN_BUDGET_REASONS.exceeded,
        });
      }),
    };
    const serviceWithOrchestration = new EmployeeDelegationService(
      repos.delegationRepo,
      repos.eventRepo,
      repos.employeeRepo,
      repos.grantRepo,
      workItemStub as unknown as WorkItemService,
      audit as unknown as AuditService,
      dataSourceStub as unknown as DataSource,
      { get: () => "graph-1" } as any,
      { get: () => orchestration } as any,
    );

    const detail = await serviceWithOrchestration.dispatch(row.id, ALICE);

    expect(orchestration.startRun).toHaveBeenCalledTimes(1);
    expect(detail.dispatchStatus).toBe("dispatch_failed");
    // 「额度不够」必须能被读成额度不够：带人话 + 稳定 reason code。
    expect(detail.dispatchLastError).toContain("预算不足");
    expect(detail.dispatchLastError).toContain(RUN_BUDGET_REASONS.exceeded);
    expect(detail.orchestrationRunId ?? null).toBeNull();
  });

  // ── X-6 扇出读面：parentDelegationId 过滤 + 顶层 / 子单汇总 ──────────────

  it("(k) 按父单过滤：只返回子委派，顶层汇总覆盖过滤后的全量集合", async () => {
    seedDelegation({
      id: "root-1",
      rootId: "root-1",
      depth: 1,
      status: "completed",
      decidedAt: new Date("2026-01-03T00:00:00Z"),
    });
    seedDelegation({
      id: "child-1",
      rootId: "root-1",
      depth: 2,
      parentDelegationId: "root-1",
      status: "pending",
      decidedAt: null,
    });
    seedDelegation({
      id: "child-2",
      rootId: "root-1",
      depth: 2,
      parentDelegationId: "root-1",
      status: "completed",
      decidedAt: new Date("2026-01-05T00:00:00Z"),
    });
    seedDelegation({
      id: "other-1",
      rootId: "other-1",
      depth: 1,
      status: "accepted",
    });

    const children = await service.list(
      { parentDelegationId: "root-1" } as any,
      ADMIN,
    );
    expect(children.data.map((d) => d.id).sort()).toEqual([
      "child-1",
      "child-2",
    ]);
    expect(children.summary.total).toBe(2);
    expect(children.summary.statusCounts).toMatchObject({
      pending: 1,
      completed: 1,
      accepted: 0,
      rejected: 0,
      cancelled: 0,
    });
    expect(children.summary.lastCompletedAt).toEqual(
      new Date("2026-01-05T00:00:00Z"),
    );

    // 未过滤列表里，父单行挂自己的子单汇总；无子单的行为 null。
    const all = await service.list({} as any, ADMIN);
    const rootRow = all.data.find((d) => d.id === "root-1")!;
    expect(rootRow.childSummary?.total).toBe(2);
    expect(rootRow.childSummary?.statusCounts).toMatchObject({
      pending: 1,
      completed: 1,
    });
    expect(rootRow.childSummary?.lastCompletedAt).toEqual(
      new Date("2026-01-05T00:00:00Z"),
    );
    const otherRow = all.data.find((d) => d.id === "other-1")!;
    expect(otherRow.childSummary).toBeNull();
  });

  // ── X-7 在办委派背压闸：open 数达上限 → 429 ────────────────────────────

  it("(l) 在办委派达上限 → 429 DELEGATION_BACKLOG_FULL，不落库", async () => {
    for (let i = 0; i < 20; i += 1) {
      seedDelegation({
        id: `open-${i}`,
        fromEmployeeId: EMP_A.id,
        toEmployeeId: EMP_B.id,
        status: "pending",
        decidedAt: null,
      });
    }
    const before = repos.delegations.length;
    await expect(propose(ALICE)).rejects.toMatchObject({
      errorCode: "DELEGATION_BACKLOG_FULL",
      params: { limit: 20, count: 20 },
    });
    const err = (await propose(ALICE).catch((e: unknown) => e)) as AppError;
    expect(err.getStatus()).toBe(429);
    expect(repos.delegations).toHaveLength(before);
  });

  it("(l) 在办数低于上限 → 正常发起，不触发背压闸", async () => {
    for (let i = 0; i < 19; i += 1) {
      seedDelegation({
        id: `open-${i}`,
        fromEmployeeId: EMP_A.id,
        toEmployeeId: EMP_B.id,
        status: "pending",
      });
    }
    const detail = await propose(ALICE);
    expect(detail.status).toBe("pending");
    expect(repos.delegations.some((r) => r.id === detail.id)).toBe(true);
  });

  it("(i) truncateHandoff：2KB 截断并保留尾部省略号，空白归一为 null", () => {
    expect(truncateHandoff("  短正文 ")).toBe("短正文");
    expect(truncateHandoff("   ")).toBeNull();
    expect(truncateHandoff(null)).toBeNull();
    const long = "账".repeat(5000);
    const cut = truncateHandoff(long)!;
    expect(cut.length).toBe(2048);
    expect(cut.endsWith("…")).toBe(true);
    expect(cut.slice(0, 2047)).toBe(long.slice(0, 2047));
  });
});
